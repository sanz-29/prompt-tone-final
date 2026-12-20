(function (root) {
  "use strict";

  const common = root.PromptToneAdapterCommon;
  if (!common) {
    return;
  }
  const registry =
    root.PromptToneAdapters || (root.PromptToneAdapters = Object.create(null));

  const HOSTNAMES = Object.freeze(["gemini.google.com"]);
  const SELECTORS = Object.freeze([
    "rich-textarea .ql-editor[contenteditable='true']",
    "rich-textarea div[contenteditable='true'][role='textbox']",
    "div.ql-editor[contenteditable='true'][aria-label*='prompt' i]",
    "div[contenteditable='true'][role='textbox'][aria-label*='prompt' i]"
  ]);

  registry.gemini = Object.freeze({
    id: "gemini",
    label: "Gemini",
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
