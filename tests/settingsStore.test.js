import test from "node:test";
import assert from "node:assert/strict";
import {
  createSettingsStore,
  DEFAULT_SETTINGS
} from "../prompt-optimizer/background/settingsStore.js";
import { ERROR_CODES } from "../prompt-optimizer/background/security/errors.js";
import { STORAGE_KEYS } from "../prompt-optimizer/background/security/limits.js";
import { createStorageArea } from "./helpers/mocks.js";

async function assertCode(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, "AppError");
    assert.equal(error.code, code);
    return true;
  });
}

test("settings default safely without reading or writing session credentials", async () => {
  const local = createStorageArea();
  const session = createStorageArea();
  const store = createSettingsStore({ storageArea: local.area });

  assert.deepEqual(await store.getSettings(), DEFAULT_SETTINGS);
  assert.deepEqual(session.calls.get, []);
  assert.deepEqual(session.calls.set, []);
  assert.deepEqual(local.calls.set, []);
});

test("settings updates validate, persist locally, and merge partial patches", async () => {
  const local = createStorageArea();
  const store = createSettingsStore({ storageArea: local.area });

  const first = await store.updateSettings({
    selectedProvider: "openai",
    defaultMode: "coding"
  });
  assert.deepEqual(first, {
    selectedProvider: "openai",
    defaultMode: "coding",
    historyEnabled: false
  });

  const second = await store.updateSettings({ historyEnabled: false });
  assert.deepEqual(second, {
    selectedProvider: "openai",
    defaultMode: "coding",
    historyEnabled: false
  });

  const resumed = createSettingsStore({ storageArea: local.area });
  assert.deepEqual(await resumed.getSettings(), second);
  assert.deepEqual(local.dump(), {
    [STORAGE_KEYS.SETTINGS]: second
  });
});

test("settings reject malformed patches and credential-like fields", async () => {
  const local = createStorageArea();
  const store = createSettingsStore({ storageArea: local.area });

  const invalidPatches = [
    null,
    [],
    "openai",
    {},
    { unknown: true },
    { apiKey: "test-key-123456" },
    { selectedProvider: "other" },
    { selectedProvider: 5 },
    { defaultMode: "cybersecurity" },
    { historyEnabled: "yes" }
  ];

  for (const patch of invalidPatches) {
    await assertCode(
      store.updateSettings(patch),
      ERROR_CODES.INVALID_PAYLOAD
    );
  }

  assert.deepEqual(local.calls.set, []);
});

test("stored settings are sanitized if corrupted or tampered", async () => {
  const local = createStorageArea({
    initial: {
      [STORAGE_KEYS.SETTINGS]: {
        selectedProvider: "evil",
        defaultMode: "not-a-mode",
        historyEnabled: "yes",
        apiKey: "leaked-should-not-be-read"
      }
    }
  });
  const store = createSettingsStore({ storageArea: local.area });

  assert.deepEqual(await store.getSettings(), DEFAULT_SETTINGS);

  local.data.set(STORAGE_KEYS.SETTINGS, null);
  assert.deepEqual(await store.getSettings(), DEFAULT_SETTINGS);
});

test("history is disabled for new installs and an explicit enabled preference survives sanitization", async () => {
  assert.equal(DEFAULT_SETTINGS.historyEnabled, false);

  const local = createStorageArea();
  const store = createSettingsStore({ storageArea: local.area });
  assert.equal((await store.getSettings()).historyEnabled, false);

  const updated = await store.updateSettings({ historyEnabled: true });
  assert.equal(updated.historyEnabled, true);

  const resumed = createSettingsStore({ storageArea: local.area });
  assert.equal((await resumed.getSettings()).historyEnabled, true);

  await store.updateSettings({ historyEnabled: false });
  assert.equal((await store.getSettings()).historyEnabled, false);
});

test("Day 5 provider model settings persist, merge, and sanitize without credential fields", async () => {
  assert.deepEqual(Object.keys(DEFAULT_SETTINGS), [
    "selectedProvider",
    "defaultMode",
    "historyEnabled"
  ]);

  const local = createStorageArea();
  const store = createSettingsStore({ storageArea: local.area });

  const first = await store.updateSettings({
    selectedProvider: "openai",
    providerModels: { openai: "gpt-custom" }
  });
  assert.deepEqual(first, {
    selectedProvider: "openai",
    defaultMode: "auto",
    historyEnabled: false,
    providerModels: { openai: "gpt-custom" }
  });

  const second = await store.updateSettings({
    providerModels: { openrouter: "author/model:free" }
  });
  assert.deepEqual(second.providerModels, {
    openai: "gpt-custom",
    openrouter: "author/model:free"
  });

  const cleared = await store.updateSettings({
    providerModels: { openai: null }
  });
  assert.deepEqual(cleared.providerModels, {
    openai: null,
    openrouter: "author/model:free"
  });

  const resumed = createSettingsStore({ storageArea: local.area });
  assert.deepEqual(await resumed.getSettings(), cleared);

  const serialized = JSON.stringify(local.dump());
  assert.equal(serialized.includes("apiKey"), false);
  assert.equal(serialized.includes("authorization"), false);

  const invalidPatches = [
    { providerModels: null },
    { providerModels: "openai" },
    { providerModels: [] },
    { providerModels: {} },
    { providerModels: { unknown: "model" } },
    { providerModels: { openai: "bad model" } },
    { providerModels: { openrouter: "no-namespace" } },
    {
      providerModels: { openai: "gpt-custom", apiKey: "test-key-123456" }
    }
  ];
  const setCount = local.calls.set.length;
  for (const patch of invalidPatches) {
    await assertCode(store.updateSettings(patch), ERROR_CODES.INVALID_PAYLOAD);
  }
  assert.equal(local.calls.set.length, setCount);

  const corrupted = createStorageArea({
    initial: {
      [STORAGE_KEYS.SETTINGS]: {
        selectedProvider: "openrouter",
        defaultMode: "coding",
        historyEnabled: true,
        providerModels: {
          openai: "bad model",
          unknown: "model",
          openrouter: "not namespaced",
          gemini: "gemini-custom",
          anthropic: 42
        }
      }
    }
  });
  const sanitized = await createSettingsStore({
    storageArea: corrupted.area
  }).getSettings();
  assert.deepEqual(sanitized, {
    selectedProvider: "openrouter",
    defaultMode: "coding",
    historyEnabled: true,
    providerModels: { gemini: "gemini-custom" }
  });

  const allInvalid = createStorageArea({
    initial: {
      [STORAGE_KEYS.SETTINGS]: {
        providerModels: { openai: "bad model", apiKey: "SECRET_KEY" }
      }
    }
  });
  const dropped = await createSettingsStore({
    storageArea: allInvalid.area
  }).getSettings();
  assert.deepEqual(dropped, DEFAULT_SETTINGS);
  assert.equal("providerModels" in dropped, false);
  assert.equal(JSON.stringify(dropped).includes("SECRET_KEY"), false);
});

test("settings storage errors are normalized safely", async () => {
  const brokenArea = {
    async get() {
      throw new Error("raw storage secret detail");
    },
    async set() {
      throw new Error("raw storage secret detail");
    }
  };
  const store = createSettingsStore({ storageArea: brokenArea });

  await assertCode(store.getSettings(), ERROR_CODES.STORAGE_ERROR);
  await assertCode(
    store.updateSettings({ historyEnabled: false }),
    ERROR_CODES.STORAGE_ERROR
  );
});
