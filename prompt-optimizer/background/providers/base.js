import { AppError, ERROR_CODES } from "../security/errors.js";
import { PROVIDER_API_ORIGINS } from "../security/limits.js";
import { validatePromptText, validateProviderModelId } from "../security/schemas.js";
import { hasProviderPermission } from "../providerPermissions.js";
import { postProviderJson } from "./http.js";

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Shared provider adapter contract.
 *
 * Each adapter owns only request construction and response normalization.
 * Credential retrieval, permission checks, timeouts, redirect rejection, and
 * bounded response reads are centralized here so no provider can bypass them.
 */
export function createProviderAdapter({
  provider,
  defaultModel = null,
  buildRequest,
  normalizeResponse,
  keyVault,
  permissionsApi,
  fetchImpl,
  timeoutMs,
  maxResponseBytes
}) {
  if (
    typeof provider !== "string" ||
    typeof buildRequest !== "function" ||
    typeof normalizeResponse !== "function" ||
    !keyVault ||
    typeof keyVault.getKey !== "function" ||
    !Object.prototype.hasOwnProperty.call(PROVIDER_API_ORIGINS, provider)
  ) {
    throw new Error("Provider adapter dependencies are incomplete.");
  }

  const allowedOrigin = PROVIDER_API_ORIGINS[provider];
  const fallbackModel =
    defaultModel === undefined || defaultModel === null
      ? null
      : validateProviderModelId(provider, defaultModel);

  async function generate(request) {
    if (!isPlainObject(request)) {
      throw new AppError(ERROR_CODES.INVALID_PAYLOAD);
    }

    const prompt = validatePromptText(request.prompt);
    const requestedModel =
      request.model === undefined || request.model === null
        ? fallbackModel
        : request.model;
    if (requestedModel === null) {
      throw new AppError(
        ERROR_CODES.INVALID_PAYLOAD,
        "A model identifier is required for this provider."
      );
    }
    const model = validateProviderModelId(provider, requestedModel);

    const permissionGranted = await hasProviderPermission(
      permissionsApi,
      provider
    );
    if (!permissionGranted) {
      throw new AppError(ERROR_CODES.PERMISSION_MISSING);
    }

    const apiKey = await keyVault.getKey(provider);
    if (typeof apiKey !== "string" || apiKey.length === 0) {
      throw new AppError(ERROR_CODES.PROVIDER_NOT_CONFIGURED);
    }

    const built = buildRequest({ prompt, model, apiKey });
    const response = await postProviderJson({
      fetchImpl,
      url: built.url,
      allowedOrigin,
      headers: built.headers,
      body: built.body,
      timeoutMs,
      maxResponseBytes
    });

    return normalizeResponse({
      data: response.data,
      model,
      headers: response.headers
    });
  }

  return Object.freeze({
    provider,
    generate
  });
}
