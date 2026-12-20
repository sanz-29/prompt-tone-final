import { createKeyVault } from "./keyVault.js";
import { createSettingsStore } from "./settingsStore.js";
import { createHistoryStore } from "./historyStore.js";
import { createPageBridge } from "./pageBridge.js";
import { createRouter } from "./router.js";
import { createProviderRequestGuard } from "./providerRequestGuard.js";
import { createProviders } from "./providers/index.js";
import { createPromptOptimizer } from "./prompt/optimizer.js";

function getDefaultFetch() {
  return typeof globalThis.fetch === "function"
    ? globalThis.fetch.bind(globalThis)
    : null;
}

/**
 * Build the background dependency graph. Kept separate from auto-bootstrap so
 * it can be unit-tested without a browser global. Tests may inject fetchImpl
 * so provider integration never performs live network requests.
 */
export function createBackground(api, options = {}) {
  if (
    !api ||
    !api.runtime ||
    typeof api.runtime.id !== "string" ||
    typeof api.runtime.getURL !== "function"
  ) {
    throw new Error("Background requires a runtime API.");
  }

  if (!api.storage || !api.storage.session || !api.storage.local) {
    throw new Error("Background requires session and local storage areas.");
  }

  const extensionBaseUrl = api.runtime.getURL("");
  const keyVault = createKeyVault({
    storageArea: api.storage.session,
    permissionsApi: api.permissions
  });
  const settingsStore = createSettingsStore({
    storageArea: api.storage.local
  });
  const historyStore = createHistoryStore({
    storageArea: api.storage.local,
    settingsStore,
    now: options.now
  });
  const providerRequestGuard =
    options.providerRequestGuard ??
    createProviderRequestGuard({
      storageArea: api.storage.session,
      now: options.now
    });
  const pageBridge = createPageBridge({
    tabs: api.tabs
  });
  const fetchImpl =
    options.fetchImpl === undefined ? getDefaultFetch() : options.fetchImpl;
  const providers = createProviders({
    fetchImpl,
    keyVault,
    permissionsApi: api.permissions
  });
  const promptOptimizer = createPromptOptimizer({
    providers,
    settingsStore
  });
  const router = createRouter({
    keyVault,
    settingsStore,
    permissionsApi: api.permissions,
    providers,
    promptOptimizer,
    historyStore,
    providerRequestGuard,
    pageBridge,
    runtimeId: api.runtime.id,
    extensionBaseUrl
  });

  return Object.freeze({
    keyVault,
    settingsStore,
    providers,
    promptOptimizer,
    historyStore,
    providerRequestGuard,
    pageBridge,
    router,
    extensionBaseUrl
  });
}

/**
 * Register event-page listeners synchronously so Firefox can wake a suspended
 * event page for runtime messages. All state lives in storage, not in memory.
 */
export function installBackground(api, options = {}) {
  const background = createBackground(api, options);

  api.runtime.onMessage.addListener((message, sender) =>
    background.router.handle(message, sender)
  );

  background.keyVault.hardenSessionStorage().catch(() => {
    // Individual storage operations fail closed with STORAGE_ERROR.
  });

  return background;
}

const browserApi = globalThis.browser;

if (
  browserApi &&
  browserApi.runtime &&
  browserApi.runtime.id &&
  browserApi.runtime.onMessage &&
  typeof browserApi.runtime.onMessage.addListener === "function"
) {
  installBackground(browserApi);
}
