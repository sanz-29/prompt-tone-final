import { AppError, ERROR_CODES } from "../security/errors.js";
import { LIMITS, PROVIDERS } from "../security/limits.js";
import { validateProviderModelId } from "../security/schemas.js";

const RESULT_KEYS = Object.freeze([
  "provider",
  "model",
  "text",
  "usage",
  "requestId"
]);
const USAGE_KEYS = Object.freeze(["inputTokens", "outputTokens", "totalTokens"]);
const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]+$/;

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

function invalidResponse() {
  return new AppError(ERROR_CODES.PROVIDER_RESPONSE_INVALID);
}

function assertExactKeys(object, expected) {
  const keys = Object.keys(object);
  if (
    keys.length !== expected.length ||
    keys.some((key) => !expected.includes(key))
  ) {
    throw invalidResponse();
  }
}

function normalizeUsage(usage) {
  if (!isPlainObject(usage)) {
    throw invalidResponse();
  }
  assertExactKeys(usage, USAGE_KEYS);

  const normalized = {};
  for (const key of USAGE_KEYS) {
    if (!hasOwn(usage, key)) {
      throw invalidResponse();
    }
    const value = usage[key];
    if (
      value !== null &&
      !(Number.isSafeInteger(value) && value >= 0)
    ) {
      throw invalidResponse();
    }
    normalized[key] = value;
  }
  return Object.freeze(normalized);
}

/**
 * Validate the normalized provider contract and return a defensive copy.
 * Provider text remains untrusted plain text; it is never evaluated or
 * converted to HTML or coerced from another type.
 */
export function normalizeProviderResult(result, { expectedProvider } = {}) {
  if (!isPlainObject(result)) {
    throw invalidResponse();
  }
  assertExactKeys(result, RESULT_KEYS);

  if (
    typeof result.provider !== "string" ||
    !PROVIDERS.includes(result.provider)
  ) {
    throw invalidResponse();
  }
  if (
    expectedProvider !== undefined &&
    result.provider !== expectedProvider
  ) {
    throw invalidResponse();
  }

  let model;
  try {
    model = validateProviderModelId(result.provider, result.model);
  } catch {
    throw invalidResponse();
  }

  if (typeof result.text !== "string") {
    throw invalidResponse();
  }
  const text = result.text.trim();
  if (text.length === 0) {
    throw invalidResponse();
  }
  if (text.length > LIMITS.MAX_OUTPUT_LENGTH) {
    throw new AppError(ERROR_CODES.PROVIDER_RESPONSE_TOO_LARGE);
  }

  const usage = normalizeUsage(result.usage);

  const { requestId } = result;
  if (
    requestId !== null &&
    (typeof requestId !== "string" ||
      requestId.length === 0 ||
      requestId.length > LIMITS.MAX_REQUEST_ID_LENGTH ||
      !REQUEST_ID_PATTERN.test(requestId))
  ) {
    throw invalidResponse();
  }

  return Object.freeze({
    provider: result.provider,
    model,
    text,
    usage,
    requestId
  });
}
