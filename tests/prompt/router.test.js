import test from "node:test";
import assert from "node:assert/strict";
import { createBackground } from "../../prompt-optimizer/background/index.js";
import { createRouter } from "../../prompt-optimizer/background/router.js";
import { createKeyVault } from "../../prompt-optimizer/background/keyVault.js";
import { createSettingsStore } from "../../prompt-optimizer/background/settingsStore.js";
import {
  MESSAGE_TYPES,
  validateMessage
} from "../../prompt-optimizer/background/security/schemas.js";
import { ERROR_CODES } from "../../prompt-optimizer/background/security/errors.js";
import {
  DEFAULT_MODELS,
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

const TEST_KEY = "provider-test-key-123456";

const PROVIDER_CASES = [
  {
    provider: "openai",
    model: DEFAULT_MODELS.openai,
    body: {
      id: "resp_prompt_1",
      output: [{ content: [{ type: "output_text", text: "  Improved OpenAI  " }] }],
      usage: { input_tokens: 5, output_tokens: 3, total_tokens: 8 }
    },
    requestText: (body) => body.input
  },
  {
    provider: "gemini",
    model: DEFAULT_MODELS.gemini,
    body: {
      responseId: "gem_prompt_1",
      candidates: [{ content: { parts: [{ text: "  Improved Gemini  " }] } }],
      usageMetadata: {
        promptTokenCount: 5,
        candidatesTokenCount: 3,
        totalTokenCount: 8
      }
    },
    requestText: (body) => body.contents[0].parts[0].text
  },
  {
    provider: "anthropic",
    model: DEFAULT_MODELS.anthropic,
    body: {
      id: "msg_prompt_1",
      content: [{ type: "text", text: "  Improved Anthropic  " }],
      usage: { input_tokens: 5, output_tokens: 3 }
    },
    requestText: (body) => body.messages[0].content
  },
  {
    provider: "openrouter",
    model: "example/model-v1",
    body: {
      id: "gen_prompt_1",
      choices: [
        { message: { role: "assistant", content: "  Improved OpenRouter  " } }
      ],
      usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 }
    },
    requestText: (body) => body.messages[0].content
  }
];

function setupBackground(providerCase, options = {}) {
  const provider = providerCase.provider;
  const env = createBrowserApi({
    grantedOrigins: [PROVIDER_PERMISSION_ORIGINS[provider]],
    sessionInitial: {
      [STORAGE_KEYS.CREDENTIALS]: { [provider]: TEST_KEY }
    }
  });
  const stub = createFetchStub(
    options.handler ??
      (() => createJsonResponse({ body: providerCase.body }))
  );
  const background = createBackground(env.browser, {
    fetchImpl: stub.fetchImpl
  });
  const sender = createTrustedSender(env.runtimeId, "popup/popup.html");
  return { env, background, stub, sender };
}

test("PROMPT_OPTIMIZE flows through the router and all four existing provider adapters with mocks", async () => {
  for (const providerCase of PROVIDER_CASES) {
    const { background, stub, sender } = setupBackground(providerCase);
    assert.ok(background.promptOptimizer);

    const payload = {
      prompt: "Write a Python function to add two numbers.",
      mode: "coding",
      provider: providerCase.provider
    };
    if (providerCase.provider === "openrouter") {
      payload.model = providerCase.model;
    }

    const response = await background.router.handle(
      { type: "PROMPT_OPTIMIZE", payload },
      sender
    );

    assert.equal(response.ok, true, providerCase.provider);
    const data = response.data;
    assert.equal(data.status, "optimized");
    assert.equal(data.aiOptimized, true);
    assert.equal("usedLocalFallback" in data, false);
    assert.equal("fallbackReason" in data, false);
    assert.equal(data.mode, "coding");
    assert.equal(data.originalPrompt, payload.prompt);
    assert.equal(data.providerResult.provider, providerCase.provider);
    assert.equal(data.providerResult.model, providerCase.model);
    assert.equal(
      data.optimizedPrompt,
      `Improved ${providerCase.provider === "openai" ? "OpenAI" : providerCase.provider === "gemini" ? "Gemini" : providerCase.provider === "anthropic" ? "Anthropic" : "OpenRouter"}`
    );
    assert.equal(data.providerRequest.prompt, data.optimizationInstruction);
    assert.equal(data.optimizationInstruction.includes(payload.prompt), true);

    assert.equal(stub.calls.length, 1);
    const expectedUrl =
      providerCase.provider === "gemini"
        ? `${PROVIDER_ENDPOINTS.gemini}/${encodeURIComponent(providerCase.model)}:generateContent`
        : PROVIDER_ENDPOINTS[providerCase.provider];
    assert.equal(stub.calls[0].url, expectedUrl);
    const sentBody = JSON.parse(stub.calls[0].init.body);
    const sentPrompt = providerCase.requestText(sentBody);
    assert.equal(sentPrompt.includes("ORIGINAL USER PROMPT"), true);
    assert.equal(sentPrompt.includes(payload.prompt), true);

    const serialized = JSON.stringify(response);
    assert.equal(serialized.includes(TEST_KEY), false);
  }
});

test("PROMPT_OPTIMIZE message schema validates optional fields strictly", () => {
  assert.deepEqual(
    validateMessage({
      type: MESSAGE_TYPES.PROMPT_OPTIMIZE,
      payload: { prompt: "  hello  " }
    }),
    { type: "PROMPT_OPTIMIZE", payload: { prompt: "hello" } }
  );

  assert.deepEqual(
    validateMessage({
      type: MESSAGE_TYPES.PROMPT_OPTIMIZE,
      payload: {
        prompt: "hello",
        mode: "coding",
        provider: "openai",
        model: "custom-model-v1"
      }
    }),
    {
      type: "PROMPT_OPTIMIZE",
      payload: {
        prompt: "hello",
        mode: "coding",
        provider: "openai",
        model: "custom-model-v1"
      }
    }
  );

  assert.deepEqual(
    validateMessage({
      type: MESSAGE_TYPES.PROMPT_OPTIMIZE,
      payload: {
        prompt: "hello",
        mode: "auto",
        provider: "openrouter",
        model: "example/model-v1:free"
      }
    }),
    {
      type: "PROMPT_OPTIMIZE",
      payload: {
        prompt: "hello",
        mode: "auto",
        provider: "openrouter",
        model: "example/model-v1:free"
      }
    }
  );

  const invalidPayloads = [
    {},
    { prompt: "" },
    { prompt: "   " },
    { prompt: 42 },
    { prompt: "hello", extra: true },
    { prompt: "hello", mode: "" },
    { prompt: "hello", mode: "unknown" },
    { prompt: "hello", mode: "Coding" },
    { prompt: "hello", mode: null },
    { prompt: "hello", provider: "azure" },
    { prompt: "hello", provider: 42 },
    { prompt: "hello", provider: "openai", model: "bad/model" },
    { prompt: "hello", provider: "openrouter" },
    { prompt: "hello", provider: null, model: "gpt-6-luna" },
    { prompt: "hello", model: "../escape" }
  ];
  for (const payload of invalidPayloads) {
    assert.throws(
      () => validateMessage({ type: MESSAGE_TYPES.PROMPT_OPTIMIZE, payload }),
      (error) => {
        assert.equal(error.name, "AppError");
        assert.equal(error.code, ERROR_CODES.INVALID_PAYLOAD);
        return true;
      }
    );
  }
});

test("router rejects untrusted PROMPT_OPTIMIZE senders and malformed requests before provider work", async () => {
  const providerCase = PROVIDER_CASES[0];
  const { env, background, stub, sender } = setupBackground(providerCase);

  const untrusted = await background.router.handle(
    {
      type: "PROMPT_OPTIMIZE",
      payload: { prompt: "hello", provider: "openai" }
    },
    createContentScriptSender(env.runtimeId)
  );
  assert.equal(untrusted.ok, false);
  assert.equal(untrusted.error.code, ERROR_CODES.UNAUTHORIZED_SENDER);
  assert.equal(stub.calls.length, 0);

  for (const payload of [
    { prompt: "hello", mode: "not-a-mode", provider: "openai" },
    { prompt: "hello", provider: "openai", unexpected: true },
    { prompt: "", provider: "openai" }
  ]) {
    const response = await background.router.handle(
      { type: "PROMPT_OPTIMIZE", payload },
      sender
    );
    assert.equal(response.ok, false);
    assert.equal(response.error.code, ERROR_CODES.INVALID_PAYLOAD);
    assert.equal("data" in response, false);
  }
  assert.equal(stub.calls.length, 0);

  const oversized = await background.router.handle(
    {
      type: "PROMPT_OPTIMIZE",
      payload: { prompt: "x".repeat(LIMITS.MAX_MESSAGE_BYTES + 100) }
    },
    sender
  );
  assert.equal(oversized.ok, false);
  assert.equal(oversized.error.code, ERROR_CODES.MESSAGE_TOO_LARGE);
  assert.equal(stub.calls.length, 0);
});

test("router rejects malformed provider output as a safe error", async () => {
  const providerCase = PROVIDER_CASES[0];
  const { background, stub, sender } = setupBackground(providerCase, {
    handler: () =>
      createJsonResponse({
        body: { id: "resp_bad", output: "not-an-array" }
      })
  });

  const response = await background.router.handle(
    {
      type: "PROMPT_OPTIMIZE",
      payload: {
        prompt: "Write a poem about the sea.",
        mode: "creative",
        provider: "openai"
      }
    },
    sender
  );

  assert.equal(response.ok, false);
  assert.equal(response.error.code, ERROR_CODES.PROVIDER_RESPONSE_INVALID);
  assert.equal(JSON.stringify(response).includes("Locally optimized"), false);
  assert.equal(stub.calls.length, 1);
});

test("router fails closed when the prompt optimizer is not wired", async () => {
  const env = createBrowserApi({ grantedOrigins: [] });
  const keyVault = createKeyVault({
    storageArea: env.browser.storage.session,
    permissionsApi: env.browser.permissions
  });
  const settingsStore = createSettingsStore({
    storageArea: env.browser.storage.local
  });
  const router = createRouter({
    keyVault,
    settingsStore,
    permissionsApi: env.browser.permissions,
    runtimeId: env.runtimeId,
    extensionBaseUrl: env.browser.runtime.getURL("")
  });

  const response = await router.handle(
    { type: "PROMPT_OPTIMIZE", payload: { prompt: "hello" } },
    createTrustedSender(env.runtimeId)
  );
  assert.deepEqual(response, {
    ok: false,
    error: {
      code: ERROR_CODES.INTERNAL_ERROR,
      message: "An unexpected error occurred."
    }
  });
});
