import test from "node:test";
import assert from "node:assert/strict";
import { createKeyVault } from "../prompt-optimizer/background/keyVault.js";
import { ERROR_CODES } from "../prompt-optimizer/background/security/errors.js";
import {
  LIMITS,
  PROVIDER_PERMISSION_ORIGINS,
  STORAGE_KEYS
} from "../prompt-optimizer/background/security/limits.js";
import {
  createPermissionsApi,
  createStorageArea
} from "./helpers/mocks.js";

const OPENAI_KEY = "openai-test-key-123456";
const GEMINI_KEY = "gemini-test-key-123456";
const ANTHROPIC_KEY = "anthropic-test-key-123456";
const OPENROUTER_KEY = "openrouter-test-key-123456";

function setup({
  granted = [
    PROVIDER_PERMISSION_ORIGINS.openai,
    PROVIDER_PERMISSION_ORIGINS.gemini,
    PROVIDER_PERMISSION_ORIGINS.anthropic,
    PROVIDER_PERMISSION_ORIGINS.openrouter
  ],
  sessionInitial = {},
  supportsAccessLevel = true,
  accessLevelError = null
} = {}) {
  const session = createStorageArea({
    initial: sessionInitial,
    supportsAccessLevel,
    accessLevelError
  });
  const local = createStorageArea();
  const sync = createStorageArea();
  const permissions = createPermissionsApi(granted);
  const vault = createKeyVault({
    storageArea: session.area,
    permissionsApi: permissions.api
  });

  return { vault, session, local, sync, permissions };
}

async function assertCode(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, "AppError");
    assert.equal(error.code, code);
    return true;
  });
}

test("set/get/status/clear work and never return key values from status", async () => {
  const { vault, session } = setup();

  const setResult = await vault.setKey("openai", OPENAI_KEY);
  assert.deepEqual(setResult, { provider: "openai" });
  assert.equal(JSON.stringify(setResult).includes(OPENAI_KEY), false);

  const status = await vault.getStatus();
  assert.deepEqual(status, {
    openai: true,
    gemini: false,
    anthropic: false,
    openrouter: false
  });
  assert.equal(JSON.stringify(status).includes(OPENAI_KEY), false);
  assert.equal(await vault.getKey("openai"), OPENAI_KEY);

  assert.deepEqual(session.dump(), {
    [STORAGE_KEYS.CREDENTIALS]: { openai: OPENAI_KEY }
  });

  await vault.clearKey("openai");
  assert.deepEqual(await vault.getStatus(), {
    openai: false,
    gemini: false,
    anthropic: false,
    openrouter: false
  });
  assert.equal(await vault.getKey("openai"), null);
  assert.deepEqual(session.dump(), {
    [STORAGE_KEYS.CREDENTIALS]: {}
  });
});

test("credentials are session-only and never touch local or sync storage", async () => {
  const { vault, session, local, sync } = setup();

  await vault.setKey("openai", OPENAI_KEY);
  await vault.getStatus();
  await vault.clearKey("openai");
  await vault.setKey("gemini", GEMINI_KEY);
  await vault.clearKey("all");

  assert.deepEqual(local.calls.get, []);
  assert.deepEqual(local.calls.set, []);
  assert.deepEqual(local.calls.remove, []);
  assert.deepEqual(sync.calls.get, []);
  assert.deepEqual(sync.calls.set, []);
  assert.deepEqual(sync.calls.remove, []);

  assert.equal(
    local.calls.set.some((item) =>
      JSON.stringify(item).includes(OPENAI_KEY)
    ),
    false
  );
  assert.equal(session.calls.set.length > 0, true);
});

test("session storage access level is restricted to trusted contexts", async () => {
  const { vault, session } = setup();

  await vault.setKey("openai", OPENAI_KEY);
  await vault.getStatus();

  assert.ok(session.calls.setAccessLevel.length > 0);
  for (const call of session.calls.setAccessLevel) {
    assert.deepEqual(call, { accessLevel: "TRUSTED_CONTEXTS" });
  }
});

test("missing session setAccessLevel falls back to Firefox documented trusted-context default", async () => {
  const { vault, session } = setup({ supportsAccessLevel: false });

  await vault.setKey("openai", OPENAI_KEY);
  assert.equal((await vault.getStatus()).openai, true);
  assert.equal("setAccessLevel" in session.area, false);
});

test("failing session access-level hardening fails closed", async () => {
  const { vault, session } = setup({
    accessLevelError: new Error("hardening failed")
  });

  await assertCode(
    vault.setKey("openai", OPENAI_KEY),
    ERROR_CODES.STORAGE_ERROR
  );
  assert.deepEqual(session.dump(), {});
  assert.equal(session.calls.set.length, 0);
});

test("setting a key requires the provider optional host permission", async () => {
  const { vault, session, permissions } = setup({ granted: [] });

  await assertCode(
    vault.setKey("openai", OPENAI_KEY),
    ERROR_CODES.PERMISSION_MISSING
  );
  assert.deepEqual(session.dump(), {});
  assert.equal(permissions.calls.contains.length, 1);
  assert.deepEqual(permissions.calls.contains[0], {
    origins: [PROVIDER_PERMISSION_ORIGINS.openai]
  });
});

test("each provider permission is checked individually", async () => {
  const { vault, session } = setup({
    granted: [PROVIDER_PERMISSION_ORIGINS.openai]
  });

  await vault.setKey("openai", OPENAI_KEY);
  await assertCode(
    vault.setKey("gemini", GEMINI_KEY),
    ERROR_CODES.PERMISSION_MISSING
  );
  await assertCode(
    vault.setKey("anthropic", ANTHROPIC_KEY),
    ERROR_CODES.PERMISSION_MISSING
  );

  assert.deepEqual(session.dump(), {
    [STORAGE_KEYS.CREDENTIALS]: { openai: OPENAI_KEY }
  });
});

test("setting multiple provider keys preserves the others and clear-all removes all", async () => {
  const { vault, session } = setup();

  await vault.setKey("openai", OPENAI_KEY);
  await vault.setKey("gemini", GEMINI_KEY);
  await vault.setKey("anthropic", ANTHROPIC_KEY);
  await vault.setKey("openrouter", OPENROUTER_KEY);

  assert.deepEqual(await vault.getStatus(), {
    openai: true,
    gemini: true,
    anthropic: true,
    openrouter: true
  });

  await vault.clearKey("gemini");
  assert.deepEqual(await vault.getStatus(), {
    openai: true,
    gemini: false,
    anthropic: true,
    openrouter: true
  });

  await vault.clearKey("all");
  assert.deepEqual(await vault.getStatus(), {
    openai: false,
    gemini: false,
    anthropic: false,
    openrouter: false
  });
  assert.equal(
    STORAGE_KEYS.CREDENTIALS in session.dump(),
    false
  );
  assert.ok(
    session.calls.remove.some((keys) =>
      keys.includes(STORAGE_KEYS.CREDENTIALS)
    )
  );
});

test("key vault rejects invalid provider and key inputs without writing storage", async () => {
  const { vault, session } = setup();

  await assertCode(
    vault.setKey("azure", OPENAI_KEY),
    ERROR_CODES.INVALID_PAYLOAD
  );
  await assertCode(
    vault.setKey("openai", ""),
    ERROR_CODES.INVALID_PAYLOAD
  );
  await assertCode(
    vault.setKey("openai", "bad key"),
    ERROR_CODES.INVALID_PAYLOAD
  );
  await assertCode(
    vault.setKey("openai", "x".repeat(LIMITS.MAX_API_KEY_LENGTH + 1)),
    ERROR_CODES.INVALID_PAYLOAD
  );
  await assertCode(vault.getKey("unknown"), ERROR_CODES.INVALID_PAYLOAD);
  await assertCode(
    vault.clearKey("unknown"),
    ERROR_CODES.INVALID_PAYLOAD
  );

  assert.deepEqual(session.dump(), {});
  assert.equal(session.calls.set.length, 0);
});

test("credentials survive event-page suspension by reading storage.session each time", async () => {
  const session = createStorageArea();
  const local = createStorageArea();
  const permissions = createPermissionsApi([
    PROVIDER_PERMISSION_ORIGINS.openai
  ]);

  const eventPage1 = createKeyVault({
    storageArea: session.area,
    permissionsApi: permissions.api
  });

  await eventPage1.setKey("openai", OPENAI_KEY);
  assert.equal((await eventPage1.getStatus()).openai, true);

  // Simulate Firefox suspending the event page and creating a new one:
  // a brand-new vault instance with no shared JS memory.
  const eventPage2 = createKeyVault({
    storageArea: session.area,
    permissionsApi: permissions.api
  });

  assert.deepEqual(await eventPage2.getStatus(), {
    openai: true,
    gemini: false,
    anthropic: false,
    openrouter: false
  });
  assert.equal(await eventPage2.getKey("openai"), OPENAI_KEY);

  // A new browser session has a new empty session storage area.
  const newBrowserSessionVault = createKeyVault({
    storageArea: createStorageArea().area,
    permissionsApi: permissions.api
  });
  assert.deepEqual(await newBrowserSessionVault.getStatus(), {
    openai: false,
    gemini: false,
    anthropic: false,
    openrouter: false
  });
  assert.equal(await newBrowserSessionVault.getKey("openai"), null);
  assert.deepEqual(local.calls.set, []);
});

test("corrupted or tampered session storage is normalized safely", async () => {
  const { vault } = setup({
    sessionInitial: {
      [STORAGE_KEYS.CREDENTIALS]: {
        openai: "valid-key-123456",
        gemini: "bad key with spaces",
        anthropic: 42,
        unknown: "other-key"
      }
    }
  });

  assert.deepEqual(await vault.getStatus(), {
    openai: true,
    gemini: false,
    anthropic: false,
    openrouter: false
  });
  assert.equal(await vault.getKey("openai"), "valid-key-123456");
  assert.equal(await vault.getKey("gemini"), null);
  assert.equal(await vault.getKey("anthropic"), null);
});
