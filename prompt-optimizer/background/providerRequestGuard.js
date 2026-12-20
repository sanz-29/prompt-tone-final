import { LIMITS, STORAGE_KEYS } from "./security/limits.js";
import { AppError, ERROR_CODES } from "./security/errors.js";

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function sanitizeStoredState(raw, timestamp, maxRequests) {
  const acceptedCount =
    isPlainObject(raw) &&
    Number.isSafeInteger(raw.acceptedCount) &&
    raw.acceptedCount >= 0
      ? Math.min(raw.acceptedCount, maxRequests)
      : 0;
  const storedLast =
    isPlainObject(raw) &&
    typeof raw.lastAcceptedAt === "number" &&
    Number.isFinite(raw.lastAcceptedAt) &&
    raw.lastAcceptedAt > 0
      ? raw.lastAcceptedAt
      : null;

  return {
    acceptedCount,
    // A clock that moved backwards must not create a permanent lockout.
    lastAcceptedAt:
      storedLast === null ? null : Math.min(storedLast, timestamp),
    inFlight: false
  };
}

/**
 * Shared abuse guard for every background route that can call a provider.
 *
 * The check-and-accept step is synchronous after hydration, so concurrent
 * messages cannot both pass the single-flight, cooldown, or session-cap checks.
 * Only non-secret counters are persisted, and only in storage.session so the
 * cap resets when the browser session ends. The in-flight lock is always
 * released in `finally`, including timeout, rejection, and unexpected errors.
 */
export function createProviderRequestGuard({
  storageArea,
  now = () => Date.now(),
  cooldownMs = LIMITS.PROVIDER_REQUEST_COOLDOWN_MS,
  maxRequests = LIMITS.MAX_PROVIDER_REQUESTS_PER_SESSION
} = {}) {
  if (
    storageArea &&
    (typeof storageArea.get !== "function" ||
      typeof storageArea.set !== "function")
  ) {
    throw new Error("Provider request guard requires a readable storage area.");
  }
  if (
    typeof now !== "function" ||
    typeof cooldownMs !== "number" ||
    !Number.isFinite(cooldownMs) ||
    cooldownMs < 0 ||
    !Number.isSafeInteger(maxRequests) ||
    maxRequests < 1
  ) {
    throw new Error("Provider request guard configuration is invalid.");
  }

  let state = null;
  let hydration = null;

  function readNow() {
    const timestamp = now();
    if (
      typeof timestamp !== "number" ||
      !Number.isFinite(timestamp) ||
      timestamp <= 0
    ) {
      throw new AppError(ERROR_CODES.INTERNAL_ERROR);
    }
    return timestamp;
  }

  async function hydrate() {
    if (state) {
      return state;
    }
    if (!hydration) {
      hydration = (async () => {
        let raw = null;
        if (storageArea) {
          try {
            const stored = await storageArea.get(STORAGE_KEYS.PROVIDER_GUARD);
            raw = stored?.[STORAGE_KEYS.PROVIDER_GUARD];
          } catch {
            throw new AppError(ERROR_CODES.STORAGE_ERROR);
          }
        }
        state = sanitizeStoredState(raw, readNow(), maxRequests);
        return state;
      })().finally(() => {
        hydration = null;
      });
    }
    return hydration;
  }

  async function persist(current) {
    if (!storageArea) {
      return;
    }
    try {
      await storageArea.set({
        [STORAGE_KEYS.PROVIDER_GUARD]: {
          acceptedCount: current.acceptedCount,
          lastAcceptedAt: current.lastAcceptedAt
        }
      });
    } catch {
      throw new AppError(ERROR_CODES.STORAGE_ERROR);
    }
  }

  async function run(task) {
    if (typeof task !== "function") {
      throw new AppError(ERROR_CODES.INTERNAL_ERROR);
    }

    const current = await hydrate();
    if (current.inFlight) {
      throw new AppError(ERROR_CODES.PROVIDER_REQUEST_IN_FLIGHT);
    }
    if (current.acceptedCount >= maxRequests) {
      throw new AppError(ERROR_CODES.PROVIDER_SESSION_LIMIT);
    }

    const timestamp = readNow();
    if (
      current.lastAcceptedAt !== null &&
      timestamp - current.lastAcceptedAt < cooldownMs
    ) {
      throw new AppError(ERROR_CODES.PROVIDER_REQUEST_COOLDOWN);
    }

    const previousCount = current.acceptedCount;
    const previousLast = current.lastAcceptedAt;
    current.inFlight = true;
    current.acceptedCount += 1;
    current.lastAcceptedAt = timestamp;

    try {
      await persist(current);
    } catch (error) {
      current.inFlight = false;
      current.acceptedCount = previousCount;
      current.lastAcceptedAt = previousLast;
      throw error;
    }

    try {
      return await task();
    } finally {
      current.inFlight = false;
    }
  }

  return Object.freeze({ run });
}
