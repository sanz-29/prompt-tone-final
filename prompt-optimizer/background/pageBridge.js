import {
  LIMITS,
  SITE_ADAPTER_HOSTNAMES
} from "./security/limits.js";
import { AppError, ERROR_CODES } from "./security/errors.js";

export const CONTENT_MESSAGE_TYPES = Object.freeze({
  READ_PROMPT: "PT_READ_PROMPT",
  INSERT_PROMPT: "PT_INSERT_PROMPT"
});

const ALLOWED_CONTENT_ERROR_CODES = new Set([
  ERROR_CODES.SITE_UNSUPPORTED,
  ERROR_CODES.EDITOR_NOT_FOUND,
  ERROR_CODES.INVALID_PAYLOAD,
  ERROR_CODES.INSERT_FAILED
]);

const ALLOWED_INSERT_METHODS = new Set([
  "textarea-native-setter",
  "selection-exec-command",
  "text-node-fallback",
  "text-content-fallback"
]);

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasExactKeys(object, expectedKeys) {
  if (!isPlainObject(object)) {
    return false;
  }
  const keys = Object.keys(object);
  return (
    keys.length === expectedKeys.length &&
    expectedKeys.every((key) =>
      Object.prototype.hasOwnProperty.call(object, key)
    )
  );
}

function throwSafeContentError(response) {
  if (
    isPlainObject(response) &&
    response.ok === false &&
    isPlainObject(response.error) &&
    ALLOWED_CONTENT_ERROR_CODES.has(response.error.code)
  ) {
    throw new AppError(response.error.code);
  }
  throw new AppError(ERROR_CODES.CONTENT_UNAVAILABLE);
}

/**
 * Background-mediated bridge to content scripts. Content scripts never call
 * the router directly; only trusted extension pages can request these routes.
 * The bridge verifies the tab URL against the fixed supported-site allowlist
 * before sending any message to a tab.
 */
export function createPageBridge({ tabs } = {}) {
  async function getSupportedTab(tabId) {
    if (
      !tabs ||
      typeof tabs.get !== "function" ||
      typeof tabs.sendMessage !== "function"
    ) {
      throw new AppError(ERROR_CODES.PAGE_UNAVAILABLE);
    }

    let tab;
    try {
      tab = await tabs.get(tabId);
    } catch {
      throw new AppError(ERROR_CODES.PAGE_UNAVAILABLE);
    }

    if (!tab || typeof tab.url !== "string") {
      throw new AppError(ERROR_CODES.PAGE_UNAVAILABLE);
    }

    let parsed;
    try {
      parsed = new URL(tab.url);
    } catch {
      throw new AppError(ERROR_CODES.SITE_UNSUPPORTED);
    }

    if (
      parsed.protocol !== "https:" ||
      parsed.port !== "" ||
      parsed.username !== "" ||
      parsed.password !== ""
    ) {
      throw new AppError(ERROR_CODES.SITE_UNSUPPORTED);
    }

    const hostname = parsed.hostname.toLowerCase();
    if (!Object.prototype.hasOwnProperty.call(SITE_ADAPTER_HOSTNAMES, hostname)) {
      throw new AppError(ERROR_CODES.SITE_UNSUPPORTED);
    }

    return {
      tabId,
      site: SITE_ADAPTER_HOSTNAMES[hostname]
    };
  }

  async function sendToTab(tabId, message) {
    const target = await getSupportedTab(tabId);
    let response;
    try {
      response = await tabs.sendMessage(tabId, message);
    } catch {
      throw new AppError(ERROR_CODES.CONTENT_UNAVAILABLE);
    }
    if (!isPlainObject(response) || response.ok !== true) {
      throwSafeContentError(response);
    }
    return { target, data: response.data };
  }

  async function readActivePrompt(tabId) {
    const { target, data } = await sendToTab(tabId, {
      type: CONTENT_MESSAGE_TYPES.READ_PROMPT,
      payload: {}
    });

    if (
      !hasExactKeys(data, ["site", "prompt"]) ||
      data.site !== target.site ||
      typeof data.prompt !== "string" ||
      data.prompt.length > LIMITS.MAX_PROMPT_LENGTH
    ) {
      throw new AppError(ERROR_CODES.CONTENT_UNAVAILABLE);
    }

    return {
      site: data.site,
      prompt: data.prompt
    };
  }

  async function insertPrompt(tabId, text) {
    if (
      typeof text !== "string" ||
      text.trim().length === 0 ||
      text.length > LIMITS.MAX_OUTPUT_LENGTH
    ) {
      throw new AppError(ERROR_CODES.INVALID_PAYLOAD);
    }

    const { target, data } = await sendToTab(tabId, {
      type: CONTENT_MESSAGE_TYPES.INSERT_PROMPT,
      payload: { text }
    });

    if (
      !hasExactKeys(data, ["site", "inserted", "method"]) ||
      data.site !== target.site ||
      data.inserted !== true ||
      typeof data.method !== "string" ||
      !ALLOWED_INSERT_METHODS.has(data.method)
    ) {
      throw new AppError(ERROR_CODES.CONTENT_UNAVAILABLE);
    }

    return {
      site: data.site,
      inserted: true,
      method: data.method
    };
  }

  return Object.freeze({
    readActivePrompt,
    insertPrompt
  });
}
