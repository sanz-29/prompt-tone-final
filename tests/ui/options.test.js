import test from "node:test";
import assert from "node:assert/strict";
import { createOptionsController } from "../../prompt-optimizer/options/options.js";
import { PROVIDER_PERMISSION_ORIGINS } from "../../prompt-optimizer/background/security/limits.js";
import {
  OPTIONS_ELEMENT_IDS,
  createOptionsHarness,
  createUiBrowserMock,
  change,
  click,
  input
} from "../helpers/uiHarness.js";

const TEST_KEY = "sk-options-test-secret-987654";

function providerStatus(overrides = {}) {
  return {
    selectedProvider: null,
    defaultMode: "auto",
    historyEnabled: true,
    models: {},
    configured: {},
    granted: {},
    ...overrides
  };
}

async function createOptionsControllerForTest({
  handlers = {},
  confirm = () => true,
  ...mockOptions
} = {}) {
  const harness = createOptionsHarness();
  const browser = createUiBrowserMock({ handlers, ...mockOptions });
  const controller = createOptionsController({
    document: harness.document,
    browserApi: browser.browserApi,
    confirm
  });
  return { harness, browser, controller };
}

function allDomContent(controller) {
  return Object.values(controller.elements)
    .map(
      (element) =>
        `${element.textContent || ""} ${element.value || ""} ` +
        `${element.getAttribute?.("aria-label") || ""} ` +
        `${element.getAttribute?.("data-tone") || ""}`
    )
    .join(" ");
}

test("options init displays provider/model/preferences and configured session status without requesting permission", async () => {
  const { browser, controller } = await createOptionsControllerForTest({
    handlers: {
      PROVIDER_STATUS: () => ({
        ok: true,
        data: providerStatus({
          selectedProvider: "openai",
          defaultMode: "learning",
          historyEnabled: false,
          models: { openai: "gpt-configured" },
          configured: { openai: true },
          granted: { openai: true }
        })
      })
    }
  });

  await controller.init();

  assert.deepEqual(
    browser.calls.map((message) => message.type),
    ["PROVIDER_STATUS"]
  );
  assert.equal(browser.permissionsCalls.request.length, 0);
  assert.equal(controller.elements["provider-select"].value, "openai");
  assert.equal(controller.elements["model-input"].value, "gpt-configured");
  assert.equal(controller.elements["model-input"].disabled, false);
  assert.equal(controller.elements["default-mode-select"].value, "learning");
  assert.equal(controller.elements["history-enabled"].checked, false);
  assert.equal(controller.elements["api-key-input"].type, "password");
  assert.equal(controller.elements["api-key-input"].disabled, false);
  assert.equal(controller.elements["api-key-input"].value, "");
  assert.equal(controller.elements["save-key-button"].disabled, true);
  assert.equal(controller.elements["clear-key-button"].disabled, false);
  assert.match(
    controller.elements["key-status"].textContent,
    /configured for this browser session/
  );
  assert.match(
    controller.elements["permission-status"].textContent,
    /granted/
  );
  assert.match(
    controller.elements["options-provider-status"].textContent,
    /OpenAI: configured/
  );
  assert.equal(
    controller.elements["grant-permission-button"].hidden,
    true
  );
});

test("options shows no-provider state and disables key controls until a provider is selected", async () => {
  const { controller } = await createOptionsControllerForTest({
    handlers: {
      PROVIDER_STATUS: () => ({
        ok: true,
        data: providerStatus({ selectedProvider: "unexpected-provider" })
      })
    }
  });

  await controller.init();
  assert.equal(controller.elements["provider-select"].value, "");
  assert.equal(controller.elements["model-input"].disabled, true);
  assert.equal(controller.elements["api-key-input"].disabled, true);
  assert.equal(controller.elements["save-key-button"].disabled, true);
  assert.equal(controller.elements["clear-key-button"].disabled, true);
  assert.match(
    controller.elements["options-provider-status"].textContent,
    /not selected/
  );
  assert.match(
    controller.elements["permission-status"].textContent,
    /no provider selected/
  );
  assert.match(
    controller.elements["key-status"].textContent,
    /no provider selected/
  );
  assert.equal(controller.elements["grant-permission-button"].hidden, true);
});

test("options saves API key only through background, clears password field, and never renders the key", async () => {
  const keyCalls = [];
  const { browser, controller } = await createOptionsControllerForTest({
    handlers: {
      PROVIDER_STATUS: () => ({
        ok: true,
        data: providerStatus({
          selectedProvider: "openai",
          configured: { openai: false },
          granted: { openai: true }
        })
      }),
      KEYS_SET: (payload) => {
        keyCalls.push(structuredClone(payload));
        return {
          ok: true,
          data: { provider: payload.provider, configured: true }
        };
      }
    }
  });

  await controller.init();
  controller.elements["api-key-input"].value = TEST_KEY;
  await input(controller.elements["api-key-input"]);
  assert.equal(controller.elements["save-key-button"].disabled, false);

  await click(controller.elements["save-key-button"]);

  assert.deepEqual(keyCalls, [{ provider: "openai", apiKey: TEST_KEY }]);
  assert.deepEqual(
    browser.calls.filter((message) => message.type === "KEYS_SET"),
    [
      {
        type: "KEYS_SET",
        payload: { provider: "openai", apiKey: TEST_KEY }
      }
    ]
  );
  assert.equal(controller.elements["api-key-input"].value, "");
  assert.equal(controller.elements["save-key-button"].disabled, true);
  assert.equal(controller.elements["clear-key-button"].disabled, false);
  assert.match(
    controller.elements["key-status-message"].textContent,
    /API key saved for this browser session/
  );
  assert.match(
    controller.elements["key-status-message"].textContent,
    /entered again after restarting Firefox/
  );
  assert.match(
    controller.elements["key-status"].textContent,
    /configured for this browser session/
  );
  assert.equal(allDomContent(controller).includes(TEST_KEY), false);
  assert.equal(documentText(controller).includes(TEST_KEY), false);
});

function documentText(controller) {
  return Object.values(controller.elements)
    .flatMap((element) => [element.textContent || "", element.getAttribute?.("aria-label") || ""])
    .join(" ");
}

test("options rejects invalid API keys and missing permission without sending key messages", async () => {
  const keyCalls = [];
  const invalid = await createOptionsControllerForTest({
    handlers: {
      PROVIDER_STATUS: () => ({
        ok: true,
        data: providerStatus({
          selectedProvider: "gemini",
          configured: { gemini: false },
          granted: { gemini: true }
        })
      }),
      KEYS_SET: (payload) => {
        keyCalls.push(structuredClone(payload));
        return { ok: true, data: {} };
      }
    }
  });
  await invalid.controller.init();
  invalid.controller.elements["api-key-input"].value = "key with spaces";
  await input(invalid.controller.elements["api-key-input"]);
  await click(invalid.controller.elements["save-key-button"]);
  assert.equal(keyCalls.length, 0);
  assert.equal(
    invalid.controller.elements["key-status-message"].textContent,
    "Enter a valid API key without spaces."
  );
  assert.equal(
    invalid.controller.elements["key-status-message"].getAttribute("data-tone"),
    "error"
  );
  assert.equal(invalid.controller.elements["api-key-input"].value, "key with spaces");

  const missingPermission = await createOptionsControllerForTest({
    handlers: {
      PROVIDER_STATUS: () => ({
        ok: true,
        data: providerStatus({
          selectedProvider: "anthropic",
          configured: { anthropic: false },
          granted: { anthropic: false }
        })
      }),
      KEYS_SET: (payload) => {
        keyCalls.push(structuredClone(payload));
        return { ok: true, data: {} };
      }
    }
  });
  await missingPermission.controller.init();
  missingPermission.controller.elements["api-key-input"].value = TEST_KEY;
  await input(missingPermission.controller.elements["api-key-input"]);
  await click(missingPermission.controller.elements["save-key-button"]);
  assert.equal(keyCalls.length, 0);
  assert.match(
    missingPermission.controller.elements["key-status-message"].textContent,
    /Grant provider permission before saving an API key for Anthropic/
  );
  assert.equal(
    missingPermission.controller.elements["key-status-message"].getAttribute("data-tone"),
    "warning"
  );
  assert.equal(
    missingPermission.controller.elements["api-key-input"].value,
    TEST_KEY
  );
});

test("options reports safe key-save failure and clears key only on confirmed success", async () => {
  const secretErrorDetail = "SECRET_BACKGROUND_DETAIL";
  const { controller } = await createOptionsControllerForTest({
    handlers: {
      PROVIDER_STATUS: () => ({
        ok: true,
        data: providerStatus({
          selectedProvider: "openai",
          configured: { openai: false },
          granted: { openai: true }
        })
      }),
      KEYS_SET: () => ({
        ok: false,
        error: {
          code: "PERMISSION_MISSING",
          message: secretErrorDetail
        }
      })
    }
  });

  await controller.init();
  controller.elements["api-key-input"].value = TEST_KEY;
  await input(controller.elements["api-key-input"]);
  await click(controller.elements["save-key-button"]);
  assert.equal(
    controller.elements["key-status-message"].textContent,
    "Grant provider permission before saving an API key or using AI optimization."
  );
  assert.equal(
    controller.elements["api-key-input"].value,
    TEST_KEY
  );
  assert.equal(allDomContent(controller).includes(secretErrorDetail), false);
});

test("options clears key only after confirmation and handles clear failure safely", async () => {
  const confirmMessages = [];
  let confirmResult = false;
  const clearedPayloads = [];
  const { controller } = await createOptionsControllerForTest({
    confirm: (message) => {
      confirmMessages.push(message);
      return confirmResult;
    },
    handlers: {
      PROVIDER_STATUS: () => ({
        ok: true,
        data: providerStatus({
          selectedProvider: "openai",
          configured: { openai: true },
          granted: { openai: true }
        })
      }),
      KEYS_CLEAR: (payload) => {
        clearedPayloads.push(structuredClone(payload));
        return { ok: true, data: { provider: payload.provider, cleared: true } };
      }
    }
  });

  await controller.init();
  assert.equal(controller.elements["clear-key-button"].disabled, false);

  await click(controller.elements["clear-key-button"]);
  assert.equal(clearedPayloads.length, 0);
  assert.equal(confirmMessages.length, 1);
  assert.match(confirmMessages[0], /Clear the session API key for OpenAI/);

  confirmResult = true;
  await click(controller.elements["clear-key-button"]);
  assert.deepEqual(clearedPayloads, [{ provider: "openai" }]);
  assert.equal(controller.elements["clear-key-button"].disabled, true);
  assert.equal(controller.elements["api-key-input"].value, "");
  assert.equal(
    controller.elements["key-status-message"].textContent,
    "API key cleared for OpenAI."
  );
  assert.match(
    controller.elements["key-status"].textContent,
    /not configured/
  );

  const failing = await createOptionsControllerForTest({
    handlers: {
      PROVIDER_STATUS: () => ({
        ok: true,
        data: providerStatus({
          selectedProvider: "openai",
          configured: { openai: true },
          granted: { openai: true }
        })
      }),
      KEYS_CLEAR: () => ({
        ok: false,
        error: { code: "STORAGE_ERROR", message: "raw error" }
      })
    }
  });
  await failing.controller.init();
  await click(failing.controller.elements["clear-key-button"]);
  assert.equal(
    failing.controller.elements["key-status-message"].textContent,
    "Extension storage is unavailable. Try again."
  );
  assert.equal(
    failing.controller.elements["clear-key-button"].disabled,
    false
  );
});

test("options validates provider/model identifiers and persists configuration without hardcoded OpenRouter defaults", async () => {
  const settingsPayloads = [];
  const { controller } = await createOptionsControllerForTest({
    handlers: {
      PROVIDER_STATUS: () => ({
        ok: true,
        data: providerStatus({
          configured: { openrouter: false },
          granted: { openrouter: true }
        })
      }),
      SETTINGS_SET: (payload) => {
        settingsPayloads.push(structuredClone(payload));
        return { ok: true, data: payload };
      }
    }
  });

  await controller.init();
  controller.elements["provider-select"].value = "openrouter";
  await change(controller.elements["provider-select"]);
  assert.equal(controller.elements["model-input"].disabled, false);
  assert.match(
    controller.elements["model-hint"].textContent,
    /namespaced model identifier/
  );

  await click(controller.elements["save-provider-button"]);
  assert.equal(settingsPayloads.length, 0);
  assert.equal(controller.elements["model-error"].hidden, false);
  assert.match(
    controller.elements["model-error"].textContent,
    /OpenRouter requires a namespaced model identifier/
  );
  assert.equal(
    controller.elements["model-input"].getAttribute("aria-invalid"),
    "true"
  );

  controller.elements["model-input"].value = "not-namespaced";
  await click(controller.elements["save-provider-button"]);
  assert.equal(settingsPayloads.length, 0);
  assert.match(
    controller.elements["model-error"].textContent,
    /form author\/model/
  );

  controller.elements["model-input"].value = "author/model:free";
  await click(controller.elements["save-provider-button"]);
  assert.deepEqual(settingsPayloads.at(-1), {
    selectedProvider: "openrouter",
    providerModels: { openrouter: "author/model:free" }
  });
  assert.match(
    controller.elements["provider-save-status"].textContent,
    /Saved OpenRouter as the selected provider/
  );
  assert.equal(controller.elements["model-error"].hidden, true);

  controller.elements["provider-select"].value = "gemini";
  await change(controller.elements["provider-select"]);
  assert.equal(controller.elements["model-input"].value, "");
  assert.equal(controller.elements["model-input"].disabled, false);
  assert.equal(controller.elements["model-error"].hidden, true);
  await click(controller.elements["save-provider-button"]);
  assert.deepEqual(settingsPayloads.at(-1), {
    selectedProvider: "gemini",
    providerModels: { gemini: null }
  });

  controller.elements["provider-select"].value = "openai";
  await change(controller.elements["provider-select"]);
  controller.elements["model-input"].value = "bad model!";
  await click(controller.elements["save-provider-button"]);
  assert.match(
    controller.elements["model-error"].textContent,
    /Use a valid model identifier/
  );
  controller.elements["model-input"].value = "gpt-configured";
  await click(controller.elements["save-provider-button"]);
  assert.deepEqual(settingsPayloads.at(-1), {
    selectedProvider: "openai",
    providerModels: { openai: "gpt-configured" }
  });

  controller.elements["provider-select"].value = "";
  await change(controller.elements["provider-select"]);
  assert.equal(controller.elements["model-input"].disabled, true);
  assert.equal(controller.elements["model-input"].value, "");
  await click(controller.elements["save-provider-button"]);
  assert.deepEqual(settingsPayloads.at(-1), { selectedProvider: null });
  assert.match(
    controller.elements["provider-save-status"].textContent,
    /Provider selection cleared/
  );
});

test("options reports provider settings save failures safely", async () => {
  const { controller } = await createOptionsControllerForTest({
    handlers: {
      PROVIDER_STATUS: () => ({
        ok: true,
        data: providerStatus({
          selectedProvider: "openai",
          configured: { openai: true },
          granted: { openai: true }
        })
      }),
      SETTINGS_SET: () => ({
        ok: false,
        error: {
          code: "STORAGE_ERROR",
          message: "secret-storage-detail"
        }
      })
    }
  });
  await controller.init();
  await click(controller.elements["save-provider-button"]);
  assert.equal(
    controller.elements["provider-save-status"].textContent,
    "Extension storage is unavailable. Try again."
  );
  assert.equal(
    controller.elements["provider-save-status"].getAttribute("data-tone"),
    "error"
  );
  assert.equal(
    allDomContent(controller).includes("secret-storage-detail"),
    false
  );
});

test("options permission requests happen only on explicit click, request one approved origin, and show granted/denied/error status", async () => {
  const missing = await createOptionsControllerForTest({
    grantedOrigins: [],
    handlers: {
      PROVIDER_STATUS: () => ({
        ok: true,
        data: providerStatus({
          selectedProvider: "openai",
          configured: { openai: true },
          granted: { openai: false }
        })
      })
    }
  });
  await missing.controller.init();
  assert.equal(missing.browser.permissionsCalls.request.length, 0);
  assert.match(
    missing.controller.elements["permission-status"].textContent,
    /required to contact OpenAI directly/
  );
  assert.equal(
    missing.controller.elements["grant-permission-button"].hidden,
    false
  );
  assert.equal(
    missing.controller.elements["options-provider-status"].textContent,
    "OpenAI: permission required."
  );

  await click(missing.controller.elements["grant-permission-button"]);
  assert.equal(missing.browser.permissionsCalls.request.length, 1);
  assert.deepEqual(missing.browser.permissionsCalls.request[0], {
    origins: [PROVIDER_PERMISSION_ORIGINS.openai]
  });
  assert.match(
    missing.controller.elements["permission-status"].textContent,
    /granted/
  );
  assert.equal(
    missing.controller.elements["permission-status-message"].textContent,
    "Provider permission granted for OpenAI."
  );
  assert.equal(
    missing.controller.elements["grant-permission-button"].hidden,
    true
  );
  assert.match(
    missing.controller.elements["options-provider-status"].textContent,
    /OpenAI: configured/
  );

  const deniedCalls = [];
  const denied = await createOptionsControllerForTest({
    permissionsApi: {
      async contains() {
        return false;
      },
      async request(details) {
        deniedCalls.push(structuredClone(details));
        return false;
      }
    },
    handlers: {
      PROVIDER_STATUS: () => ({
        ok: true,
        data: providerStatus({
          selectedProvider: "gemini",
          configured: { gemini: true },
          granted: { gemini: false }
        })
      })
    }
  });
  await denied.controller.init();
  await click(denied.controller.elements["grant-permission-button"]);
  assert.deepEqual(deniedCalls, [
    { origins: [PROVIDER_PERMISSION_ORIGINS.gemini] }
  ]);
  assert.equal(
    denied.controller.elements["permission-status-message"].textContent,
    "Permission was not granted for Gemini. You can try again when ready."
  );
  assert.equal(
    denied.controller.elements["permission-status-message"].getAttribute("data-tone"),
    "warning"
  );
  assert.equal(
    denied.controller.elements["grant-permission-button"].hidden,
    false
  );

  const throwing = await createOptionsControllerForTest({
    permissionsApi: {
      async contains() {
        return false;
      },
      async request() {
        throw new Error("raw permission error");
      }
    },
    handlers: {
      PROVIDER_STATUS: () => ({
        ok: true,
        data: providerStatus({
          selectedProvider: "anthropic",
          configured: { anthropic: true },
          granted: { anthropic: false }
        })
      })
    }
  });
  await throwing.controller.init();
  await click(throwing.controller.elements["grant-permission-button"]);
  assert.equal(
    throwing.controller.elements["permission-status-message"].textContent,
    "Permission could not be requested for Anthropic."
  );
  assert.equal(
    throwing.controller.elements["permission-status-message"].getAttribute("data-tone"),
    "error"
  );
  assert.equal(
    allDomContent(throwing.controller).includes("raw permission error"),
    false
  );
});

test("options saves non-secret preferences and maps storage errors safely", async () => {
  const settingsCalls = [];
  const { controller } = await createOptionsControllerForTest({
    handlers: {
      PROVIDER_STATUS: () => ({
        ok: true,
        data: providerStatus({
          selectedProvider: "openai",
          defaultMode: "auto",
          historyEnabled: true,
          configured: { openai: true },
          granted: { openai: true }
        })
      }),
      SETTINGS_SET: (payload) => {
        settingsCalls.push(structuredClone(payload));
        return { ok: true, data: payload };
      }
    }
  });
  await controller.init();
  controller.elements["default-mode-select"].value = "research";
  controller.elements["history-enabled"].checked = false;
  await click(controller.elements["save-preferences-button"]);
  assert.deepEqual(settingsCalls.at(-1), {
    defaultMode: "research",
    historyEnabled: false
  });
  assert.equal(
    controller.elements["preferences-status"].textContent,
    "Preferences saved. History is disabled; no new entries will be saved."
  );
  assert.equal(
    controller.elements["preferences-status"].getAttribute("data-tone"),
    "success"
  );
  assert.equal(controller.state.providerStatus.defaultMode, "research");
  assert.equal(controller.state.providerStatus.historyEnabled, false);

  const failing = await createOptionsControllerForTest({
    handlers: {
      PROVIDER_STATUS: () => ({
        ok: true,
        data: providerStatus({
          selectedProvider: "openai",
          configured: { openai: true },
          granted: { openai: true }
        })
      }),
      SETTINGS_SET: () => ({
        ok: false,
        error: { code: "STORAGE_ERROR", message: "raw" }
      })
    }
  });
  await failing.controller.init();
  await click(failing.controller.elements["save-preferences-button"]);
  assert.equal(
    failing.controller.elements["preferences-status"].textContent,
    "Extension storage is unavailable. Try again."
  );
  assert.equal(
    failing.controller.elements["preferences-status"].getAttribute("data-tone"),
    "error"
  );
});

test("options fails closed with safe statuses when background responses are invalid or unavailable", async () => {
  const harness = createOptionsHarness();
  const controller = createOptionsController({
    document: harness.document,
    browserApi: {
      runtime: {
        async sendMessage() {
          return "not-an-object";
        }
      }
    },
    confirm: () => true
  });

  await controller.init();
  assert.equal(controller.state.providerStatus, null);
  assert.match(
    controller.elements["options-provider-status"].textContent,
    /temporarily unavailable/
  );
  assert.match(
    controller.elements["permission-status"].textContent,
    /status unavailable/
  );
  assert.match(
    controller.elements["key-status"].textContent,
    /status unavailable/
  );
  assert.equal(
    controller.elements["grant-permission-button"].hidden,
    true
  );
  assert.equal(controller.elements["api-key-input"].disabled, true);
  assert.equal(controller.elements["save-key-button"].disabled, true);
  assert.equal(controller.elements["clear-key-button"].disabled, true);

  await click(controller.elements["save-preferences-button"]);
  assert.equal(
    controller.elements["preferences-status"].textContent,
    "Something went wrong. Try again."
  );

  const throwingHarness = createOptionsHarness();
  const throwing = createOptionsController({
    document: throwingHarness.document,
    browserApi: {
      runtime: {
        async sendMessage() {
          throw new Error("connection failed with secret detail");
        }
      }
    },
    confirm: () => true
  });
  await throwing.init();
  assert.equal(
    allDomContent(throwing).includes("connection failed with secret detail"),
    false
  );
  assert.deepEqual(
    OPTIONS_ELEMENT_IDS.every((id) => Boolean(throwing.elements[id])),
    true
  );
});
