import test from "node:test";
import assert from "node:assert/strict";

import "../../prompt-optimizer/content/adapters/common.js";
import "../../prompt-optimizer/content/adapters/chatgpt.js";
import "../../prompt-optimizer/content/adapters/gemini.js";
import "../../prompt-optimizer/content/adapters/claude.js";
import "../../prompt-optimizer/content/content.js";

import {
  createFakeDocument,
  createFakeElement
} from "../helpers/fakeDom.js";

const common = globalThis.PromptToneAdapterCommon;
const adapters = globalThis.PromptToneAdapters;
const content = globalThis.PromptToneContent;

class FakeEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.bubbles = Boolean(init.bubbles);
    this.composed = Boolean(init.composed);
    this.defaultPrevented = false;
  }

  preventDefault() {
    this.defaultPrevented = true;
  }
}

function createWindow({
  hostname = "chatgpt.com",
  selection = null
} = {}) {
  return {
    location: { hostname },
    Event: FakeEvent,
    getSelection() {
      return selection;
    },
    getComputedStyle(element) {
      return element._style || {};
    }
  };
}

function createSelection() {
  const ranges = [];
  return {
    removed: 0,
    ranges,
    removeAllRanges() {
      this.removed += 1;
      ranges.length = 0;
    },
    addRange(range) {
      ranges.push(range);
    }
  };
}

function hiddenVariants() {
  return [
    createFakeElement("div", { hidden: true, isContentEditable: true }),
    createFakeElement("div", { isConnected: false, isContentEditable: true }),
    createFakeElement("div", { disabled: true, isContentEditable: true }),
    createFakeElement("div", { readOnly: true, isContentEditable: true }),
    createFakeElement("div", {
      isContentEditable: true,
      attributes: { "aria-hidden": "true" }
    }),
    createFakeElement("div", {
      isContentEditable: true,
      attributes: { inert: "" }
    }),
    createFakeElement("div", {
      isContentEditable: true,
      rect: { width: 0, height: 40 }
    }),
    createFakeElement("div", {
      isContentEditable: true,
      rect: { width: 120, height: 0 }
    }),
    createFakeElement("div", {
      isContentEditable: true,
      style: { display: "none" }
    }),
    createFakeElement("div", {
      isContentEditable: true,
      style: { visibility: "hidden" }
    }),
    createFakeElement("div", {
      isContentEditable: true,
      style: { opacity: "0" }
    }),
    createFakeElement("div", { isContentEditable: true, closestHidden: true })
  ];
}

test("site adapters match only their approved HTTPS-style hostnames", () => {
  assert.equal(adapters.chatgpt.matches({ hostname: "chatgpt.com" }), true);
  assert.equal(adapters.chatgpt.matches({ hostname: "CHATGPT.COM" }), true);
  assert.equal(adapters.chatgpt.matches({ hostname: "chat.openai.com" }), true);
  assert.equal(adapters.chatgpt.matches({ hostname: "gemini.google.com" }), false);
  assert.equal(adapters.chatgpt.matches({ hostname: "chatgpt.com.evil.test" }), false);
  assert.equal(adapters.chatgpt.matches({ hostname: "evilchatgpt.com" }), false);
  assert.equal(adapters.chatgpt.matches(null), false);

  assert.equal(adapters.gemini.matches({ hostname: "gemini.google.com" }), true);
  assert.equal(adapters.gemini.matches({ hostname: "chatgpt.com" }), false);
  assert.equal(adapters.claude.matches({ hostname: "claude.ai" }), true);
  assert.equal(adapters.claude.matches({ hostname: "claude.ai.evil.test" }), false);

  assert.equal(
    content.getSiteAdapter({ hostname: "chatgpt.com" }, adapters).id,
    "chatgpt"
  );
  assert.equal(
    content.getSiteAdapter({ hostname: "gemini.google.com" }, adapters).id,
    "gemini"
  );
  assert.equal(
    content.getSiteAdapter({ hostname: "claude.ai" }, adapters).id,
    "claude"
  );
  assert.equal(
    content.getSiteAdapter({ hostname: "example.com" }, adapters),
    null
  );
  assert.equal(content.getSiteAdapter({ hostname: "chatgpt.com" }, null), null);
  assert.equal(content.getSiteAdapter(null, adapters), null);
});

test("visibility checks reject hidden, disabled, inert, zero-size, or display-hidden editors", () => {
  const win = createWindow();
  for (const element of hiddenVariants()) {
    assert.equal(
      common.isVisible(element, win),
      false,
      `expected hidden variant to be rejected: ${JSON.stringify(element._style)}`
    );
    assert.equal(common.isUsableEditor(element, win, { allowTextarea: true }), false);
  }

  const hiddenTextarea = createFakeElement("textarea", {
    attributes: { type: "hidden" }
  });
  assert.equal(common.isTextarea(hiddenTextarea), true);
  assert.equal(
    common.isUsableEditor(hiddenTextarea, win, { allowTextarea: true }),
    false
  );
});

test("site-specific detection chooses visible supported editors and ignores unrelated or disallowed elements", () => {
  const win = createWindow();
  const docHarness = createFakeDocument();
  const doc = docHarness.document;

  const chatgptVisible = createFakeElement("div", {
    isContentEditable: true,
    innerText: "ChatGPT prompt"
  });
  const chatgptHidden = createFakeElement("div", {
    isContentEditable: true,
    hidden: true
  });
  const chatgptSelector = "#prompt-textarea[contenteditable='true']";
  doc.registerSelector(chatgptSelector, [chatgptHidden, chatgptVisible]);
  const chatgptUnrelated = createFakeElement("textarea", { value: "unrelated" });
  doc.registerSelector("textarea", [chatgptUnrelated]);

  const chatgptEditor = adapters.chatgpt.findEditor(doc, win);
  assert.equal(chatgptEditor, chatgptVisible);

  const noChatgptDoc = createFakeDocument().document;
  noChatgptDoc.registerSelector("textarea", [chatgptUnrelated]);
  assert.equal(adapters.chatgpt.findEditor(noChatgptDoc, win), null);

  const geminiDoc = createFakeDocument().document;
  const geminiEditor = createFakeElement("div", {
    isContentEditable: true,
    innerText: "Gemini prompt"
  });
  geminiDoc.registerSelector(
    "rich-textarea .ql-editor[contenteditable='true']",
    [geminiEditor]
  );
  assert.equal(adapters.gemini.findEditor(geminiDoc, win), geminiEditor);

  const geminiTextareaDoc = createFakeDocument().document;
  geminiTextareaDoc.registerSelector(
    "rich-textarea .ql-editor[contenteditable='true']",
    [chatgptUnrelated]
  );
  assert.equal(adapters.gemini.findEditor(geminiTextareaDoc, win), null);

  const claudeDoc = createFakeDocument().document;
  const claudeEditor = createFakeElement("div", {
    isContentEditable: true,
    innerText: "Claude prompt"
  });
  claudeDoc.registerSelector(
    "[data-testid='chat-input'] div.ProseMirror[contenteditable='true']",
    [claudeEditor]
  );
  assert.equal(adapters.claude.findEditor(claudeDoc, win), claudeEditor);

  const claudeTextareaDoc = createFakeDocument().document;
  claudeTextareaDoc.registerSelector(
    "[data-testid='chat-input'] div.ProseMirror[contenteditable='true']",
    [chatgptUnrelated]
  );
  assert.equal(adapters.claude.findEditor(claudeTextareaDoc, win), null);
});

test("safe prompt reads return plain text from visible textarea or contenteditable editors", () => {
  const textarea = createFakeElement("textarea", {
    value: "Textarea prompt\nsecond line"
  });
  assert.equal(
    common.readEditorText(textarea),
    "Textarea prompt\nsecond line"
  );

  const contentEditable = createFakeElement("div", {
    isContentEditable: true,
    innerText: "Inner prompt text",
    textContent: "Fallback text"
  });
  assert.equal(common.readEditorText(contentEditable), "Inner prompt text");

  const textOnly = createFakeElement("div", {
    isContentEditable: true,
    textContent: "Text content prompt"
  });
  assert.equal(common.readEditorText(textOnly), "Text content prompt");
  assert.equal(common.readEditorText(null), "");
});

test("textarea insertion uses native value setter semantics and dispatches an input event", () => {
  const win = createWindow();
  const text = "Optimized textarea prompt\nwith <b>literal</b> markup";
  const native = Object.create({
    backing: "Original",
    setCalls: 0,
    get value() {
      return this.backing;
    },
    set value(next) {
      this.setCalls += 1;
      this.backing = next;
    }
  });
  Object.assign(native, {
    tagName: "TEXTAREA",
    hidden: false,
    disabled: false,
    readOnly: false,
    isConnected: true,
    dispatchedEvents: [],
    getAttribute: () => null,
    hasAttribute: () => false,
    getBoundingClientRect: () => ({ width: 120, height: 40 }),
    dispatchEvent(event) {
      this.dispatchedEvents.push(event);
      return true;
    }
  });
  const proto = Object.getPrototypeOf(native);
  const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
  assert.equal(typeof descriptor.set, "function");

  const result = common.insertEditorText(native, text, {
    document: createFakeDocument().document,
    window: win
  });
  assert.deepEqual(result, { ok: true, method: "textarea-native-setter" });
  assert.equal(native.value, text);
  assert.equal(native.setCalls, 1);
  assert.equal(native.dispatchedEvents.length, 1);
  assert.equal(native.dispatchedEvents[0].type, "input");
  assert.equal(native.dispatchedEvents[0].bubbles, true);
  assert.equal(native.dispatchedEvents[0].composed, true);

  const plain = createFakeElement("textarea", { value: "Original" });
  const plainResult = common.insertEditorText(plain, "Replacement text", {
    document: createFakeDocument().document,
    window: win
  });
  assert.deepEqual(plainResult, { ok: true, method: "textarea-native-setter" });
  assert.equal(plain.value, "Replacement text");
  assert.equal(plain.dispatchedEvents.length, 1);
});

test("contenteditable insertion prefers selection insertText, falls back to plain text nodes, and never auto-submits", () => {
  const win = createWindow();
  const harness = createFakeDocument();
  const doc = harness.document;
  const selection = createSelection();
  harness.setSelection(selection);
  doc.execCommandResult = true;

  const editor = createFakeElement("div", {
    isContentEditable: true,
    innerText: ""
  });
  const text = "Optimized <img src=x onerror=alert(1)> prompt";
  const result = common.insertEditorText(editor, text, {
    document: doc,
    window: win
  });

  assert.deepEqual(result, { ok: true, method: "selection-exec-command" });
  assert.equal(editor._focused, true);
  assert.equal(selection.removed, 1);
  assert.equal(selection.ranges.length, 1);
  assert.equal(selection.ranges[0].node, editor);
  assert.deepEqual(
    doc.execCommandCalls.map((call) => call.command),
    ["insertText"]
  );
  assert.equal(editor.textContent, text);
  assert.equal(editor.dispatchedEvents.length, 1);
  assert.equal(editor.dispatchedEvents[0].type, "input");
  assert.equal(
    editor.dispatchedEvents.some((event) => event.type === "submit"),
    false
  );

  const fallbackHarness = createFakeDocument();
  const fallbackDoc = fallbackHarness.document;
  fallbackHarness.setSelection(createSelection());
  fallbackDoc.execCommandResult = false;
  const fallbackEditor = createFakeElement("div", {
    isContentEditable: true
  });
  const fallbackResult = common.insertEditorText(fallbackEditor, text, {
    document: fallbackDoc,
    window: win
  });
  assert.deepEqual(fallbackResult, { ok: true, method: "text-node-fallback" });
  assert.equal(fallbackEditor.children.length, 1);
  assert.equal(fallbackEditor.children[0].nodeType, 3);
  assert.equal(fallbackEditor.children[0].textContent, text);
  assert.equal(fallbackEditor.textContent, text);
  assert.equal(fallbackEditor.dispatchedEvents.length, 1);
});

test("insertion rejects hidden editors and empty text without changing the editor", () => {
  const win = createWindow();
  const hiddenEditor = createFakeElement("div", {
    isContentEditable: true,
    hidden: true,
    textContent: "Original"
  });
  const hiddenResult = common.insertEditorText(hiddenEditor, "New", {
    document: createFakeDocument().document,
    window: win
  });
  assert.deepEqual(hiddenResult, {
    ok: false,
    reason: "EDITOR_UNAVAILABLE"
  });
  assert.equal(hiddenEditor.textContent, "Original");
  assert.equal(hiddenEditor.dispatchedEvents.length, 0);

  const editor = createFakeElement("textarea", { value: "Original" });
  const emptyResult = common.insertEditorText(editor, "", {
    document: createFakeDocument().document,
    window: win
  });
  assert.deepEqual(emptyResult, { ok: false, reason: "INVALID_TEXT" });
  assert.equal(editor.value, "Original");
  assert.equal(editor.dispatchedEvents.length, 0);
});

test("content handler reads and inserts prompts only for authorized background messages", () => {
  const harness = createFakeDocument();
  const win = createWindow({ hostname: "chatgpt.com" });
  const editor = createFakeElement("textarea", {
    value: "Current ChatGPT prompt"
  });
  harness.document.registerSelector("#prompt-textarea[contenteditable='true']", [
    editor
  ]);
  const handler = content.createContentHandler({
    runtimeId: "ext-test-1",
    document: harness.document,
    window: win,
    adapters
  });

  const read = handler.handleMessage(
    { type: "PT_READ_PROMPT", payload: {} },
    { id: "ext-test-1", url: "moz-extension://ext-test-1/popup/popup.html" }
  );
  assert.deepEqual(read, {
    ok: true,
    data: { site: "chatgpt", prompt: "Current ChatGPT prompt" }
  });

  const insert = handler.handleMessage(
    { type: "PT_INSERT_PROMPT", payload: { text: "Inserted optimized prompt" } },
    { id: "ext-test-1" }
  );
  assert.deepEqual(insert, {
    ok: true,
    data: {
      site: "chatgpt",
      inserted: true,
      method: "textarea-native-setter"
    }
  });
  assert.equal(editor.value, "Inserted optimized prompt");
  assert.equal(editor.dispatchedEvents.length, 1);
  assert.equal(editor.dispatchedEvents[0].type, "input");
});

test("content handler rejects unauthorized senders, malformed messages, unknown types, and invalid payloads", () => {
  const harness = createFakeDocument();
  const win = createWindow({ hostname: "claude.ai" });
  const editor = createFakeElement("div", {
    isContentEditable: true,
    innerText: "Claude prompt"
  });
  harness.document.registerSelector(
    "[data-testid='chat-input'] div.ProseMirror[contenteditable='true']",
    [editor]
  );
  const handler = content.createContentHandler({
    runtimeId: "ext-test-2",
    document: harness.document,
    window: win,
    adapters
  });

  const unauthorized = [
    [null, "UNAUTHORIZED_SENDER"],
    [{ id: "wrong-id" }, "UNAUTHORIZED_SENDER"],
    [{ id: "ext-test-2", tab: { id: 5 } }, "UNAUTHORIZED_SENDER"]
  ];
  for (const [sender, code] of unauthorized) {
    const response = handler.handleMessage(
      { type: "PT_READ_PROMPT", payload: {} },
      sender
    );
    assert.equal(response.ok, false);
    assert.equal(response.error.code, code);
  }

  const malformed = [
    [null, "INVALID_MESSAGE"],
    ["string", "INVALID_MESSAGE"],
    [{ type: "PT_READ_PROMPT" }, "INVALID_MESSAGE"],
    [{ type: "PT_READ_PROMPT", payload: {}, extra: true }, "INVALID_MESSAGE"],
    [{ type: "PT_READ_PROMPT", payload: [] }, "INVALID_MESSAGE"]
  ];
  for (const [message, code] of malformed) {
    const response = handler.handleMessage(message, { id: "ext-test-2" });
    assert.equal(response.ok, false);
    assert.equal(response.error.code, code);
  }

  const unknown = handler.handleMessage(
    { type: "PT_EXECUTE_SCRIPT", payload: {} },
    { id: "ext-test-2" }
  );
  assert.equal(unknown.ok, false);
  assert.equal(unknown.error.code, "UNKNOWN_MESSAGE_TYPE");

  const invalidPayloads = [
    [{ type: "PT_READ_PROMPT", payload: { extra: true } }, "INVALID_PAYLOAD"],
    [
      { type: "PT_READ_PROMPT", payload: { apiKey: "SECRET_KEY_VALUE" } },
      "INVALID_PAYLOAD"
    ],
    [{ type: "PT_INSERT_PROMPT", payload: {} }, "INVALID_PAYLOAD"],
    [
      { type: "PT_INSERT_PROMPT", payload: { text: "" } },
      "INVALID_PAYLOAD"
    ],
    [
      { type: "PT_INSERT_PROMPT", payload: { text: "x", extra: 1 } },
      "INVALID_PAYLOAD"
    ],
    [
      { type: "PT_INSERT_PROMPT", payload: { text: "x".repeat(40001) } },
      "INVALID_PAYLOAD"
    ],
    [
      {
        type: "PT_INSERT_PROMPT",
        payload: { text: "x", apiKey: "SECRET_KEY_VALUE" }
      },
      "INVALID_PAYLOAD"
    ]
  ];
  for (const [message, code] of invalidPayloads) {
    const response = handler.handleMessage(message, { id: "ext-test-2" });
    assert.equal(response.ok, false);
    assert.equal(response.error.code, code);
    assert.equal(JSON.stringify(response).includes("SECRET_KEY_VALUE"), false);
    assert.equal(JSON.stringify(response).includes("apiKey"), false);
  }
  assert.equal(editor.innerText, "Claude prompt");
  assert.equal(editor.dispatchedEvents.length, 0);
});

test("content handler reports safe errors for unsupported pages, missing editors, oversized prompt, and adapter failures", () => {
  const noEditorDoc = createFakeDocument();
  const unsupported = content.createContentHandler({
    runtimeId: "ext-test-3",
    document: noEditorDoc.document,
    window: createWindow({ hostname: "example.com" }),
    adapters
  });
  const unsupportedRead = unsupported.handleMessage(
    { type: "PT_READ_PROMPT", payload: {} },
    { id: "ext-test-3" }
  );
  assert.equal(unsupportedRead.error.code, "SITE_UNSUPPORTED");

  const missing = content.createContentHandler({
    runtimeId: "ext-test-3",
    document: noEditorDoc.document,
    window: createWindow({ hostname: "gemini.google.com" }),
    adapters
  });
  assert.equal(
    missing.handleMessage({ type: "PT_READ_PROMPT", payload: {} }, { id: "ext-test-3" })
      .error.code,
    "EDITOR_NOT_FOUND"
  );
  assert.equal(
    missing.handleMessage(
      { type: "PT_INSERT_PROMPT", payload: { text: "x" } },
      { id: "ext-test-3" }
    ).error.code,
    "EDITOR_NOT_FOUND"
  );

  const tooLongHarness = createFakeDocument();
  const tooLongEditor = createFakeElement("textarea", {
    value: "p".repeat(20001)
  });
  tooLongHarness.document.registerSelector(
    "#prompt-textarea[contenteditable='true']",
    [tooLongEditor]
  );
  const tooLong = content.createContentHandler({
    runtimeId: "ext-test-3",
    document: tooLongHarness.document,
    window: createWindow({ hostname: "chatgpt.com" }),
    adapters
  });
  const tooLongResponse = tooLong.handleMessage(
    { type: "PT_READ_PROMPT", payload: {} },
    { id: "ext-test-3" }
  );
  assert.equal(tooLongResponse.ok, false);
  assert.equal(tooLongResponse.error.code, "INVALID_PAYLOAD");
  assert.equal(JSON.stringify(tooLongResponse).includes("pppp"), false);

  const brokenAdapters = {
    broken: {
      id: "broken",
      matches: () => true,
      findEditor: () => createFakeElement("div", { isContentEditable: true }),
      readPrompt: () => {
        throw new Error("SECRET_INTERNAL_ERROR");
      },
      insertPrompt: () => {
        throw new Error("SECRET_INTERNAL_ERROR");
      }
    },
    nonString: {
      id: "nonString",
      matches: () => false,
      findEditor: () => null,
      readPrompt: () => 123
    }
  };
  const broken = content.createContentHandler({
    runtimeId: "ext-test-3",
    document: noEditorDoc.document,
    window: createWindow({ hostname: "chatgpt.com" }),
    adapters: brokenAdapters
  });
  const brokenRead = broken.handleMessage(
    { type: "PT_READ_PROMPT", payload: {} },
    { id: "ext-test-3" }
  );
  assert.equal(brokenRead.error.code, "EDITOR_NOT_FOUND");
  assert.equal(JSON.stringify(brokenRead).includes("SECRET_INTERNAL_ERROR"), false);
  const brokenInsert = broken.handleMessage(
    { type: "PT_INSERT_PROMPT", payload: { text: "x" } },
    { id: "ext-test-3" }
  );
  assert.equal(brokenInsert.error.code, "INSERT_FAILED");
  assert.equal(JSON.stringify(brokenInsert).includes("SECRET_INTERNAL_ERROR"), false);
});
