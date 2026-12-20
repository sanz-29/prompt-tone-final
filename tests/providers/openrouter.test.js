import test from "node:test";
import assert from "node:assert/strict";
import { createProviders } from "../../prompt-optimizer/background/providers/index.js";
import { createKeyVault } from "../../prompt-optimizer/background/keyVault.js";
import { createRouter } from "../../prompt-optimizer/background/router.js";
import { createSettingsStore } from "../../prompt-optimizer/background/settingsStore.js";
import { ERROR_CODES } from "../../prompt-optimizer/background/security/errors.js";
import {
  LIMITS,
  PROVIDER_ENDPOINTS,
  PROVIDER_PERMISSION_ORIGINS,
  STORAGE_KEYS
} from "../../prompt-optimizer/background/security/limits.js";
import {
  createBrowserApi,
  createContentScriptSender,
  createFetchStub,
  createJsonResponse,
  createTrustedSender
} from "../helpers/mocks.js";

const TEST_KEY = "openrouter-test-key-123456";
const TEST_MODEL = "example/model-v1";

const OPENROUTER_BODY = {
  id: "gen_test_123",
  object: "chat.completion",
  model: TEST_MODEL,
  choices: [
    {
      index: 0,
      finish_reason: "stop",
      message: {
        role: "assistant",
        content: "  OpenRouter optimized prompt  "
      }
    }
  ],
  usage: {
    prompt_tokens: 11,
    completion_tokens: 6,
    total_tokens: 17
  }
};

function setup({
  granted = true,
  apiKey = TEST_KEY,
  handler = () => createJsonResponse({ body: OPENROUTER_BODY }),
  timeoutMs,
  maxResponseBytes
} = {}) {
  const env = createBrowserApi({
    grantedOrigins: granted ? [PROVIDER_PERMISSION_ORIGINS.openrouter] : [],
    sessionInitial: apiKey
      ? { [STORAGE_KEYS.CREDENTIALS]: { openrouter: apiKey } }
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
    permissionsApi: env.browser.permissions,
    timeoutMs,
    maxResponseBytes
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

test("OpenRouter adapter uses the fixed chat completions endpoint and normalizes the response", async () => {
  assert.equal(PROVIDER_PERMISSION_ORIGINS.openrouter, "https://openrouter.ai/*");
  assert.equal(
    PROVIDER_ENDPOINTS.openrouter,
    "https://openrouter.ai/api/v1/chat/completions"
  );

  const { providers, calls } = setup();

  const result = await providers.generate({
    provider: "openrouter",
    prompt: "  make this better  ",
    model: TEST_MODEL
  });

  assert.deepEqual(result, {
    provider: "openrouter",
    model: TEST_MODEL,
    text: "OpenRouter optimized prompt",
    usage: {
      inputTokens: 11,
      outputTokens: 6,
      totalTokens: 17
    },
    requestId: "gen_test_123"
  });
  assert.equal(JSON.stringify(result).includes(TEST_KEY), false);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, PROVIDER_ENDPOINTS.openrouter);
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers.authorization, `Bearer ${TEST_KEY}`);
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    model: TEST_MODEL,
    messages: [{ role: "user", content: "make this better" }],
    max_completion_tokens: LIMITS.MAX_PROVIDER_OUTPUT_TOKENS,
    stream: false
  });
});

test("OpenRouter requires a user-configured namespaced model and never defaults one", async () => {
  const { providers, calls } = setup();

  await expectCode(
    providers.generate({ provider: "openrouter", prompt: "hello" }),
    ERROR_CODES.INVALID_PAYLOAD
  );

  for (const model of [
    "",
    "no-slash-model",
    "example/model with space",
    "../escape/model",
    "example/model/extra",
    "example/model?query",
    "example/model#fragment",
    "x".repeat(LIMITS.MAX_MODEL_LENGTH + 1),
    null,
    42
  ]) {
    await expectCode(
      providers.generate({
        provider: "openrouter",
        prompt: "hello",
        model
      }),
      ERROR_CODES.INVALID_PAYLOAD
    );
  }

  assert.equal(calls.length, 0);
});

test("OpenRouter accepts a configured model variant without changing the endpoint", async () => {
  const { providers, calls } = setup();

  const result = await providers.generate({
    provider: "openrouter",
    prompt: "hello",
    model: "vendor/custom-model:free"
  });

  assert.equal(result.model, "vendor/custom-model:free");
  assert.equal(result.provider, "openrouter");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, PROVIDER_ENDPOINTS.openrouter);
  assert.equal(JSON.parse(calls[0].init.body).model, "vendor/custom-model:free");
});

test("OpenRouter rejects an unauthorized key with a safe error and no key leakage", async () => {
  const rawDetail = "raw-openrouter-auth-detail";
  for (const status of [401, 403]) {
    const { providers } = setup({
      handler: () =>
        createJsonResponse({
          status,
          body: { error: { code: status, message: rawDetail } }
        })
    });

    await assert.rejects(
      providers.generate({
        provider: "openrouter",
        prompt: "hello",
        model: TEST_MODEL
      }),
      (error) => {
        assert.equal(error.code, ERROR_CODES.PROVIDER_AUTH_FAILED);
        assert.equal(error.message.includes(TEST_KEY), false);
        assert.equal(error.message.includes(rawDetail), false);
        return true;
      }
    );
  }
});

test("OpenRouter requires both permission and a configured key before fetching", async () => {
  const noPermission = setup({ granted: false });
  await expectCode(
    noPermission.providers.generate({
      provider: "openrouter",
      prompt: "hello",
      model: TEST_MODEL
    }),
    ERROR_CODES.PERMISSION_MISSING
  );
  assert.equal(noPermission.calls.length, 0);

  const noKey = setup({ apiKey: null });
  await expectCode(
    noKey.providers.generate({
      provider: "openrouter",
      prompt: "hello",
      model: TEST_MODEL
    }),
    ERROR_CODES.PROVIDER_NOT_CONFIGURED
  );
  assert.equal(noKey.calls.length, 0);
});

test("OpenRouter rate limits map to PROVIDER_RATE_LIMITED without raw details", async () => {
  const rawDetail = "raw-openrouter-rate-limit-detail";
  const { providers } = setup({
    handler: () =>
      createJsonResponse({
        status: 429,
        body: { error: { code: 429, message: rawDetail } }
      })
  });

  await assert.rejects(
    providers.generate({
      provider: "openrouter",
      prompt: "hello",
      model: TEST_MODEL
    }),
    (error) => {
      assert.equal(error.code, ERROR_CODES.PROVIDER_RATE_LIMITED);
      assert.equal(error.message.includes(TEST_KEY), false);
      assert.equal(error.message.includes(rawDetail), false);
      return true;
    }
  );
});

test("OpenRouter requests abort and return PROVIDER_TIMEOUT", async () => {
  const { providers } = setup({
    timeoutMs: 5,
    handler: ({ init }) =>
      new Promise((resolve, reject) => {
        init.signal.addEventListener("abort", () => {
          reject(new Error("aborted"));
        });
      })
  });

  await expectCode(
    providers.generate({
      provider: "openrouter",
      prompt: "hello",
      model: TEST_MODEL
    }),
    ERROR_CODES.PROVIDER_TIMEOUT
  );
});

test("OpenRouter rejects malformed, streaming, empty, and oversized responses", async () => {
  const malformedBodies = [
    {},
    { choices: [] },
    { choices: [{ message: { content: null } }] },
    { choices: [{ delta: { content: "streamed text" } }] },
    { choices: [{ message: { content: ["array", "content"] } }] },
    { choices: [{ message: { content: "   " } }] }
  ];

  for (const body of malformedBodies) {
    const { providers } = setup({
      handler: () => createJsonResponse({ body })
    });
    await expectCode(
      providers.generate({
        provider: "openrouter",
        prompt: "hello",
        model: TEST_MODEL
      }),
      ERROR_CODES.PROVIDER_RESPONSE_INVALID
    );
  }

  const invalidJson = setup({
    handler: () => createJsonResponse({ body: "not-json" })
  });
  await expectCode(
    invalidJson.providers.generate({
      provider: "openrouter",
      prompt: "hello",
      model: TEST_MODEL
    }),
    ERROR_CODES.PROVIDER_RESPONSE_INVALID
  );

  const oversizedText = setup({
    handler: () =>
      createJsonResponse({
        body: {
          choices: [
            {
              message: {
                content: "x".repeat(LIMITS.MAX_OUTPUT_LENGTH + 1)
              }
            }
          ]
        }
      })
  });
  await expectCode(
    oversizedText.providers.generate({
      provider: "openrouter",
      prompt: "hello",
      model: TEST_MODEL
    }),
    ERROR_CODES.PROVIDER_RESPONSE_TOO_LARGE
  );

  const oversizedBody = setup({
    maxResponseBytes: 64
  });
  await expectCode(
    oversizedBody.providers.generate({
      provider: "openrouter",
      prompt: "hello",
      model: TEST_MODEL
    }),
    ERROR_CODES.PROVIDER_RESPONSE_TOO_LARGE
  );
});

test("OpenRouter keys never reach untrusted content scripts and responses never expose them", async () => {
  const env = createBrowserApi({
    grantedOrigins: [PROVIDER_PERMISSION_ORIGINS.openrouter],
    sessionInitial: {
      [STORAGE_KEYS.CREDENTIALS]: { openrouter: TEST_KEY }
    }
  });
  const keyVault = createKeyVault({
    storageArea: env.browser.storage.session,
    permissionsApi: env.browser.permissions
  });
  const settingsStore = createSettingsStore({
    storageArea: env.browser.storage.local
  });
  const stub = createFetchStub(() =>
    createJsonResponse({ body: OPENROUTER_BODY })
  );
  const providers = createProviders({
    fetchImpl: stub.fetchImpl,
    keyVault,
    permissionsApi: env.browser.permissions
  });
  const router = createRouter({
    keyVault,
    settingsStore,
    permissionsApi: env.browser.permissions,
    providers,
    runtimeId: env.runtimeId,
    extensionBaseUrl: env.browser.runtime.getURL("")
  });

  const payload = {
    provider: "openrouter",
    prompt: "private prompt text",
    model: TEST_MODEL
  };

  const response = await router.handle(
    { type: "PROVIDER_GENERATE", payload },
    createTrustedSender(env.runtimeId, "popup/popup.html")
  );
  assert.equal(response.ok, true);
  assert.equal(JSON.stringify(response).includes(TEST_KEY), false);
  assert.equal(stub.calls.length, 1);

  const contentScriptResponse = await router.handle(
    { type: "PROVIDER_GENERATE", payload },
    createContentScriptSender(env.runtimeId)
  );
  assert.deepEqual(contentScriptResponse, {
    ok: false,
    error: {
      code: ERROR_CODES.UNAUTHORIZED_SENDER,
      message: "Message sender is not authorized."
    }
  });
  assert.equal(JSON.stringify(contentScriptResponse).includes(TEST_KEY), false);
  assert.equal(stub.calls.length, 1);
});
