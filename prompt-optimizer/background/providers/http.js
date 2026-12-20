import { AppError, ERROR_CODES } from "../security/errors.js";
import { LIMITS } from "../security/limits.js";

const HTTPS_PROTOCOL = "https:";

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Read a response header from either a Headers instance or a plain object.
 * Header lookups are case-insensitive so provider casing differences cannot
 * change behaviour.
 */
export function readResponseHeader(headers, name) {
  if (!headers || typeof headers !== "object") {
    return null;
  }

  if (typeof headers.get === "function") {
    const value = headers.get(name);
    return typeof value === "string" ? value : null;
  }

  const target = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === target) {
      const value = headers[key];
      return typeof value === "string" ? value : null;
    }
  }

  return null;
}

/**
 * Provider requests may only target a fixed HTTPS origin with no query or
 * fragment. Endpoints are constants, but this check makes an accidental
 * caller-supplied URL fail closed instead of becoming an exfiltration path.
 */
function assertFixedEndpoint(url, allowedOrigin) {
  if (typeof url !== "string" || typeof allowedOrigin !== "string") {
    throw new AppError(ERROR_CODES.INTERNAL_ERROR);
  }

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new AppError(ERROR_CODES.INTERNAL_ERROR);
  }

  if (
    parsed.protocol !== HTTPS_PROTOCOL ||
    parsed.origin !== allowedOrigin ||
    parsed.username.length > 0 ||
    parsed.password.length > 0 ||
    parsed.search.length > 0 ||
    parsed.hash.length > 0
  ) {
    throw new AppError(ERROR_CODES.INTERNAL_ERROR);
  }

  return parsed.toString();
}

function decodeBytes(bytes) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new AppError(ERROR_CODES.PROVIDER_RESPONSE_INVALID);
  }
}

async function readStreamBody(response, maxBytes) {
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (!(value instanceof Uint8Array)) {
        throw new AppError(ERROR_CODES.PROVIDER_RESPONSE_INVALID);
      }
      total += value.byteLength;
      if (total > maxBytes) {
        throw new AppError(ERROR_CODES.PROVIDER_RESPONSE_TOO_LARGE);
      }
      chunks.push(value);
    }
  } finally {
    if (typeof reader.cancel === "function") {
      try {
        await reader.cancel();
      } catch {
        // Cancelling an already-finished stream is harmless.
      }
    }
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return decodeBytes(merged);
}

async function readBoundedBody(response, maxBytes) {
  if (
    response.body &&
    typeof response.body.getReader === "function"
  ) {
    return readStreamBody(response, maxBytes);
  }

  if (typeof response.arrayBuffer === "function") {
    const buffer = await response.arrayBuffer();
    if (!(buffer instanceof ArrayBuffer)) {
      throw new AppError(ERROR_CODES.PROVIDER_RESPONSE_INVALID);
    }
    if (buffer.byteLength > maxBytes) {
      throw new AppError(ERROR_CODES.PROVIDER_RESPONSE_TOO_LARGE);
    }
    return decodeBytes(new Uint8Array(buffer));
  }

  if (typeof response.text === "function") {
    const text = await response.text();
    if (typeof text !== "string") {
      throw new AppError(ERROR_CODES.PROVIDER_RESPONSE_INVALID);
    }
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      throw new AppError(ERROR_CODES.PROVIDER_RESPONSE_TOO_LARGE);
    }
    return text;
  }

  throw new AppError(ERROR_CODES.PROVIDER_RESPONSE_INVALID);
}

function mapHttpStatus(status) {
  if (status === 401 || status === 403) {
    return new AppError(ERROR_CODES.PROVIDER_AUTH_FAILED);
  }
  if (status === 429) {
    return new AppError(ERROR_CODES.PROVIDER_RATE_LIMITED);
  }
  if (status === 408) {
    return new AppError(ERROR_CODES.PROVIDER_TIMEOUT);
  }
  return new AppError(ERROR_CODES.PROVIDER_REQUEST_FAILED);
}

/**
 * POST JSON to a fixed provider endpoint and return only the bounded, parsed
 * JSON body. Raw response objects, headers, and provider error bodies never
 * leave this module.
 */
export async function postProviderJson({
  fetchImpl,
  url,
  allowedOrigin,
  headers,
  body,
  timeoutMs = LIMITS.PROVIDER_TIMEOUT_MS,
  maxResponseBytes = LIMITS.MAX_PROVIDER_RESPONSE_BYTES
}) {
  if (typeof fetchImpl !== "function") {
    throw new AppError(ERROR_CODES.INTERNAL_ERROR);
  }
  if (!isPlainObject(headers) || !isPlainObject(body)) {
    throw new AppError(ERROR_CODES.INTERNAL_ERROR);
  }

  const endpoint = assertFixedEndpoint(url, allowedOrigin);
  const effectiveTimeout =
    Number.isInteger(timeoutMs) && timeoutMs > 0
      ? timeoutMs
      : LIMITS.PROVIDER_TIMEOUT_MS;
  const effectiveMaxBytes =
    Number.isInteger(maxResponseBytes) && maxResponseBytes > 0
      ? maxResponseBytes
      : LIMITS.MAX_PROVIDER_RESPONSE_BYTES;

  let serialized;
  try {
    serialized = JSON.stringify(body);
  } catch {
    throw new AppError(ERROR_CODES.INTERNAL_ERROR);
  }
  if (typeof serialized !== "string") {
    throw new AppError(ERROR_CODES.INTERNAL_ERROR);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), effectiveTimeout);

  try {
    let response;
    try {
      response = await fetchImpl(endpoint, {
        method: "POST",
        headers,
        body: serialized,
        redirect: "error",
        credentials: "omit",
        cache: "no-store",
        referrerPolicy: "no-referrer",
        signal: controller.signal
      });
    } catch {
      if (controller.signal.aborted) {
        throw new AppError(ERROR_CODES.PROVIDER_TIMEOUT);
      }
      throw new AppError(ERROR_CODES.PROVIDER_REQUEST_FAILED);
    }

    if (controller.signal.aborted) {
      throw new AppError(ERROR_CODES.PROVIDER_TIMEOUT);
    }

    if (!response || typeof response !== "object") {
      throw new AppError(ERROR_CODES.PROVIDER_RESPONSE_INVALID);
    }
    if (response.redirected === true || response.type === "opaqueredirect") {
      throw new AppError(ERROR_CODES.PROVIDER_REQUEST_FAILED);
    }

    const status = response.status;
    if (!Number.isInteger(status) || status < 100 || status > 599) {
      throw new AppError(ERROR_CODES.PROVIDER_RESPONSE_INVALID);
    }

    if (status < 200 || status >= 300) {
      // Never read or size-limit-check an error body: map status first so a
      // misleading Content-Length cannot change the safe fallback/error code.
      throw mapHttpStatus(status);
    }

    const declaredLength = readResponseHeader(
      response.headers,
      "content-length"
    );
    if (declaredLength !== null && /^\d+$/.test(declaredLength.trim())) {
      if (Number(declaredLength.trim()) > effectiveMaxBytes) {
        throw new AppError(ERROR_CODES.PROVIDER_RESPONSE_TOO_LARGE);
      }
    }

    const text = await readBoundedBody(response, effectiveMaxBytes);
    if (controller.signal.aborted) {
      throw new AppError(ERROR_CODES.PROVIDER_TIMEOUT);
    }
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new AppError(ERROR_CODES.PROVIDER_RESPONSE_INVALID);
    }
    if (!isPlainObject(data)) {
      throw new AppError(ERROR_CODES.PROVIDER_RESPONSE_INVALID);
    }

    return {
      status,
      headers: response.headers ?? null,
      data
    };
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    if (controller.signal.aborted) {
      throw new AppError(ERROR_CODES.PROVIDER_TIMEOUT);
    }
    throw new AppError(ERROR_CODES.PROVIDER_REQUEST_FAILED);
  } finally {
    clearTimeout(timer);
  }
}
