import test from "node:test";
import assert from "node:assert/strict";
import { createProviders } from "../../prompt-optimizer/background/providers/index.js";
import { createKeyVault } from "../../prompt-optimizer/background/keyVault.js";
import { ERROR_CODES } from "../../prompt-optimizer/background/security/errors.js";
import {
  ANTHROPIC_API_VERSION,
  DEFAULT_MODELS,
  LIMITS,
  PROVIDER_ENDPOINTS,
  PROVIDER_PERMISSION_ORIGINS,
  STORAGE_KEYS
} from "../../prompt-optimizer/background/security/limits.js";
import {
  createBrowserApi,
  createFetchStub,
  createJsonResponse
} from "../helpers/mocks.js";

const TEST_KEY = "test-provider-key-123456";

function setup({ provider, granted = true, apiKey = TEST_KEY, handler }) {
  const env = createBrowserApi({
    grantedOrigins: granted ? [PROVIDER_PERMISSION_ORIGINS[provider]] : [],
    sessionInitial: apiKey
      ? { [STORAGE_KEYS.CREDENTIALS]: { [provider]: apiKey } }
      : {}
  });
  const keyVault = createKeyVault({
    storageArea: env.browser.storage.session,
    permissionsApi: env.browser.permissions
  });
  const stub = createFetchStub(handler);
  const providers = createProviders({
    fetchImpl: stub.fetchImpl,
    keyVault,
    permissionsApi: env.browser.permissions
  });

  return { env, keyVault, providers, ...stub };
}

async function expectCode(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, "AppError");
    assert.equal(error.code, code);
    return true;
  });
}

const OPENAI_BODY = {
  id: "resp_body_123",
  output: [
    {
      type: "message",
      content: [
        { type: "output_text", text: "  OpenAI optimized prompt  " }
      ]
    }
  ],
  usage: {
    input_tokens: 12,
    output_tokens: 7,
    total_tokens: 19
  }
};

const GEMINI_BODY = {
  responseId: "gemini_body_123",
  candidates: [
    {
      content: {
        parts: [{ text: "Gemini optimized " }, { text: "prompt" }]
      }
    }
  ],
  usageMetadata: {
    promptTokenCount: 5,
    candidatesTokenCount: 3,
    totalTokenCount: 8
  }
};

const ANTHROPIC_BODY = {
  id: "msg_body_123",
  content: [{ type: "text", text: "Anthropic optimized prompt" }],
  usage: {
    input_tokens: 4,
    output_tokens: 2
  }
};

test("OpenAI adapter uses the Responses API and normalizes text, usage, and request id", async () => {
  const { providers, calls } = setup({
    provider: "openai",
    handler: () =>
      createJsonResponse({
        body: OPENAI_BODY,
        headers: { "x-request-id": "req_openai_header" }
      })
  });

  const result = await providers.generate({
    provider: "openai",
    prompt: "  make this better  "
  });

  assert.deepEqual(result, {
    provider: "openai",
    model: DEFAULT_MODELS.openai,
    text: "OpenAI optimized prompt",
    usage: {
      inputTokens: 12,
      outputTokens: 7,
      totalTokens: 19
    },
    requestId: "req_openai_header"
  });
  assert.equal(JSON.stringify(result).includes(TEST_KEY), false);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, PROVIDER_ENDPOINTS.openai);
  assert.equal(calls[0].init.headers.authorization, `Bearer ${TEST_KEY}`);
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    model: DEFAULT_MODELS.openai,
    input: "make this better",
    max_output_tokens: LIMITS.MAX_PROVIDER_OUTPUT_TOKENS,
    store: false
  });
});

test("Gemini adapter uses generateContent with the model in the fixed path", async () => {
  const { providers, calls } = setup({
    provider: "gemini",
    handler: () => createJsonResponse({ body: GEMINI_BODY })
  });

  const result = await providers.generate({
    provider: "gemini",
    prompt: "make this better"
  });

  assert.deepEqual(result, {
    provider: "gemini",
    model: DEFAULT_MODELS.gemini,
    text: "Gemini optimized prompt",
    usage: {
      inputTokens: 5,
      outputTokens: 3,
      totalTokens: 8
    },
    requestId: "gemini_body_123"
  });

  assert.equal(
    calls[0].url,
    `${PROVIDER_ENDPOINTS.gemini}/${DEFAULT_MODELS.gemini}:generateContent`
  );
  assert.equal(calls[0].init.headers["x-goog-api-key"], TEST_KEY);
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    contents: [
      {
        role: "user",
        parts: [{ text: "make this better" }]
      }
    ],
    generationConfig: {
      maxOutputTokens: LIMITS.MAX_PROVIDER_OUTPUT_TOKENS
    }
  });
});

test("Anthropic adapter sends version and browser-access headers and sums usage", async () => {
  const { providers, calls } = setup({
    provider: "anthropic",
    handler: () => createJsonResponse({ body: ANTHROPIC_BODY })
  });

  const result = await providers.generate({
    provider: "anthropic",
    prompt: "make this better"
  });

  assert.deepEqual(result, {
    provider: "anthropic",
    model: DEFAULT_MODELS.anthropic,
    text: "Anthropic optimized prompt",
    usage: {
      inputTokens: 4,
      outputTokens: 2,
      totalTokens: 6
    },
    requestId: "msg_body_123"
  });

  assert.equal(calls[0].url, PROVIDER_ENDPOINTS.anthropic);
  assert.equal(calls[0].init.headers["x-api-key"], TEST_KEY);
  assert.equal(
    calls[0].init.headers["anthropic-version"],
    ANTHROPIC_API_VERSION
  );
  assert.equal(
    calls[0].init.headers["anthropic-dangerous-direct-browser-access"],
    "true"
  );
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    model: DEFAULT_MODELS.anthropic,
    max_tokens: LIMITS.MAX_PROVIDER_OUTPUT_TOKENS,
    messages: [{ role: "user", content: "make this better" }]
  });
});

test("a validated custom model overrides the default without changing the endpoint", async () => {
  const { providers, calls } = setup({
    provider: "openai",
    handler: () => createJsonResponse({ body: OPENAI_BODY })
  });

  const result = await providers.generate({
    provider: "openai",
    prompt: "hello",
    model: "gpt-custom-model"
  });

  assert.equal(result.model, "gpt-custom-model");
  assert.equal(calls[0].url, PROVIDER_ENDPOINTS.openai);
  assert.equal(JSON.parse(calls[0].init.body).model, "gpt-custom-model");
});

test("invalid model identifiers are rejected before any provider request", async () => {
  const { providers, calls } = setup({
    provider: "openai",
    handler: () => createJsonResponse({ body: OPENAI_BODY })
  });

  for (const model of [
    "",
    "has space",
    "../other-model",
    "model/with/slash",
    "model?query",
    "x".repeat(LIMITS.MAX_MODEL_LENGTH + 1),
    123
  ]) {
    await expectCode(
      providers.generate({
        provider: "openai",
        prompt: "hello",
        model
      }),
      ERROR_CODES.INVALID_PAYLOAD
    );
  }
  assert.equal(calls.length, 0);
});

test("provider requests require the matching optional host permission", async () => {
  const { providers, calls } = setup({
    provider: "openai",
    granted: false,
    handler: () => createJsonResponse({ body: OPENAI_BODY })
  });

  await expectCode(
    providers.generate({ provider: "openai", prompt: "hello" }),
    ERROR_CODES.PERMISSION_MISSING
  );
  assert.equal(calls.length, 0);
});

test("provider requests require a configured session key", async () => {
  const { providers, calls } = setup({
    provider: "openai",
    apiKey: null,
    handler: () => createJsonResponse({ body: OPENAI_BODY })
  });

  await expectCode(
    providers.generate({ provider: "openai", prompt: "hello" }),
    ERROR_CODES.PROVIDER_NOT_CONFIGURED
  );
  assert.equal(calls.length, 0);
});

test("provider HTTP failures are returned as safe errors without raw details", async () => {
  const rawDetail = "raw-provider-secret-detail";
  const { providers } = setup({
    provider: "openai",
    handler: () =>
      createJsonResponse({
        status: 401,
        body: { error: { message: rawDetail } }
      })
  });

  await assert.rejects(
    providers.generate({ provider: "openai", prompt: "hello" }),
    (error) => {
      assert.equal(error.code, ERROR_CODES.PROVIDER_AUTH_FAILED);
      assert.equal(error.message.includes(rawDetail), false);
      assert.equal(error.message.includes(TEST_KEY), false);
      return true;
    }
  );
});

test("malformed provider response shapes are rejected", async () => {
  const cases = [
    ["openai", {}],
    ["openai", { output: "not-an-array" }],
    ["gemini", { candidates: [] }],
    ["gemini", { candidates: [{ content: {} }] }],
    ["anthropic", { content: "not-an-array" }],
    ["anthropic", { content: [] }]
  ];

  for (const [provider, body] of cases) {
    const { providers } = setup({
      provider,
      handler: () => createJsonResponse({ body })
    });
    await expectCode(
      providers.generate({ provider, prompt: "hello" }),
      ERROR_CODES.PROVIDER_RESPONSE_INVALID
    );
  }
});

test("empty and oversized provider text is rejected", async () => {
  const empty = setup({
    provider: "anthropic",
    handler: () =>
      createJsonResponse({
        body: { content: [{ type: "text", text: "   " }] }
      })
  });
  await expectCode(
    empty.providers.generate({ provider: "anthropic", prompt: "hello" }),
    ERROR_CODES.PROVIDER_RESPONSE_INVALID
  );

  const oversized = setup({
    provider: "anthropic",
    handler: () =>
      createJsonResponse({
        body: {
          content: [
            {
              type: "text",
              text: "x".repeat(LIMITS.MAX_OUTPUT_LENGTH + 1)
            }
          ]
        }
      })
  });
  await expectCode(
    oversized.providers.generate({
      provider: "anthropic",
      prompt: "hello"
    }),
    ERROR_CODES.PROVIDER_RESPONSE_TOO_LARGE
  );
});

test("unknown providers are rejected without invoking an adapter", async () => {
  const { providers, calls } = setup({
    provider: "openai",
    handler: () => createJsonResponse({ body: OPENAI_BODY })
  });

  for (const provider of ["azure", "__proto__", "toString", "", null]) {
    await expectCode(
      providers.generate({ provider, prompt: "hello" }),
      ERROR_CODES.INVALID_PAYLOAD
    );
  }
  assert.equal(calls.length, 0);
});
