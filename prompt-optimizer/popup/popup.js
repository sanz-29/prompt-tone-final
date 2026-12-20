import { LIMITS, MODES, PROVIDERS } from "../background/security/limits.js";
import {
  validatePromptText,
  validateProviderModelId
} from "../background/security/schemas.js";
import { requestProviderPermission } from "../background/providerPermissions.js";

export const PROVIDER_LABELS = Object.freeze({
  openai: "OpenAI",
  gemini: "Gemini",
  anthropic: "Anthropic",
  openrouter: "OpenRouter"
});

export const MODE_LABELS = Object.freeze({
  auto: "Auto",
  general: "General",
  coding: "Coding",
  learning: "Learning",
  research: "Research",
  business: "Business",
  creative: "Creative"
});

const SITE_LABELS = Object.freeze({
  chatgpt: "ChatGPT",
  gemini: "Gemini",
  claude: "Claude"
});

const ERROR_MESSAGES = Object.freeze({
  SITE_UNSUPPORTED:
    "This website is not supported. Open ChatGPT, Gemini, or Claude and try again.",
  EDITOR_NOT_FOUND:
    "No supported prompt editor was found. Reload the page and try again.",
  CONTENT_UNAVAILABLE:
    "The page integration is not available. Reload the page and try again.",
  PAGE_UNAVAILABLE: "The active page is unavailable.",
  PROVIDER_REQUIRED: "Select an AI provider before optimizing.",
  PERMISSION_MISSING:
    "Provider permission is required. Allow provider access, then try again.",
  PROVIDER_NOT_CONFIGURED:
    "No API key is configured for this provider. Add an API key in Settings, then try again.",
  PROVIDER_AUTH_FAILED:
    "The provider rejected the API key. Update it in Settings, then try again.",
  PROVIDER_TIMEOUT: "The provider request timed out. Try again.",
  PROVIDER_RATE_LIMITED:
    "The provider rate limit was reached. Try again later.",
  PROVIDER_REQUEST_IN_FLIGHT:
    "A provider request is already running. Wait for it to finish.",
  PROVIDER_REQUEST_COOLDOWN:
    "Please wait a few seconds before trying the provider again.",
  PROVIDER_SESSION_LIMIT:
    "This browser session reached the provider request limit. Restart Firefox to reset it.",
  PROVIDER_REQUEST_FAILED:
    "The provider request failed. Check your connection and try again.",
  PROVIDER_RESPONSE_INVALID:
    "The provider returned an invalid response. Try again.",
  PROVIDER_RESPONSE_TOO_LARGE:
    "The provider response was too large. Try again.",
  INVALID_PAYLOAD:
    "The request was invalid. Check the prompt and model fields.",
  MESSAGE_TOO_LARGE:
    "The request is too large. Shorten the prompt or model fields and try again.",
  STORAGE_ERROR: "Extension storage is unavailable. Try again.",
  INTERNAL_ERROR: "Something went wrong. Try again."
});

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function providerLabel(provider) {
  return PROVIDER_LABELS[provider] || "Provider";
}

function modeLabel(mode) {
  return MODE_LABELS[mode] || "General";
}

function siteLabel(site) {
  return SITE_LABELS[site] || "supported page";
}

function truncate(value, maxLength) {
  const normalized = String(value || "").replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLength) {
    return normalized;
  }
  return `${normalized.slice(0, maxLength - 1)}…`;
}

function formatTimestamp(timestamp) {
  try {
    return new Date(timestamp).toLocaleString();
  } catch {
    return "Unknown time";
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

async function copyText(text, doc, windowApi, clipboardOverride) {
  const clipboard =
    clipboardOverride ||
    (windowApi &&
      windowApi.navigator &&
      windowApi.navigator.clipboard) ||
    (typeof navigator !== "undefined" ? navigator.clipboard : null);

  if (clipboard && typeof clipboard.writeText === "function") {
    await clipboard.writeText(text);
    return true;
  }

  if (
    doc &&
    typeof doc.createElement === "function" &&
    typeof doc.execCommand === "function" &&
    doc.body &&
    typeof doc.body.appendChild === "function"
  ) {
    const textarea = doc.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.setAttribute("aria-hidden", "true");
    doc.body.appendChild(textarea);
    if (typeof textarea.focus === "function") {
      textarea.focus();
    }
    if (typeof textarea.select === "function") {
      textarea.select();
    }
    let copied = false;
    try {
      copied = doc.execCommand("copy") === true;
    } finally {
      if (typeof textarea.remove === "function") {
        textarea.remove();
      }
    }
    if (copied) {
      return true;
    }
  }

  throw new Error("copy failed");
}

export function createPopupController({
  document: doc,
  browserApi,
  windowApi,
  clipboard,
  confirm: confirmOverride
} = {}) {
  if (!doc || typeof doc.getElementById !== "function") {
    throw new Error("Popup controller requires a document.");
  }

  const elementIds = [
    "provider-status",
    "site-status",
    "load-page-button",
    "editor-view",
    "optimize-form",
    "prompt-input",
    "clear-prompt-button",
    "char-count",
    "prompt-help",
    "prompt-error",
    "mode-select",
    "mode-hint",
    "provider-select",
    "provider-hint",
    "model-field",
    "model-input",
    "model-hint",
    "model-error",
    "key-status",
    "permission-status",
    "grant-permission-button",
    "open-settings-button",
    "optimize-status",
    "optimize-button",
    "optimize-button-label",
    "optimize-spinner",
    "settings-button",
    "result-view",
    "result-status",
    "result-meta",
    "result-output",
    "result-note",
    "result-action-status",
    "copy-result-button",
    "insert-result-button",
    "optimize-again-button",
    "edit-again-button",
    "history-enabled",
    "history-status",
    "history-list",
    "history-empty",
    "history-count",
    "clear-history-button"
  ];

  const elements = {};
  for (const id of elementIds) {
    const element = doc.getElementById(id);
    if (!element) {
      throw new Error(`Popup element is missing: ${id}`);
    }
    elements[id] = element;
  }

  const confirmAction =
    typeof confirmOverride === "function"
      ? confirmOverride
      : typeof windowApi?.confirm === "function"
        ? windowApi.confirm.bind(windowApi)
        : () => true;

  const state = {
    activeTabId: null,
    activeSite: null,
    siteUnsupported: false,
    result: null,
    optimizing: false,
    loadingPage: false,
    userEditedPrompt: false,
    providerStatus: null,
    historyEntries: []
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

  function updateCharCount() {
    const length = elements["prompt-input"].value.length;
    elements["char-count"].textContent = `${length.toLocaleString(
      "en-US"
    )} / ${LIMITS.MAX_PROMPT_LENGTH.toLocaleString("en-US")}`;
  }

  function setPromptError(message) {
    elements["prompt-error"].textContent = message;
    elements["prompt-error"].hidden = !message;
    if (typeof elements["prompt-input"].setAttribute === "function") {
      if (message) {
        elements["prompt-input"].setAttribute("aria-invalid", "true");
      } else if (typeof elements["prompt-input"].removeAttribute === "function") {
        elements["prompt-input"].removeAttribute("aria-invalid");
      }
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

  function updateOptimizeAvailability() {
    const promptEmpty = elements["prompt-input"].value.trim().length === 0;
    elements["optimize-button"].disabled =
      state.optimizing || promptEmpty;
  }

  function setLoading(isLoading) {
    state.optimizing = isLoading;
    elements["optimize-button-label"].textContent = isLoading
      ? "Optimizing…"
      : "Optimize with AI";
    elements["optimize-spinner"].hidden = !isLoading;
    elements["optimize-again-button"].disabled = isLoading;
    elements["optimize-button"].disabled = isLoading;
    if (typeof elements["optimize-form"].setAttribute === "function") {
      elements["optimize-form"].setAttribute(
        "aria-busy",
        isLoading ? "true" : "false"
      );
    }
    if (!isLoading) {
      updateOptimizeAvailability();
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

  function updateProviderStatusView() {
    const status = state.providerStatus;
    const provider = elements["provider-select"].value;

    if (!status) {
      setStatus(
        elements["provider-status"],
        "Provider status: temporarily unavailable. Open Settings to configure a provider.",
        "warning"
      );
      setStatus(
        elements["key-status"],
        "API key: status unavailable.",
        "warning"
      );
      setStatus(
        elements["permission-status"],
        "Provider permission: status unavailable.",
        "warning"
      );
      elements["grant-permission-button"].hidden = true;
      return;
    }

    if (!provider) {
      setStatus(
        elements["provider-status"],
        "Provider: not selected. Select an AI provider to optimize.",
        "neutral"
      );
      setStatus(
        elements["key-status"],
        "API key: no provider selected.",
        "neutral"
      );
      setStatus(
        elements["permission-status"],
        "Provider permission: no provider selected.",
        "neutral"
      );
      elements["grant-permission-button"].hidden = true;
      return;
    }

    const granted = Boolean(status.granted && status.granted[provider]);
    const configured = Boolean(status.configured && status.configured[provider]);
    const label = providerLabel(provider);

    if (!granted) {
      setStatus(
        elements["provider-status"],
        `${label}: permission required.`,
        "warning"
      );
      setStatus(
        elements["permission-status"],
        `Provider permission: required to contact ${label} directly from this browser.`,
        "warning"
      );
      elements["grant-permission-button"].hidden = false;
    } else {
      setStatus(
        elements["provider-status"],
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
        : "API key: not configured. Add it in Settings.",
      configured ? "success" : "warning"
    );
  }

  function applyProviderStatus(data, { applyDefaults = false } = {}) {
    state.providerStatus = data;
    if (applyDefaults) {
      elements["provider-select"].value =
        typeof data.selectedProvider === "string" &&
        PROVIDERS.includes(data.selectedProvider)
          ? data.selectedProvider
          : "";
      elements["mode-select"].value =
        typeof data.defaultMode === "string" && MODES.includes(data.defaultMode)
          ? data.defaultMode
          : "auto";
    }
    const provider = elements["provider-select"].value;
    const models = isObject(data.models) ? data.models : {};
    elements["model-input"].value =
      provider && typeof models[provider] === "string" ? models[provider] : "";
    elements["history-enabled"].checked = data.historyEnabled === true;
    updateModelHint();
    updateProviderStatusView();
  }

  async function refreshProviderStatus({ applyDefaults = false } = {}) {
    const response = await send("PROVIDER_STATUS");
    if (response.ok && isObject(response.data)) {
      applyProviderStatus(response.data, { applyDefaults });
      return;
    }
    state.providerStatus = null;
    updateProviderStatusView();
  }

  async function persistSelectedProvider(provider) {
    const response = await send("SETTINGS_SET", {
      selectedProvider: provider
    });
    if (response.ok) {
      if (state.providerStatus) {
        state.providerStatus.selectedProvider = provider;
      }
      return true;
    }
    setStatus(
      elements["optimize-status"],
      safeMessage(response, "The provider preference could not be saved."),
      "error"
    );
    return false;
  }

  async function persistModel(provider, model) {
    const response = await send("SETTINGS_SET", {
      providerModels: { [provider]: model }
    });
    if (response.ok) {
      if (state.providerStatus) {
        const models = isObject(state.providerStatus.models)
          ? { ...state.providerStatus.models }
          : {};
        models[provider] = model;
        state.providerStatus.models = models;
      }
      return true;
    }
    setModelError(
      safeMessage(response, "The model preference could not be saved.")
    );
    return false;
  }

  async function onProviderChange() {
    const provider = elements["provider-select"].value || null;
    updateModelHint();
    updateProviderStatusView();
    setModelError("");
    if (provider) {
      const models =
        state.providerStatus && isObject(state.providerStatus.models)
          ? state.providerStatus.models
          : {};
      elements["model-input"].value =
        typeof models[provider] === "string" ? models[provider] : "";
    } else {
      elements["model-input"].value = "";
    }
    await persistSelectedProvider(provider);
  }

  async function onModelChange() {
    const provider = elements["provider-select"].value;
    if (!provider) {
      return;
    }
    const model = elements["model-input"].value.trim();
    elements["model-input"].value = model;
    setModelError("");

    if (model.length === 0) {
      if (provider === "openrouter") {
        setModelError("OpenRouter requires a namespaced model identifier.");
        return;
      }
      await persistModel(provider, null);
      return;
    }

    try {
      validateProviderModelId(provider, model);
    } catch {
      setModelError(
        provider === "openrouter"
          ? "Use an OpenRouter model identifier in the form author/model."
          : "Use a valid model identifier with letters, numbers, dots, underscores, or hyphens."
      );
      return;
    }
    await persistModel(provider, model);
  }

  function buildRequest() {
    let prompt;
    try {
      prompt = validatePromptText(elements["prompt-input"].value);
    } catch {
      setPromptError("Enter a prompt to optimize.");
      if (typeof elements["prompt-input"].focus === "function") {
        elements["prompt-input"].focus();
      }
      return null;
    }

    const mode = elements["mode-select"].value;
    if (!MODES.includes(mode)) {
      setStatus(
        elements["optimize-status"],
        "Choose a valid optimization mode.",
        "error"
      );
      return null;
    }

    const provider = elements["provider-select"].value || null;
    if (!provider) {
      setStatus(
        elements["optimize-status"],
        ERROR_MESSAGES.PROVIDER_REQUIRED,
        "error"
      );
      if (typeof elements["provider-select"].focus === "function") {
        elements["provider-select"].focus();
      }
      return null;
    }

    let model = null;
    const value = elements["model-input"].value.trim();
    if (value.length > 0) {
      try {
        model = validateProviderModelId(provider, value);
      } catch {
        setModelError(
          provider === "openrouter"
            ? "Use an OpenRouter model identifier in the form author/model."
            : "Use a valid model identifier."
        );
        return null;
      }
    } else if (provider === "openrouter") {
      setModelError("OpenRouter requires a namespaced model identifier.");
      return null;
    }

    const request = { prompt, mode, provider };
    if (model) {
      request.model = model;
    }
    return request;
  }

  function renderResult(result) {
    if (
      !isObject(result) ||
      result.aiOptimized !== true ||
      typeof result.optimizedPrompt !== "string" ||
      result.optimizedPrompt.trim().length === 0
    ) {
      return false;
    }
    const source =
      result.modeSelection && result.modeSelection.source === "auto"
        ? "auto-detected"
        : "manual";
    const usedProvider =
      (result.providerResult && result.providerResult.provider) ||
      (result.providerRequest && result.providerRequest.provider) ||
      null;
    const usedModel =
      (result.providerResult && result.providerResult.model) ||
      (result.providerRequest && result.providerRequest.model) ||
      null;

    elements["result-output"].textContent = result.optimizedPrompt;
    elements["result-status"].textContent = "AI optimized";
    if (typeof elements["result-status"].setAttribute === "function") {
      elements["result-status"].setAttribute("data-tone", "success");
    }
    elements["result-meta"].textContent = [
      `Mode: ${modeLabel(result.mode)} (${source})`,
      `Provider: ${usedProvider ? providerLabel(usedProvider) : "Not reported"}`,
      `Model: ${usedModel || "Not reported"}`
    ].join(" · ");
    elements["result-note"].textContent =
      "Review the result before using it. Insertion never sends the message.";
    elements["insert-result-button"].disabled = !(
      state.activeTabId && state.activeSite
    );
    setStatus(elements["result-action-status"], "", "neutral");
    elements["editor-view"].hidden = true;
    elements["result-view"].hidden = false;
    if (typeof elements["result-output"].focus === "function") {
      elements["result-output"].focus();
    }
    return true;
  }

  function historyIsEnabled() {
    return elements["history-enabled"].checked === true;
  }

  function renderHistoryDisabled() {
    state.historyEntries = [];
    renderHistory([]);
    elements["history-empty"].textContent =
      "History is disabled. Enable it to save and view prompts on this device.";
    setStatus(
      elements["history-status"],
      "History is off by default. Nothing is loaded or saved while it is disabled.",
      "neutral"
    );
  }

  async function refreshHistory({ quiet = false } = {}) {
    if (!historyIsEnabled()) {
      renderHistoryDisabled();
      return;
    }
    elements["history-empty"].textContent = "No local history yet.";
    const response = await send("HISTORY_LIST");
    if (response.ok && isObject(response.data) && Array.isArray(response.data.entries)) {
      state.historyEntries = response.data.entries;
      renderHistory(response.data.entries);
      if (!quiet) {
        setStatus(elements["history-status"], "History refreshed.", "neutral");
      }
      return;
    }
    if (!quiet) {
      setStatus(
        elements["history-status"],
        safeMessage(response, "History is unavailable."),
        "error"
      );
    }
  }

  function renderHistory(entries) {
    elements["history-list"].replaceChildren();
    elements["history-count"].textContent = String(entries.length);
    elements["history-empty"].hidden = entries.length > 0;
    elements["clear-history-button"].disabled = entries.length === 0;

    for (const entry of entries) {
      const item = doc.createElement("li");
      item.className = "history-item";

      const head = doc.createElement("div");
      head.className = "history-item-head";

      const meta = doc.createElement("span");
      meta.className = "history-item-meta";
      meta.textContent = [
        formatTimestamp(entry.createdAt),
        modeLabel(entry.mode),
        entry.provider ? providerLabel(entry.provider) : "Provider not recorded",
        entry.model || null
      ]
        .filter(Boolean)
        .join(" · ");

      const deleteButton = doc.createElement("button");
      deleteButton.type = "button";
      deleteButton.className = "link-button danger-link";
      deleteButton.textContent = "Delete";
      if (typeof deleteButton.setAttribute === "function") {
        deleteButton.setAttribute(
          "aria-label",
          `Delete history entry from ${formatTimestamp(entry.createdAt)}`
        );
      }
      deleteButton.addEventListener("click", () => deleteHistoryEntry(entry));

      head.appendChild(meta);
      head.appendChild(deleteButton);

      const original = doc.createElement("p");
      original.textContent = `Original: ${truncate(entry.originalPrompt, 150)}`;

      const optimized = doc.createElement("p");
      optimized.className = "history-optimized";
      optimized.textContent = `Optimized: ${truncate(entry.optimizedPrompt, 150)}`;

      item.appendChild(head);
      item.appendChild(original);
      item.appendChild(optimized);
      elements["history-list"].appendChild(item);
    }
  }

  async function deleteHistoryEntry(entry) {
    if (
      !confirmAction("Delete this local history entry? This cannot be undone.")
    ) {
      return;
    }
    const response = await send("HISTORY_DELETE", { id: entry.id });
    if (response.ok) {
      setStatus(elements["history-status"], "History entry deleted.", "success");
      await refreshHistory({ quiet: true });
    } else {
      setStatus(
        elements["history-status"],
        safeMessage(response, "The history entry could not be deleted."),
        "error"
      );
    }
  }

  async function clearHistory() {
    if (state.historyEntries.length === 0) {
      return;
    }
    if (
      !confirmAction(
        "Clear all local prompt history? This cannot be undone."
      )
    ) {
      return;
    }
    const response = await send("HISTORY_CLEAR");
    if (response.ok) {
      setStatus(elements["history-status"], "Local history cleared.", "success");
      await refreshHistory({ quiet: true });
    } else {
      setStatus(
        elements["history-status"],
        safeMessage(response, "History could not be cleared."),
        "error"
      );
    }
  }

  async function onHistoryEnabledChange() {
    const enabled = Boolean(elements["history-enabled"].checked);
    const response = await send("SETTINGS_SET", { historyEnabled: enabled });
    if (response.ok) {
      if (state.providerStatus) {
        state.providerStatus.historyEnabled = enabled;
      }
      if (enabled) {
        await refreshHistory({ quiet: true });
        setStatus(
          elements["history-status"],
          "History enabled. Prompts are saved locally for up to 30 days.",
          "success"
        );
      } else {
        renderHistoryDisabled();
        setStatus(
          elements["history-status"],
          "History disabled. Stored prompts are hidden and no new entries will be saved.",
          "success"
        );
      }
    } else {
      elements["history-enabled"].checked = !enabled;
      setStatus(
        elements["history-status"],
        safeMessage(response, "The history preference could not be saved."),
        "error"
      );
    }
  }

  async function resolveActiveTab() {
    try {
      if (
        !browserApi ||
        !browserApi.tabs ||
        typeof browserApi.tabs.query !== "function"
      ) {
        return null;
      }
      const tabs = await browserApi.tabs.query({
        active: true,
        currentWindow: true
      });
      if (
        Array.isArray(tabs) &&
        tabs.length > 0 &&
        tabs[0] &&
        Number.isSafeInteger(tabs[0].id)
      ) {
        state.activeTabId = tabs[0].id;
        return tabs[0].id;
      }
    } catch {
      return null;
    }
    return null;
  }

  function setSiteStatus(message, tone = "neutral") {
    setStatus(elements["site-status"], message, tone);
  }

  async function loadActivePagePrompt({ replace = false, announce = false } = {}) {
    if (state.loadingPage) {
      return;
    }
    state.loadingPage = true;
    elements["load-page-button"].disabled = true;
    try {
      const tabId = state.activeTabId ?? (await resolveActiveTab());
      if (!tabId) {
        state.activeSite = null;
        setSiteStatus(
          "No active tab is available. You can still write or paste a prompt.",
          "neutral"
        );
        return;
      }

      const response = await send("PAGE_READ_PROMPT", { tabId });
      if (!response.ok || !isObject(response.data)) {
        state.activeSite = null;
        state.siteUnsupported =
          response.error && response.error.code === "SITE_UNSUPPORTED";
        setSiteStatus(
          safeMessage(
            response,
            "The current page prompt could not be read. Reload the page and try again."
          ),
          "warning"
        );
        elements["insert-result-button"].disabled = true;
        return;
      }

      const data = response.data;
      state.activeSite = data.site;
      state.siteUnsupported = false;
      const label = siteLabel(data.site);
      setSiteStatus(
        data.prompt.length > 0
          ? `Active page: ${label}. Its current prompt is ready.`
          : `Active page: ${label}. Its prompt editor is empty.`,
        "success"
      );

      const shouldFill =
        data.prompt.length > 0 &&
        (replace || (!state.userEditedPrompt && elements["prompt-input"].value.length === 0));
      if (shouldFill) {
        elements["prompt-input"].value = data.prompt;
        state.userEditedPrompt = false;
        updateCharCount();
        updateOptimizeAvailability();
      }
      elements["insert-result-button"].disabled = !(
        state.activeTabId && state.activeSite
      );
      if (announce) {
        setStatus(
          elements["optimize-status"],
          data.prompt.length > 0
            ? `Loaded the current prompt from ${label}.`
            : `${label} is ready. Its prompt editor is empty.`,
          "success"
        );
      }
    } finally {
      state.loadingPage = false;
      elements["load-page-button"].disabled = state.siteUnsupported;
    }
  }

  async function runOptimization({ fromResult = false } = {}) {
    if (state.optimizing) {
      return;
    }
    const request = buildRequest();
    if (!request) {
      return;
    }

    const statusElement = fromResult
      ? elements["result-action-status"]
      : elements["optimize-status"];
    setLoading(true);
    setStatus(
      statusElement,
      `Optimizing with ${providerLabel(request.provider)}…`,
      "neutral"
    );

    try {
      const response = await send("PROMPT_OPTIMIZE", request);
      if (
        response.ok &&
        isObject(response.data) &&
        response.data.status === "optimized" &&
        response.data.aiOptimized === true &&
        typeof response.data.optimizedPrompt === "string" &&
        response.data.optimizedPrompt.trim().length > 0 &&
        renderResult(response.data)
      ) {
        state.result = response.data;
        setStatus(
          elements["result-action-status"],
          "AI optimization completed.",
          "success"
        );
        await refreshHistory({ quiet: true });
      } else if (response.ok) {
        setStatus(
          statusElement,
          ERROR_MESSAGES.PROVIDER_RESPONSE_INVALID,
          "error"
        );
      } else {
        setStatus(
          statusElement,
          safeMessage(response, "Optimization failed. Try again."),
          "error"
        );
      }
    } catch {
      setStatus(
        statusElement,
        "Optimization failed. Try again.",
        "error"
      );
    } finally {
      setLoading(false);
    }
  }

  function returnToEditing() {
    elements["result-view"].hidden = true;
    elements["editor-view"].hidden = false;
    setStatus(
      elements["optimize-status"],
      "Editing the original prompt. Your optimized result is kept until you optimize again.",
      "neutral"
    );
    if (typeof elements["prompt-input"].focus === "function") {
      elements["prompt-input"].focus();
    }
  }

  async function copyResult() {
    if (!state.result) {
      return;
    }
    try {
      await copyText(
        state.result.optimizedPrompt,
        doc,
        windowApi,
        clipboard
      );
      setStatus(
        elements["result-action-status"],
        "Copied the optimized prompt.",
        "success"
      );
    } catch {
      setStatus(
        elements["result-action-status"],
        "Copy failed. Select the optimized prompt text and copy it manually.",
        "error"
      );
    }
  }

  async function insertResult() {
    if (!state.result || !state.activeTabId || !state.activeSite) {
      setStatus(
        elements["result-action-status"],
        "Open ChatGPT, Gemini, or Claude with a supported editor, then try again.",
        "warning"
      );
      return;
    }
    setStatus(
      elements["result-action-status"],
      `Inserting into ${siteLabel(state.activeSite)}…`,
      "neutral"
    );
    const response = await send("PAGE_INSERT_PROMPT", {
      tabId: state.activeTabId,
      text: state.result.optimizedPrompt
    });
    if (response.ok) {
      setStatus(
        elements["result-action-status"],
        `Inserted into the ${siteLabel(
          state.activeSite
        )} editor. Review it before sending; PromptTone never submits it.`,
        "success"
      );
    } else {
      setStatus(
        elements["result-action-status"],
        safeMessage(
          response,
          "The optimized prompt could not be inserted. Reload the page and try again."
        ),
        "error"
      );
    }
  }

  async function requestPermission() {
    const provider = elements["provider-select"].value;
    if (!provider) {
      return;
    }
    const label = providerLabel(provider);
    setStatus(
      elements["permission-status"],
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
      updateProviderStatusView();
      setStatus(
        elements["permission-status"],
        granted
          ? `Provider permission granted for ${label}.`
          : `Permission was not granted for ${label}. You can try again when ready.`,
        granted ? "success" : "warning"
      );
    } catch {
      updateProviderStatusView();
      setStatus(
        elements["permission-status"],
        `Permission could not be requested for ${label}.`,
        "error"
      );
    }
  }

  function openSettings() {
    try {
      if (
        browserApi &&
        browserApi.runtime &&
        typeof browserApi.runtime.openOptionsPage === "function"
      ) {
        const result = browserApi.runtime.openOptionsPage();
        if (result && typeof result.catch === "function") {
          result.catch(() => {});
        }
        return;
      }
    } catch {
      // Fall through to a safe status message.
    }
    setStatus(
      elements["optimize-status"],
      "Open PromptTone settings from the browser’s extensions menu.",
      "warning"
    );
  }

  function onPromptInput() {
    state.userEditedPrompt = true;
    setPromptError("");
    updateCharCount();
    updateOptimizeAvailability();
  }

  function clearPrompt() {
    elements["prompt-input"].value = "";
    state.userEditedPrompt = true;
    setPromptError("");
    updateCharCount();
    updateOptimizeAvailability();
    setStatus(elements["optimize-status"], "Prompt cleared.", "neutral");
    if (typeof elements["prompt-input"].focus === "function") {
      elements["prompt-input"].focus();
    }
  }

  async function onLoadPageClick() {
    const hasPrompt = elements["prompt-input"].value.trim().length > 0;
    if (
      hasPrompt &&
      state.userEditedPrompt &&
      !confirmAction(
        "Replace the prompt in the editor with the current page prompt?"
      )
    ) {
      return;
    }
    await loadActivePagePrompt({ replace: hasPrompt, announce: true });
  }

  function bindEvents() {
    elements["optimize-form"].addEventListener("submit", (event) => {
      if (event && typeof event.preventDefault === "function") {
        event.preventDefault();
      }
      runOptimization();
    });
    elements["prompt-input"].addEventListener("input", onPromptInput);
    elements["clear-prompt-button"].addEventListener("click", clearPrompt);
    elements["mode-select"].addEventListener("change", () => {
      const mode = elements["mode-select"].value;
      elements["mode-hint"].textContent =
        mode === "auto"
          ? "Auto uses local intent detection; choosing a mode overrides it."
          : "Manual mode selected; automatic intent detection is skipped.";
    });
    elements["provider-select"].addEventListener("change", onProviderChange);
    elements["model-input"].addEventListener("change", onModelChange);
    elements["load-page-button"].addEventListener("click", onLoadPageClick);
    elements["grant-permission-button"].addEventListener(
      "click",
      requestPermission
    );
    elements["open-settings-button"].addEventListener("click", openSettings);
    elements["settings-button"].addEventListener("click", openSettings);
    elements["copy-result-button"].addEventListener("click", copyResult);
    elements["insert-result-button"].addEventListener("click", insertResult);
    elements["optimize-again-button"].addEventListener("click", () =>
      runOptimization({ fromResult: true })
    );
    elements["edit-again-button"].addEventListener("click", returnToEditing);
    elements["history-enabled"].addEventListener(
      "change",
      onHistoryEnabledChange
    );
    elements["clear-history-button"].addEventListener("click", clearHistory);
  }

  async function init() {
    bindEvents();
    elements["history-enabled"].checked = false;
    updateCharCount();
    updateModelHint();
    updateProviderStatusView();
    updateOptimizeAvailability();
    await refreshProviderStatus({ applyDefaults: true });
    await refreshHistory({ quiet: true });
    await loadActivePagePrompt({ replace: false, announce: false });
  }

  return Object.freeze({
    init,
    send,
    state,
    elements,
    runOptimization,
    loadActivePagePrompt,
    refreshHistory,
    refreshProviderStatus,
    copyResult,
    insertResult,
    returnToEditing,
    clearPrompt,
    requestPermission,
    onProviderChange,
    onModelChange,
    onLoadPageClick,
    clearHistory,
    deleteHistoryEntry,
    onHistoryEnabledChange,
    updateCharCount,
    updateOptimizeAvailability,
    buildRequest,
    renderResult
  });
}

if (typeof document !== "undefined" && typeof document.getElementById === "function") {
  const root = document.getElementById("popup-app");
  if (root) {
    const browserApi = globalThis.browser || globalThis.chrome;
    if (browserApi && browserApi.runtime) {
      const controller = createPopupController({
        document,
        browserApi,
        windowApi: globalThis,
        clipboard:
          globalThis.navigator && globalThis.navigator.clipboard
            ? globalThis.navigator.clipboard
            : undefined,
        confirm: globalThis.confirm
      });
      controller.init().catch(() => {});
    }
  }
}
