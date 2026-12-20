import { MODES, PROVIDERS, STORAGE_KEYS } from "./security/limits.js";
import { AppError, ERROR_CODES } from "./security/errors.js";
import { validateProviderModelId } from "./security/schemas.js";

export const DEFAULT_SETTINGS = Object.freeze({
  selectedProvider: null,
  defaultMode: "auto",
  // New installs opt in explicitly. Stored boolean preferences (including an
  // existing true value) are preserved by sanitizeStoredSettings.
  historyEnabled: false
});

const ALLOWED_KEYS = Object.freeze([
  "selectedProvider",
  "defaultMode",
  "historyEnabled",
  "providerModels"
]);

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function sanitizeProviderModels(raw) {
  if (!isPlainObject(raw)) {
    return null;
  }
  const sanitized = {};
  for (const provider of PROVIDERS) {
    if (!Object.prototype.hasOwnProperty.call(raw, provider)) {
      continue;
    }
    const value = raw[provider];
    if (value === null) {
      sanitized[provider] = null;
      continue;
    }
    try {
      sanitized[provider] = validateProviderModelId(provider, value);
    } catch {
      // Drop corrupted or credential-like values instead of failing all settings.
    }
  }
  return Object.keys(sanitized).length > 0 ? sanitized : null;
}

function sanitizeStoredSettings(raw) {
  if (!isPlainObject(raw)) {
    return { ...DEFAULT_SETTINGS };
  }

  const sanitized = {
    selectedProvider:
      raw.selectedProvider === null ||
      (typeof raw.selectedProvider === "string" &&
        PROVIDERS.includes(raw.selectedProvider))
        ? raw.selectedProvider
        : DEFAULT_SETTINGS.selectedProvider,
    defaultMode:
      typeof raw.defaultMode === "string" && MODES.includes(raw.defaultMode)
        ? raw.defaultMode
        : DEFAULT_SETTINGS.defaultMode,
    historyEnabled:
      typeof raw.historyEnabled === "boolean"
        ? raw.historyEnabled
        : DEFAULT_SETTINGS.historyEnabled
  };

  if (Object.prototype.hasOwnProperty.call(raw, "providerModels")) {
    const providerModels = sanitizeProviderModels(raw.providerModels);
    if (providerModels) {
      sanitized.providerModels = providerModels;
    }
  }

  return sanitized;
}

/**
 * Non-sensitive local settings. Never store credentials here.
 */
export function createSettingsStore({ storageArea }) {
  if (
    !storageArea ||
    typeof storageArea.get !== "function" ||
    typeof storageArea.set !== "function"
  ) {
    throw new Error("Settings store requires a local storage area.");
  }

  async function getSettings() {
    try {
      const stored = await storageArea.get(STORAGE_KEYS.SETTINGS);
      return sanitizeStoredSettings(stored?.[STORAGE_KEYS.SETTINGS]);
    } catch {
      throw new AppError(ERROR_CODES.STORAGE_ERROR);
    }
  }

  async function updateSettings(patch) {
    if (!isPlainObject(patch)) {
      throw new AppError(ERROR_CODES.INVALID_PAYLOAD);
    }

    const keys = Object.keys(patch);
    if (
      keys.length === 0 ||
      keys.some((key) => !ALLOWED_KEYS.includes(key))
    ) {
      throw new AppError(ERROR_CODES.INVALID_PAYLOAD);
    }

    const validated = {};
    if (Object.prototype.hasOwnProperty.call(patch, "selectedProvider")) {
      if (
        patch.selectedProvider !== null &&
        !(
          typeof patch.selectedProvider === "string" &&
          PROVIDERS.includes(patch.selectedProvider)
        )
      ) {
        throw new AppError(ERROR_CODES.INVALID_PAYLOAD);
      }
      validated.selectedProvider = patch.selectedProvider;
    }
    if (Object.prototype.hasOwnProperty.call(patch, "defaultMode")) {
      if (
        typeof patch.defaultMode !== "string" ||
        !MODES.includes(patch.defaultMode)
      ) {
        throw new AppError(ERROR_CODES.INVALID_PAYLOAD);
      }
      validated.defaultMode = patch.defaultMode;
    }
    if (Object.prototype.hasOwnProperty.call(patch, "historyEnabled")) {
      if (typeof patch.historyEnabled !== "boolean") {
        throw new AppError(ERROR_CODES.INVALID_PAYLOAD);
      }
      validated.historyEnabled = patch.historyEnabled;
    }
    if (Object.prototype.hasOwnProperty.call(patch, "providerModels")) {
      if (!isPlainObject(patch.providerModels)) {
        throw new AppError(ERROR_CODES.INVALID_PAYLOAD);
      }
      const providerKeys = Object.keys(patch.providerModels);
      if (providerKeys.length === 0) {
        throw new AppError(ERROR_CODES.INVALID_PAYLOAD);
      }
      const models = {};
      for (const provider of providerKeys) {
        if (!PROVIDERS.includes(provider)) {
          throw new AppError(ERROR_CODES.INVALID_PAYLOAD);
        }
        const model = patch.providerModels[provider];
        models[provider] =
          model === null ? null : validateProviderModelId(provider, model);
      }
      validated.providerModels = models;
    }

    const current = await getSettings();
    const updated = {
      ...current,
      ...validated
    };
    if (validated.providerModels) {
      updated.providerModels = {
        ...(isPlainObject(current.providerModels)
          ? current.providerModels
          : {}),
        ...validated.providerModels
      };
    }

    try {
      await storageArea.set({
        [STORAGE_KEYS.SETTINGS]: updated
      });
    } catch {
      throw new AppError(ERROR_CODES.STORAGE_ERROR);
    }

    return updated;
  }

  return Object.freeze({
    getSettings,
    updateSettings
  });
}
