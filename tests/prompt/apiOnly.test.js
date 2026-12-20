import test from "node:test";
import assert from "node:assert/strict";
import { createPromptOptimizer } from "../../prompt-optimizer/background/prompt/optimizer.js";
import { createProviders } from "../../prompt-optimizer/background/providers/index.js";
import { createKeyVault } from "../../prompt-optimizer/background/keyVault.js";
import { createBackground } from "../../prompt-optimizer/background/index.js";
import { createRouter } from "../../prompt-optimizer/background/router.js";
import { createSettingsStore } from "../../prompt-optimizer/background/settingsStore.js";
import { createHistoryStore } from "../../prompt-optimizer/background/historyStore.js";
import { AppError, ERROR_CODES } from "../../prompt-optimizer/background/security/errors.js";
import {
  DEFAULT_MODELS,
  PROVIDER_PERMISSION_ORIGINS,
  STORAGE_KEYS
} from "../../prompt-optimizer/background/security/limits.js";
import {
  createBrowserApi,
  createFetchStub,
  createJsonResponse,
  createTrustedSender
} from "../helpers/mocks.js";

const TEST_KEY = "openai-api-only-test-key-123456";
const ORIGINAL_PROMPT = "Write a poem about the sea.";

function setupProvider({
  provider = "openai",
  granted = true,
  apiKey = TEST_KEY,
  handler = () => createJsonResponse({ body: {} }),
  timeoutMs
} = {}) {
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
    permissionsApi: env.browser.permissions,
    timeoutMs
  });
  return { providers, fetchCalls: stub.calls };
}

async function expectSafeRejection(promise, code, prompt = ORIGINAL_PROMPT) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, "AppError");
    assert.equal(error.code, code);
    assert.equal(typeof error.message, "string");
    assert.equal(error.message.length > 0, true);
    assert.equal(error.message.includes(prompt), false);
    assert.equal(error.message.includes(TEST_KEY), false);
    return true;
  });
}

test("optimizer requires a providers adapter and never constructs a local-only optimizer", () => {
  assert.throws(
    () => createPromptOptimizer(),
    /Prompt optimizer providers are invalid/
  );
  assert.throws(
    () => createPromptOptimizer({ providers: null }),
    /Prompt optimizer providers are invalid/
  );
  assert.throws(
    () => createPromptOptimizer({ providers: {} }),
    /Prompt optimizer providers are invalid/
  );
});

test("missing provider selection fails safely with PROVIDER_REQUIRED and no provider call", async () => {
  const calls = [];
  const optimizer = createPromptOptimizer({
    providers: {
      async generate(request) {
        calls.push(request);
        throw new Error("provider must not be called");
      }
    },
    settingsStore: {
      async getSettings() {
        return { selectedProvider: null, defaultMode: "auto" };
      }
    }
  });

  const implicit = Object.freeze({ prompt: `  ${ORIGINAL_PROMPT}  ` });
  await expectSafeRejection(
    optimizer.optimize(implicit),
    ERROR_CODES.PROVIDER_REQUIRED,
    `  ${ORIGINAL_PROMPT}  `
  );
  assert.equal(implicit.prompt, `  ${ORIGINAL_PROMPT}  `);

  const explicit = Object.freeze({
    prompt: ORIGINAL_PROMPT,
    provider: null,
    mode: "creative"
  });
  await expectSafeRejection(
    optimizer.optimize(explicit),
    ERROR_CODES.PROVIDER_REQUIRED
  );
  assert.equal(explicit.prompt, ORIGINAL_PROMPT);
  assert.equal(calls.length, 0);
});

test("missing key, missing permission, auth failure, rate limit, timeout, network and malformed responses fail without local optimization", async () => {
  const noKey = setupProvider({ granted: true, apiKey: null });
  await expectSafeRejection(
    createPromptOptimizer({ providers: noKey.providers }).optimize({
      prompt: ORIGINAL_PROMPT,
      provider: "openai"
    }),
    ERROR_CODES.PROVIDER_NOT_CONFIGURED
  );
  assert.equal(noKey.fetchCalls.length, 0);

  const noPermission = setupProvider({ granted: false, apiKey: TEST_KEY });
  await expectSafeRejection(
    createPromptOptimizer({ providers: noPermission.providers }).optimize({
      prompt: ORIGINAL_PROMPT,
      provider: "openai"
    }),
    ERROR_CODES.PERMISSION_MISSING
  );
  assert.equal(noPermission.fetchCalls.length, 0);

  const secretAuthDetail = "raw-auth-secret-detail";
  const authFailure = setupProvider({
    handler: () =>
      createJsonResponse({
        status: 401,
        body: { error: { message: secretAuthDetail } }
      })
  });
  await expectSafeRejection(
    createPromptOptimizer({ providers: authFailure.providers }).optimize({
      prompt: ORIGINAL_PROMPT,
      provider: "openai"
    }),
    ERROR_CODES.PROVIDER_AUTH_FAILED
  );
  assert.equal(authFailure.fetchCalls.length, 1);

  const secretRateDetail = "raw-rate-limit-secret-detail";
  const rateLimited = setupProvider({
    handler: () =>
      createJsonResponse({
        status: 429,
        body: { error: { message: secretRateDetail } }
      })
  });
  await expectSafeRejection(
    createPromptOptimizer({ providers: rateLimited.providers }).optimize({
      prompt: ORIGINAL_PROMPT,
      provider: "openai"
    }),
    ERROR_CODES.PROVIDER_RATE_LIMITED
  );
  assert.equal(rateLimited.fetchCalls.length, 1);

  const timedOut = setupProvider({
    timeoutMs: 5,
    handler: ({ init }) =>
      new Promise((resolve, reject) => {
        init.signal.addEventListener("abort", () => {
          reject(new Error("aborted raw timeout detail"));
        });
      })
  });
  await expectSafeRejection(
    createPromptOptimizer({ providers: timedOut.providers }).optimize({
      prompt: ORIGINAL_PROMPT,
      provider: "openai"
    }),
    ERROR_CODES.PROVIDER_TIMEOUT
  );
  assert.equal(timedOut.fetchCalls.length, 1);

  const networkFailure = setupProvider({
    handler: () => {
      throw new Error("raw network secret detail");
    }
  });
  await expectSafeRejection(
    createPromptOptimizer({ providers: networkFailure.providers }).optimize({
      prompt: ORIGINAL_PROMPT,
      provider: "openai"
    }),
    ERROR_CODES.PROVIDER_REQUEST_FAILED
  );
  assert.equal(networkFailure.fetchCalls.length, 1);

  const malformed = setupProvider({
    handler: () =>
      createJsonResponse({
        body: { id: "resp_bad", output: "not-an-array" }
      })
  });
  await expectSafeRejection(
    createPromptOptimizer({ providers: malformed.providers }).optimize({
      prompt: ORIGINAL_PROMPT,
      provider: "openai"
    }),
    ERROR_CODES.PROVIDER_RESPONSE_INVALID
  );
  assert.equal(malformed.fetchCalls.length, 1);
});

test("optimizer never switches providers automatically when the selected provider fails", async () => {
  const generateCalls = [];
  const optimizer = createPromptOptimizer({
    providers: {
      async generate(request) {
        generateCalls.push(structuredClone(request));
        throw new AppError(ERROR_CODES.PROVIDER_AUTH_FAILED);
      }
    },
    settingsStore: {
      async getSettings() {
        return {
          selectedProvider: "openai",
          defaultMode: "general"
        };
      }
    }
  });

  await expectSafeRejection(
    optimizer.optimize({ prompt: ORIGINAL_PROMPT }),
    ERROR_CODES.PROVIDER_AUTH_FAILED
  );
  assert.equal(generateCalls.length, 1);
  assert.equal(generateCalls[0].provider, "openai");
});

test("selected provider failure does not fall through to another configured provider in background", async () => {
  const secretDetail = "raw-provider-secret-detail";
  const env = createBrowserApi({
    grantedOrigins: [
      PROVIDER_PERMISSION_ORIGINS.openai,
      PROVIDER_PERMISSION_ORIGINS.gemini
    ],
    sessionInitial: {
      [STORAGE_KEYS.CREDENTIALS]: { gemini: TEST_KEY }
    }
  });
  const stub = createFetchStub(() =>
    createJsonResponse({
      status: 401,
      body: { error: { message: secretDetail } }
    })
  );
  const background = createBackground(env.browser, {
    fetchImpl: stub.fetchImpl
  });
  const sender = createTrustedSender(env.runtimeId, "popup/popup.html");

  const response = await background.router.handle(
    {
      type: "PROMPT_OPTIMIZE",
      payload: {
        prompt: ORIGINAL_PROMPT,
        mode: "creative",
        provider: "openai"
      }
    },
    sender
  );

  assert.equal(response.ok, false);
  assert.equal(response.error.code, ERROR_CODES.PROVIDER_NOT_CONFIGURED);
  assert.equal(stub.calls.length, 0);
  assert.equal(JSON.stringify(response).includes(secretDetail), false);
  assert.equal(JSON.stringify(response).includes(TEST_KEY), false);

  const history = await background.router.handle(
    { type: "HISTORY_LIST", payload: {} },
    sender
  );
  assert.deepEqual(history, { ok: true, data: { entries: [] } });
});

test("failed optimization creates no history and preserves the original prompt", async () => {
  const rawProviderDetail = "raw-provider-failure-detail";
  const secretKey = "openai-history-failure-key-123456";
  const env = createBrowserApi({
    grantedOrigins: [PROVIDER_PERMISSION_ORIGINS.openai],
    sessionInitial: {
      [STORAGE_KEYS.CREDENTIALS]: { openai: secretKey }
    }
  });
  const stub = createFetchStub(() =>
    createJsonResponse({
      status: 429,
      body: { error: { message: rawProviderDetail } }
    })
  );
  const background = createBackground(env.browser, {
    fetchImpl: stub.fetchImpl
  });
  const sender = createTrustedSender(env.runtimeId, "popup/popup.html");
  const payload = {
    prompt: `  ${ORIGINAL_PROMPT}  `,
    mode: "creative",
    provider: "openai"
  };

  const response = await background.router.handle(
    { type: "PROMPT_OPTIMIZE", payload },
    sender
  );

  assert.equal(response.ok, false);
  assert.equal(response.error.code, ERROR_CODES.PROVIDER_RATE_LIMITED);
  assert.equal("data" in response, false);
  assert.equal(payload.prompt, `  ${ORIGINAL_PROMPT}  `);
  assert.equal(stub.calls.length, 1);
  assert.equal(JSON.stringify(response).includes(rawProviderDetail), false);
  assert.equal(JSON.stringify(response).includes(secretKey), false);

  const history = await background.router.handle(
    { type: "HISTORY_LIST", payload: {} },
    sender
  );
  assert.deepEqual(history, { ok: true, data: { entries: [] } });
  const stored = env.local.dump();
  assert.equal(
    Object.prototype.hasOwnProperty.call(stored, STORAGE_KEYS.HISTORY),
    false
  );
  assert.equal(JSON.stringify(stored).includes(secretKey), false);
});

test("successful provider optimization saves provider-backed history without API keys", async () => {
  const optimizedText = "Improved sea poem request with imagery and structure.";
  const env = createBrowserApi({
    grantedOrigins: [PROVIDER_PERMISSION_ORIGINS.openai],
    localInitial: {
      [STORAGE_KEYS.SETTINGS]: { historyEnabled: true }
    },
    sessionInitial: {
      [STORAGE_KEYS.CREDENTIALS]: { openai: TEST_KEY }
    }
  });
  const stub = createFetchStub(() =>
    createJsonResponse({
      body: {
        id: "resp_history_1",
        output: [
          { content: [{ type: "output_text", text: optimizedText }] }
        ],
        usage: { input_tokens: 5, output_tokens: 7, total_tokens: 12 }
      }
    })
  );
  const background = createBackground(env.browser, {
    fetchImpl: stub.fetchImpl
  });
  const sender = createTrustedSender(env.runtimeId, "popup/popup.html");

  const response = await background.router.handle(
    {
      type: "PROMPT_OPTIMIZE",
      payload: {
        prompt: ORIGINAL_PROMPT,
        mode: "creative",
        provider: "openai"
      }
    },
    sender
  );

  assert.equal(response.ok, true);
  assert.equal(response.data.status, "optimized");
  assert.equal(response.data.aiOptimized, true);
  assert.equal(response.data.optimizedPrompt, optimizedText);
  assert.equal("usedLocalFallback" in response.data, false);
  assert.equal("fallbackReason" in response.data, false);
  assert.equal(response.data.providerResult.provider, "openai");

  const history = await background.router.handle(
    { type: "HISTORY_LIST", payload: {} },
    sender
  );
  assert.equal(history.ok, true);
  assert.equal(history.data.entries.length, 1);
  assert.equal(history.data.entries[0].originalPrompt, ORIGINAL_PROMPT);
  assert.equal(history.data.entries[0].optimizedPrompt, optimizedText);
  assert.equal(history.data.entries[0].provider, "openai");
  assert.equal(history.data.entries[0].model, DEFAULT_MODELS.openai);

  const stored = env.local.dump();
  assert.equal(JSON.stringify(stored).includes(TEST_KEY), false);
  assert.equal(JSON.stringify(history).includes(TEST_KEY), false);
  assert.equal(JSON.stringify(response).includes(TEST_KEY), false);
});

test("all four provider adapters succeed with mocked responses in API-only mode", async () => {
  const cases = [
    {
      provider: "openai",
      model: DEFAULT_MODELS.openai,
      body: {
        id: "resp_api_only_1",
        output: [
          { content: [{ type: "output_text", text: "OpenAI improved" }] }
        ],
        usage: { input_tokens: 5, output_tokens: 3, total_tokens: 8 }
      }
    },
    {
      provider: "gemini",
      model: DEFAULT_MODELS.gemini,
      body: {
        responseId: "gem_api_only_1",
        candidates: [{ content: { parts: [{ text: "Gemini improved" }] } }],
        usageMetadata: {
          promptTokenCount: 5,
          candidatesTokenCount: 3,
          totalTokenCount: 8
        }
      }
    },
    {
      provider: "anthropic",
      model: DEFAULT_MODELS.anthropic,
      body: {
        id: "msg_api_only_1",
        content: [{ type: "text", text: "Anthropic improved" }],
        usage: { input_tokens: 5, output_tokens: 3 }
      }
    },
    {
      provider: "openrouter",
      model: "example/model-v1",
      body: {
        id: "gen_api_only_1",
        choices: [
          { message: { role: "assistant", content: "OpenRouter improved" } }
        ],
        usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 }
      }
    }
  ];

  for (const providerCase of cases) {
    const setup = setupProvider({
      provider: providerCase.provider,
      handler: () => createJsonResponse({ body: providerCase.body })
    });
    const optimizer = createPromptOptimizer({ providers: setup.providers });
    const request = {
      prompt: ORIGINAL_PROMPT,
      mode: "creative",
      provider: providerCase.provider
    };
    if (providerCase.provider === "openrouter") {
      request.model = providerCase.model;
    }

    const result = await optimizer.optimize(request);

    assert.equal(result.status, "optimized", providerCase.provider);
    assert.equal(result.aiOptimized, true, providerCase.provider);
    assert.equal(result.providerResult.provider, providerCase.provider);
    assert.equal(result.providerResult.model, providerCase.model);
    assert.equal(
      result.optimizedPrompt,
      `${providerCase.provider === "openai" ? "OpenAI" : providerCase.provider === "gemini" ? "Gemini" : providerCase.provider === "anthropic" ? "Anthropic" : "OpenRouter"} improved`,
      providerCase.provider
    );
    assert.equal("usedLocalFallback" in result, false);
    assert.equal("fallbackReason" in result, false);
    assert.equal(setup.fetchCalls.length, 1);
    assert.equal(JSON.stringify(result).includes(TEST_KEY), false);
  }
});

test("router fails safely without history when optimized prompt output is missing", async () => {
  const env = createBrowserApi({ grantedOrigins: [] });
  const keyVault = createKeyVault({
    storageArea: env.browser.storage.session,
    permissionsApi: env.browser.permissions
  });
  const settingsStore = createSettingsStore({
    storageArea: env.browser.storage.local
  });
  const historyStore = createHistoryStore({
    storageArea: env.browser.storage.local,
    settingsStore
  });
  const router = createRouter({
    keyVault,
    settingsStore,
    permissionsApi: env.browser.permissions,
    historyStore,
    promptOptimizer: {
      async optimize() {
        return {
          status: "optimized",
          aiOptimized: true,
          originalPrompt: ORIGINAL_PROMPT,
          mode: "creative",
          providerResult: { provider: "openai", model: "gpt-6-luna" },
          optimizedPrompt: ""
        };
      }
    },
    runtimeId: env.runtimeId,
    extensionBaseUrl: env.browser.runtime.getURL("")
  });
  const sender = createTrustedSender(env.runtimeId, "popup/popup.html");

  const response = await router.handle(
    {
      type: "PROMPT_OPTIMIZE",
      payload: {
        prompt: ORIGINAL_PROMPT,
        mode: "creative",
        provider: "openai"
      }
    },
    sender
  );
  assert.equal(response.ok, false);
  assert.equal(response.error.code, ERROR_CODES.PROVIDER_RESPONSE_INVALID);
  assert.equal(JSON.stringify(response).includes("optimizedPrompt"), false);

  const history = await router.handle(
    { type: "HISTORY_LIST", payload: {} },
    sender
  );
  assert.deepEqual(history, { ok: true, data: { entries: [] } });
});
