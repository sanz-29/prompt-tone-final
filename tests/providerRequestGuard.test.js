import test from "node:test";
import assert from "node:assert/strict";
import { createProviderRequestGuard } from "../prompt-optimizer/background/providerRequestGuard.js";
import { createRouter } from "../prompt-optimizer/background/router.js";
import { createKeyVault } from "../prompt-optimizer/background/keyVault.js";
import { createSettingsStore } from "../prompt-optimizer/background/settingsStore.js";
import { AppError, ERROR_CODES } from "../prompt-optimizer/background/security/errors.js";
import {
  PROVIDER_PERMISSION_ORIGINS,
  STORAGE_KEYS
} from "../prompt-optimizer/background/security/limits.js";
import {
  createBrowserApi,
  createStorageArea,
  createTrustedSender
} from "./helpers/mocks.js";

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function assertCode(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, "AppError");
    assert.equal(error.code, code);
    return true;
  });
}

function nextTurn() {
  return new Promise((resolve) => setImmediate(resolve));
}

test("guard is single-flight and releases the lock after success", async () => {
  const guard = createProviderRequestGuard({ cooldownMs: 0 });
  const first = createDeferred();
  let calls = 0;

  const running = guard.run(() => {
    calls += 1;
    return first.promise;
  });
  await nextTurn();
  await assertCode(
    guard.run(async () => {
      calls += 1;
    }),
    ERROR_CODES.PROVIDER_REQUEST_IN_FLIGHT
  );
  assert.equal(calls, 1);

  first.resolve("first-result");
  assert.equal(await running, "first-result");
  assert.equal(await guard.run(async () => "second-result"), "second-result");
});

test("guard enforces the cooldown boundary between accepted calls", async () => {
  let clock = 1760000000000;
  const guard = createProviderRequestGuard({
    now: () => clock,
    cooldownMs: 3000
  });

  assert.equal(await guard.run(async () => "first"), "first");
  clock += 2999;
  await assertCode(
    guard.run(async () => "too-soon"),
    ERROR_CODES.PROVIDER_REQUEST_COOLDOWN
  );
  clock += 1;
  assert.equal(await guard.run(async () => "boundary"), "boundary");
});

test("guard caps accepted requests per session", async () => {
  const guard = createProviderRequestGuard({
    cooldownMs: 0,
    maxRequests: 3
  });

  for (let index = 0; index < 3; index += 1) {
    assert.equal(await guard.run(async () => index), index);
  }
  await assertCode(
    guard.run(async () => "over-limit"),
    ERROR_CODES.PROVIDER_SESSION_LIMIT
  );
});

test("guard state persists in session storage and resets when that storage clears", async () => {
  const storage = createStorageArea();
  let clock = 1760000000000;
  const options = {
    storageArea: storage.area,
    now: () => clock,
    cooldownMs: 3000,
    maxRequests: 2
  };

  const first = createProviderRequestGuard(options);
  assert.equal(await first.run(async () => "first"), "first");
  assert.deepEqual(storage.dump()[STORAGE_KEYS.PROVIDER_GUARD], {
    acceptedCount: 1,
    lastAcceptedAt: clock
  });

  clock += 1000;
  const second = createProviderRequestGuard(options);
  await assertCode(
    second.run(async () => "too-soon"),
    ERROR_CODES.PROVIDER_REQUEST_COOLDOWN
  );

  clock += 2000;
  assert.equal(await second.run(async () => "second"), "second");

  clock += 3000;
  const third = createProviderRequestGuard(options);
  await assertCode(
    third.run(async () => "over-limit"),
    ERROR_CODES.PROVIDER_SESSION_LIMIT
  );

  await storage.area.clear();
  const afterSessionEnd = createProviderRequestGuard(options);
  assert.equal(await afterSessionEnd.run(async () => "new-session"), "new-session");
});

test("guard releases the lock after timeout, provider rejection, and unexpected exception", async () => {
  const guard = createProviderRequestGuard({ cooldownMs: 0 });

  await assertCode(
    guard.run(async () => {
      throw new AppError(ERROR_CODES.PROVIDER_TIMEOUT);
    }),
    ERROR_CODES.PROVIDER_TIMEOUT
  );
  assert.equal(await guard.run(async () => "after-timeout"), "after-timeout");

  await assertCode(
    guard.run(async () => {
      throw new AppError(ERROR_CODES.PROVIDER_REQUEST_FAILED);
    }),
    ERROR_CODES.PROVIDER_REQUEST_FAILED
  );
  assert.equal(await guard.run(async () => "after-rejection"), "after-rejection");

  await assert.rejects(
    guard.run(async () => {
      throw new Error("unexpected");
    }),
    /unexpected/
  );
  assert.equal(await guard.run(async () => "after-exception"), "after-exception");
});

test("guard never retries or switches work after a failure", async () => {
  const guard = createProviderRequestGuard({ cooldownMs: 0 });
  const attempts = [];

  await assert.rejects(
    guard.run(async () => {
      attempts.push("primary");
      throw new Error("provider failed");
    }),
    /provider failed/
  );

  assert.deepEqual(attempts, ["primary"]);
});

test("guard failures use safe codes and messages without task details", async () => {
  const guard = createProviderRequestGuard({
    cooldownMs: 3000,
    maxRequests: 2
  });
  const secret = "SECRET_PROVIDER_DETAIL";

  await guard.run(async () => "accepted");
  await assert.rejects(
    guard.run(async () => secret),
    (error) => {
      assert.equal(error.code, ERROR_CODES.PROVIDER_REQUEST_COOLDOWN);
      assert.equal(error.message.includes(secret), false);
      return true;
    }
  );
});

test("router shares the guard across PROMPT_OPTIMIZE and PROVIDER_GENERATE", async () => {
  const env = createBrowserApi({
    grantedOrigins: [PROVIDER_PERMISSION_ORIGINS.openai]
  });
  const keyVault = createKeyVault({
    storageArea: env.browser.storage.session,
    permissionsApi: env.browser.permissions
  });
  const settingsStore = createSettingsStore({
    storageArea: env.browser.storage.local
  });
  let clock = 1760000000000;
  const providerRequestGuard = createProviderRequestGuard({
    now: () => clock
  });
  const pending = createDeferred();
  let optimizeCalls = 0;
  let generateCalls = 0;

  const router = createRouter({
    keyVault,
    settingsStore,
    permissionsApi: env.browser.permissions,
    providerRequestGuard,
    promptOptimizer: {
      async optimize() {
        optimizeCalls += 1;
        return pending.promise;
      }
    },
    providers: {
      async generate() {
        generateCalls += 1;
        return { provider: "openai" };
      }
    },
    runtimeId: env.runtimeId,
    extensionBaseUrl: env.browser.runtime.getURL("")
  });
  const sender = createTrustedSender(env.runtimeId, "popup/popup.html");

  const first = router.handle(
    {
      type: "PROMPT_OPTIMIZE",
      payload: { prompt: "First prompt", mode: "general", provider: "openai" }
    },
    sender
  );
  await nextTurn();

  const blocked = await router.handle(
    {
      type: "PROVIDER_GENERATE",
      payload: { provider: "openai", prompt: "Second prompt" }
    },
    sender
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error.code, ERROR_CODES.PROVIDER_REQUEST_IN_FLIGHT);
  assert.equal(optimizeCalls, 1);
  assert.equal(generateCalls, 0);

  pending.resolve({
    status: "optimized",
    aiOptimized: true,
    originalPrompt: "First prompt",
    optimizedPrompt: "Optimized first prompt",
    mode: "general",
    providerResult: { provider: "openai", model: "gpt-test" }
  });
  assert.equal((await first).ok, true);

  clock += 3000;
  const generated = await router.handle(
    {
      type: "PROVIDER_GENERATE",
      payload: { provider: "openai", prompt: "Second prompt" }
    },
    sender
  );
  assert.deepEqual(generated, { ok: true, data: { provider: "openai" } });
  assert.equal(generateCalls, 1);
});
