import "../../prompt-optimizer/content/adapters/common.js";
import "../../prompt-optimizer/content/adapters/chatgpt.js";
import "../../prompt-optimizer/content/adapters/gemini.js";
import "../../prompt-optimizer/content/adapters/claude.js";
import "../../prompt-optimizer/content/content.js";

import { installBackground } from "../../prompt-optimizer/background/index.js";
import { createOptionsController } from "../../prompt-optimizer/options/options.js";
import { createPopupController } from "../../prompt-optimizer/popup/popup.js";
import {
  createBrowserApi,
  createFetchStub,
  createRuntime,
  createTrustedSender
} from "./mocks.js";
import {
  createFakeDocument,
  createFakeElement
} from "./fakeDom.js";
import {
  createOptionsHarness,
  createPopupHarness,
  createUiBrowserMock
} from "./uiHarness.js";

export const CHATGPT_TEXTAREA_SELECTOR = "textarea#prompt-textarea";
export const CLAUDE_EDITOR_SELECTOR =
  "[data-testid='chat-input'] div.ProseMirror[contenteditable='true']";

class FakeEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.bubbles = Boolean(init.bubbles);
    this.composed = Boolean(init.composed);
  }
}

export function createChatGptTextareaSite({
  prompt = "",
  url = "https://chatgpt.com/c/integration",
  tabId = 42
} = {}) {
  const dom = createFakeDocument();
  const editor = createFakeElement("textarea", { value: prompt });
  dom.document.registerSelector(CHATGPT_TEXTAREA_SELECTOR, [editor]);
  return {
    hostname: "chatgpt.com",
    url,
    tabId,
    selector: CHATGPT_TEXTAREA_SELECTOR,
    document: dom.document,
    dom,
    editor
  };
}

export function createClaudeContentEditableSite({
  prompt = "",
  url = "https://claude.ai/chat/integration",
  tabId = 43
} = {}) {
  const dom = createFakeDocument();
  const editor = createFakeElement("div", {
    isContentEditable: true,
    innerText: prompt,
    textContent: prompt
  });
  dom.document.registerSelector(CLAUDE_EDITOR_SELECTOR, [editor]);
  return {
    hostname: "claude.ai",
    url,
    tabId,
    selector: CLAUDE_EDITOR_SELECTOR,
    document: dom.document,
    dom,
    editor
  };
}

function attachContentHandler(site, runtimeId) {
  const win = {
    location: { hostname: site.hostname },
    Event: FakeEvent,
    getSelection() {
      return null;
    },
    getComputedStyle(element) {
      return element?._style || {};
    }
  };
  const content = globalThis.PromptToneContent;
  const adapters = globalThis.PromptToneAdapters;
  site.window = win;
  site.handler = content.createContentHandler({
    runtimeId,
    document: site.document,
    window: win,
    adapters
  });
  return site;
}

function createMessageProxy(session, sender) {
  return new Proxy(Object.create(null), {
    get(_target, type) {
      if (typeof type !== "string") {
        return undefined;
      }
      return async (payload, message) => {
        const wireMessage =
          message && message.type === type ? message : { type, payload };
        return session.listener(
          structuredClone(wireMessage),
          structuredClone(sender)
        );
      };
    }
  });
}

function unexpectedFetch() {
  throw new Error("Unexpected provider network request in integration test");
}

/**
 * Wires the real background event page, real popup/options controllers, and a
 * real content handler behind the repository's mocked browser, storage,
 * permissions, tab, DOM, and fetch boundaries. No live network is reachable.
 */
export function createIntegrationSession({
  runtimeId = "prompttone-test",
  grantedOrigins = [],
  sessionInitial = {},
  localInitial = {},
  fetchHandler = unexpectedFetch,
  site
} = {}) {
  const env = createBrowserApi({
    runtimeId,
    grantedOrigins,
    sessionInitial,
    localInitial
  });
  let clock = 1760000000000;
  const now = () => clock;

  if (site) {
    attachContentHandler(site, runtimeId);
  }

  const tabsState = {
    activeTab: site ? { id: site.tabId, url: site.url } : null
  };
  const tabs = {
    calls: [],
    async get(tabId) {
      if (!tabsState.activeTab || tabsState.activeTab.id !== tabId) {
        throw new Error("Tab is unavailable.");
      }
      return { ...tabsState.activeTab };
    },
    async sendMessage(tabId, message) {
      tabs.calls.push({ tabId, message: structuredClone(message) });
      if (
        !site ||
        !tabsState.activeTab ||
        tabsState.activeTab.id !== tabId
      ) {
        throw new Error("Content script is unavailable.");
      }
      return site.handler.handleMessage(
        structuredClone(message),
        {
          id: runtimeId,
          url: `${env.baseUrl}background/index.js`
        }
      );
    }
  };
  env.browser.tabs = tabs;

  const session = {
    env,
    runtime: env.runtime,
    runtimeId,
    tabs,
    tabsState,
    site,
    sender: createTrustedSender(runtimeId, "popup/popup.html"),
    optionsSender: createTrustedSender(runtimeId, "options/options.html"),
    listener: null,
    background: null,
    fetchStub: null,
    setActiveTab(tab) {
      tabsState.activeTab = tab ? { ...tab } : null;
    },
    advanceTime(ms) {
      clock += ms;
    },
    restartBackground(nextFetchHandler = unexpectedFetch) {
      const runtime = createRuntime(runtimeId);
      const fetchStub = createFetchStub(nextFetchHandler);
      const api = {
        runtime: runtime.runtime,
        storage: env.browser.storage,
        permissions: env.browser.permissions,
        tabs
      };
      const background = installBackground(api, {
        fetchImpl: fetchStub.fetchImpl,
        now
      });
      session.runtime = runtime;
      session.listener = runtime.listeners[0];
      session.background = background;
      session.fetchStub = fetchStub;
      return background;
    },
    send(message, sender = session.sender) {
      return session.listener(
        structuredClone(message),
        structuredClone(sender)
      );
    },
    createPopup({ confirm = () => true } = {}) {
      const harness = createPopupHarness();
      const browser = createUiBrowserMock({
        handlers: createMessageProxy(session, session.sender),
        activeTab: tabsState.activeTab,
        permissionsApi: env.browser.permissions,
        queryTabs: () =>
          tabsState.activeTab ? [structuredClone(tabsState.activeTab)] : []
      });
      const controller = createPopupController({
        document: harness.document,
        browserApi: browser.browserApi,
        windowApi: {},
        confirm
      });
      return { harness, browser, controller };
    },
    createOptions({ confirm = () => true } = {}) {
      const harness = createOptionsHarness();
      const browser = createUiBrowserMock({
        handlers: createMessageProxy(session, session.optionsSender),
        activeTab: tabsState.activeTab,
        permissionsApi: env.browser.permissions,
        queryTabs: () =>
          tabsState.activeTab ? [structuredClone(tabsState.activeTab)] : []
      });
      const controller = createOptionsController({
        document: harness.document,
        browserApi: browser.browserApi,
        confirm
      });
      return { harness, browser, controller };
    }
  };

  session.restartBackground(fetchHandler);
  return session;
}
