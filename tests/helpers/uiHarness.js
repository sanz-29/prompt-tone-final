import {
  createFakeDocument,
  createFakeElement,
  triggerEvent
} from "./fakeDom.js";
import { createPermissionsApi } from "./mocks.js";

export const POPUP_ELEMENT_IDS = Object.freeze([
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
]);

export const OPTIONS_ELEMENT_IDS = Object.freeze([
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
]);

function popupElementOptions(id) {
  const base = { id };
  if (id === "prompt-input") {
    return {
      ...base,
      tagName: "textarea",
      value: "",
      attributes: { maxlength: "20000" }
    };
  }
  if (id === "mode-select") {
    return { ...base, tagName: "select", value: "auto" };
  }
  if (id === "provider-select") {
    return { ...base, tagName: "select", value: "" };
  }
  if (id === "model-input" || id === "api-key-input") {
    return {
      ...base,
      tagName: "input",
      type: "text",
      value: "",
      disabled: true
    };
  }
  if (id === "history-enabled") {
    return { ...base, tagName: "input", type: "checkbox", checked: true };
  }
  if (
    id === "result-view" ||
    id === "prompt-error" ||
    id === "model-error" ||
    id === "optimize-spinner" ||
    id === "grant-permission-button"
  ) {
    return { ...base, hidden: true };
  }
  if (id === "history-list") {
    return { ...base, tagName: "ul" };
  }
  if (id === "optimize-form") {
    return { ...base, tagName: "form" };
  }
  if (id === "optimize-button") {
    return { ...base, tagName: "button", disabled: true };
  }
  if (id === "clear-history-button") {
    return { ...base, tagName: "button", disabled: true };
  }
  if (id.endsWith("-button")) {
    return { ...base, tagName: "button" };
  }
  return base;
}

function optionsElementOptions(id) {
  const base = { id };
  if (id === "provider-select" || id === "default-mode-select") {
    return {
      ...base,
      tagName: "select",
      value: id === "default-mode-select" ? "auto" : ""
    };
  }
  if (id === "model-input") {
    return { ...base, tagName: "input", type: "text", value: "", disabled: true };
  }
  if (id === "api-key-input") {
    return {
      ...base,
      tagName: "input",
      type: "password",
      value: "",
      disabled: true
    };
  }
  if (id === "history-enabled") {
    return { ...base, tagName: "input", type: "checkbox", checked: true };
  }
  if (
    id === "model-error" ||
    id === "grant-permission-button"
  ) {
    return { ...base, hidden: true };
  }
  if (id === "save-key-button" || id === "clear-key-button") {
    return { ...base, tagName: "button", disabled: true };
  }
  if (id.endsWith("-button")) {
    return { ...base, tagName: "button" };
  }
  return base;
}

export function createPopupHarness() {
  const elements = {};
  for (const id of POPUP_ELEMENT_IDS) {
    const options = popupElementOptions(id);
    elements[id] = createFakeElement(options.tagName || "div", options);
  }
  return createFakeDocument({ ids: POPUP_ELEMENT_IDS, elements });
}

export function createOptionsHarness() {
  const elements = {};
  for (const id of OPTIONS_ELEMENT_IDS) {
    const options = optionsElementOptions(id);
    elements[id] = createFakeElement(options.tagName || "div", options);
  }
  return createFakeDocument({ ids: OPTIONS_ELEMENT_IDS, elements });
}

export function createUiBrowserMock({
  handlers = {},
  activeTab = { id: 7, url: "https://chatgpt.com/" },
  grantedOrigins = [],
  permissionsApi,
  queryTabs
} = {}) {
  const calls = [];
  const tabQueries = [];
  const openedOptions = [];
  let optionsOpenCount = 0;
  const permissions = permissionsApi
    ? null
    : createPermissionsApi(grantedOrigins);

  const runtime = {
    id: "prompttone-test",
    async sendMessage(message) {
      calls.push(structuredClone(message));
      const handler = handlers[message.type];
      if (typeof handler === "function") {
        return handler(message.payload, message);
      }
      if (handlers.default) {
        return handlers.default(message.payload, message);
      }
      return { ok: true, data: {} };
    },
    openOptionsPage() {
      optionsOpenCount += 1;
      openedOptions.push(true);
      return Promise.resolve();
    }
  };

  const browserApi = {
    runtime,
    tabs: {
      async query(query) {
        tabQueries.push(structuredClone(query));
        if (typeof queryTabs === "function") {
          return queryTabs(query);
        }
        return activeTab ? [activeTab] : [];
      }
    },
    permissions: permissions ? permissions.api : permissionsApi
  };

  return {
    browserApi,
    calls,
    tabQueries,
    openedOptions,
    get optionsOpenCount() {
      return optionsOpenCount;
    },
    permissions: permissions ? permissions.api : permissionsApi,
    permissionsCalls: permissions ? permissions.calls : null
  };
}

export function findCreatedElementByClass(doc, className) {
  return doc.created.find(
    (element) =>
      typeof element.className === "string" &&
      element.className.split(/\s+/).includes(className)
  );
}

export async function click(element, extra = {}) {
  return triggerEvent(element, "click", extra);
}

export async function change(element, extra = {}) {
  return triggerEvent(element, "change", extra);
}

export async function input(element, extra = {}) {
  return triggerEvent(element, "input", extra);
}

export async function submit(element, extra = {}) {
  return triggerEvent(element, "submit", extra);
}
