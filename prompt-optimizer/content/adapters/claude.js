(function (root) {
  "use strict";

  const common = root.PromptToneAdapterCommon;
  if (!common) {
    return;
  }
  const registry =
    root.PromptToneAdapters || (root.PromptToneAdapters = Object.create(null));

  const HOSTNAMES = Object.freeze(["claude.ai"]);
  const SELECTORS = Object.freeze([
    "[data-testid='chat-input'] div.ProseMirror[contenteditable='true']",
    "[data-testid='chat-input'] [contenteditable='true'][role='textbox']",
    "div.ProseMirror[contenteditable='true'][data-placeholder*='Reply' i]",
    "div.ProseMirror[contenteditable='true'][data-placeholder*='Write your prompt' i]",
    "fieldset div.ProseMirror[contenteditable='true']"
  ]);

  registry.claude = Object.freeze({
    id: "claude",
    label: "Claude",
    hostnames: HOSTNAMES,
    matches(location) {
      return Boolean(
        location &&
          typeof location.hostname === "string" &&
          HOSTNAMES.includes(location.hostname.toLowerCase())
      );
    },
    findEditor(doc, win) {
      return common.findFirstVisible(doc, SELECTORS, win, {
        allowTextarea: false
      });
    },
    readPrompt(editor) {
      return common.readEditorText(editor);
    },
    insertPrompt(editor, text, context) {
      return common.insertEditorText(editor, text, context);
    }
  });
})(globalThis);
