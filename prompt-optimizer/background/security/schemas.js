import { LIMITS, MODES, PROVIDERS } from "./limits.js";
import { AppError, ERROR_CODES } from "./errors.js";

export const MESSAGE_TYPES = Object.freeze({
  PING: "PING",
  KEYS_SET: "KEYS_SET",
  KEYS_STATUS: "KEYS_STATUS",
  KEYS_CLEAR: "KEYS_CLEAR",
  SETTINGS_GET: "SETTINGS_GET",
  SETTINGS_SET: "SETTINGS_SET",
  PROVIDER_PERMISSION_STATUS: "PROVIDER_PERMISSION_STATUS",
  PROVIDER_STATUS: "PROVIDER_STATUS",
  PROVIDER_GENERATE: "PROVIDER_GENERATE",
  PROMPT_OPTIMIZE: "PROMPT_OPTIMIZE",
  PAGE_READ_PROMPT: "PAGE_READ_PROMPT",
  PAGE_INSERT_PROMPT: "PAGE_INSERT_PROMPT",
  HISTORY_LIST: "HISTORY_LIST",
  HISTORY_DELETE: "HISTORY_DELETE",
  HISTORY_CLEAR: "HISTORY_CLEAR"
});

const MESSAGE_TYPE_VALUES = new Set(Object.values(MESSAGE_TYPES));
const MESSAGE_BYTE_LIMITS = Object.freeze({
  [MESSAGE_TYPES.PROMPT_OPTIMIZE]: LIMITS.MAX_PROMPT_MESSAGE_BYTES,
  [MESSAGE_TYPES.PROVIDER_GENERATE]: LIMITS.MAX_PROMPT_MESSAGE_BYTES,
  [MESSAGE_TYPES.PAGE_INSERT_PROMPT]: LIMITS.MAX_MESSAGE_BYTES
});
const SETTINGS_KEYS = Object.freeze([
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

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function assertExactKeys(object, allowedKeys, requiredKeys = allowedKeys) {
  const keys = Object.keys(object);

  for (const key of keys) {
    if (!allowedKeys.includes(key)) {
      throw new AppError(ERROR_CODES.INVALID_PAYLOAD);
    }
  }

  for (const key of requiredKeys) {
    if (!hasOwn(object, key)) {
      throw new AppError(ERROR_CODES.INVALID_PAYLOAD);
    }
  }
}

function assertValidProvider(provider) {
  if (typeof provider !== "string" || !PROVIDERS.includes(provider)) {
    throw new AppError(ERROR_CODES.INVALID_PAYLOAD);
  }
  return provider;
}

function assertValidMode(mode) {
  if (typeof mode !== "string" || !MODES.includes(mode)) {
    throw new AppError(ERROR_CODES.INVALID_PAYLOAD);
  }
  return mode;
}

export function validateApiKey(apiKey) {
  if (
    typeof apiKey !== "string" ||
    apiKey.length === 0 ||
    apiKey.length > LIMITS.MAX_API_KEY_LENGTH ||
    /[\s\u0000-\u001f\u007f]/.test(apiKey)
  ) {
    throw new AppError(ERROR_CODES.INVALID_PAYLOAD, "API key is invalid.");
  }
  return apiKey;
}

export function validatePromptText(prompt) {
  if (typeof prompt !== "string") {
    throw new AppError(ERROR_CODES.INVALID_PAYLOAD, "Prompt must be text.");
  }
  const normalized = prompt.trim();
  if (
    normalized.length === 0 ||
    normalized.length > LIMITS.MAX_PROMPT_LENGTH
  ) {
    throw new AppError(
      ERROR_CODES.INVALID_PAYLOAD,
      "Prompt length is outside allowed limits."
    );
  }
  return normalized;
}

const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const OPENROUTER_MODEL_ID_PATTERN =
  /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._:-]*$/;

function assertModelIdentifier(model, pattern) {
  if (
    typeof model !== "string" ||
    model.length === 0 ||
    model.length > LIMITS.MAX_MODEL_LENGTH ||
    !pattern.test(model)
  ) {
    throw new AppError(
      ERROR_CODES.INVALID_PAYLOAD,
      "Model identifier is invalid."
    );
  }
  return model;
}

export function validateModelId(model) {
  return assertModelIdentifier(model, MODEL_ID_PATTERN);
}

/**
 * OpenRouter model identifiers are namespaced (`author/model`, optionally
 * with a `:variant` suffix) and are sent only in the JSON body, never used as
 * part of a URL path. Slashes are therefore allowed here but not in the
 * direct-provider validator.
 */
export function validateOpenRouterModelId(model) {
  return assertModelIdentifier(model, OPENROUTER_MODEL_ID_PATTERN);
}

export function validateProviderModelId(provider, model) {
  if (provider === "openrouter") {
    return validateOpenRouterModelId(model);
  }
  return validateModelId(model);
}

export function validateTabId(tabId) {
  if (
    typeof tabId !== "number" ||
    !Number.isSafeInteger(tabId) ||
    tabId < 0
  ) {
    throw new AppError(ERROR_CODES.INVALID_PAYLOAD, "Tab identifier is invalid.");
  }
  return tabId;
}

export function validateHistoryId(id) {
  if (
    typeof id !== "string" ||
    id.length === 0 ||
    id.length > LIMITS.MAX_HISTORY_ID_LENGTH ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(id)
  ) {
    throw new AppError(ERROR_CODES.INVALID_PAYLOAD, "History identifier is invalid.");
  }
  return id;
}

function validateProviderModels(models) {
  if (!isPlainObject(models)) {
    throw new AppError(ERROR_CODES.INVALID_PAYLOAD);
  }
  const keys = Object.keys(models);
  if (keys.length === 0) {
    throw new AppError(ERROR_CODES.INVALID_PAYLOAD);
  }

  const validated = {};
  for (const provider of keys) {
    if (!PROVIDERS.includes(provider)) {
      throw new AppError(ERROR_CODES.INVALID_PAYLOAD);
    }
    const model = models[provider];
    validated[provider] =
      model === null ? null : validateProviderModelId(provider, model);
  }
  return validated;
}

function validatePotentialModelId(model) {
  if (typeof model === "string" && model.includes("/")) {
    return validateOpenRouterModelId(model);
  }
  return validateModelId(model);
}

export function validateOptimizedText(output) {
  if (typeof output !== "string") {
    throw new AppError(ERROR_CODES.INVALID_PAYLOAD, "Output must be text.");
  }
  const normalized = output.trim();
  if (
    normalized.length === 0 ||
    normalized.length > LIMITS.MAX_OUTPUT_LENGTH
  ) {
    throw new AppError(
      ERROR_CODES.INVALID_PAYLOAD,
      "Output length is outside allowed limits."
    );
  }
  return normalized;
}

function validatePayload(type, payload) {
  switch (type) {
    case MESSAGE_TYPES.PING:
    case MESSAGE_TYPES.KEYS_STATUS:
    case MESSAGE_TYPES.SETTINGS_GET:
    case MESSAGE_TYPES.PROVIDER_PERMISSION_STATUS:
    case MESSAGE_TYPES.PROVIDER_STATUS:
    case MESSAGE_TYPES.HISTORY_LIST:
    case MESSAGE_TYPES.HISTORY_CLEAR: {
      assertExactKeys(payload, []);
      return {};
    }

    case MESSAGE_TYPES.KEYS_SET: {
      assertExactKeys(payload, ["provider", "apiKey"]);
      return {
        provider: assertValidProvider(payload.provider),
        apiKey: validateApiKey(payload.apiKey)
      };
    }

    case MESSAGE_TYPES.KEYS_CLEAR: {
      assertExactKeys(payload, ["provider"]);
      if (payload.provider === "all") {
        return { provider: "all" };
      }
      return {
        provider: assertValidProvider(payload.provider)
      };
    }

    case MESSAGE_TYPES.SETTINGS_SET: {
      assertExactKeys(payload, SETTINGS_KEYS, []);
      const keys = Object.keys(payload);
      if (keys.length === 0) {
        throw new AppError(ERROR_CODES.INVALID_PAYLOAD);
      }
      const validated = {};
      if (hasOwn(payload, "selectedProvider")) {
        validated.selectedProvider =
          payload.selectedProvider === null
            ? null
            : assertValidProvider(payload.selectedProvider);
      }
      if (hasOwn(payload, "defaultMode")) {
        validated.defaultMode = assertValidMode(payload.defaultMode);
      }
      if (hasOwn(payload, "historyEnabled")) {
        if (typeof payload.historyEnabled !== "boolean") {
          throw new AppError(ERROR_CODES.INVALID_PAYLOAD);
        }
        validated.historyEnabled = payload.historyEnabled;
      }
      if (hasOwn(payload, "providerModels")) {
        validated.providerModels = validateProviderModels(
          payload.providerModels
        );
      }
      return validated;
    }

    case MESSAGE_TYPES.PAGE_READ_PROMPT: {
      assertExactKeys(payload, ["tabId"]);
      return { tabId: validateTabId(payload.tabId) };
    }

    case MESSAGE_TYPES.PAGE_INSERT_PROMPT: {
      assertExactKeys(payload, ["tabId", "text"]);
      return {
        tabId: validateTabId(payload.tabId),
        text: validateOptimizedText(payload.text)
      };
    }

    case MESSAGE_TYPES.HISTORY_DELETE: {
      assertExactKeys(payload, ["id"]);
      return { id: validateHistoryId(payload.id) };
    }

    case MESSAGE_TYPES.PROVIDER_GENERATE: {
      assertExactKeys(
        payload,
        ["provider", "prompt", "model"],
        ["provider", "prompt"]
      );
      const provider = assertValidProvider(payload.provider);
      const validated = {
        provider,
        prompt: validatePromptText(payload.prompt)
      };
      if (hasOwn(payload, "model")) {
        validated.model = validateProviderModelId(provider, payload.model);
      } else if (provider === "openrouter") {
        throw new AppError(
          ERROR_CODES.INVALID_PAYLOAD,
          "A model identifier is required for OpenRouter."
        );
      }
      return validated;
    }

    case MESSAGE_TYPES.PROMPT_OPTIMIZE: {
      assertExactKeys(
        payload,
        ["prompt", "mode", "provider", "model"],
        ["prompt"]
      );
      const validated = {
        prompt: validatePromptText(payload.prompt)
      };
      if (hasOwn(payload, "mode")) {
        validated.mode = assertValidMode(payload.mode);
      }
      if (hasOwn(payload, "provider")) {
        validated.provider =
          payload.provider === null
            ? null
            : assertValidProvider(payload.provider);
      }
      if (hasOwn(payload, "model")) {
        if (validated.provider === null) {
          throw new AppError(ERROR_CODES.INVALID_PAYLOAD);
        }
        validated.model =
          typeof validated.provider === "string"
            ? validateProviderModelId(validated.provider, payload.model)
            : validatePotentialModelId(payload.model);
      } else if (validated.provider === "openrouter") {
        throw new AppError(
          ERROR_CODES.INVALID_PAYLOAD,
          "A model identifier is required for OpenRouter."
        );
      }
      return validated;
    }

    default:
      throw new AppError(ERROR_CODES.UNKNOWN_MESSAGE_TYPE);
  }
}

export function validateMessage(message) {
  if (!isPlainObject(message)) {
    throw new AppError(ERROR_CODES.INVALID_MESSAGE);
  }

  let serialized;
  try {
    serialized = JSON.stringify(message);
  } catch {
    throw new AppError(ERROR_CODES.INVALID_MESSAGE);
  }

  const messageByteLimit =
    typeof message.type === "string" &&
    hasOwn(MESSAGE_BYTE_LIMITS, message.type)
      ? MESSAGE_BYTE_LIMITS[message.type]
      : LIMITS.MAX_SMALL_MESSAGE_BYTES;

  if (
    typeof serialized !== "string" ||
    serialized.length > LIMITS.MAX_MESSAGE_BYTES ||
    new TextEncoder().encode(serialized).length > messageByteLimit
  ) {
    throw new AppError(ERROR_CODES.MESSAGE_TOO_LARGE);
  }

  if (!hasOwn(message, "type") || typeof message.type !== "string") {
    throw new AppError(ERROR_CODES.INVALID_MESSAGE);
  }

  if (!MESSAGE_TYPE_VALUES.has(message.type)) {
    throw new AppError(ERROR_CODES.UNKNOWN_MESSAGE_TYPE);
  }

  if (!hasOwn(message, "payload") || !isPlainObject(message.payload)) {
    throw new AppError(ERROR_CODES.INVALID_PAYLOAD);
  }

  assertExactKeys(message, ["type", "payload"]);

  return {
    type: message.type,
    payload: validatePayload(message.type, message.payload)
  };
}
