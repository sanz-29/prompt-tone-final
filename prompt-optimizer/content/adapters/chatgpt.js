(function (root) {
  "use strict";

  const common = root.PromptToneAdapterCommon;
  if (!common) {
    return;
  }
  const registry =
    root.PromptToneAdapters || (root.PromptToneAdapters = Object.create(null));

  const HOSTNAMES = Object.freeze(["chatgpt.com", "chat.openai.com"]);
  const SELECTORS = Object.freeze([
    "#prompt-textarea[contenteditable='true']",
    "div#prompt-textarea.ProseMirror",
    "textarea#prompt-textarea",
    "form[data-type='unified-composer'] #prompt-textarea",
    "div.ProseMirror[contenteditable='true'][data-placeholder*='Message' i]"
  ]);

  registry.chatgpt = Object.freeze({
    id: "chatgpt",
    label: "ChatGPT",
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
        allowTextarea: true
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
