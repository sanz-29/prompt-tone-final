import test from "node:test";
import assert from "node:assert/strict";
import { createRouter } from "../../prompt-optimizer/background/router.js";
import { createKeyVault } from "../../prompt-optimizer/background/keyVault.js";
import { createSettingsStore } from "../../prompt-optimizer/background/settingsStore.js";
import { createHistoryStore } from "../../prompt-optimizer/background/historyStore.js";
import { createProviderRequestGuard } from "../../prompt-optimizer/background/providerRequestGuard.js";
import { AppError, ERROR_CODES } from "../../prompt-optimizer/background/security/errors.js";
import {
  PROVIDER_PERMISSION_ORIGINS,
  STORAGE_KEYS
} from "../../prompt-optimizer/background/security/limits.js";
import {
  createBrowserApi,
  createContentScriptSender,
  createTrustedSender
} from "../helpers/mocks.js";

const OPENAI_KEY = "openai-history-test-key-123456";

function aiResult(overrides = {}) {
  return {
    status: "optimized",
    originalPrompt: "  Write a function to sort numbers  ",
    optimizedPrompt: "  You are a senior engineer. Write a sorting function.  ",
    mode: "coding",
    modeSelection: { mode: "coding", source: "auto" },
    aiOptimized: true,
    providerResult: {
      provider: "openai",
      model: "gpt-test",
      text: "You are a senior engineer. Write a sorting function.",
      usage: {},
      requestId: "req-1"
    },
    providerRequest: {
      provider: "openai",
      model: "gpt-test",
      prompt: "optimization instruction"
    },
    ...overrides
  };
}

function setup({
  grantedOrigins = [PROVIDER_PERMISSION_ORIGINS.openai],
  localInitial = {},
  result = aiResult(),
  historyStore: historyOverride,
  includeHistoryStore = true,
  sequentialIds = false
} = {}) {
  const effectiveLocal = {
    ...localInitial,
    [STORAGE_KEYS.SETTINGS]: {
      historyEnabled: true,
      ...(localInitial[STORAGE_KEYS.SETTINGS] || {})
    }
  };
  const env = createBrowserApi({
    grantedOrigins,
    localInitial: effectiveLocal,
    sessionInitial: {
      [STORAGE_KEYS.CREDENTIALS]: { openai: OPENAI_KEY }
    }
  });
  const keyVault = createKeyVault({
    storageArea: env.browser.storage.session,
    permissionsApi: env.browser.permissions
  });
  const settingsStore = createSettingsStore({
    storageArea: env.browser.storage.local
  });
  let idCounter = 0;
  const historyStore =
    historyOverride ??
    createHistoryStore({
      storageArea: env.browser.storage.local,
      settingsStore,
      now: () => 1760000000000,
      createId: sequentialIds
        ? () => `hist-${++idCounter}`
        : () => "hist-1"
    });
  const optimizeCalls = [];
  const promptOptimizer = {
    async optimize(payload) {
      optimizeCalls.push(structuredClone(payload));
      return structuredClone(result);
    }
  };
  let clock = 1760000000000;
  const providerRequestGuard = createProviderRequestGuard({
    now: () => clock
  });
  const router = createRouter({
    keyVault,
    settingsStore,
    permissionsApi: env.browser.permissions,
    promptOptimizer,
    providerRequestGuard,
    ...(includeHistoryStore ? { historyStore } : {}),
    runtimeId: env.runtimeId,
    extensionBaseUrl: env.browser.runtime.getURL("")
  });
  const sender = createTrustedSender(env.runtimeId, "popup/popup.html");
  return {
    env,
    keyVault,
    settingsStore,
    historyStore,
    optimizeCalls,
    router,
    sender,
    advanceTime(ms) {
      clock += ms;
    }
  };
}

test("router saves a validated local history record after successful PROMPT_OPTIMIZE without keys", async () => {
  const { env, router, sender, optimizeCalls } = setup();

  const response = await router.handle(
    {
      type: "PROMPT_OPTIMIZE",
      payload: {
        prompt: "  Write a function to sort numbers  ",
        mode: "coding",
        provider: "openai",
        model: "gpt-test"
      }
    },
    sender
  );

  assert.equal(response.ok, true);
  assert.equal(response.data.optimizedPrompt.includes("senior engineer"), true);
  assert.deepEqual(optimizeCalls, [
    {
      prompt: "Write a function to sort numbers",
      mode: "coding",
      provider: "openai",
      model: "gpt-test"
    }
  ]);
  assert.equal(JSON.stringify(response).includes(OPENAI_KEY), false);

  const historyResponse = await router.handle(
    { type: "HISTORY_LIST", payload: {} },
    sender
  );
  assert.deepEqual(historyResponse, {
    ok: true,
    data: {
      entries: [
        {
          id: "hist-1",
          originalPrompt: "Write a function to sort numbers",
          optimizedPrompt:
            "You are a senior engineer. Write a sorting function.",
          mode: "coding",
          provider: "openai",
          model: "gpt-test",
          createdAt: 1760000000000
        }
      ]
    }
  });

  const stored = env.local.dump();
  assert.deepEqual(Object.keys(stored).sort(), [
    STORAGE_KEYS.HISTORY,
    STORAGE_KEYS.SETTINGS
  ].sort());
  assert.equal(stored[STORAGE_KEYS.SETTINGS].historyEnabled, true);
  const serialized = JSON.stringify(stored);
  assert.equal(serialized.includes(OPENAI_KEY), false);
  assert.equal(serialized.includes("apiKey"), false);
  assert.equal(serialized.includes("authorization"), false);
  assert.equal(serialized.includes("req-1"), false);
});

test("router rejects fallback-like or malformed optimizer results and stores no history", async () => {
  const invalidResults = [
    aiResult({
      status: "local-fallback",
      aiOptimized: false,
      providerResult: null,
      providerRequest: null
    }),
    aiResult({ aiOptimized: false }),
    aiResult({ status: "something-else" }),
    aiResult({ optimizedPrompt: "   " }),
    aiResult({ optimizedPrompt: null }),
    aiResult({ providerResult: null }),
    aiResult({
      providerResult: {
        provider: "unknown",
        model: "gpt-test",
        text: "Optimized"
      }
    }),
    aiResult({
      providerResult: { provider: null, model: "gpt-test", text: "Optimized" }
    })
  ];

  for (const result of invalidResults) {
    const { router, sender } = setup({ result });
    const response = await router.handle(
      {
        type: "PROMPT_OPTIMIZE",
        payload: { prompt: "Explain recursion", mode: "coding", provider: "openai" }
      },
      sender
    );
    assert.equal(response.ok, false);
    assert.equal(response.error.code, ERROR_CODES.PROVIDER_RESPONSE_INVALID);
    assert.equal("data" in response, false);

    const history = await router.handle(
      { type: "HISTORY_LIST", payload: {} },
      sender
    );
    assert.deepEqual(history, { ok: true, data: { entries: [] } });
  }
});

test("router stores no history when the optimizer rejects a failed optimization", async () => {
  const env = createBrowserApi({
    grantedOrigins: [PROVIDER_PERMISSION_ORIGINS.openai],
    sessionInitial: {
      [STORAGE_KEYS.CREDENTIALS]: { openai: OPENAI_KEY }
    }
  });
  const settingsStore = createSettingsStore({
    storageArea: env.browser.storage.local
  });
  const historyStore = createHistoryStore({
    storageArea: env.browser.storage.local,
    settingsStore,
    now: () => 1760000000000,
    createId: () => "hist-1"
  });
  const router = createRouter({
    keyVault: createKeyVault({
      storageArea: env.browser.storage.session,
      permissionsApi: env.browser.permissions
    }),
    settingsStore,
    permissionsApi: env.browser.permissions,
    historyStore,
    promptOptimizer: {
      async optimize() {
        throw new AppError(ERROR_CODES.PROVIDER_RATE_LIMITED);
      }
    },
    runtimeId: env.runtimeId,
    extensionBaseUrl: env.browser.runtime.getURL("")
  });
  const sender = createTrustedSender(env.runtimeId, "popup/popup.html");

  const response = await router.handle(
    {
      type: "PROMPT_OPTIMIZE",
      payload: { prompt: "Explain recursion", mode: "coding", provider: "openai" }
    },
    sender
  );
  assert.equal(response.ok, false);
  assert.equal(response.error.code, ERROR_CODES.PROVIDER_RATE_LIMITED);

  const history = await router.handle(
    { type: "HISTORY_LIST", payload: {} },
    sender
  );
  assert.deepEqual(history, { ok: true, data: { entries: [] } });
  assert.equal(
    Object.prototype.hasOwnProperty.call(
      env.local.dump(),
      STORAGE_KEYS.HISTORY
    ),
    false
  );
});

test("router does not add history when history is disabled and preserves existing entries", async () => {
  const existing = {
    id: "existing-1",
    originalPrompt: "Old original prompt",
    optimizedPrompt: "Old optimized prompt",
    mode: "general",
    provider: null,
    model: null,
    createdAt: 1750000000000
  };
  const { env, router, sender } = setup({
    localInitial: {
      [STORAGE_KEYS.HISTORY]: [existing]
    }
  });

  const settingsResponse = await router.handle(
    { type: "SETTINGS_SET", payload: { historyEnabled: false } },
    sender
  );
  assert.equal(settingsResponse.ok, true);

  const response = await router.handle(
    {
      type: "PROMPT_OPTIMIZE",
      payload: { prompt: "Write a function to sort numbers", mode: "coding" }
    },
    sender
  );
  assert.equal(response.ok, true);

  const history = await router.handle(
    { type: "HISTORY_LIST", payload: {} },
    sender
  );
  assert.deepEqual(history.data.entries, []);

  const stored = env.local.dump();
  assert.deepEqual(stored[STORAGE_KEYS.HISTORY], [existing]);
  assert.equal(stored[STORAGE_KEYS.SETTINGS].historyEnabled, false);
});

test("router keeps a successful optimization result when local history persistence fails", async () => {
  const secretFailure = "SECRET_HISTORY_WRITE_FAILURE";
  const { env, router, sender } = setup();
  env.local.area.set = async () => {
    throw new Error(secretFailure);
  };

  const response = await router.handle(
    {
      type: "PROMPT_OPTIMIZE",
      payload: { prompt: "Write a function to sort numbers", mode: "coding" }
    },
    sender
  );

  assert.equal(response.ok, true);
  assert.equal(response.data.optimizedPrompt, aiResult().optimizedPrompt);
  assert.equal(JSON.stringify(response).includes(secretFailure), false);

  const listResponse = await router.handle(
    { type: "HISTORY_LIST", payload: {} },
    sender
  );
  assert.deepEqual(listResponse, { ok: true, data: { entries: [] } });
  assert.equal(JSON.stringify(listResponse).includes(secretFailure), false);
});

test("router reports history read failures safely instead of returning empty history", async () => {
  const secretFailure = "SECRET_HISTORY_READ_FAILURE";
  const { env, router, sender } = setup();
  env.local.area.get = async () => {
    throw new Error(secretFailure);
  };

  const optimized = await router.handle(
    {
      type: "PROMPT_OPTIMIZE",
      payload: { prompt: "Write a function to sort numbers", mode: "coding" }
    },
    sender
  );
  assert.equal(optimized.ok, true);
  assert.equal(optimized.data.optimizedPrompt, aiResult().optimizedPrompt);

  for (const message of [
    { type: "HISTORY_LIST", payload: {} },
    { type: "HISTORY_DELETE", payload: { id: "hist-1" } }
  ]) {
    const response = await router.handle(message, sender);
    assert.deepEqual(response, {
      ok: false,
      error: {
        code: ERROR_CODES.STORAGE_ERROR,
        message: "Extension storage is unavailable."
      }
    });
    assert.equal(JSON.stringify(response).includes(secretFailure), false);
  }
});

test("router reports history delete and clear failures safely without leaking details", async () => {
  const writeFailure = "SECRET_HISTORY_DELETE_FAILURE";
  const removeFailure = "SECRET_HISTORY_CLEAR_FAILURE";
  const existing = {
    id: "existing-1",
    originalPrompt: "Old original prompt",
    optimizedPrompt: "Old optimized prompt",
    mode: "general",
    provider: null,
    model: null,
    createdAt: 1750000000000
  };
  const { env, router, sender } = setup({
    localInitial: { [STORAGE_KEYS.HISTORY]: [existing] }
  });

  env.local.area.set = async () => {
    throw new Error(writeFailure);
  };
  const deleteResponse = await router.handle(
    { type: "HISTORY_DELETE", payload: { id: existing.id } },
    sender
  );
  assert.deepEqual(deleteResponse, {
    ok: false,
    error: {
      code: ERROR_CODES.STORAGE_ERROR,
      message: "Extension storage is unavailable."
    }
  });
  assert.equal(JSON.stringify(deleteResponse).includes(writeFailure), false);

  env.local.area.remove = async () => {
    throw new Error(removeFailure);
  };
  const clearResponse = await router.handle(
    { type: "HISTORY_CLEAR", payload: {} },
    sender
  );
  assert.deepEqual(clearResponse, {
    ok: false,
    error: {
      code: ERROR_CODES.STORAGE_ERROR,
      message: "Extension storage is unavailable."
    }
  });
  assert.equal(JSON.stringify(clearResponse).includes(removeFailure), false);
});

test("router accepts a maximum-length Unicode prompt through the message budget", async () => {
  const prompt = "中".repeat(20000);
  const { router, sender, optimizeCalls } = setup({
    result: aiResult({
      originalPrompt: prompt,
      optimizedPrompt: "Optimized maximum-length prompt"
    })
  });

  const response = await router.handle(
    {
      type: "PROMPT_OPTIMIZE",
      payload: { prompt, mode: "general" }
    },
    sender
  );

  assert.equal(response.ok, true);
  assert.equal(optimizeCalls.length, 1);
  assert.equal(optimizeCalls[0].prompt, prompt);
  assert.equal(optimizeCalls[0].prompt.length, 20000);
});

test("router history actions list, delete, clear, and validate strictly", async () => {
  const { router, sender, advanceTime } = setup({ sequentialIds: true });

  const prompts = ["First prompt", "Second prompt"];
  for (const [index, prompt] of prompts.entries()) {
    if (index > 0) {
      advanceTime(3000);
    }
    const response = await router.handle(
      {
        type: "PROMPT_OPTIMIZE",
        payload: { prompt, mode: "general" }
      },
      sender
    );
    assert.equal(response.ok, true);
  }

  const list = await router.handle(
    { type: "HISTORY_LIST", payload: {} },
    sender
  );
  assert.equal(list.ok, true);
  assert.deepEqual(
    list.data.entries.map((entry) => entry.id),
    ["hist-2", "hist-1"]
  );

  const deleted = await router.handle(
    { type: "HISTORY_DELETE", payload: { id: "hist-1" } },
    sender
  );
  assert.deepEqual(deleted, { ok: true, data: { deleted: true } });
  const missing = await router.handle(
    { type: "HISTORY_DELETE", payload: { id: "missing-id" } },
    sender
  );
  assert.deepEqual(missing, { ok: true, data: { deleted: false } });

  const invalidPayloads = [
    { type: "HISTORY_LIST", payload: { extra: true } },
    { type: "HISTORY_CLEAR", payload: { apiKey: "SECRET_KEY" } },
    { type: "HISTORY_DELETE", payload: {} },
    { type: "HISTORY_DELETE", payload: { id: "" } },
    { type: "HISTORY_DELETE", payload: { id: "bad id" } },
    { type: "HISTORY_DELETE", payload: { id: "bad/slash" } },
    { type: "HISTORY_DELETE", payload: { id: "x".repeat(129) } },
    { type: "HISTORY_DELETE", payload: { id: null } },
    { type: "HISTORY_DELETE", payload: { id: 42 } },
    {
      type: "HISTORY_DELETE",
      payload: { id: "hist-2", extra: true }
    }
  ];
  for (const message of invalidPayloads) {
    const response = await router.handle(message, sender);
    assert.equal(response.ok, false);
    assert.equal(response.error.code, ERROR_CODES.INVALID_PAYLOAD);
    assert.equal(JSON.stringify(response).includes("SECRET_KEY"), false);
  }

  const contentSender = createContentScriptSender("prompttone-test", 42);
  for (const message of [
    { type: "HISTORY_LIST", payload: {} },
    { type: "HISTORY_DELETE", payload: { id: "hist-2" } },
    { type: "HISTORY_CLEAR", payload: {} },
    { type: "PROVIDER_STATUS", payload: {} }
  ]) {
    const response = await router.handle(message, contentSender);
    assert.equal(response.ok, false);
    assert.equal(response.error.code, ERROR_CODES.UNAUTHORIZED_SENDER);
  }

  const unknown = await router.handle(
    { type: "HISTORY_EXPORT", payload: {} },
    sender
  );
  assert.equal(unknown.ok, false);
  assert.equal(unknown.error.code, ERROR_CODES.UNKNOWN_MESSAGE_TYPE);

  const cleared = await router.handle(
    { type: "HISTORY_CLEAR", payload: {} },
    sender
  );
  assert.deepEqual(cleared, { ok: true, data: { cleared: true } });
  const afterClear = await router.handle(
    { type: "HISTORY_LIST", payload: {} },
    sender
  );
  assert.deepEqual(afterClear, { ok: true, data: { entries: [] } });
});

test("router fails closed for history routes without a history store but optimization still works", async () => {
  const { router, sender } = setup({ includeHistoryStore: false });

  for (const message of [
    { type: "HISTORY_LIST", payload: {} },
    { type: "HISTORY_DELETE", payload: { id: "hist-1" } },
    { type: "HISTORY_CLEAR", payload: {} }
  ]) {
    const response = await router.handle(message, sender);
    assert.deepEqual(response, {
      ok: false,
      error: {
        code: ERROR_CODES.STORAGE_ERROR,
        message: "Extension storage is unavailable."
      }
    });
  }

  const optimized = await router.handle(
    {
      type: "PROMPT_OPTIMIZE",
      payload: { prompt: "Write a function to sort numbers", mode: "coding" }
    },
    sender
  );
  assert.equal(optimized.ok, true);
  assert.equal(typeof optimized.data.optimizedPrompt, "string");
});
