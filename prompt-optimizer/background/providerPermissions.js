import {
  PROVIDERS,
  PROVIDER_PERMISSION_ORIGINS
} from "./security/limits.js";
import { AppError, ERROR_CODES } from "./security/errors.js";

export function isProvider(provider) {
  return typeof provider === "string" && PROVIDERS.includes(provider);
}

export function getProviderPermissionOrigin(provider) {
  if (!isProvider(provider)) {
    throw new AppError(ERROR_CODES.INVALID_PAYLOAD);
  }
  return PROVIDER_PERMISSION_ORIGINS[provider];
}

export async function hasProviderPermission(permissionsApi, provider) {
  const origin = getProviderPermissionOrigin(provider);

  if (!permissionsApi || typeof permissionsApi.contains !== "function") {
    return false;
  }

  try {
    return Boolean(
      await permissionsApi.contains({
        origins: [origin]
      })
    );
  } catch {
    return false;
  }
}

export async function getProviderPermissionStatus(permissionsApi) {
  const entries = await Promise.all(
    PROVIDERS.map(async (provider) => [
      provider,
      await hasProviderPermission(permissionsApi, provider)
    ])
  );

  return Object.fromEntries(entries);
}

/**
 * Call this from a trusted UI user-gesture handler (popup click), not from
 * a background message handler. It requests only the single provider origin.
 */
export async function requestProviderPermission(permissionsApi, provider) {
  const origin = getProviderPermissionOrigin(provider);

  if (!permissionsApi || typeof permissionsApi.request !== "function") {
    throw new AppError(
      ERROR_CODES.INTERNAL_ERROR,
      "Permission requests are unavailable."
    );
  }

  return Boolean(
    await permissionsApi.request({
      origins: [origin]
    })
  );
}
