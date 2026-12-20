import test from "node:test";
import assert from "node:assert/strict";
import { createRouter } from "../prompt-optimizer/background/router.js";
import { createKeyVault } from "../prompt-optimizer/background/keyVault.js";
import { createSettingsStore } from "../prompt-optimizer/background/settingsStore.js";
import { ERROR_CODES } from "../prompt-optimizer/background/security/errors.js";
import {
  PROVIDER_PERMISSION_ORIGINS,
  STORAGE_KEYS
} from "../prompt-optimizer/background/security/limits.js";
import {
  createBrowserApi,
  createContentScriptSender,
  createTrustedSender
} from "./helpers/mocks.js";

const OPENAI_KEY = "openai-test-key-123456";
const GEMINI_KEY = "gemini-test-key-123456";

function setup({ grantedOrigins } = {}) {
  const env = createBrowserApi({
    grantedOrigins: grantedOrigins ?? [
      PROVIDER_PERMISSION_ORIGINS.openai
    ]
  });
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
  const sender = createTrustedSender(env.runtimeId, "popup/popup.html");

  return { env, keyVault, settingsStore, router, sender };
}

test("router handles PING from a trusted extension page", async () => {
  const { router, sender } = setup();
  const response = await router.handle(
    { type: "PING", payload: {} },
    sender
  );
  assert.deepEqual(response, { ok: true, data: { pong: true } });
});

test("credential routing sets, reports status, and clears without returning keys", async () => {
  const { router, sender, env } = setup();

  const setResponse = await router.handle(
    {
      type: "KEYS_SET",
      payload: { provider: "openai", apiKey: OPENAI_KEY }
    },
    sender
  );
  assert.deepEqual(setResponse, {
    ok: true,
    data: { provider: "openai", configured: true }
  });
  assert.equal(JSON.stringify(setResponse).includes(OPENAI_KEY), false);

  assert.deepEqual(env.session.dump(), {
    [STORAGE_KEYS.CREDENTIALS]: { openai: OPENAI_KEY }
  });
  assert.deepEqual(env.local.calls.set, []);

  const statusResponse = await router.handle(
    { type: "KEYS_STATUS", payload: {} },
    sender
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

  const clearResponse = await router.handle(
    { type: "KEYS_CLEAR", payload: { provider: "openai" } },
    sender
  );
  assert.deepEqual(clearResponse, {
    ok: true,
    data: { provider: "openai", cleared: true }
  });
  assert.deepEqual(
    (await router.handle({ type: "KEYS_STATUS", payload: {} }, sender)).data
      .configured,
    {
      openai: false,
      gemini: false,
      anthropic: false,
      openrouter: false
    }
  );

  const clearAllResponse = await router.handle(
    { type: "KEYS_CLEAR", payload: { provider: "all" } },
    sender
  );
  assert.deepEqual(clearAllResponse, {
    ok: true,
    data: { provider: "all", cleared: true }
  });
});

test("keys cannot be set without the matching optional provider permission", async () => {
  const { router, sender, env } = setup({ grantedOrigins: [] });

  const response = await router.handle(
    {
      type: "KEYS_SET",
      payload: { provider: "openai", apiKey: OPENAI_KEY }
    },
    sender
  );
  assert.deepEqual(response, {
    ok: false,
    error: {
      code: ERROR_CODES.PERMISSION_MISSING,
      message: "Provider host permission is required."
    }
  });
  assert.equal(JSON.stringify(response).includes(OPENAI_KEY), false);
  assert.deepEqual(env.session.dump(), {});
});

test("settings routing gets and sets non-sensitive settings only", async () => {
  const { router, sender, env } = setup();

  assert.deepEqual(
    await router.handle({ type: "SETTINGS_GET", payload: {} }, sender),
    {
      ok: true,
      data: {
        selectedProvider: null,
        defaultMode: "auto",
        historyEnabled: false
      }
    }
  );

  const update = await router.handle(
    {
      type: "SETTINGS_SET",
      payload: {
        selectedProvider: "openai",
        defaultMode: "research",
        historyEnabled: false
      }
    },
    sender
  );
  assert.deepEqual(update, {
    ok: true,
    data: {
      selectedProvider: "openai",
      defaultMode: "research",
      historyEnabled: false
    }
  });
  assert.deepEqual(env.session.calls.set, []);
  assert.equal(
    JSON.stringify(env.local.dump()).includes("apiKey"),
    false
  );
});

test("provider permission status reports each provider individually", async () => {
  const { router, sender } = setup({
    grantedOrigins: [PROVIDER_PERMISSION_ORIGINS.openai]
  });
  const response = await router.handle(
    { type: "PROVIDER_PERMISSION_STATUS", payload: {} },
    sender
  );
  assert.deepEqual(response, {
    ok: true,
    data: {
      granted: {
        openai: true,
        gemini: false,
        anthropic: false,
        openrouter: false
      }
    }
  });
});

test("untrusted senders are rejected before any operation or payload parsing", async () => {
  const { router, env, sender } = setup();
  const badSenders = [
    null,
    {} ,
    createContentScriptSender(env.runtimeId),
    { ...sender, id: "other-extension" },
    { ...sender, url: `${env.baseUrl}background/index.js` },
    { ...sender, url: "https://chatgpt.com/" }
  ];

  for (const badSender of badSenders) {
    const response = await router.handle(
      {
        type: "KEYS_SET",
        payload: { provider: "openai", apiKey: OPENAI_KEY }
      },
      badSender
    );
    assert.deepEqual(response, {
      ok: false,
      error: {
        code: ERROR_CODES.UNAUTHORIZED_SENDER,
        message: "Message sender is not authorized."
      }
    });
  }

  const malformedResponse = await router.handle(
    { type: "NOT_A_TYPE", payload: {} },
    null
  );
  assert.equal(
    malformedResponse.error.code,
    ERROR_CODES.UNAUTHORIZED_SENDER
  );
  assert.deepEqual(env.session.dump(), {});
});

test("unknown message types and malformed payloads are rejected without mutation", async () => {
  const { router, sender, env } = setup();

  const cases = [
    [
      { type: "UNKNOWN_COMMAND", payload: {} },
      ERROR_CODES.UNKNOWN_MESSAGE_TYPE
    ],
    [{ type: "PING" }, ERROR_CODES.INVALID_PAYLOAD],
    [
      { type: "PING", payload: {}, extra: 1 },
      ERROR_CODES.INVALID_PAYLOAD
    ],
    [
      { type: "KEYS_SET", payload: { provider: "openai" } },
      ERROR_CODES.INVALID_PAYLOAD
    ],
    [
      {
        type: "KEYS_SET",
        payload: { provider: "openai", apiKey: OPENAI_KEY, extra: 1 }
      },
      ERROR_CODES.INVALID_PAYLOAD
    ],
    [
      { type: "KEYS_SET", payload: { provider: "unknown", apiKey: OPENAI_KEY } },
      ERROR_CODES.INVALID_PAYLOAD
    ],
    [
      { type: "SETTINGS_SET", payload: {} },
      ERROR_CODES.INVALID_PAYLOAD
    ],
    [
      { type: "SETTINGS_SET", payload: { defaultMode: "invalid" } },
      ERROR_CODES.INVALID_PAYLOAD
    ],
    [
      { type: "SETTINGS_SET", payload: { apiKey: OPENAI_KEY } },
      ERROR_CODES.INVALID_PAYLOAD
    ]
  ];

  for (const [message, code] of cases) {
    const response = await router.handle(message, sender);
    assert.equal(response.ok, false);
    assert.equal(response.error.code, code);
    assert.equal(JSON.stringify(response).includes(OPENAI_KEY), false);
  }

  assert.deepEqual(env.session.dump(), {});
  assert.deepEqual(env.local.calls.set, []);
});

test("oversized messages are rejected", async () => {
  const { router, sender, env } = setup();
  const response = await router.handle(
    {
      type: "PING",
      payload: {},
      padding: "x".repeat(20000)
    },
    sender
  );
  assert.deepEqual(response, {
    ok: false,
    error: {
      code: ERROR_CODES.MESSAGE_TOO_LARGE,
      message: "Message exceeds the allowed size."
    }
  });
  assert.deepEqual(env.session.dump(), {});
});

test("unexpected internal errors are redacted and never leak secrets", async () => {
  const env = createBrowserApi();
  const secretDetail = "internal-secret-detail-should-not-leak";
  const router = createRouter({
    keyVault: {
      async getStatus() {
        throw new Error(secretDetail);
      }
    },
    settingsStore: {
      async getSettings() {
        return {};
      }
    },
    permissionsApi: env.browser.permissions,
    runtimeId: env.runtimeId,
    extensionBaseUrl: env.browser.runtime.getURL("")
  });

  const response = await router.handle(
    { type: "KEYS_STATUS", payload: {} },
    createTrustedSender(env.runtimeId, "popup/popup.html")
  );
  assert.deepEqual(response, {
    ok: false,
    error: {
      code: ERROR_CODES.INTERNAL_ERROR,
      message: "An unexpected error occurred."
    }
  });
  assert.equal(JSON.stringify(response).includes(secretDetail), false);
});

test("Day 5 provider status route returns safe configuration and permission/key booleans without keys", async () => {
  const { router, sender, env } = setup();

  const settingsResponse = await router.handle(
    {
      type: "SETTINGS_SET",
      payload: {
        selectedProvider: "openai",
        defaultMode: "coding",
        historyEnabled: false,
        providerModels: {
          openai: "gpt-custom",
          openrouter: "author/model:free"
        }
      }
    },
    sender
  );
  assert.equal(settingsResponse.ok, true);

  const keyResponse = await router.handle(
    {
      type: "KEYS_SET",
      payload: { provider: "openai", apiKey: OPENAI_KEY }
    },
    sender
  );
  assert.equal(keyResponse.ok, true);

  const status = await router.handle(
    { type: "PROVIDER_STATUS", payload: {} },
    sender
  );
  assert.deepEqual(status, {
    ok: true,
    data: {
      selectedProvider: "openai",
      defaultMode: "coding",
      historyEnabled: false,
      models: {
        openai: "gpt-custom",
        openrouter: "author/model:free"
      },
      configured: {
        openai: true,
        gemini: false,
        anthropic: false,
        openrouter: false
      },
      granted: {
        openai: true,
        gemini: false,
        anthropic: false,
        openrouter: false
      }
    }
  });
  assert.equal(JSON.stringify(status).includes(OPENAI_KEY), false);
  assert.equal(JSON.stringify(env.session.dump()).includes("apiKey"), false);

  const invalid = await router.handle(
    { type: "PROVIDER_STATUS", payload: { extra: true } },
    sender
  );
  assert.equal(invalid.ok, false);
  assert.equal(invalid.error.code, ERROR_CODES.INVALID_PAYLOAD);

  const fromOptions = await router.handle(
    { type: "PROVIDER_STATUS", payload: {} },
    createTrustedSender(env.runtimeId, "options/options.html")
  );
  assert.equal(fromOptions.ok, true);

  const fromContent = await router.handle(
    { type: "PROVIDER_STATUS", payload: {} },
    createContentScriptSender(env.runtimeId)
  );
  assert.equal(fromContent.ok, false);
  assert.equal(fromContent.error.code, ERROR_CODES.UNAUTHORIZED_SENDER);
});

test("router does not read key values and only uses boolean status for keys", async () => {
  const { router, sender } = setup({
    grantedOrigins: [
      PROVIDER_PERMISSION_ORIGINS.openai,
      PROVIDER_PERMISSION_ORIGINS.gemini
    ]
  });
  await router.handle(
    {
      type: "KEYS_SET",
      payload: { provider: "openai", apiKey: OPENAI_KEY }
    },
    sender
  );
  await router.handle(
    {
      type: "KEYS_SET",
      payload: { provider: "gemini", apiKey: GEMINI_KEY }
    },
    sender
  );

  const status = await router.handle(
    { type: "KEYS_STATUS", payload: {} },
    sender
  );
  const serialized = JSON.stringify(status);
  assert.equal(serialized.includes(OPENAI_KEY), false);
  assert.equal(serialized.includes(GEMINI_KEY), false);
  assert.deepEqual(status.data.configured, {
    openai: true,
    gemini: true,
    anthropic: false,
    openrouter: false
  });
});
