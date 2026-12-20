(function (root) {
  "use strict";

  function isTextarea(element) {
    return Boolean(
      element &&
        (element.tagName === "TEXTAREA" ||
          String(element.tagName || "").toLowerCase() === "textarea")
    );
  }

  function isContentEditable(element) {
    if (!element) {
      return false;
    }
    if (element.isContentEditable === true) {
      return true;
    }
    if (typeof element.getAttribute !== "function") {
      return false;
    }
    const value = element.getAttribute("contenteditable");
    return value === "true" || value === "" || value === "plaintext-only";
  }

  function getComputedStyleSafe(win, element) {
    if (!win || typeof win.getComputedStyle !== "function") {
      return null;
    }
    try {
      return win.getComputedStyle(element);
    } catch {
      return null;
    }
  }

  function isVisible(element, win) {
    if (!element || typeof element.getBoundingClientRect !== "function") {
      return false;
    }
    if (element.isConnected === false || element.hidden === true) {
      return false;
    }
    if (element.disabled === true || element.readOnly === true) {
      return false;
    }
    if (typeof element.getAttribute === "function") {
      if (element.getAttribute("aria-hidden") === "true") {
        return false;
      }
      if (
        typeof element.hasAttribute === "function" &&
        element.hasAttribute("inert")
      ) {
        return false;
      }
    }
    let rect;
    try {
      rect = element.getBoundingClientRect();
    } catch {
      return false;
    }
    if (!rect || rect.width <= 0 || rect.height <= 0) {
      return false;
    }
    const style = getComputedStyleSafe(win, element);
    if (style) {
      if (
        style.display === "none" ||
        style.visibility === "hidden" ||
        style.visibility === "collapse"
      ) {
        return false;
      }
      if (style.opacity !== undefined && Number(style.opacity) === 0) {
        return false;
      }
    }
    if (typeof element.closest === "function") {
      try {
        if (element.closest('[hidden], [aria-hidden="true"], [inert]')) {
          return false;
        }
      } catch {
        return false;
      }
    }
    return true;
  }

  function isUsableEditor(element, win, options = {}) {
    const allowTextarea = options.allowTextarea !== false;
    if (!element || !isVisible(element, win)) {
      return false;
    }
    if (isTextarea(element)) {
      if (!allowTextarea) {
        return false;
      }
      if (
        typeof element.getAttribute === "function" &&
        element.getAttribute("type") === "hidden"
      ) {
        return false;
      }
      return true;
    }
    return isContentEditable(element);
  }

  function findFirstVisible(doc, selectors, win, options = {}) {
    if (!doc || typeof doc.querySelectorAll !== "function") {
      return null;
    }
    for (const selector of selectors) {
      let nodes;
      try {
        nodes = doc.querySelectorAll(selector);
      } catch {
        continue;
      }
      if (!nodes) {
        continue;
      }
      const list = Array.from(nodes);
      for (const element of list) {
        if (isUsableEditor(element, win, options)) {
          return element;
        }
      }
    }
    return null;
  }

  function readEditorText(editor) {
    if (!editor) {
      return "";
    }
    if (isTextarea(editor)) {
      return typeof editor.value === "string" ? editor.value : "";
    }
    if (typeof editor.innerText === "string") {
      return editor.innerText;
    }
    if (typeof editor.textContent === "string") {
      return editor.textContent;
    }
    return "";
  }

  function dispatchInputEvent(element, win, text) {
    if (!element || typeof element.dispatchEvent !== "function") {
      return;
    }
    let event = null;
    try {
      if (win && typeof win.InputEvent === "function") {
        event = new win.InputEvent("input", {
          bubbles: true,
          composed: true,
          inputType: "insertText",
          data: text
        });
      }
    } catch {
      event = null;
    }
    if (!event) {
      const EventCtor =
        (win && typeof win.Event === "function" && win.Event) ||
        (typeof root.Event === "function" ? root.Event : null);
      if (EventCtor) {
        event = new EventCtor("input", { bubbles: true, composed: true });
      }
    }
    if (event) {
      element.dispatchEvent(event);
    }
  }

  function setTextareaValue(element, text, win) {
    let setter = null;
    try {
      let proto =
        win && win.HTMLTextAreaElement
          ? win.HTMLTextAreaElement.prototype
          : Object.getPrototypeOf(element);
      while (proto && !setter) {
        const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
        if (descriptor && typeof descriptor.set === "function") {
          setter = descriptor.set;
        }
        proto = Object.getPrototypeOf(proto);
      }
    } catch {
      setter = null;
    }

    if (setter) {
      setter.call(element, text);
    } else {
      element.value = text;
    }
    dispatchInputEvent(element, win, text);
    return { ok: true, method: "textarea-native-setter" };
  }

  function insertIntoContentEditable(element, text, doc, win) {
    if (typeof element.focus === "function") {
      try {
        element.focus();
      } catch {
        // Focus failure must not prevent a safe explicit insertion attempt.
      }
    }

    let inserted = false;
    let method = null;
    let selection = null;
    if (win && typeof win.getSelection === "function") {
      try {
        selection = win.getSelection();
      } catch {
        selection = null;
      }
    }
    if (
      !selection &&
      doc &&
      typeof doc.getSelection === "function"
    ) {
      try {
        selection = doc.getSelection();
      } catch {
        selection = null;
      }
    }

    let range = null;
    if (doc && typeof doc.createRange === "function") {
      try {
        range = doc.createRange();
      } catch {
        range = null;
      }
    }

    if (selection && range) {
      try {
        range.selectNodeContents(element);
        selection.removeAllRanges();
        selection.addRange(range);
        if (
          typeof doc.execCommand === "function" &&
          doc.execCommand("insertText", false, text) === true
        ) {
          inserted = true;
          method = "selection-exec-command";
        }
      } catch {
        inserted = false;
      }
    }

    if (!inserted) {
      try {
        if (
          doc &&
          typeof doc.createTextNode === "function" &&
          typeof element.replaceChildren === "function"
        ) {
          element.replaceChildren(doc.createTextNode(text));
          method = "text-node-fallback";
        } else if (typeof element.textContent !== "undefined") {
          element.textContent = text;
          method = "text-content-fallback";
        } else {
          return { ok: false, reason: "INSERT_FAILED" };
        }
        inserted = true;
      } catch {
        return { ok: false, reason: "INSERT_FAILED" };
      }
    }

    dispatchInputEvent(element, win, text);
    return { ok: true, method };
  }

  function insertEditorText(editor, text, context = {}) {
    const doc = context.document;
    const win = context.window;
    if (typeof text !== "string" || text.length === 0) {
      return { ok: false, reason: "INVALID_TEXT" };
    }
    if (!isUsableEditor(editor, win, { allowTextarea: true })) {
      return { ok: false, reason: "EDITOR_UNAVAILABLE" };
    }
    if (isTextarea(editor)) {
      return setTextareaValue(editor, text, win);
    }
    return insertIntoContentEditable(editor, text, doc, win);
  }

  root.PromptToneAdapterCommon = Object.freeze({
    isTextarea,
    isContentEditable,
    isVisible,
    isUsableEditor,
    findFirstVisible,
    readEditorText,
    insertEditorText
  });
})(globalThis);
