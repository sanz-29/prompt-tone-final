(function (root) {
  "use strict";

  const MAX_PROMPT_LENGTH = 20000;
  const MAX_OUTPUT_LENGTH = 40000;
  const MESSAGE_TYPES = Object.freeze({
    READ_PROMPT: "PT_READ_PROMPT",
    INSERT_PROMPT: "PT_INSERT_PROMPT"
  });

  function isPlainObject(value) {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return false;
    }
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
  }

  function hasExactKeys(object, keys) {
    if (!isPlainObject(object)) {
      return false;
    }
    const actual = Object.keys(object);
    return (
      actual.length === keys.length &&
      keys.every((key) => Object.prototype.hasOwnProperty.call(object, key))
    );
  }

  function failure(code, message) {
    return {
      ok: false,
      error: { code, message }
    };
  }

  function getSiteAdapter(location, adapters) {
    if (
      !location ||
      typeof location.hostname !== "string" ||
      typeof adapters !== "object" ||
      adapters === null ||
      Array.isArray(adapters)
    ) {
      return null;
    }
    for (const key of Object.keys(adapters)) {
      const adapter = adapters[key];
      if (
        adapter &&
        typeof adapter === "object" &&
        typeof adapter.matches === "function"
      ) {
        try {
          if (adapter.matches(location)) {
            return adapter;
          }
        } catch {
          // Ignore a broken adapter and continue checking the others.
        }
      }
    }
    return null;
  }

  function createContentHandler({
    runtimeId,
    document: doc,
    window: win,
    adapters
  } = {}) {
    function getAdapter() {
      return getSiteAdapter(win && win.location, adapters);
    }

    function requireAdapter() {
      const adapter = getAdapter();
      if (!adapter) {
        return null;
      }
      return adapter;
    }

    function findEditor(adapter) {
      if (!adapter || typeof adapter.findEditor !== "function") {
        return null;
      }
      try {
        return adapter.findEditor(doc, win) || null;
      } catch {
        return null;
      }
    }

    function handleRead() {
      const adapter = requireAdapter();
      if (!adapter) {
        return failure("SITE_UNSUPPORTED", "This website is not supported.");
      }
      const editor = findEditor(adapter);
      if (!editor) {
        return failure(
          "EDITOR_NOT_FOUND",
          "No supported prompt editor was found on this page."
        );
      }
      let prompt;
      try {
        prompt =
          typeof adapter.readPrompt === "function"
            ? adapter.readPrompt(editor)
            : "";
      } catch {
        return failure(
          "EDITOR_NOT_FOUND",
          "The prompt editor could not be read."
        );
      }
      if (typeof prompt !== "string") {
        return failure("INVALID_PAYLOAD", "Prompt text is invalid.");
      }
      if (prompt.length > MAX_PROMPT_LENGTH) {
        return failure(
          "INVALID_PAYLOAD",
          "The prompt exceeds the allowed length."
        );
      }
      return {
        ok: true,
        data: {
          site: adapter.id,
          prompt
        }
      };
    }

    function handleInsert(payload) {
      if (!hasExactKeys(payload, ["text"])) {
        return failure("INVALID_PAYLOAD", "Insert payload is invalid.");
      }
      const text = payload.text;
      if (
        typeof text !== "string" ||
        text.length === 0 ||
        text.length > MAX_OUTPUT_LENGTH
      ) {
        return failure("INVALID_PAYLOAD", "Text to insert is invalid.");
      }

      const adapter = requireAdapter();
      if (!adapter) {
        return failure("SITE_UNSUPPORTED", "This website is not supported.");
      }
      const editor = findEditor(adapter);
      if (!editor) {
        return failure(
          "EDITOR_NOT_FOUND",
          "No supported prompt editor was found on this page."
        );
      }

      let result;
      try {
        result =
          typeof adapter.insertPrompt === "function"
            ? adapter.insertPrompt(editor, text, { document: doc, window: win })
            : null;
      } catch {
        result = null;
      }
      if (!result || result.ok !== true || typeof result.method !== "string") {
        return failure(
          "INSERT_FAILED",
          "The optimized prompt could not be inserted into the editor."
        );
      }
      return {
        ok: true,
        data: {
          site: adapter.id,
          inserted: true,
          method: result.method
        }
      };
    }

    function handleMessage(message, sender) {
      if (
        typeof runtimeId !== "string" ||
        runtimeId.length === 0 ||
        !sender ||
        typeof sender !== "object" ||
        sender.id !== runtimeId ||
        sender.tab
      ) {
        return failure(
          "UNAUTHORIZED_SENDER",
          "Message sender is not authorized."
        );
      }
      if (
        !isPlainObject(message) ||
        !hasExactKeys(message, ["type", "payload"]) ||
        typeof message.type !== "string" ||
        !isPlainObject(message.payload)
      ) {
        return failure("INVALID_MESSAGE", "Message format is invalid.");
      }

      switch (message.type) {
        case MESSAGE_TYPES.READ_PROMPT:
          if (!hasExactKeys(message.payload, [])) {
            return failure("INVALID_PAYLOAD", "Read payload is invalid.");
          }
          return handleRead();
        case MESSAGE_TYPES.INSERT_PROMPT:
          return handleInsert(message.payload);
        default:
          return failure(
            "UNKNOWN_MESSAGE_TYPE",
            "Message type is not supported."
          );
      }
    }

    return Object.freeze({
      handleMessage,
      handleRead,
      handleInsert
    });
  }

  root.PromptToneContent = Object.freeze({
    createContentHandler,
    getSiteAdapter,
    MESSAGE_TYPES,
    MAX_PROMPT_LENGTH,
    MAX_OUTPUT_LENGTH
  });

  const browserApi = root.browser || root.chrome;
  if (
    browserApi &&
    browserApi.runtime &&
    typeof browserApi.runtime.id === "string" &&
    browserApi.runtime.onMessage &&
    typeof browserApi.runtime.onMessage.addListener === "function"
  ) {
    const handler = createContentHandler({
      runtimeId: browserApi.runtime.id,
      document: root.document,
      window: root,
      adapters: root.PromptToneAdapters || Object.create(null)
    });
    browserApi.runtime.onMessage.addListener((message, sender) =>
      Promise.resolve(handler.handleMessage(message, sender))
    );
  }
})(globalThis);
