import test from "node:test";
import assert from "node:assert/strict";
import { postProviderJson } from "../../prompt-optimizer/background/providers/http.js";
import { ERROR_CODES } from "../../prompt-optimizer/background/security/errors.js";
import {
  PROVIDER_API_ORIGINS,
  PROVIDER_ENDPOINTS
} from "../../prompt-optimizer/background/security/limits.js";
import {
  createFetchStub,
  createJsonResponse,
  createStreamResponse
} from "../helpers/mocks.js";

const OPENAI_ORIGIN = PROVIDER_API_ORIGINS.openai;
const OPENAI_URL = PROVIDER_ENDPOINTS.openai;

function request(overrides = {}) {
  return {
    url: OPENAI_URL,
    allowedOrigin: OPENAI_ORIGIN,
    headers: { "content-type": "application/json" },
    body: { ping: true },
    ...overrides
  };
}

async function expectCode(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, "AppError");
    assert.equal(error.code, code);
    return true;
  });
}

test("posts JSON to a fixed endpoint with hardened fetch options", async () => {
  const { fetchImpl, calls } = createFetchStub(() =>
    createJsonResponse({
      body: { ok: true },
      headers: { "x-request-id": "req_123" }
    })
  );

  const result = await postProviderJson(request({ fetchImpl }));

  assert.deepEqual(result.data, { ok: true });
  assert.equal(result.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, OPENAI_URL);
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.redirect, "error");
  assert.equal(calls[0].init.credentials, "omit");
  assert.equal(calls[0].init.cache, "no-store");
  assert.equal(calls[0].init.referrerPolicy, "no-referrer");
  assert.equal(calls[0].init.body, JSON.stringify({ ping: true }));
  assert.ok(calls[0].init.signal instanceof AbortSignal);
});

test("rejects non-fixed endpoints, non-HTTPS URLs, and embedded credentials", async () => {
  const { fetchImpl, calls } = createFetchStub(() =>
    createJsonResponse({ body: {} })
  );

  const invalidRequests = [
    request({
      fetchImpl,
      url: "http://api.openai.com/v1/responses"
    }),
    request({
      fetchImpl,
      url: "https://evil.example/v1/responses"
    }),
    request({
      fetchImpl,
      url: "https://api.openai.com/v1/responses?redirect=https://evil.example"
    }),
    request({
      fetchImpl,
      url: "https://api.openai.com/v1/responses#fragment"
    }),
    request({
      fetchImpl,
      url: "https://user:pass@api.openai.com/v1/responses"
    }),
    request({
      fetchImpl,
      allowedOrigin: "https://evil.example"
    })
  ];

  for (const invalid of invalidRequests) {
    await expectCode(
      postProviderJson(invalid),
      ERROR_CODES.INTERNAL_ERROR
    );
  }
  assert.equal(calls.length, 0);
});

test("rejects redirected and opaque redirect responses", async () => {
  for (const response of [
    createJsonResponse({ body: {}, redirected: true }),
    createJsonResponse({ body: {}, type: "opaqueredirect" })
  ]) {
    const { fetchImpl } = createFetchStub(() => response);
    await expectCode(
      postProviderJson(request({ fetchImpl })),
      ERROR_CODES.PROVIDER_REQUEST_FAILED
    );
  }
});

test("maps provider status codes to safe application errors", async () => {
  const cases = [
    [401, ERROR_CODES.PROVIDER_AUTH_FAILED],
    [403, ERROR_CODES.PROVIDER_AUTH_FAILED],
    [429, ERROR_CODES.PROVIDER_RATE_LIMITED],
    [408, ERROR_CODES.PROVIDER_TIMEOUT],
    [400, ERROR_CODES.PROVIDER_REQUEST_FAILED],
    [500, ERROR_CODES.PROVIDER_REQUEST_FAILED]
  ];

  for (const [status, code] of cases) {
    const { fetchImpl } = createFetchStub(() =>
      createJsonResponse({
        status,
        body: { error: { message: "raw-provider-detail" } }
      })
    );
    await expectCode(postProviderJson(request({ fetchImpl })), code);
  }
});

test("maps error statuses before inspecting declared content length", async () => {
  const cases = [
    [401, ERROR_CODES.PROVIDER_AUTH_FAILED],
    [429, ERROR_CODES.PROVIDER_RATE_LIMITED],
    [408, ERROR_CODES.PROVIDER_TIMEOUT],
    [500, ERROR_CODES.PROVIDER_REQUEST_FAILED]
  ];

  for (const [status, code] of cases) {
    const { fetchImpl } = createFetchStub(() =>
      createJsonResponse({
        status,
        body: { error: { message: "raw-provider-detail" } },
        contentLength: 999999999
      })
    );
    await expectCode(
      postProviderJson(
        request({ fetchImpl, maxResponseBytes: 32 })
      ),
      code
    );
  }
});

test("enforces declared and actual response size limits", async () => {
  const declared = createJsonResponse({
    body: {},
    contentLength: 64
  });
  const { fetchImpl: declaredFetch } = createFetchStub(() => declared);
  await expectCode(
    postProviderJson(
      request({ fetchImpl: declaredFetch, maxResponseBytes: 32 })
    ),
    ERROR_CODES.PROVIDER_RESPONSE_TOO_LARGE
  );

  const { fetchImpl: actualFetch } = createFetchStub(() =>
    createJsonResponse({ body: "x".repeat(100) })
  );
  await expectCode(
    postProviderJson(
      request({ fetchImpl: actualFetch, maxResponseBytes: 32 })
    ),
    ERROR_CODES.PROVIDER_RESPONSE_TOO_LARGE
  );
});

test("streams responses and stops reading once the size limit is crossed", async () => {
  const success = createStreamResponse({
    chunks: ['{"a":', "1}"]
  });
  const { fetchImpl: successFetch } = createFetchStub(
    () => success.response
  );
  const result = await postProviderJson(
    request({ fetchImpl: successFetch })
  );
  assert.deepEqual(result.data, { a: 1 });
  assert.equal(success.state.cancelled, true);

  const oversized = createStreamResponse({
    chunks: ["1234567890", "abcdefghij"]
  });
  const { fetchImpl: oversizedFetch } = createFetchStub(
    () => oversized.response
  );
  await expectCode(
    postProviderJson(
      request({ fetchImpl: oversizedFetch, maxResponseBytes: 5 })
    ),
    ERROR_CODES.PROVIDER_RESPONSE_TOO_LARGE
  );
  assert.equal(oversized.state.cancelled, true);
});

test("rejects malformed JSON and non-object JSON bodies", async () => {
  for (const body of ["not-json", "[]", "null", "5"]) {
    const { fetchImpl } = createFetchStub(() =>
      createJsonResponse({ body })
    );
    await expectCode(
      postProviderJson(request({ fetchImpl })),
      ERROR_CODES.PROVIDER_RESPONSE_INVALID
    );
  }
});

test("aborts provider requests that exceed the timeout", async () => {
  const { fetchImpl } = createFetchStub(
    ({ init }) =>
      new Promise((resolve, reject) => {
        init.signal.addEventListener("abort", () => {
          reject(new Error("aborted"));
        });
      })
  );

  await expectCode(
    postProviderJson(request({ fetchImpl, timeoutMs: 5 })),
    ERROR_CODES.PROVIDER_TIMEOUT
  );
});

test("network failures are mapped without leaking error details", async () => {
  const { fetchImpl } = createFetchStub(() => {
    throw new Error("socket-secret-detail");
  });

  await assert.rejects(
    postProviderJson(request({ fetchImpl })),
    (error) => {
      assert.equal(error.code, ERROR_CODES.PROVIDER_REQUEST_FAILED);
      assert.equal(JSON.stringify(error.message).includes("socket-secret"), false);
      return true;
    }
  );
});

test("missing fetch implementation fails closed", async () => {
  await expectCode(
    postProviderJson(request({ fetchImpl: null })),
    ERROR_CODES.INTERNAL_ERROR
  );
});
