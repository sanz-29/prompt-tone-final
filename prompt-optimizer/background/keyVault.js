import { LIMITS, PROVIDERS, STORAGE_KEYS } from "./security/limits.js";
import { AppError, ERROR_CODES } from "./security/errors.js";
import { validateApiKey } from "./security/schemas.js";
import { hasProviderPermission } from "./providerPermissions.js";

function isValidProvider(provider) {
  return typeof provider === "string" && PROVIDERS.includes(provider);
}

function normalizeCredentials(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }

  const normalized = {};
  for (const provider of PROVIDERS) {
    const value = raw[provider];
    if (
      typeof value === "string" &&
      value.length > 0 &&
      value.length <= LIMITS.MAX_API_KEY_LENGTH &&
      !/[\s\u0000-\u001f\u007f]/.test(value)
    ) {
      normalized[provider] = value;
    }
  }
  return normalized;
}

/**
 * Session-only credential vault.
 *
 * There is deliberately no in-memory cache: Firefox MV3 event pages can be
 * suspended and recreated at any time. Every operation reads from
 * storage.session, which is memory-backed for the browser session and is not
 * persisted to disk. storage.local and storage.sync are never used for keys.
 */
export function createKeyVault({ storageArea, permissionsApi }) {
  if (
    !storageArea ||
    typeof storageArea.get !== "function" ||
    typeof storageArea.set !== "function" ||
    typeof storageArea.remove !== "function"
  ) {
    throw new Error("Key vault requires a session storage area.");
  }

  async function hardenSessionStorage() {
    if (typeof storageArea.setAccessLevel === "function") {
      await storageArea.setAccessLevel({
        accessLevel: "TRUSTED_CONTEXTS"
      });
    }
  }

  async function readCredentials() {
    try {
      await hardenSessionStorage();
      const stored = await storageArea.get(STORAGE_KEYS.CREDENTIALS);
      return normalizeCredentials(stored?.[STORAGE_KEYS.CREDENTIALS]);
    } catch {
      throw new AppError(ERROR_CODES.STORAGE_ERROR);
    }
  }

  async function writeCredentials(credentials) {
    try {
      await hardenSessionStorage();
      await storageArea.set({
        [STORAGE_KEYS.CREDENTIALS]: credentials
      });
    } catch {
      throw new AppError(ERROR_CODES.STORAGE_ERROR);
    }
  }

  async function setKey(provider, apiKey) {
    if (!isValidProvider(provider)) {
      throw new AppError(ERROR_CODES.INVALID_PAYLOAD);
    }

    const validatedKey = validateApiKey(apiKey);
    const permissionGranted = await hasProviderPermission(
      permissionsApi,
      provider
    );

    if (!permissionGranted) {
      throw new AppError(ERROR_CODES.PERMISSION_MISSING);
    }

    const credentials = await readCredentials();
    credentials[provider] = validatedKey;
    await writeCredentials(credentials);

    return { provider };
  }

  async function getStatus() {
    const credentials = await readCredentials();
    return Object.fromEntries(
      PROVIDERS.map((provider) => [
        provider,
        Object.prototype.hasOwnProperty.call(credentials, provider)
      ])
    );
  }

  async function getKey(provider) {
    if (!isValidProvider(provider)) {
      throw new AppError(ERROR_CODES.INVALID_PAYLOAD);
    }
    const credentials = await readCredentials();
    return Object.prototype.hasOwnProperty.call(credentials, provider)
      ? credentials[provider]
      : null;
  }

  async function clearKey(provider) {
    if (provider === "all") {
      try {
        await hardenSessionStorage();
        await storageArea.remove(STORAGE_KEYS.CREDENTIALS);
      } catch {
        throw new AppError(ERROR_CODES.STORAGE_ERROR);
      }
      return { provider: "all" };
    }

    if (!isValidProvider(provider)) {
      throw new AppError(ERROR_CODES.INVALID_PAYLOAD);
    }

    const credentials = await readCredentials();
    delete credentials[provider];
    await writeCredentials(credentials);

    return { provider };
  }

  return Object.freeze({
    setKey,
    getStatus,
    getKey,
    clearKey,
    hardenSessionStorage
  });
}
