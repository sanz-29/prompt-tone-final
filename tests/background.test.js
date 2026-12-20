import test from "node:test";
import assert from "node:assert/strict";
import {
  createBackground,
  installBackground
} from "../prompt-optimizer/background/index.js";
import {
  getProviderPermissionOrigin,
  getProviderPermissionStatus,
  hasProviderPermission,
  requestProviderPermission
} from "../prompt-optimizer/background/providerPermissions.js";
import { ERROR_CODES } from "../prompt-optimizer/background/security/errors.js";
import {
  PROVIDER_ENDPOINTS,
  PROVIDER_PERMISSION_ORIGINS,
  STORAGE_KEYS
} from "../prompt-optimizer/background/security/limits.js";
import {
  createBrowserApi,
  createContentScriptSender,
  createFetchStub,
  createJsonResponse,
  createPermissionsApi,
  createRuntime,
  createTrustedSender
} from "./helpers/mocks.js";

const OPENAI_KEY = "openai-test-key-123456";

test("installBackground registers a synchronous event-page listener and routes trusted messages", async () => {
  const env = createBrowserApi({
    grantedOrigins: [PROVIDER_PERMISSION_ORIGINS.openai]
  });

  const background = installBackground(env.browser);
  assert.equal(env.runtime.listeners.length, 1);
  assert.ok(background.router);
  assert.ok(background.keyVault);
  assert.ok(background.settingsStore);

  const listener = env.runtime.listeners[0];
  const response = await listener(
    { type: "PING", payload: {} },
    createTrustedSender(env.runtimeId)
  );
  assert.deepEqual(response, { ok: true, data: { pong: true } });

  const unauthorized = await listener(
    { type: "PING", payload: {} },
    createContentScriptSender(env.runtimeId)
  );
  assert.equal(unauthorized.ok, false);
  assert.equal(
    unauthorized.error.code,
    ERROR_CODES.UNAUTHORIZED_SENDER
  );
});

test("background context survives event-page suspension using storage.session", async () => {
  const env = createBrowserApi({
    grantedOrigins: [PROVIDER_PERMISSION_ORIGINS.openai]
  });

  const firstInstance = installBackground(env.browser);
  const firstListener = env.runtime.listeners[0];

  const setResponse = await firstListener(
    {
      type: "KEYS_SET",
      payload: { provider: "openai", apiKey: OPENAI_KEY }
    },
    createTrustedSender(env.runtimeId)
  );
  assert.equal(setResponse.ok, true);
  assert.equal(JSON.stringify(setResponse).includes(OPENAI_KEY), false);

  // Simulate a suspended event page being recreated: fresh runtime listeners
  // and fresh background instances, sharing only browser storage/permissions.
  const secondRuntime = createRuntime(env.runtimeId);
  const secondApi = {
    runtime: secondRuntime.runtime,
    storage: env.browser.storage,
    permissions: env.browser.permissions
  };
  installBackground(secondApi);
  assert.equal(secondRuntime.listeners.length, 1);

  const secondListener = secondRuntime.listeners[0];
  const statusResponse = await secondListener(
    { type: "KEYS_STATUS", payload: {} },
    createTrustedSender(env.runtimeId)
  );
  assert.deepEqual(statusResponse, {
    ok: true,
    data: {
      configured: {
        openai: true,
        gemini: false,
        anthropic: false,
        openrouter: false
      }
    }
  });
  assert.equal(JSON.stringify(statusResponse).includes(OPENAI_KEY), false);
  assert.equal((await firstInstance.keyVault.getKey("openai")), OPENAI_KEY);
});

test("installed background routes PROVIDER_GENERATE through injected fetch without exposing keys", async () => {
  const env = createBrowserApi({
    grantedOrigins: [PROVIDER_PERMISSION_ORIGINS.openai],
    sessionInitial: {
      [STORAGE_KEYS.CREDENTIALS]: { openai: OPENAI_KEY }
    }
  });
  const stub = createFetchStub(() =>
    createJsonResponse({
      body: {
        id: "resp_background_1",
        output: [
          {
            content: [
              { type: "output_text", text: "Background optimized prompt" }
            ]
          }
        ],
        usage: { input_tokens: 2, output_tokens: 3, total_tokens: 5 }
      }
    })
  );

  const background = installBackground(env.browser, {
    fetchImpl: stub.fetchImpl
  });
  assert.ok(background.providers);

  const response = await env.runtime.listeners[0](
    {
      type: "PROVIDER_GENERATE",
      payload: { provider: "openai", prompt: "hello" }
    },
    createTrustedSender(env.runtimeId)
  );

  assert.deepEqual(response, {
    ok: true,
    data: {
      provider: "openai",
      model: "gpt-6-luna",
      text: "Background optimized prompt",
      usage: {
        inputTokens: 2,
        outputTokens: 3,
        totalTokens: 5
      },
      requestId: "resp_background_1"
    }
  });
  assert.equal(stub.calls.length, 1);
  assert.equal(stub.calls[0].url, PROVIDER_ENDPOINTS.openai);
  assert.equal(JSON.stringify(response).includes(OPENAI_KEY), false);
});

test("createBackground requires runtime and both storage areas", () => {
  assert.throws(() => createBackground(null));
  assert.throws(() => createBackground({}));
  assert.throws(() =>
    createBackground({
      runtime: {
        id: "x",
        getURL: () => "moz-extension://x/"
      },
      storage: {
        local: {}
      }
    })
  );
});

test("provider permission request foundation uses exact single-provider origins", async () => {
  const permissions = createPermissionsApi();
  const openaiOrigin = PROVIDER_PERMISSION_ORIGINS.openai;

  assert.equal(getProviderPermissionOrigin("openai"), openaiOrigin);
  assert.equal(
    getProviderPermissionOrigin("openrouter"),
    PROVIDER_PERMISSION_ORIGINS.openrouter
  );
  assert.equal(
    await hasProviderPermission(permissions.api, "openai"),
    false
  );

  const granted = await requestProviderPermission(permissions.api, "openai");
  assert.equal(granted, true);
  assert.deepEqual(permissions.calls.request, [
    { origins: [openaiOrigin] }
  ]);
  assert.equal(await hasProviderPermission(permissions.api, "openai"), true);
  assert.equal(await hasProviderPermission(permissions.api, "gemini"), false);
  assert.equal(await hasProviderPermission(permissions.api, "anthropic"), false);
  assert.equal(await hasProviderPermission(permissions.api, "openrouter"), false);

  assert.deepEqual(await getProviderPermissionStatus(permissions.api), {
    openai: true,
    gemini: false,
    anthropic: false,
    openrouter: false
  });
});

test("provider permission helpers reject invalid providers and fail closed without API", async () => {
  assert.throws(
    () => getProviderPermissionOrigin("unknown"),
    (error) => error.code === ERROR_CODES.INVALID_PAYLOAD
  );
  await assert.rejects(
    requestProviderPermission(null, "openai"),
    (error) => error.code === ERROR_CODES.INTERNAL_ERROR
  );
  assert.equal(await hasProviderPermission(null, "openai"), false);
});
