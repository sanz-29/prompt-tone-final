import test from "node:test";
import assert from "node:assert/strict";
import { createHistoryStore } from "../../prompt-optimizer/background/historyStore.js";
import {
  LIMITS,
  STORAGE_KEYS
} from "../../prompt-optimizer/background/security/limits.js";
import { ERROR_CODES } from "../../prompt-optimizer/background/security/errors.js";
import { createStorageArea } from "../helpers/mocks.js";

const RECORD_KEYS = [
  "createdAt",
  "id",
  "mode",
  "model",
  "optimizedPrompt",
  "originalPrompt",
  "provider"
];

function validEntry(overrides = {}) {
  return {
    originalPrompt: "Original prompt text",
    optimizedPrompt: "Optimized prompt text",
    mode: "coding",
    provider: "openai",
    model: "gpt-test",
    ...overrides
  };
}

function storedRecord(overrides = {}) {
  return {
    id: "valid-1",
    originalPrompt: "Original prompt text",
    optimizedPrompt: "Optimized prompt text",
    mode: "coding",
    provider: "openai",
    model: "gpt-test",
    createdAt: 1760000000000,
    ...overrides
  };
}

function createStore({
  storage = createStorageArea(),
  settings = { historyEnabled: true },
  now,
  createId
} = {}) {
  const settingsCalls = [];
  const settingsStore = {
    async getSettings() {
      settingsCalls.push(true);
      return settings;
    }
  };
  let tick = 0;
  const store = createHistoryStore({
    storageArea: storage.area,
    settingsStore,
    now:
      now ||
      (() => {
        tick += 1;
        return 1760000000000 + tick;
      }),
    createId
  });
  return { store, storage, settingsCalls, settingsStore };
}

async function assertCode(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, "AppError");
    assert.equal(error.code, code);
    return true;
  });
}

test("history store adds, lists newest-first, deletes, and clears validated local records only", async () => {
  let id = 0;
  const { store, storage } = createStore({
    createId: () => `hist-${++id}`
  });

  const firstAdd = await store.addEntry(
    validEntry({ originalPrompt: "  First original  ", optimizedPrompt: "  First optimized  " })
  );
  assert.deepEqual(firstAdd, { saved: true });
  const secondAdd = await store.addEntry(
    validEntry({
      originalPrompt: "Second original",
      optimizedPrompt: "Second optimized",
      mode: "research",
      provider: null,
      model: null
    })
  );
  assert.deepEqual(secondAdd, { saved: true });

  const entries = await store.listEntries();
  assert.equal(entries.length, 2);
  assert.deepEqual(Object.keys(entries[0]).sort(), RECORD_KEYS);
  assert.equal(entries[0].id, "hist-2");
  assert.equal(entries[0].originalPrompt, "Second original");
  assert.equal(entries[0].mode, "research");
  assert.equal(entries[0].provider, null);
  assert.equal(entries[0].model, null);
  assert.equal(entries[1].id, "hist-1");
  assert.equal(entries[1].originalPrompt, "First original");
  assert.equal(entries[1].optimizedPrompt, "First optimized");
  assert.ok(entries[1].createdAt < entries[0].createdAt);

  const storedKeys = Object.keys(storage.dump());
  assert.deepEqual(storedKeys, [STORAGE_KEYS.HISTORY]);
  assert.equal(
    JSON.stringify(storage.dump()).includes(STORAGE_KEYS.CREDENTIALS),
    false
  );
  assert.equal(JSON.stringify(storage.dump()).includes("apiKey"), false);

  assert.equal(await store.deleteEntry("hist-1"), true);
  assert.equal((await store.listEntries()).length, 1);
  assert.equal(await store.deleteEntry("missing-id"), false);
  await assertCode(store.deleteEntry("bad id"), ERROR_CODES.INVALID_PAYLOAD);
  await assertCode(store.deleteEntry(""), ERROR_CODES.INVALID_PAYLOAD);

  await store.clearEntries();
  assert.deepEqual(storage.dump(), {});
  assert.deepEqual(await store.listEntries(), []);
  assert.deepEqual(storage.calls.remove, [[STORAGE_KEYS.HISTORY]]);
});

test("history store caps retained records at 50 and drops the oldest entries", async () => {
  let id = 0;
  const { store } = createStore({
    now: () => 1760000000000,
    createId: () => `entry-${++id}`
  });

  for (let index = 1; index <= 55; index += 1) {
    const result = await store.addEntry(
      validEntry({
        originalPrompt: `Original ${index}`,
        optimizedPrompt: `Optimized ${index}`,
        mode: "general",
        provider: null,
        model: null
      })
    );
    assert.deepEqual(result, { saved: true });
  }

  const entries = await store.listEntries();
  assert.equal(entries.length, LIMITS.MAX_HISTORY_ENTRIES);
  assert.equal(entries.length, 50);
  assert.equal(entries[0].id, "entry-55");
  assert.equal(entries[49].id, "entry-6");
  assert.equal(entries.some((entry) => entry.id === "entry-1"), false);
});

test("history store removes records at the 30-day boundary and drops invalid timestamps safely", async () => {
  const current = 1760000000000;
  const retention = LIMITS.HISTORY_RETENTION_MS;
  const storage = createStorageArea({
    initial: {
      [STORAGE_KEYS.HISTORY]: [
        storedRecord({ id: "fresh", createdAt: current - 1000 }),
        storedRecord({
          id: "boundary",
          createdAt: current - retention
        }),
        storedRecord({
          id: "expired",
          createdAt: current - retention - 1
        }),
        storedRecord({ id: "invalid-string", createdAt: "1760000000000" }),
        storedRecord({ id: "invalid-zero", createdAt: 0 }),
        storedRecord({ id: "invalid-nan", createdAt: Number.NaN }),
        storedRecord({
          id: "invalid-infinity",
          createdAt: Number.POSITIVE_INFINITY
        }),
        storedRecord({ id: "future", createdAt: current + 1000 })
      ]
    }
  });
  const { store } = createStore({ storage, now: () => current });

  const entries = await store.listEntries();
  assert.deepEqual(
    entries.map((entry) => entry.id),
    ["fresh", "future"]
  );
  assert.deepEqual(
    storage.dump()[STORAGE_KEYS.HISTORY].map((entry) => entry.id),
    ["fresh", "future"]
  );
});

test("history store prunes expired records during save without breaking new valid records", async () => {
  const current = 1760000000000;
  const storage = createStorageArea({
    initial: {
      [STORAGE_KEYS.HISTORY]: [
        storedRecord({
          id: "expired",
          createdAt: current - LIMITS.HISTORY_RETENTION_MS - 1
        }),
        storedRecord({ id: "fresh", createdAt: current - 1000 })
      ]
    }
  });
  const { store } = createStore({
    storage,
    now: () => current,
    createId: () => "new-entry"
  });

  assert.deepEqual(await store.addEntry(validEntry()), { saved: true });
  assert.deepEqual(
    storage.dump()[STORAGE_KEYS.HISTORY].map((entry) => entry.id),
    ["new-entry", "fresh"]
  );
});

test("history store fails safely when the clock is invalid", async () => {
  const { store } = createStore({ now: () => Number.NaN });
  await assertCode(store.listEntries(), ERROR_CODES.INTERNAL_ERROR);
});

test("history store respects the disabled setting, hides entries, and preserves stored data", async () => {
  const existing = storedRecord();
  const storage = createStorageArea({
    initial: { [STORAGE_KEYS.HISTORY]: [existing] }
  });
  const { store, settingsCalls } = createStore({
    storage,
    settings: { historyEnabled: false }
  });

  const result = await store.addEntry(validEntry());
  assert.deepEqual(result, { saved: false });
  assert.equal(settingsCalls.length, 1);
  assert.equal(storage.calls.set.length, 0);

  assert.deepEqual(await store.listEntries(), []);
  assert.equal(await store.deleteEntry("valid-1"), false);
  assert.equal(storage.calls.get.length, 0);
  assert.deepEqual(storage.dump()[STORAGE_KEYS.HISTORY], [existing]);

  const enabledStore = createStore({
    settings: { historyEnabled: true }
  });
  assert.deepEqual(await enabledStore.store.addEntry(validEntry()), {
    saved: true
  });

  const defaultDisabled = createHistoryStore({
    storageArea: createStorageArea().area
  });
  assert.deepEqual(await defaultDisabled.addEntry(validEntry()), {
    saved: false
  });
  assert.deepEqual(await defaultDisabled.listEntries(), []);
});

test("history store drops corrupted or extra-field records and rejects private fields on write", async () => {
  const valid1 = storedRecord({ id: "valid-1" });
  const valid2 = storedRecord({
    id: "valid-2",
    provider: null,
    model: null,
    mode: "learning"
  });
  const raw = [
    valid1,
    { ...valid1, id: "bad id" },
    { ...valid1, id: "ok-2", apiKey: "SECRET_KEY_VALUE" },
    { ...valid1, id: "ok-3", authorization: "Bearer SECRET" },
    { ...valid1, id: "ok-4", originalPrompt: "" },
    { ...valid1, id: "ok-5", optimizedPrompt: "   " },
    { ...valid1, id: "ok-6", mode: "auto" },
    { ...valid1, id: "ok-7", mode: "unknown" },
    { ...valid1, id: "ok-8", provider: "unknown" },
    { ...valid1, id: "ok-9", provider: "openrouter", model: "not-namespaced" },
    { ...valid1, id: "ok-10", provider: null, model: "gpt-test" },
    { ...valid1, id: "ok-11", createdAt: 0 },
    { ...valid1, id: "ok-12", createdAt: "1760000000000" },
    { ...valid1, id: "ok-13", originalPrompt: "x".repeat(20001) },
    { ...valid1, id: "ok-14", optimizedPrompt: "x".repeat(40001) },
    { ...valid1, id: "ok-15", extra: "field" },
    null,
    "string",
    [],
    valid2
  ];
  const storage = createStorageArea({
    initial: { [STORAGE_KEYS.HISTORY]: raw }
  });
  const { store } = createStore({ storage });

  const entries = await store.listEntries();
  assert.deepEqual(
    entries.map((entry) => entry.id),
    ["valid-1", "valid-2"]
  );
  assert.equal(JSON.stringify(entries).includes("SECRET"), false);
  assert.equal(JSON.stringify(entries).includes("apiKey"), false);
  assert.equal(JSON.stringify(entries).includes("authorization"), false);

  const rejects = [
    null,
    "string",
    [],
    { ...validEntry(), apiKey: "SECRET_KEY_VALUE" },
    { ...validEntry(), authorization: "Bearer SECRET" },
    { ...validEntry(), extra: "field" }
  ];
  for (const invalid of rejects) {
    await assertCode(store.addEntry(invalid), ERROR_CODES.INVALID_PAYLOAD);
  }
  assert.equal(storage.calls.set.length, 0);
});

test("history store rejects invalid entries without writing and fails closed on storage errors", async () => {
  const storage = createStorageArea();
  const { store } = createStore({ storage, createId: () => "hist-1" });

  const invalidEntries = [
    { ...validEntry(), apiKey: "SECRET" },
    { ...validEntry(), authorization: "Bearer SECRET" },
    validEntry({ mode: "auto" }),
    validEntry({ mode: "unknown" }),
    validEntry({ provider: "unknown" }),
    validEntry({ provider: null, model: "gpt-test" }),
    validEntry({ provider: "openai", model: "bad model" }),
    validEntry({ provider: "openrouter", model: "badmodel" }),
    validEntry({ originalPrompt: "" }),
    validEntry({ optimizedPrompt: "   " }),
    validEntry({ originalPrompt: "x".repeat(20001) }),
    validEntry({ optimizedPrompt: "x".repeat(40001) })
  ];
  for (const invalid of invalidEntries) {
    await assertCode(store.addEntry(invalid), ERROR_CODES.INVALID_PAYLOAD);
  }
  assert.equal(storage.calls.set.length, 0);

  const getFailure = createStorageArea();
  getFailure.area.get = async () => {
    throw new Error("read failed");
  };
  await assertCode(
    createStore({ storage: getFailure }).store.addEntry(validEntry()),
    ERROR_CODES.STORAGE_ERROR
  );
  await assertCode(
    createStore({ storage: getFailure }).store.listEntries(),
    ERROR_CODES.STORAGE_ERROR
  );

  const setFailure = createStorageArea({
    initial: { [STORAGE_KEYS.HISTORY]: [storedRecord()] }
  });
  setFailure.area.set = async () => {
    throw new Error("write failed");
  };
  await assertCode(
    createStore({ storage: setFailure }).store.addEntry(validEntry()),
    ERROR_CODES.STORAGE_ERROR
  );
  await assertCode(
    createStore({ storage: setFailure }).store.deleteEntry("valid-1"),
    ERROR_CODES.STORAGE_ERROR
  );

  const removeFailure = createStorageArea();
  removeFailure.area.remove = async () => {
    throw new Error("remove failed");
  };
  await assertCode(
    createStore({ storage: removeFailure }).store.clearEntries(),
    ERROR_CODES.STORAGE_ERROR
  );

  const setOnly = {
    data: new Map(),
    calls: [],
    async get() {
      return {};
    },
    async set(items) {
      this.calls.push(items);
      for (const [key, value] of Object.entries(items)) {
        this.data.set(key, structuredClone(value));
      }
    }
  };
  const fallbackStore = createHistoryStore({
    storageArea: setOnly,
    settingsStore: { async getSettings() { return { historyEnabled: true }; } }
  });
  await fallbackStore.clearEntries();
  assert.deepEqual(setOnly.calls, [
    { [STORAGE_KEYS.HISTORY]: [] }
  ]);

  assert.throws(() => createHistoryStore({}), /local storage area/);
});
