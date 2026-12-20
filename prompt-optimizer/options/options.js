import { MODES, PROVIDERS } from "../background/security/limits.js";
import {
  validateApiKey,
  validateProviderModelId
} from "../background/security/schemas.js";
import { requestProviderPermission } from "../background/providerPermissions.js";

export const PROVIDER_LABELS = Object.freeze({
  openai: "OpenAI",
  gemini: "Gemini",
  anthropic: "Anthropic",
  openrouter: "OpenRouter"
});

const ERROR_MESSAGES = Object.freeze({
  PERMISSION_MISSING:
    "Grant provider permission before saving an API key or using AI optimization.",
  INVALID_PAYLOAD:
    "Check the field values and try again. API keys cannot contain spaces.",
  PROVIDER_NOT_CONFIGURED: "No API key is configured for this provider.",
  PROVIDER_AUTH_FAILED:
    "The provider rejected the API key. Check it and try again.",
  STORAGE_ERROR: "Extension storage is unavailable. Try again.",
  INTERNAL_ERROR: "Something went wrong. Try again."
});

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function providerLabel(provider) {
  return PROVIDER_LABELS[provider] || "Provider";
}

function setStatus(element, message, tone = "neutral") {
  element.textContent = message;
  if (!element || typeof element.setAttribute !== "function") {
    return;
  }
  if (tone === "neutral") {
    if (typeof element.removeAttribute === "function") {
      element.removeAttribute("data-tone");
    }
  } else {
    element.setAttribute("data-tone", tone);
  }
}

function safeMessage(response, fallback) {
  if (
    isObject(response) &&
    isObject(response.error) &&
    typeof response.error.code === "string"
  ) {
    return ERROR_MESSAGES[response.error.code] || fallback;
  }
  return fallback;
}

export function createOptionsController({
  document: doc,
  browserApi,
  confirm: confirmOverride
} = {}) {
  if (!doc || typeof doc.getElementById !== "function") {
    throw new Error("Options controller requires a document.");
  }

  const elementIds = [
    "options-provider-status",
    "provider-select",
    "model-input",
    "model-hint",
    "model-error",
    "save-provider-button",
    "provider-save-status",
    "permission-status",
    "grant-permission-button",
    "permission-status-message",
    "key-status",
    "api-key-input",
    "key-status-message",
    "save-key-button",
    "clear-key-button",
    "default-mode-select",
    "history-enabled",
    "save-preferences-button",
    "preferences-status"
  ];

  const elements = {};
  for (const id of elementIds) {
    const element = doc.getElementById(id);
    if (!element) {
      throw new Error(`Options element is missing: ${id}`);
    }
    elements[id] = element;
  }

  const confirmAction =
    typeof confirmOverride === "function"
      ? confirmOverride
      : typeof globalThis.confirm === "function"
        ? globalThis.confirm
        : () => true;

  const state = {
    providerStatus: null
  };

  async function send(type, payload = {}) {
    try {
      if (
        !browserApi ||
        !browserApi.runtime ||
        typeof browserApi.runtime.sendMessage !== "function"
      ) {
        return {
          ok: false,
          error: {
            code: "INTERNAL_ERROR",
            message: "The extension background is unavailable."
          }
        };
      }
      const response = await browserApi.runtime.sendMessage({
        type,
        payload
      });
      if (!isObject(response) || typeof response.ok !== "boolean") {
        return {
          ok: false,
          error: {
            code: "INTERNAL_ERROR",
            message: "The extension background returned an invalid response."
          }
        };
      }
      return response;
    } catch {
      return {
        ok: false,
        error: {
          code: "INTERNAL_ERROR",
          message: "The extension background could not be reached."
        }
      };
    }
  }

  function setModelError(message) {
    elements["model-error"].textContent = message;
    elements["model-error"].hidden = !message;
    if (typeof elements["model-input"].setAttribute === "function") {
      if (message) {
        elements["model-input"].setAttribute("aria-invalid", "true");
      } else if (typeof elements["model-input"].removeAttribute === "function") {
        elements["model-input"].removeAttribute("aria-invalid");
      }
    }
  }

  function updateModelHint() {
    const provider = elements["provider-select"].value;
    elements["model-input"].disabled = !provider;
    if (!provider) {
      elements["model-hint"].textContent =
        "Select a provider to configure a model.";
    } else if (provider === "openrouter") {
      elements["model-hint"].textContent =
        "Required for OpenRouter: use its namespaced model identifier, such as author/model.";
    } else {
      elements["model-hint"].textContent =
        "Optional. Leave blank to use the provider’s default model.";
    }
  }

  function updateView() {
    const status = state.providerStatus;
    const provider = elements["provider-select"].value;
    const configured = Boolean(
      status &&
        isObject(status.configured) &&
        provider &&
        status.configured[provider]
    );
    const granted = Boolean(
      status &&
        isObject(status.granted) &&
        provider &&
        status.granted[provider]
    );

    updateModelHint();
    elements["api-key-input"].disabled = !provider;
    elements["save-key-button"].disabled =
      !provider || elements["api-key-input"].value.length === 0;
    elements["clear-key-button"].disabled = !provider || !configured;

    if (!status) {
      setStatus(
        elements["options-provider-status"],
        "Provider status: temporarily unavailable.",
        "warning"
      );
      setStatus(
        elements["permission-status"],
        "Provider permission: status unavailable.",
        "warning"
      );
      setStatus(
        elements["key-status"],
        "API key: status unavailable.",
        "warning"
      );
      elements["grant-permission-button"].hidden = true;
      return;
    }

    if (!provider) {
      setStatus(
        elements["options-provider-status"],
        "Provider: not selected. Select an AI provider to optimize.",
        "neutral"
      );
      setStatus(
        elements["permission-status"],
        "Provider permission: no provider selected.",
        "neutral"
      );
      setStatus(
        elements["key-status"],
        "API key: no provider selected.",
        "neutral"
      );
      elements["grant-permission-button"].hidden = true;
      return;
    }

    const label = providerLabel(provider);
    if (!granted) {
      setStatus(
        elements["options-provider-status"],
        `${label}: permission required.`,
        "warning"
      );
      setStatus(
        elements["permission-status"],
        `Provider permission: required to contact ${label} directly.`,
        "warning"
      );
      elements["grant-permission-button"].hidden = false;
    } else {
      setStatus(
        elements["options-provider-status"],
        configured ? `${label}: configured.` : `${label}: API key missing.`,
        configured ? "success" : "warning"
      );
      setStatus(
        elements["permission-status"],
        "Provider permission: granted.",
        "success"
      );
      elements["grant-permission-button"].hidden = true;
    }

    setStatus(
      elements["key-status"],
      configured
        ? "API key: configured for this browser session."
        : "API key: not configured. Enter a key below when ready.",
      configured ? "success" : "neutral"
    );
  }

  function populateFromStatus(data) {
    state.providerStatus = data;
    elements["provider-select"].value =
      typeof data.selectedProvider === "string" &&
      PROVIDERS.includes(data.selectedProvider)
        ? data.selectedProvider
        : "";
    const provider = elements["provider-select"].value;
    const models = isObject(data.models) ? data.models : {};
    elements["model-input"].value =
      provider && typeof models[provider] === "string" ? models[provider] : "";
    elements["default-mode-select"].value =
      typeof data.defaultMode === "string" && MODES.includes(data.defaultMode)
        ? data.defaultMode
        : "auto";
    elements["history-enabled"].checked = data.historyEnabled === true;
    updateView();
  }

  async function refreshStatus() {
    const response = await send("PROVIDER_STATUS");
    if (response.ok && isObject(response.data)) {
      populateFromStatus(response.data);
      return;
    }
    state.providerStatus = null;
    updateView();
  }

  function onProviderChange() {
    const provider = elements["provider-select"].value;
    const models =
      state.providerStatus && isObject(state.providerStatus.models)
        ? state.providerStatus.models
        : {};
    elements["model-input"].value =
      provider && typeof models[provider] === "string" ? models[provider] : "";
    elements["api-key-input"].value = "";
    setModelError("");
    setStatus(elements["provider-save-status"], "", "neutral");
    setStatus(elements["key-status-message"], "", "neutral");
    setStatus(elements["permission-status-message"], "", "neutral");
    updateView();
  }

  function validateModelSelection(provider) {
    if (!provider) {
      return { valid: true, model: null };
    }
    const model = elements["model-input"].value.trim();
    elements["model-input"].value = model;
    setModelError("");
    if (model.length === 0) {
      if (provider === "openrouter") {
        setModelError(
          "OpenRouter requires a namespaced model identifier, such as author/model."
        );
        return { valid: false, model: null };
      }
      return { valid: true, model: null };
    }
    try {
      return {
        valid: true,
        model: validateProviderModelId(provider, model)
      };
    } catch {
      setModelError(
        provider === "openrouter"
          ? "Use an OpenRouter model identifier in the form author/model."
          : "Use a valid model identifier with letters, numbers, dots, underscores, or hyphens."
      );
      return { valid: false, model: null };
    }
  }

  async function saveProviderSettings() {
    const provider = elements["provider-select"].value || null;
    const selection = validateModelSelection(provider);
    if (!selection.valid) {
      return;
    }

    const payload = { selectedProvider: provider };
    if (provider) {
      payload.providerModels = { [provider]: selection.model };
    }
    const response = await send("SETTINGS_SET", payload);
    if (!response.ok) {
      setStatus(
        elements["provider-save-status"],
        safeMessage(response, "Provider settings could not be saved."),
        "error"
      );
      return;
    }

    if (state.providerStatus) {
      state.providerStatus.selectedProvider = provider;
      if (provider) {
        state.providerStatus.models = {
          ...(isObject(state.providerStatus.models)
            ? state.providerStatus.models
            : {}),
          [provider]: selection.model
        };
      }
    }
    updateView();
    setStatus(
      elements["provider-save-status"],
      provider
        ? `Saved ${providerLabel(provider)} as the selected provider.`
        : "Provider selection cleared. Select a provider before optimizing.",
      "success"
    );
  }

  async function requestPermission() {
    const provider = elements["provider-select"].value;
    if (!provider) {
      return;
    }
    const label = providerLabel(provider);
    setStatus(
      elements["permission-status-message"],
      `Requesting permission to contact ${label}…`,
      "neutral"
    );
    try {
      const granted = await requestProviderPermission(
        browserApi && browserApi.permissions,
        provider
      );
      if (state.providerStatus) {
        state.providerStatus.granted = {
          ...(isObject(state.providerStatus.granted)
            ? state.providerStatus.granted
            : {}),
          [provider]: granted
        };
      }
      updateView();
      setStatus(
        elements["permission-status-message"],
        granted
          ? `Provider permission granted for ${label}.`
          : `Permission was not granted for ${label}. You can try again when ready.`,
        granted ? "success" : "warning"
      );
    } catch {
      updateView();
      setStatus(
        elements["permission-status-message"],
        `Permission could not be requested for ${label}.`,
        "error"
      );
    }
  }

  async function saveApiKey() {
    const provider = elements["provider-select"].value;
    if (!provider) {
      setStatus(
        elements["key-status-message"],
        "Select a provider before saving an API key.",
        "warning"
      );
      return;
    }
    let apiKey;
    try {
      apiKey = validateApiKey(elements["api-key-input"].value);
    } catch {
      setStatus(
        elements["key-status-message"],
        "Enter a valid API key without spaces.",
        "error"
      );
      return;
    }

    const granted = Boolean(
      state.providerStatus &&
        isObject(state.providerStatus.granted) &&
        state.providerStatus.granted[provider]
    );
    if (state.providerStatus && !granted) {
      setStatus(
        elements["key-status-message"],
        `Grant provider permission before saving an API key for ${providerLabel(
          provider
        )}.`,
        "warning"
      );
      return;
    }

    const response = await send("KEYS_SET", { provider, apiKey });
    if (!response.ok) {
      setStatus(
        elements["key-status-message"],
        safeMessage(response, "The API key could not be saved."),
        "error"
      );
      return;
    }

    elements["api-key-input"].value = "";
    if (state.providerStatus) {
      state.providerStatus.configured = {
        ...(isObject(state.providerStatus.configured)
          ? state.providerStatus.configured
          : {}),
        [provider]: true
      };
    }
    updateView();
    setStatus(
      elements["key-status-message"],
      `API key saved for this browser session. It will need to be entered again after restarting Firefox.`,
      "success"
    );
  }

  async function clearApiKey() {
    const provider = elements["provider-select"].value;
    if (!provider) {
      return;
    }
    if (
      !confirmAction(
        `Clear the session API key for ${providerLabel(provider)}?`
      )
    ) {
      return;
    }
    const response = await send("KEYS_CLEAR", { provider });
    if (!response.ok) {
      setStatus(
        elements["key-status-message"],
        safeMessage(response, "The API key could not be cleared."),
        "error"
      );
      return;
    }
    elements["api-key-input"].value = "";
    if (state.providerStatus) {
      state.providerStatus.configured = {
        ...(isObject(state.providerStatus.configured)
          ? state.providerStatus.configured
          : {}),
        [provider]: false
      };
    }
    updateView();
    setStatus(
      elements["key-status-message"],
      `API key cleared for ${providerLabel(provider)}.`,
      "success"
    );
  }

  async function savePreferences() {
    const response = await send("SETTINGS_SET", {
      defaultMode: elements["default-mode-select"].value,
      historyEnabled: elements["history-enabled"].checked
    });
    if (!response.ok) {
      setStatus(
        elements["preferences-status"],
        safeMessage(response, "Preferences could not be saved."),
        "error"
      );
      return;
    }
    const historyEnabled = elements["history-enabled"].checked;
    if (state.providerStatus) {
      state.providerStatus.defaultMode = elements["default-mode-select"].value;
      state.providerStatus.historyEnabled = historyEnabled;
    }
    setStatus(
      elements["preferences-status"],
      historyEnabled
        ? "Preferences saved. History is enabled with 30-day local retention."
        : "Preferences saved. History is disabled; no new entries will be saved.",
      "success"
    );
  }

  function bindEvents() {
    elements["provider-select"].addEventListener(
      "change",
      onProviderChange
    );
    elements["save-provider-button"].addEventListener(
      "click",
      saveProviderSettings
    );
    elements["grant-permission-button"].addEventListener(
      "click",
      requestPermission
    );
    elements["api-key-input"].addEventListener("input", updateView);
    elements["save-key-button"].addEventListener("click", saveApiKey);
    elements["clear-key-button"].addEventListener("click", clearApiKey);
    elements["save-preferences-button"].addEventListener(
      "click",
      savePreferences
    );
  }

  async function init() {
    bindEvents();
    elements["history-enabled"].checked = false;
    updateView();
    await refreshStatus();
  }

  return Object.freeze({
    init,
    send,
    state,
    elements,
    refreshStatus,
    onProviderChange,
    saveProviderSettings,
    requestPermission,
    saveApiKey,
    clearApiKey,
    savePreferences,
    updateView
  });
}

if (typeof document !== "undefined" && typeof document.getElementById === "function") {
  const root = document.getElementById("options-app");
  if (root) {
    const browserApi = globalThis.browser || globalThis.chrome;
    if (browserApi && browserApi.runtime) {
      const controller = createOptionsController({
        document,
        browserApi,
        confirm: globalThis.confirm
      });
      controller.init().catch(() => {});
    }
  }
}
