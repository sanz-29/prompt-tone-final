import test from "node:test";
import assert from "node:assert/strict";
import { createRouter } from "../../prompt-optimizer/background/router.js";
import { createKeyVault } from "../../prompt-optimizer/background/keyVault.js";
import { createSettingsStore } from "../../prompt-optimizer/background/settingsStore.js";
import { createProviders } from "../../prompt-optimizer/background/providers/index.js";
import { ERROR_CODES } from "../../prompt-optimizer/background/security/errors.js";
import {
  DEFAULT_MODELS,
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

const TEST_KEY = "test-provider-key-123456";

const OPENAI_BODY = {
  id: "resp_router_123",
  output: [
    {
      content: [{ type: "output_text", text: "Router optimized prompt" }]
    }
  ],
  usage: { input_tokens: 3, output_tokens: 4, total_tokens: 7 }
};

function setup({
  granted = true,
  apiKey = TEST_KEY,
  handler = () => createJsonResponse({ body: OPENAI_BODY }),
  includeProviders = true
} = {}) {
  const env = createBrowserApi({
    grantedOrigins: granted ? [PROVIDER_PERMISSION_ORIGINS.openai] : [],
    sessionInitial: apiKey
      ? { [STORAGE_KEYS.CREDENTIALS]: { openai: apiKey } }
      : {}
  });
  const keyVault = createKeyVault({
    storageArea: env.browser.storage.session,
    permissionsApi: env.browser.permissions
  });
  const settingsStore = createSettingsStore({
    storageArea: env.browser.storage.local
  });
  const stub = createFetchStub(handler);
  const providers = includeProviders
    ? createProviders({
        fetchImpl: stub.fetchImpl,
        keyVault,
        permissionsApi: env.browser.permissions
      })
    : undefined;

  const router = createRouter({
    keyVault,
    settingsStore,
    permissionsApi: env.browser.permissions,
    providers,
    runtimeId: env.runtimeId,
    extensionBaseUrl: env.browser.runtime.getURL("")
  });

  return {
    env,
    router,
    sender: createTrustedSender(env.runtimeId, "popup/popup.html"),
    ...stub
  };
}

test("router dispatches PROVIDER_GENERATE and returns only normalized data", async () => {
  const { router, sender, calls } = setup();

  const response = await router.handle(
    {
      type: "PROVIDER_GENERATE",
      payload: { provider: "openai", prompt: "  make this better  " }
    },
    sender
  );

  assert.deepEqual(response, {
    ok: true,
    data: {
      provider: "openai",
      model: DEFAULT_MODELS.openai,
      text: "Router optimized prompt",
      usage: {
        inputTokens: 3,
        outputTokens: 4,
        totalTokens: 7
      },
      requestId: "resp_router_123"
    }
  });
  assert.equal(JSON.stringify(response).includes(TEST_KEY), false);
  assert.equal(calls.length, 1);
});

test("router rejects PROVIDER_GENERATE from untrusted senders before fetching", async () => {
  const { router, env, calls } = setup();

  const response = await router.handle(
    {
      type: "PROVIDER_GENERATE",
      payload: { provider: "openai", prompt: "hello" }
    },
    createContentScriptSender(env.runtimeId)
  );

  assert.deepEqual(response, {
    ok: false,
    error: {
      code: ERROR_CODES.UNAUTHORIZED_SENDER,
      message: "Message sender is not authorized."
    }
  });
  assert.equal(calls.length, 0);
});

test("router rejects malformed provider payloads before fetching", async () => {
  const { router, sender, calls } = setup();

  const cases = [
    { provider: "openai" },
    { provider: "azure", prompt: "hello" },
    { provider: "openai", prompt: "   " },
    { provider: "openai", prompt: "hello", model: "../escape" },
    {
      provider: "openai",
      prompt: "hello",
      url: "https://evil.example"
    }
  ];

  for (const payload of cases) {
    const response = await router.handle(
      { type: "PROVIDER_GENERATE", payload },
      sender
    );
    assert.equal(response.ok, false);
    assert.equal(response.error.code, ERROR_CODES.INVALID_PAYLOAD);
    assert.equal(JSON.stringify(response).includes("evil.example"), false);
  }

  assert.equal(calls.length, 0);
});

test("router returns safe provider errors without leaking key, prompt, or raw body", async () => {
  const rawDetail = "raw-provider-detail";
  const { router, sender } = setup({
    handler: () =>
      createJsonResponse({
        status: 429,
        body: { error: { message: rawDetail } }
      })
  });

  const response = await router.handle(
    {
      type: "PROVIDER_GENERATE",
      payload: { provider: "openai", prompt: "private prompt text" }
    },
    sender
  );

  assert.deepEqual(response, {
    ok: false,
    error: {
      code: ERROR_CODES.PROVIDER_RATE_LIMITED,
      message: "The provider rate limit was reached. Try again later."
    }
  });
  const serialized = JSON.stringify(response);
  assert.equal(serialized.includes(TEST_KEY), false);
  assert.equal(serialized.includes("private prompt text"), false);
  assert.equal(serialized.includes(rawDetail), false);
});

test("router enforces provider permission and key configuration", async () => {
  const noPermission = setup({ granted: false });
  const permissionResponse = await noPermission.router.handle(
    {
      type: "PROVIDER_GENERATE",
      payload: { provider: "openai", prompt: "hello" }
    },
    noPermission.sender
  );
  assert.equal(permissionResponse.error.code, ERROR_CODES.PERMISSION_MISSING);
  assert.equal(noPermission.calls.length, 0);

  const noKey = setup({ apiKey: null });
  const keyResponse = await noKey.router.handle(
    {
      type: "PROVIDER_GENERATE",
      payload: { provider: "openai", prompt: "hello" }
    },
    noKey.sender
  );
  assert.equal(keyResponse.error.code, ERROR_CODES.PROVIDER_NOT_CONFIGURED);
  assert.equal(noKey.calls.length, 0);
});

test("router fails closed when the provider layer is not wired", async () => {
  const { router, sender, calls } = setup({ includeProviders: false });

  const response = await router.handle(
    {
      type: "PROVIDER_GENERATE",
      payload: { provider: "openai", prompt: "hello" }
    },
    sender
  );

  assert.deepEqual(response, {
    ok: false,
    error: {
      code: ERROR_CODES.INTERNAL_ERROR,
      message: "An unexpected error occurred."
    }
  });
  assert.equal(calls.length, 0);
});
