import test from "node:test";
import assert from "node:assert/strict";
import {
  MESSAGE_TYPES,
  validateApiKey,
  validateHistoryId,
  validateMessage,
  validateModelId,
  validateOpenRouterModelId,
  validateOptimizedText,
  validatePromptText,
  validateProviderModelId,
  validateTabId
} from "../prompt-optimizer/background/security/schemas.js";
import { ERROR_CODES } from "../prompt-optimizer/background/security/errors.js";
import { LIMITS } from "../prompt-optimizer/background/security/limits.js";

function assertCode(fn, code) {
  assert.throws(
    fn,
    (error) => {
      assert.equal(error.name, "AppError");
      assert.equal(error.code, code);
      return true;
    }
  );
}

test("valid messages pass strict validation", () => {
  assert.deepEqual(
    validateMessage({ type: MESSAGE_TYPES.PING, payload: {} }),
    { type: "PING", payload: {} }
  );

  assert.deepEqual(
    validateMessage({
      type: MESSAGE_TYPES.KEYS_SET,
      payload: { provider: "openai", apiKey: "test-key-123456" }
    }),
    {
      type: "KEYS_SET",
      payload: { provider: "openai", apiKey: "test-key-123456" }
    }
  );

  assert.deepEqual(
    validateMessage({
      type: MESSAGE_TYPES.KEYS_CLEAR,
      payload: { provider: "all" }
    }),
    { type: "KEYS_CLEAR", payload: { provider: "all" } }
  );

  assert.deepEqual(
    validateMessage({
      type: MESSAGE_TYPES.SETTINGS_SET,
      payload: { historyEnabled: false, defaultMode: "learning" }
    }),
    {
      type: "SETTINGS_SET",
      payload: { historyEnabled: false, defaultMode: "learning" }
    }
  );

  assert.deepEqual(
    validateMessage({
      type: MESSAGE_TYPES.SETTINGS_SET,
      payload: { selectedProvider: null }
    }),
    {
      type: "SETTINGS_SET",
      payload: { selectedProvider: null }
    }
  );
});

test("provider generation payloads require a provider, prompt, and optional valid model", () => {
  assert.deepEqual(
    validateMessage({
      type: MESSAGE_TYPES.PROVIDER_GENERATE,
      payload: { provider: "openai", prompt: "  hello world  " }
    }),
    {
      type: "PROVIDER_GENERATE",
      payload: { provider: "openai", prompt: "hello world" }
    }
  );

  assert.deepEqual(
    validateMessage({
      type: MESSAGE_TYPES.PROVIDER_GENERATE,
      payload: {
        provider: "anthropic",
        prompt: "hello",
        model: "claude-haiku-5-5"
      }
    }),
    {
      type: "PROVIDER_GENERATE",
      payload: {
        provider: "anthropic",
        prompt: "hello",
        model: "claude-haiku-5-5"
      }
    }
  );

  const invalidPayloads = [
    { prompt: "hello" },
    { provider: "openai" },
    { provider: "openai", prompt: "" },
    { provider: "azure", prompt: "hello" },
    { provider: "openai", prompt: "hello", model: null },
    { provider: "openai", prompt: "hello", model: "../escape" },
    { provider: "openai", prompt: "hello", model: "has space" },
    { provider: "openai", prompt: "hello", model: "" },
    {
      provider: "openai",
      prompt: "hello",
      endpoint: "https://evil.example"
    },
    {
      provider: "openai",
      prompt: "hello",
      apiKey: "should-not-be-accepted"
    }
  ];

  for (const payload of invalidPayloads) {
    assertCode(
      () =>
        validateMessage({
          type: MESSAGE_TYPES.PROVIDER_GENERATE,
          payload
        }),
      ERROR_CODES.INVALID_PAYLOAD
    );
  }
});

test("model identifiers are bounded and cannot alter request paths", () => {
  for (const model of [
    "gpt-6-luna",
    "gemini-4-hydrogen",
    "claude-haiku-5-5",
    "model.v1-beta_2",
    "x".repeat(LIMITS.MAX_MODEL_LENGTH)
  ]) {
    assert.equal(validateModelId(model), model);
  }

  for (const model of [
    "",
    " ",
    "has space",
    "../escape",
    "model/path",
    "model?query",
    "model#fragment",
    "model\\path",
    "\u0000",
    "x".repeat(LIMITS.MAX_MODEL_LENGTH + 1),
    null,
    5,
    {}
  ]) {
    assertCode(
      () => validateModelId(model),
      ERROR_CODES.INVALID_PAYLOAD
    );
  }
});

test("OpenRouter payloads require an explicit namespaced model identifier", () => {
  for (const model of [
    "example/model-v1",
    "example/model-v1:free",
    "author-name/model.v2:beta"
  ]) {
    assert.deepEqual(
      validateMessage({
        type: MESSAGE_TYPES.PROVIDER_GENERATE,
        payload: { provider: "openrouter", prompt: "hello", model }
      }),
      {
        type: "PROVIDER_GENERATE",
        payload: { provider: "openrouter", prompt: "hello", model }
      }
    );
    assert.equal(validateOpenRouterModelId(model), model);
  }

  assertCode(
    () =>
      validateMessage({
        type: MESSAGE_TYPES.PROVIDER_GENERATE,
        payload: { provider: "openrouter", prompt: "hello" }
      }),
    ERROR_CODES.INVALID_PAYLOAD
  );

  for (const model of [
    "",
    "no-slash-model",
    "/leading",
    "trailing/",
    "vendor/model/extra",
    "vendor/model?query",
    "vendor/model#fragment",
    "vendor/model with space",
    "../escape/model",
    "vendor\\model",
    "x".repeat(LIMITS.MAX_MODEL_LENGTH + 1),
    null,
    123
  ]) {
    assertCode(
      () =>
        validateMessage({
          type: MESSAGE_TYPES.PROVIDER_GENERATE,
          payload: { provider: "openrouter", prompt: "hello", model }
        }),
      ERROR_CODES.INVALID_PAYLOAD
    );
    assertCode(
      () => validateOpenRouterModelId(model),
      ERROR_CODES.INVALID_PAYLOAD
    );
  }
});

test("unknown message types are rejected explicitly", () => {
  for (const type of ["DO_EVIL", "OPTIMIZE", "", "keys_set", 123, null]) {
    if (type === 123 || type === null) {
      assertCode(
        () => validateMessage({ type, payload: {} }),
        ERROR_CODES.INVALID_MESSAGE
      );
    } else {
      assertCode(
        () => validateMessage({ type, payload: {} }),
        ERROR_CODES.UNKNOWN_MESSAGE_TYPE
      );
    }
  }
});

test("malformed message envelopes are rejected", () => {
  for (const message of [null, undefined, "PING", [], 5, {}]) {
    assertCode(
      () => validateMessage(message),
      ERROR_CODES.INVALID_MESSAGE
    );
  }

  assertCode(
    () => validateMessage({ type: "PING" }),
    ERROR_CODES.INVALID_PAYLOAD
  );

  assertCode(
    () => validateMessage({ type: "PING", payload: {}, extra: true }),
    ERROR_CODES.INVALID_PAYLOAD
  );

  assertCode(
    () => validateMessage({ type: "PING", payload: null }),
    ERROR_CODES.INVALID_PAYLOAD
  );

  assertCode(
    () => validateMessage({ type: "PING", payload: [] }),
    ERROR_CODES.INVALID_PAYLOAD
  );
});

test("extra payload fields are rejected for every operation", () => {
  const cases = [
    { type: "PING", payload: { extra: true } },
    { type: "KEYS_STATUS", payload: { provider: "openai" } },
    { type: "SETTINGS_GET", payload: { apiKey: "leak" } },
    {
      type: "KEYS_SET",
      payload: {
        provider: "openai",
        apiKey: "test-key-123456",
        endpoint: "https://evil.example"
      }
    },
    { type: "KEYS_CLEAR", payload: { provider: "openai", all: true } },
    {
      type: "SETTINGS_SET",
      payload: { historyEnabled: true, apiKey: "test-key-123456" }
    }
  ];

  for (const message of cases) {
    assertCode(
      () => validateMessage(message),
      ERROR_CODES.INVALID_PAYLOAD
    );
  }
});

test("credential payload validation rejects invalid providers and keys", () => {
  const invalidProviders = ["azure", "", "OPENAI", null, 1, {}];
  for (const provider of invalidProviders) {
    assertCode(
      () =>
        validateMessage({
          type: "KEYS_SET",
          payload: { provider, apiKey: "test-key-123456" }
        }),
      ERROR_CODES.INVALID_PAYLOAD
    );
  }

  const invalidKeys = [
    "",
    "has space",
    "line\nbreak",
    "tab\tkey",
    "null\u0000byte",
    "x".repeat(LIMITS.MAX_API_KEY_LENGTH + 1),
    null,
    123,
    ["key"]
  ];
  for (const apiKey of invalidKeys) {
    assertCode(
      () =>
        validateMessage({
          type: "KEYS_SET",
          payload: { provider: "openai", apiKey }
        }),
      ERROR_CODES.INVALID_PAYLOAD
    );
    assertCode(
      () => validateApiKey(apiKey),
      ERROR_CODES.INVALID_PAYLOAD
    );
  }

  assert.equal(
    validateApiKey("x".repeat(LIMITS.MAX_API_KEY_LENGTH)),
    "x".repeat(LIMITS.MAX_API_KEY_LENGTH)
  );
});

test("settings payload validation is strict", () => {
  const invalidPayloads = [
    {},
    { selectedProvider: "other" },
    { selectedProvider: 123 },
    { defaultMode: "cybersecurity" },
    { defaultMode: null },
    { historyEnabled: "false" },
    { historyEnabled: 0 }
  ];

  for (const payload of invalidPayloads) {
    assertCode(
      () => validateMessage({ type: "SETTINGS_SET", payload }),
      ERROR_CODES.INVALID_PAYLOAD
    );
  }
});

test("oversized messages are rejected before dispatch", () => {
  const huge = {
    type: "PING",
    payload: {},
    padding: "x".repeat(LIMITS.MAX_MESSAGE_BYTES + 1)
  };
  assertCode(
    () => validateMessage(huge),
    ERROR_CODES.MESSAGE_TOO_LARGE
  );

  const oversizedControlRoute = {
    type: "PING",
    payload: {},
    padding: "x".repeat(LIMITS.MAX_SMALL_MESSAGE_BYTES + 1)
  };
  assertCode(
    () => validateMessage(oversizedControlRoute),
    ERROR_CODES.MESSAGE_TOO_LARGE
  );
});

test("route-aware message byte budgets accept maximum-length prompts and insertions", () => {
  const worstCasePrompt = String.fromCharCode(0).repeat(
    LIMITS.MAX_PROMPT_LENGTH
  );
  const promptMessage = validateMessage({
    type: MESSAGE_TYPES.PROMPT_OPTIMIZE,
    payload: { prompt: worstCasePrompt, mode: "general" }
  });
  assert.equal(promptMessage.payload.prompt.length, LIMITS.MAX_PROMPT_LENGTH);

  const providerPrompt = "\u4e2d".repeat(LIMITS.MAX_PROMPT_LENGTH);
  const generateMessage = validateMessage({
    type: MESSAGE_TYPES.PROVIDER_GENERATE,
    payload: { provider: "openai", prompt: providerPrompt }
  });
  assert.equal(
    generateMessage.payload.prompt.length,
    LIMITS.MAX_PROMPT_LENGTH
  );

  const worstCaseInsert = String.fromCharCode(0).repeat(
    LIMITS.MAX_OUTPUT_LENGTH
  );
  const insertMessage = validateMessage({
    type: MESSAGE_TYPES.PAGE_INSERT_PROMPT,
    payload: { tabId: 1, text: worstCaseInsert }
  });
  assert.equal(insertMessage.payload.text.length, LIMITS.MAX_OUTPUT_LENGTH);

  assertCode(
    () =>
      validateMessage({
        type: MESSAGE_TYPES.PAGE_INSERT_PROMPT,
        payload: { tabId: 1, text: "x".repeat(LIMITS.MAX_OUTPUT_LENGTH + 1) }
      }),
    ERROR_CODES.INVALID_PAYLOAD
  );

  assertCode(
    () =>
      validateMessage({
        type: MESSAGE_TYPES.PROMPT_OPTIMIZE,
        payload: {
          prompt: String.fromCharCode(0).repeat(LIMITS.MAX_PROMPT_LENGTH + 1)
        }
      }),
    ERROR_CODES.INVALID_PAYLOAD
  );

  assertCode(
    () =>
      validateMessage({
        type: MESSAGE_TYPES.PROMPT_OPTIMIZE,
        payload: {
          prompt: String.fromCharCode(0).repeat(22000)
        }
      }),
    ERROR_CODES.MESSAGE_TOO_LARGE
  );

  assertCode(
    () =>
      validateMessage({
        type: MESSAGE_TYPES.PAGE_INSERT_PROMPT,
        payload: {
          tabId: 1,
          text: "Valid",
          padding: String.fromCharCode(0).repeat(45000)
        }
      }),
    ERROR_CODES.MESSAGE_TOO_LARGE
  );
});

test("prompt and output size limits are enforced", () => {
  assert.equal(validatePromptText("  hello world  "), "hello world");
  assert.equal(
    validatePromptText("x".repeat(LIMITS.MAX_PROMPT_LENGTH)).length,
    LIMITS.MAX_PROMPT_LENGTH
  );

  for (const invalid of [
    "",
    "   ",
    null,
    5,
    "x".repeat(LIMITS.MAX_PROMPT_LENGTH + 1)
  ]) {
    assertCode(
      () => validatePromptText(invalid),
      ERROR_CODES.INVALID_PAYLOAD
    );
  }

  assert.equal(validateOptimizedText("  result  "), "result");
  assert.equal(
    validateOptimizedText("x".repeat(LIMITS.MAX_OUTPUT_LENGTH)).length,
    LIMITS.MAX_OUTPUT_LENGTH
  );

  for (const invalid of [
    "",
    "   ",
    null,
    {},
    "x".repeat(LIMITS.MAX_OUTPUT_LENGTH + 1)
  ]) {
    assertCode(
      () => validateOptimizedText(invalid),
      ERROR_CODES.INVALID_PAYLOAD
    );
  }
});

test("Day 5 provider status, page bridge, and history payloads validate strictly", () => {
  const validMessages = [
    [
      { type: MESSAGE_TYPES.PROVIDER_STATUS, payload: {} },
      { type: "PROVIDER_STATUS", payload: {} }
    ],
    [
      { type: MESSAGE_TYPES.PAGE_READ_PROMPT, payload: { tabId: 0 } },
      { type: "PAGE_READ_PROMPT", payload: { tabId: 0 } }
    ],
    [
      {
        type: MESSAGE_TYPES.PAGE_INSERT_PROMPT,
        payload: { tabId: 7, text: "  Optimized prompt text  " }
      },
      {
        type: "PAGE_INSERT_PROMPT",
        payload: { tabId: 7, text: "Optimized prompt text" }
      }
    ],
    [
      { type: MESSAGE_TYPES.HISTORY_LIST, payload: {} },
      { type: "HISTORY_LIST", payload: {} }
    ],
    [
      {
        type: MESSAGE_TYPES.HISTORY_DELETE,
        payload: { id: "hist-1_ABC.def:2" }
      },
      { type: "HISTORY_DELETE", payload: { id: "hist-1_ABC.def:2" } }
    ],
    [
      { type: MESSAGE_TYPES.HISTORY_CLEAR, payload: {} },
      { type: "HISTORY_CLEAR", payload: {} }
    ],
    [
      {
        type: MESSAGE_TYPES.SETTINGS_SET,
        payload: {
          providerModels: {
            openai: "gpt-custom",
            openrouter: "author/model:free",
            gemini: null
          }
        }
      },
      {
        type: "SETTINGS_SET",
        payload: {
          providerModels: {
            openai: "gpt-custom",
            openrouter: "author/model:free",
            gemini: null
          }
        }
      }
    ]
  ];

  for (const [input, expected] of validMessages) {
    assert.deepEqual(validateMessage(input), expected);
  }

  assert.equal(
    validateProviderModelId("openrouter", "author/model:free"),
    "author/model:free"
  );
  assert.equal(
    validateProviderModelId("openai", "gpt-custom"),
    "gpt-custom"
  );
  assert.equal(validateTabId(0), 0);
  assert.equal(validateHistoryId("hist-1_A.b:c"), "hist-1_A.b:c");

  assertCode(
    () => validateProviderModelId("openrouter", "no-namespace"),
    ERROR_CODES.INVALID_PAYLOAD
  );
  assertCode(
    () => validateProviderModelId("openai", "author/model"),
    ERROR_CODES.INVALID_PAYLOAD
  );
  for (const tabId of [-1, 1.5, "5", null, undefined, NaN]) {
    assertCode(() => validateTabId(tabId), ERROR_CODES.INVALID_PAYLOAD);
  }
  for (const id of ["", " ", "bad id", "bad/slash", "x".repeat(LIMITS.MAX_HISTORY_ID_LENGTH + 1), null, 5]) {
    assertCode(() => validateHistoryId(id), ERROR_CODES.INVALID_PAYLOAD);
  }

  const invalidPayloads = [
    { type: "PROVIDER_STATUS", payload: { extra: true } },
    { type: "PAGE_READ_PROMPT", payload: {} },
    { type: "PAGE_READ_PROMPT", payload: { tabId: -1 } },
    { type: "PAGE_READ_PROMPT", payload: { tabId: "5" } },
    { type: "PAGE_READ_PROMPT", payload: { tabId: 5, extra: true } },
    { type: "PAGE_INSERT_PROMPT", payload: { tabId: 5 } },
    { type: "PAGE_INSERT_PROMPT", payload: { tabId: 5, text: "" } },
    { type: "PAGE_INSERT_PROMPT", payload: { tabId: 5, text: "   " } },
    { type: "PAGE_INSERT_PROMPT", payload: { tabId: 5, text: null } },
    { type: "PAGE_INSERT_PROMPT", payload: { tabId: 5, text: 42 } },
    {
      type: "PAGE_INSERT_PROMPT",
      payload: { tabId: 5, text: "Valid", extra: true }
    },
    { type: "HISTORY_LIST", payload: { extra: true } },
    { type: "HISTORY_LIST", payload: { apiKey: "SECRET" } },
    { type: "HISTORY_CLEAR", payload: { extra: true } },
    { type: "HISTORY_DELETE", payload: {} },
    { type: "HISTORY_DELETE", payload: { id: "" } },
    { type: "HISTORY_DELETE", payload: { id: "bad id" } },
    { type: "HISTORY_DELETE", payload: { id: null } },
    { type: "HISTORY_DELETE", payload: { id: "hist-1", extra: true } },
    {
      type: "SETTINGS_SET",
      payload: { providerModels: {} }
    },
    {
      type: "SETTINGS_SET",
      payload: { providerModels: [] }
    },
    {
      type: "SETTINGS_SET",
      payload: { providerModels: "openai" }
    },
    {
      type: "SETTINGS_SET",
      payload: { providerModels: { unknown: "model" } }
    },
    {
      type: "SETTINGS_SET",
      payload: { providerModels: { openai: "bad model" } }
    },
    {
      type: "SETTINGS_SET",
      payload: { providerModels: { openrouter: "no-namespace" } }
    },
    {
      type: "SETTINGS_SET",
      payload: {
        providerModels: { openai: "gpt-custom", apiKey: "SECRET" }
      }
    }
  ];

  for (const message of invalidPayloads) {
    assertCode(
      () => validateMessage(message),
      ERROR_CODES.INVALID_PAYLOAD
    );
  }

  assertCode(
    () =>
      validateMessage({
        type: "PAGE_INSERT_PROMPT",
        payload: { tabId: 5, text: "x".repeat(LIMITS.MAX_MESSAGE_BYTES + 1) }
      }),
    ERROR_CODES.MESSAGE_TOO_LARGE
  );

  assertCode(
    () => validateMessage({ type: "HISTORY_EXPORT", payload: {} }),
    ERROR_CODES.UNKNOWN_MESSAGE_TYPE
  );
});
