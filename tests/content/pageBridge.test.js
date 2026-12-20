import test from "node:test";
import assert from "node:assert/strict";
import {
  CONTENT_MESSAGE_TYPES,
  createPageBridge
} from "../../prompt-optimizer/background/pageBridge.js";
import { createRouter } from "../../prompt-optimizer/background/router.js";
import { ERROR_CODES } from "../../prompt-optimizer/background/security/errors.js";
import { LIMITS } from "../../prompt-optimizer/background/security/limits.js";
import {
  createContentScriptSender,
  createTrustedSender
} from "../helpers/mocks.js";

function createTabs({
  url = "https://chatgpt.com/c/123",
  getError = null,
  sendError = null,
  responses = []
} = {}) {
  const calls = {
    get: [],
    sendMessage: []
  };
  let index = 0;
  const tabs = {
    async get(tabId) {
      calls.get.push(tabId);
      if (getError) {
        throw getError;
      }
      if (url === null) {
        return { id: tabId };
      }
      return { id: tabId, url };
    },
    async sendMessage(tabId, message) {
      calls.sendMessage.push({ tabId, message: structuredClone(message) });
      if (sendError) {
        throw sendError;
      }
      if (typeof responses === "function") {
        return responses(tabId, message);
      }
      const list = Array.isArray(responses) ? responses : [responses];
      const response = list[Math.min(index, list.length - 1)];
      index += 1;
      if (typeof response === "function") {
        return response(tabId, message);
      }
      return response;
    }
  };
  return { tabs, calls };
}

async function assertAppCode(promise, code, messageExcludes) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, "AppError");
    assert.equal(error.code, code);
    if (messageExcludes) {
      assert.equal(error.message.includes(messageExcludes), false);
    }
    return true;
  });
}

test("page bridge accepts only exact HTTPS supported-site tab URLs and returns only validated prompt data", async () => {
  const cases = [
    ["https://chatgpt.com/c/abc", "chatgpt"],
    ["https://chat.openai.com/", "chatgpt"],
    ["https://gemini.google.com/app", "gemini"],
    ["https://claude.ai/chat/123", "claude"]
  ];

  for (const [url, site] of cases) {
    const { tabs, calls } = createTabs({
      url,
      responses: [{ ok: true, data: { site, prompt: "Visible prompt text" } }]
    });
    const bridge = createPageBridge({ tabs });
    const result = await bridge.readActivePrompt(7);
    assert.deepEqual(result, { site, prompt: "Visible prompt text" });
    assert.deepEqual(calls.get, [7]);
    assert.deepEqual(calls.sendMessage, [
      {
        tabId: 7,
        message: {
          type: CONTENT_MESSAGE_TYPES.READ_PROMPT,
          payload: {}
        }
      }
    ]);
  }
});

test("page bridge rejects unsupported schemes, hosts, credentials, and non-default ports before messaging tabs", async () => {
  const rejectedUrls = [
    "http://chatgpt.com/",
    "https://example.com/",
    "https://chatgpt.com.evil.test/",
    "https://evilchatgpt.com/",
    "https://claude.ai.evil.test/",
    "https://user:pass@chatgpt.com/",
    "https://user@chatgpt.com/",
    "https://chatgpt.com:8443/",
    "javascript:alert(1)",
    "moz-extension://prompttone-test/popup/popup.html"
  ];

  for (const url of rejectedUrls) {
    const { tabs, calls } = createTabs({ url });
    const bridge = createPageBridge({ tabs });
    await assertAppCode(
      bridge.readActivePrompt(1),
      ERROR_CODES.SITE_UNSUPPORTED
    );
    assert.equal(calls.sendMessage.length, 0);
  }

  const invalidUrl = createTabs({ url: "not a url" });
  await assertAppCode(
    createPageBridge({ tabs: invalidUrl.tabs }).readActivePrompt(1),
    ERROR_CODES.SITE_UNSUPPORTED
  );

  const missingUrl = createTabs({ url: null });
  await assertAppCode(
    createPageBridge({ tabs: missingUrl.tabs }).readActivePrompt(1),
    ERROR_CODES.PAGE_UNAVAILABLE
  );

  const failingGet = createTabs({ getError: new Error("SECRET_TAB_ERROR") });
  await assertAppCode(
    createPageBridge({ tabs: failingGet.tabs }).readActivePrompt(1),
    ERROR_CODES.PAGE_UNAVAILABLE,
    "SECRET_TAB_ERROR"
  );

  const noTabs = createPageBridge({});
  await assertAppCode(
    noTabs.readActivePrompt(1),
    ERROR_CODES.PAGE_UNAVAILABLE
  );
});

test("page bridge maps content-script failures to allowlisted safe errors without leaking details", async () => {
  const safeCodes = [
    ERROR_CODES.SITE_UNSUPPORTED,
    ERROR_CODES.EDITOR_NOT_FOUND,
    ERROR_CODES.INVALID_PAYLOAD,
    ERROR_CODES.INSERT_FAILED
  ];

  for (const code of safeCodes) {
    const { tabs } = createTabs({
      responses: [
        {
          ok: false,
          error: {
            code,
            message: "SECRET_CONTENT_DETAIL"
          }
        }
      ]
    });
    const bridge = createPageBridge({ tabs });
    await assertAppCode(
      bridge.readActivePrompt(1),
      code,
      "SECRET_CONTENT_DETAIL"
    );
  }

  const disallowed = [
    { ok: false, error: { code: "PROVIDER_AUTH_FAILED", message: "SECRET" } },
    { ok: false, error: { code: "INTERNAL_ERROR", message: "SECRET" } },
    { ok: false, error: { code: "ARBITRARY", message: "SECRET" } },
    { ok: false, error: "not-an-object" },
    { ok: false },
    { ok: true, data: null },
    null,
    "string response"
  ];

  for (const response of disallowed) {
    const { tabs } = createTabs({ responses: [response] });
    const bridge = createPageBridge({ tabs });
    await assertAppCode(
      bridge.readActivePrompt(1),
      ERROR_CODES.CONTENT_UNAVAILABLE,
      "SECRET"
    );
  }

  const sendFailure = createTabs({
    sendError: new Error("SECRET_RECEIVING_END_ERROR")
  });
  await assertAppCode(
    createPageBridge({ tabs: sendFailure.tabs }).readActivePrompt(1),
    ERROR_CODES.CONTENT_UNAVAILABLE,
    "SECRET_RECEIVING_END_ERROR"
  );
});

test("page bridge validates read responses strictly", async () => {
  const invalidReadResponses = [
    { ok: true, data: { site: "claude", prompt: "mismatch" } },
    { ok: true, data: { site: "chatgpt", prompt: "extra", extra: true } },
    { ok: true, data: { site: "chatgpt", prompt: 42 } },
    { ok: true, data: { site: "chatgpt", prompt: "p".repeat(20001) } },
    { ok: true, data: { site: "chatgpt" } },
    { ok: true, data: { prompt: "missing site" } }
  ];

  for (const response of invalidReadResponses) {
    const { tabs } = createTabs({
      url: "https://chatgpt.com/",
      responses: [response]
    });
    await assertAppCode(
      createPageBridge({ tabs }).readActivePrompt(1),
      ERROR_CODES.CONTENT_UNAVAILABLE
    );
  }

  const empty = createTabs({
    url: "https://gemini.google.com/",
    responses: [{ ok: true, data: { site: "gemini", prompt: "" } }]
  });
  assert.deepEqual(
    await createPageBridge({ tabs: empty.tabs }).readActivePrompt(1),
    { site: "gemini", prompt: "" }
  );
});

test("page bridge inserts only validated text and accepts only allowlisted insertion methods", async () => {
  const validMethods = [
    "textarea-native-setter",
    "selection-exec-command",
    "text-node-fallback",
    "text-content-fallback"
  ];

  for (const method of validMethods) {
    const { tabs, calls } = createTabs({
      url: "https://claude.ai/chat/1",
      responses: [
        {
          ok: true,
          data: { site: "claude", inserted: true, method }
        }
      ]
    });
    const bridge = createPageBridge({ tabs });
    const result = await bridge.insertPrompt(9, "Optimized prompt text");
    assert.deepEqual(result, {
      site: "claude",
      inserted: true,
      method
    });
    assert.deepEqual(calls.sendMessage, [
      {
        tabId: 9,
        message: {
          type: CONTENT_MESSAGE_TYPES.INSERT_PROMPT,
          payload: { text: "Optimized prompt text" }
        }
      }
    ]);
    assert.equal(
      calls.sendMessage[0].message.type === CONTENT_MESSAGE_TYPES.INSERT_PROMPT,
      true
    );
  }

  for (const invalidText of ["", "   ", null, 42, "x".repeat(40001)]) {
    const { tabs, calls } = createTabs({
      responses: [{ ok: true, data: {} }]
    });
    const bridge = createPageBridge({ tabs });
    await assertAppCode(
      bridge.insertPrompt(1, invalidText),
      ERROR_CODES.INVALID_PAYLOAD
    );
    assert.equal(calls.get.length, 0);
    assert.equal(calls.sendMessage.length, 0);
  }

  const invalidResponses = [
    { ok: true, data: { site: "claude", inserted: false, method: "selection-exec-command" } },
    { ok: true, data: { site: "chatgpt", inserted: true, method: "selection-exec-command" } },
    { ok: true, data: { site: "claude", inserted: true, method: "innerHTML" } },
    {
      ok: true,
      data: {
        site: "claude",
        inserted: true,
        method: "selection-exec-command",
        extra: true
      }
    },
    { ok: true, data: { site: "claude", inserted: true } }
  ];

  for (const response of invalidResponses) {
    const { tabs } = createTabs({
      url: "https://claude.ai/chat/1",
      responses: [response]
    });
    await assertAppCode(
      createPageBridge({ tabs }).insertPrompt(1, "Optimized"),
      ERROR_CODES.CONTENT_UNAVAILABLE
    );
  }
});

test("router exposes page routes only to trusted UI senders with strict payload validation", async () => {
  const bridgeCalls = [];
  const pageBridge = {
    async readActivePrompt(tabId) {
      bridgeCalls.push({ route: "read", tabId });
      return { site: "chatgpt", prompt: "Active page prompt" };
    },
    async insertPrompt(tabId, text) {
      bridgeCalls.push({ route: "insert", tabId, text });
      return {
        site: "chatgpt",
        inserted: true,
        method: "textarea-native-setter"
      };
    }
  };
  const router = createRouter({
    keyVault: {},
    settingsStore: {},
    pageBridge,
    runtimeId: "prompttone-test",
    extensionBaseUrl: "moz-extension://prompttone-test/"
  });

  const popupSender = createTrustedSender(
    "prompttone-test",
    "popup/popup.html"
  );
  const optionsSender = createTrustedSender(
    "prompttone-test",
    "options/options.html"
  );

  const read = await router.handle(
    { type: "PAGE_READ_PROMPT", payload: { tabId: 5 } },
    popupSender
  );
  assert.deepEqual(read, {
    ok: true,
    data: { site: "chatgpt", prompt: "Active page prompt" }
  });

  const insert = await router.handle(
    {
      type: "PAGE_INSERT_PROMPT",
      payload: { tabId: 5, text: "Optimized prompt" }
    },
    optionsSender
  );
  assert.deepEqual(insert, {
    ok: true,
    data: {
      site: "chatgpt",
      inserted: true,
      method: "textarea-native-setter"
    }
  });
  assert.deepEqual(bridgeCalls, [
    { route: "read", tabId: 5 },
    { route: "insert", tabId: 5, text: "Optimized prompt" }
  ]);

  const contentSender = createContentScriptSender("prompttone-test", 5);
  for (const message of [
    { type: "PAGE_READ_PROMPT", payload: { tabId: 5 } },
    { type: "PAGE_INSERT_PROMPT", payload: { tabId: 5, text: "Optimized" } }
  ]) {
    const response = await router.handle(message, contentSender);
    assert.equal(response.ok, false);
    assert.equal(response.error.code, ERROR_CODES.UNAUTHORIZED_SENDER);
  }

  const invalidMessages = [
    { type: "PAGE_READ_PROMPT", payload: {} },
    { type: "PAGE_READ_PROMPT", payload: { tabId: -1 } },
    { type: "PAGE_READ_PROMPT", payload: { tabId: "5" } },
    { type: "PAGE_READ_PROMPT", payload: { tabId: 1.5 } },
    { type: "PAGE_READ_PROMPT", payload: { tabId: 5, extra: true } },
    { type: "PAGE_INSERT_PROMPT", payload: { tabId: 5 } },
    { type: "PAGE_INSERT_PROMPT", payload: { tabId: 5, text: "" } },
    {
      type: "PAGE_INSERT_PROMPT",
      payload: { tabId: 5, text: "Valid", extra: true }
    }
  ];
  const before = bridgeCalls.length;
  for (const message of invalidMessages) {
    const response = await router.handle(message, popupSender);
    assert.equal(response.ok, false);
    assert.equal(response.error.code, ERROR_CODES.INVALID_PAYLOAD);
  }
  const oversizedField = await router.handle(
    {
      type: "PAGE_INSERT_PROMPT",
      payload: { tabId: 5, text: "x".repeat(40001) }
    },
    popupSender
  );
  assert.equal(oversizedField.ok, false);
  assert.equal(oversizedField.error.code, ERROR_CODES.INVALID_PAYLOAD);
  assert.equal(bridgeCalls.length, before);

  const oversizedMessage = await router.handle(
    {
      type: "PAGE_INSERT_PROMPT",
      payload: {
        tabId: 5,
        text: "Valid",
        padding: String.fromCharCode(0).repeat(45000)
      }
    },
    popupSender
  );
  assert.equal(oversizedMessage.ok, false);
  assert.equal(oversizedMessage.error.code, ERROR_CODES.MESSAGE_TOO_LARGE);
  assert.equal(bridgeCalls.length, before);

  const maxUnicodeText = "中".repeat(LIMITS.MAX_OUTPUT_LENGTH);
  const maxUnicodeInsert = await router.handle(
    {
      type: "PAGE_INSERT_PROMPT",
      payload: { tabId: 5, text: maxUnicodeText }
    },
    popupSender
  );
  assert.equal(maxUnicodeInsert.ok, true);
  assert.equal(bridgeCalls.length, before + 1);
  assert.equal(bridgeCalls.at(-1).text, maxUnicodeText);

  const unknown = await router.handle(
    { type: "PAGE_EXECUTE_SCRIPT", payload: { tabId: 5 } },
    popupSender
  );
  assert.equal(unknown.ok, false);
  assert.equal(unknown.error.code, ERROR_CODES.UNKNOWN_MESSAGE_TYPE);

  const withoutBridge = createRouter({
    keyVault: {},
    settingsStore: {},
    runtimeId: "prompttone-test",
    extensionBaseUrl: "moz-extension://prompttone-test/"
  });
  const readWithoutBridge = await withoutBridge.handle(
    { type: "PAGE_READ_PROMPT", payload: { tabId: 5 } },
    popupSender
  );
  assert.equal(readWithoutBridge.ok, false);
  assert.equal(readWithoutBridge.error.code, ERROR_CODES.PAGE_UNAVAILABLE);
  const insertWithoutBridge = await withoutBridge.handle(
    { type: "PAGE_INSERT_PROMPT", payload: { tabId: 5, text: "Valid" } },
    popupSender
  );
  assert.equal(insertWithoutBridge.ok, false);
  assert.equal(insertWithoutBridge.error.code, ERROR_CODES.PAGE_UNAVAILABLE);
});
