import { AppError, ERROR_CODES, errorResponse } from "./security/errors.js";
import { assertTrustedSender } from "./security/senderGuard.js";
import { MESSAGE_TYPES, validateMessage } from "./security/schemas.js";
import { PROVIDERS } from "./security/limits.js";
import { getProviderPermissionStatus } from "./providerPermissions.js";
import { createProviderRequestGuard } from "./providerRequestGuard.js";

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertSuccessfulOptimizationResult(result) {
  if (
    !isPlainObject(result) ||
    result.status !== "optimized" ||
    result.aiOptimized !== true ||
    typeof result.optimizedPrompt !== "string" ||
    result.optimizedPrompt.trim().length === 0 ||
    typeof result.originalPrompt !== "string" ||
    typeof result.mode !== "string" ||
    !isPlainObject(result.providerResult) ||
    typeof result.providerResult.provider !== "string" ||
    !PROVIDERS.includes(result.providerResult.provider)
  ) {
    throw new AppError(ERROR_CODES.PROVIDER_RESPONSE_INVALID);
  }
}

export function createRouter({
  keyVault,
  settingsStore,
  permissionsApi,
  providers,
  promptOptimizer,
  historyStore,
  pageBridge,
  providerRequestGuard,
  runtimeId,
  extensionBaseUrl,
  allowedSenderPaths
}) {
  if (
    !keyVault ||
    !settingsStore ||
    typeof runtimeId !== "string" ||
    runtimeId.length === 0 ||
    typeof extensionBaseUrl !== "string" ||
    extensionBaseUrl.length === 0
  ) {
    throw new Error("Router dependencies are incomplete.");
  }

  const requestGuard =
    providerRequestGuard === undefined
      ? createProviderRequestGuard()
      : providerRequestGuard;
  if (!requestGuard || typeof requestGuard.run !== "function") {
    throw new Error("Router provider request guard is invalid.");
  }

  async function dispatch(type, payload) {
    switch (type) {
      case MESSAGE_TYPES.PING:
        return { pong: true };

      case MESSAGE_TYPES.KEYS_SET: {
        await keyVault.setKey(payload.provider, payload.apiKey);
        return {
          provider: payload.provider,
          configured: true
        };
      }

      case MESSAGE_TYPES.KEYS_STATUS:
        return {
          configured: await keyVault.getStatus()
        };

      case MESSAGE_TYPES.KEYS_CLEAR: {
        await keyVault.clearKey(payload.provider);
        return {
          provider: payload.provider,
          cleared: true
        };
      }

      case MESSAGE_TYPES.SETTINGS_GET:
        return settingsStore.getSettings();

      case MESSAGE_TYPES.SETTINGS_SET:
        return settingsStore.updateSettings(payload);

      case MESSAGE_TYPES.PROVIDER_PERMISSION_STATUS:
        return {
          granted: await getProviderPermissionStatus(permissionsApi)
        };

      case MESSAGE_TYPES.PROVIDER_STATUS: {
        const settings = await settingsStore.getSettings();
        return {
          selectedProvider: settings.selectedProvider ?? null,
          defaultMode: settings.defaultMode ?? "auto",
          historyEnabled: settings.historyEnabled === true,
          models: settings.providerModels ?? {},
          configured: await keyVault.getStatus(),
          granted: await getProviderPermissionStatus(permissionsApi)
        };
      }

      case MESSAGE_TYPES.PAGE_READ_PROMPT: {
        if (!pageBridge || typeof pageBridge.readActivePrompt !== "function") {
          throw new AppError(ERROR_CODES.PAGE_UNAVAILABLE);
        }
        return pageBridge.readActivePrompt(payload.tabId);
      }

      case MESSAGE_TYPES.PAGE_INSERT_PROMPT: {
        if (!pageBridge || typeof pageBridge.insertPrompt !== "function") {
          throw new AppError(ERROR_CODES.PAGE_UNAVAILABLE);
        }
        return pageBridge.insertPrompt(payload.tabId, payload.text);
      }

      case MESSAGE_TYPES.HISTORY_LIST: {
        if (!historyStore || typeof historyStore.listEntries !== "function") {
          throw new AppError(ERROR_CODES.STORAGE_ERROR);
        }
        return { entries: await historyStore.listEntries() };
      }

      case MESSAGE_TYPES.HISTORY_DELETE: {
        if (!historyStore || typeof historyStore.deleteEntry !== "function") {
          throw new AppError(ERROR_CODES.STORAGE_ERROR);
        }
        return { deleted: await historyStore.deleteEntry(payload.id) };
      }

      case MESSAGE_TYPES.HISTORY_CLEAR: {
        if (!historyStore || typeof historyStore.clearEntries !== "function") {
          throw new AppError(ERROR_CODES.STORAGE_ERROR);
        }
        await historyStore.clearEntries();
        return { cleared: true };
      }

      case MESSAGE_TYPES.PROVIDER_GENERATE: {
        if (!providers || typeof providers.generate !== "function") {
          throw new AppError(ERROR_CODES.INTERNAL_ERROR);
        }
        return requestGuard.run(() => providers.generate(payload));
      }

      case MESSAGE_TYPES.PROMPT_OPTIMIZE: {
        if (
          !promptOptimizer ||
          typeof promptOptimizer.optimize !== "function"
        ) {
          throw new AppError(ERROR_CODES.INTERNAL_ERROR);
        }
        const result = await requestGuard.run(() =>
          promptOptimizer.optimize(payload)
        );
        assertSuccessfulOptimizationResult(result);
        if (
          historyStore &&
          typeof historyStore.addEntry === "function"
        ) {
          const providerResult = result.providerResult;
          const providerRequest = result.providerRequest;
          const model =
            providerResult && typeof providerResult.model === "string"
              ? providerResult.model
              : isPlainObject(providerRequest) &&
                  typeof providerRequest.model === "string"
                ? providerRequest.model
                : null;
          try {
            await historyStore.addEntry({
              originalPrompt: result.originalPrompt,
              optimizedPrompt: result.optimizedPrompt,
              mode: result.mode,
              provider: providerResult.provider,
              model
            });
          } catch {
            // Local history failures must not discard a safe optimization result.
          }
        }
        return result;
      }

      default:
        throw new AppError(ERROR_CODES.UNKNOWN_MESSAGE_TYPE);
    }
  }

  async function handle(message, sender) {
    try {
      assertTrustedSender(sender, {
        runtimeId,
        extensionBaseUrl,
        allowedPaths: allowedSenderPaths
      });

      const { type, payload } = validateMessage(message);
      const data = await dispatch(type, payload);

      return {
        ok: true,
        data
      };
    } catch (error) {
      return errorResponse(error);
    }
  }

  return Object.freeze({
    handle
  });
}
