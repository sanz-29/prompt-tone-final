import test from "node:test";
import assert from "node:assert/strict";
import { createPopupController } from "../../prompt-optimizer/popup/popup.js";
import { PROVIDER_PERMISSION_ORIGINS } from "../../prompt-optimizer/background/security/limits.js";
import {
  createPopupHarness,
  createUiBrowserMock,
  change,
  click,
  input,
  submit
} from "../helpers/uiHarness.js";

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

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

function aiResult(overrides = {}) {
  return {
    status: "optimized",
    originalPrompt: "Write a function",
    optimizedPrompt: "Optimized prompt text",
    mode: "coding",
    modeSelection: { mode: "coding", source: "manual" },
    aiOptimized: true,
    providerResult: {
      provider: "openai",
      model: "gpt-test",
      text: "Optimized prompt text"
    },
    providerRequest: { provider: "openai", model: "gpt-test" },
    ...overrides
  };
}

function historyEntry(overrides = {}) {
  return {
    id: "hist-1",
    originalPrompt: "first original prompt",
    optimizedPrompt: "first optimized prompt",
    mode: "coding",
    provider: "openai",
    model: "gpt-test",
    createdAt: 1760000000000,
    ...overrides
  };
}

async function createController({
  handlers = {},
  ...mockOptions
} = {}) {
  const harness = createPopupHarness();
  const browser = createUiBrowserMock({ handlers, ...mockOptions });
  const controller = createPopupController({
    document: harness.document,
    browserApi: browser.browserApi,
    windowApi: {},
    confirm: () => true
  });
  return { harness, browser, controller };
}

function allDomText(controller) {
  return Object.values(controller.elements)
    .map(
      (element) =>
        `${element.textContent || ""} ${element.value || ""} ` +
        `${element.getAttribute?.("aria-label") || ""} ` +
        `${element.getAttribute?.("data-tone") || ""}`
    )
    .join(" ");
}

function allDomAttributes(controller) {
  return Object.values(controller.elements)
    .map(
      (element) =>
        `${element.getAttribute?.("aria-label") || ""} ` +
        `${element.getAttribute?.("aria-describedby") || ""} ` +
        `${element.getAttribute?.("data-tone") || ""}`
    )
    .join(" ");
}

test("popup init reads provider status, history, and active page prompt without optimizing or inserting", async () => {
  const handlers = {
    PROVIDER_STATUS: () => ({
      ok: true,
      data: providerStatus({
        selectedProvider: "openai",
        defaultMode: "coding",
        models: { openai: "gpt-configured" },
        configured: { openai: true },
        granted: { openai: true }
      })
    }),
    HISTORY_LIST: () => ({
      ok: true,
      data: { entries: [historyEntry()] }
    }),
    PAGE_READ_PROMPT: () => ({
      ok: true,
      data: { site: "chatgpt", prompt: "Prompt from the active ChatGPT page" }
    })
  };

  const harness = createPopupHarness();
  const browser = createUiBrowserMock({
    handlers,
    activeTab: { id: 42, url: "https://chatgpt.com/c/abc" }
  });
  const controller = createPopupController({
    document: harness.document,
    browserApi: browser.browserApi,
    windowApi: {},
    confirm: () => true
  });

  await controller.init();

  assert.deepEqual(
    browser.calls.map((message) => message.type),
    ["PROVIDER_STATUS", "HISTORY_LIST", "PAGE_READ_PROMPT"]
  );
  assert.equal(browser.calls[2].payload.tabId, 42);
  assert.deepEqual(browser.tabQueries, [
    { active: true, currentWindow: true }
  ]);

  const elements = controller.elements;
  assert.equal(
    elements["prompt-input"].value,
    "Prompt from the active ChatGPT page"
  );
  assert.equal(elements["provider-select"].value, "openai");
  assert.equal(elements["mode-select"].value, "coding");
  assert.equal(elements["model-input"].value, "gpt-configured");
  assert.equal(elements["history-enabled"].checked, true);
  assert.equal(elements["history-count"].textContent, "1");
  assert.equal(elements["history-list"].children.length, 1);
  assert.equal(elements["history-empty"].hidden, true);
  assert.equal(elements["result-view"].hidden, true);
  assert.match(elements["site-status"].textContent, /ChatGPT/);
  assert.match(elements["provider-status"].textContent, /OpenAI: configured/);
  assert.match(elements["key-status"].textContent, /configured for this browser session/);
  assert.match(elements["permission-status"].textContent, /granted/);
  assert.equal(
    browser.calls.some(
      (message) =>
        message.type === "PROMPT_OPTIMIZE" ||
        message.type === "PAGE_INSERT_PROMPT"
    ),
    false
  );
});

test("popup does not overwrite user-edited prompt and refreshes page prompt on explicit button click", async () => {
  let pagePrompt = "Fresh page prompt";
  const { controller } = await createController({
    handlers: {
      PROVIDER_STATUS: () => ({ ok: true, data: providerStatus() }),
      HISTORY_LIST: () => ({ ok: true, data: { entries: [] } }),
      PAGE_READ_PROMPT: () => ({
        ok: true,
        data: { site: "gemini", prompt: pagePrompt }
      })
    }
  });

  await controller.init();
  assert.equal(controller.elements["prompt-input"].value, "Fresh page prompt");

  controller.elements["prompt-input"].value = "My own prompt";
  await input(controller.elements["prompt-input"]);
  pagePrompt = "Page prompt changed later";

  await controller.loadActivePagePrompt({ replace: false, announce: true });
  assert.equal(controller.elements["prompt-input"].value, "My own prompt");

  await controller.onLoadPageClick();
  assert.equal(
    controller.elements["prompt-input"].value,
    "Page prompt changed later"
  );
  assert.match(
    controller.elements["optimize-status"].textContent,
    /Loaded the current prompt from Gemini/
  );
});

test("popup sends auto mode unchanged and manual mode overrides without local detection duplication", async () => {
  const optimizeRequests = [];
  const { controller } = await createController({
    handlers: {
      PROVIDER_STATUS: () => ({
        ok: true,
        data: providerStatus({
          selectedProvider: "openai",
          models: { openai: "gpt-test" },
          configured: { openai: true },
          granted: { openai: true }
        })
      }),
      HISTORY_LIST: () => ({ ok: true, data: { entries: [] } }),
      PAGE_READ_PROMPT: () => ({
        ok: true,
        data: { site: "chatgpt", prompt: "" }
      }),
      PROMPT_OPTIMIZE: (payload) => {
        optimizeRequests.push(structuredClone(payload));
        return {
          ok: true,
          data: aiResult({
            originalPrompt: payload.prompt,
            mode: "coding",
            modeSelection: {
              mode: "coding",
              source: payload.mode === "auto" ? "auto" : "manual"
            }
          })
        };
      }
    }
  });

  await controller.init();
  controller.elements["prompt-input"].value = "Write a function to sort a list";
  await input(controller.elements["prompt-input"]);
  controller.elements["mode-select"].value = "auto";

  await controller.runOptimization();
  assert.deepEqual(optimizeRequests[0], {
    prompt: "Write a function to sort a list",
    mode: "auto",
    provider: "openai",
    model: "gpt-test"
  });
  assert.equal(
    Object.prototype.hasOwnProperty.call(optimizeRequests[0], "resolvedMode"),
    false
  );
  assert.equal(controller.state.result.mode, "coding");
  assert.match(controller.elements["result-meta"].textContent, /Coding \(auto-detected\)/);

  controller.elements["prompt-input"].value = "Explain photosynthesis simply";
  await input(controller.elements["prompt-input"]);
  controller.elements["mode-select"].value = "learning";
  await change(controller.elements["mode-select"]);
  assert.match(
    controller.elements["mode-hint"].textContent,
    /Manual mode selected/
  );

  await controller.runOptimization();
  assert.equal(optimizeRequests[1].mode, "learning");
  assert.equal(optimizeRequests[1].prompt, "Explain photosynthesis simply");
  assert.equal(optimizeRequests[2], undefined);
});

test("popup shows loading state and prevents duplicate optimization submissions", async () => {
  const deferred = createDeferred();
  const optimizeCalls = [];
  const { controller } = await createController({
    handlers: {
      PROVIDER_STATUS: () => ({
        ok: true,
        data: providerStatus({
          selectedProvider: "openai",
          models: { openai: "gpt-test" },
          configured: { openai: true },
          granted: { openai: true }
        })
      }),
      HISTORY_LIST: () => ({ ok: true, data: { entries: [] } }),
      PAGE_READ_PROMPT: () => ({
        ok: true,
        data: { site: "chatgpt", prompt: "" }
      }),
      PROMPT_OPTIMIZE: (payload) => {
        optimizeCalls.push(payload);
        return deferred.promise;
      }
    }
  });

  await controller.init();
  controller.elements["prompt-input"].value = "Optimize this prompt";
  await input(controller.elements["prompt-input"]);

  const first = controller.runOptimization();
  const second = controller.runOptimization();

  assert.equal(optimizeCalls.length, 1);
  assert.equal(controller.state.optimizing, true);
  assert.equal(controller.elements["optimize-button"].disabled, true);
  assert.equal(controller.elements["optimize-again-button"].disabled, true);
  assert.equal(controller.elements["optimize-spinner"].hidden, false);
  assert.equal(
    controller.elements["optimize-button-label"].textContent,
    "Optimizing…"
  );
  assert.equal(
    controller.elements["optimize-form"].getAttribute("aria-busy"),
    "true"
  );

  deferred.resolve({
    ok: true,
    data: aiResult({ optimizedPrompt: "<img src=x onerror=alert(1)>" })
  });
  await Promise.all([first, second]);

  assert.equal(controller.state.optimizing, false);
  assert.equal(controller.elements["optimize-spinner"].hidden, true);
  assert.equal(
    controller.elements["optimize-button-label"].textContent,
    "Optimize with AI"
  );
  assert.equal(
    controller.elements["optimize-form"].getAttribute("aria-busy"),
    "false"
  );
  assert.equal(controller.elements["result-view"].hidden, false);
  assert.equal(controller.elements["editor-view"].hidden, true);
  assert.equal(
    controller.elements["result-output"].textContent,
    "<img src=x onerror=alert(1)>"
  );
  assert.equal(controller.elements["result-status"].textContent, "AI optimized");
  assert.match(controller.elements["result-meta"].textContent, /Mode: Coding \(manual\)/);
  assert.match(controller.elements["result-meta"].textContent, /Provider: OpenAI/);
  assert.match(controller.elements["result-meta"].textContent, /Model: gpt-test/);
  assert.equal(
    controller.elements["result-action-status"].textContent,
    "AI optimization completed."
  );
  assert.equal(
    controller.elements["result-action-status"].getAttribute("data-tone"),
    "success"
  );
  assert.equal(
    controller.elements["result-output"].getAttribute("aria-label"),
    null
  );
  assert.equal(
    allDomAttributes(controller).includes("<img"),
    false
  );
});

test("popup rejects fallback-like optimization responses without showing success or history", async () => {
  const optimizeCalls = [];
  const { controller } = await createController({
    handlers: {
      PROVIDER_STATUS: () => ({
        ok: true,
        data: providerStatus({
          selectedProvider: "openai",
          configured: { openai: true },
          granted: { openai: true }
        })
      }),
      HISTORY_LIST: () => ({ ok: true, data: { entries: [] } }),
      PAGE_READ_PROMPT: () => ({
        ok: true,
        data: { site: "chatgpt", prompt: "" }
      }),
      PROMPT_OPTIMIZE: (payload) => {
        optimizeCalls.push(payload);
        return {
          ok: true,
          data: {
            originalPrompt: payload.prompt,
            optimizedPrompt: "Locally improved prompt",
            mode: "general",
            modeSelection: { mode: "general", source: "auto" },
            aiOptimized: false,
            usedLocalFallback: true,
            fallbackReason: "PROVIDER_NOT_CONFIGURED",
            providerResult: null,
            providerRequest: null
          }
        };
      }
    }
  });

  await controller.init();
  controller.elements["prompt-input"].value = "Make this better";
  await input(controller.elements["prompt-input"]);

  const event = await submit(controller.elements["optimize-form"]);
  assert.equal(event.defaultPrevented, true);
  assert.equal(optimizeCalls.length, 1);
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(controller.state.result, null);
  assert.equal(controller.elements["result-view"].hidden, true);
  assert.equal(
    controller.elements["optimize-status"].textContent,
    "The provider returned an invalid response. Try again."
  );
  assert.equal(
    controller.elements["optimize-status"].getAttribute("data-tone"),
    "error"
  );
  assert.equal(
    allDomText(controller).includes("Local optimization"),
    false
  );
  assert.equal(controller.elements["prompt-input"].value, "Make this better");

  controller.returnToEditing();
  assert.equal(controller.elements["editor-view"].hidden, false);
  assert.equal(controller.elements["prompt-input"]._focused, true);
});

test("popup blocks optimization with a clear message when no provider is selected", async () => {
  const optimizeCalls = [];
  const { browser, controller } = await createController({
    handlers: {
      PROVIDER_STATUS: () => ({ ok: true, data: providerStatus() }),
      HISTORY_LIST: () => ({ ok: true, data: { entries: [] } }),
      PAGE_READ_PROMPT: () => ({
        ok: true,
        data: { site: "chatgpt", prompt: "" }
      }),
      PROMPT_OPTIMIZE: (payload) => {
        optimizeCalls.push(payload);
        return { ok: true, data: aiResult() };
      }
    }
  });

  await controller.init();
  controller.elements["prompt-input"].value = "Make this better";
  await input(controller.elements["prompt-input"]);

  await controller.runOptimization();

  assert.equal(optimizeCalls.length, 0);
  assert.equal(
    browser.calls.some((message) => message.type === "PROMPT_OPTIMIZE"),
    false
  );
  assert.equal(
    controller.elements["optimize-status"].textContent,
    "Select an AI provider before optimizing."
  );
  assert.equal(
    controller.elements["optimize-status"].getAttribute("data-tone"),
    "error"
  );
  assert.equal(controller.elements["result-view"].hidden, true);
  assert.equal(controller.elements["prompt-input"].value, "Make this better");
});

test("popup validates prompt, mode, and provider model identifiers before sending", async () => {
  const settingsCalls = [];
  const { controller } = await createController({
    handlers: {
      PROVIDER_STATUS: () => ({ ok: true, data: providerStatus() }),
      HISTORY_LIST: () => ({ ok: true, data: { entries: [] } }),
      PAGE_READ_PROMPT: () => ({
        ok: true,
        data: { site: "chatgpt", prompt: "" }
      }),
      SETTINGS_SET: (payload, message) => {
        settingsCalls.push(structuredClone(message));
        return { ok: true, data: payload };
      }
    }
  });

  await controller.init();
  controller.elements["prompt-input"].value = "   ";
  assert.equal(controller.buildRequest(), null);
  assert.equal(controller.elements["prompt-error"].hidden, false);
  assert.equal(
    controller.elements["prompt-input"].getAttribute("aria-invalid"),
    "true"
  );

  controller.elements["prompt-input"].value = "x".repeat(20001);
  assert.equal(controller.buildRequest(), null);
  assert.match(controller.elements["prompt-error"].textContent, /Enter a prompt/);

  controller.elements["prompt-input"].value = "Explain recursion";
  controller.elements["mode-select"].value = "bogus";
  assert.equal(controller.buildRequest(), null);
  assert.match(controller.elements["optimize-status"].textContent, /valid optimization mode/);

  controller.elements["mode-select"].value = "creative";
  controller.elements["provider-select"].value = "openrouter";
  controller.elements["model-input"].value = "";
  assert.equal(controller.buildRequest(), null);
  assert.equal(controller.elements["model-error"].hidden, false);
  assert.match(controller.elements["model-error"].textContent, /OpenRouter requires/);
  assert.equal(
    controller.elements["model-input"].getAttribute("aria-invalid"),
    "true"
  );

  controller.elements["model-input"].value = "not namespaced";
  assert.equal(controller.buildRequest(), null);
  assert.match(controller.elements["model-error"].textContent, /form author\/model/);

  controller.elements["model-input"].value = "author/model:free";
  const validOpenRouter = controller.buildRequest();
  assert.deepEqual(validOpenRouter, {
    prompt: "Explain recursion",
    mode: "creative",
    provider: "openrouter",
    model: "author/model:free"
  });

  controller.elements["provider-select"].value = "openai";
  controller.elements["model-input"].value = "bad model!";
  assert.equal(controller.buildRequest(), null);
  assert.match(controller.elements["model-error"].textContent, /valid model identifier/);

  controller.elements["model-input"].value = "gpt-valid-1";
  assert.equal(controller.buildRequest().model, "gpt-valid-1");

  controller.elements["provider-select"].value = "openrouter";
  controller.elements["model-input"].value = "author/model:free";
  await controller.onModelChange();
  assert.deepEqual(settingsCalls.at(-1), {
    type: "SETTINGS_SET",
    payload: { providerModels: { openrouter: "author/model:free" } }
  });

  controller.elements["provider-select"].value = "openai";
  controller.elements["model-input"].value = "";
  await controller.onModelChange();
  assert.deepEqual(settingsCalls.at(-1), {
    type: "SETTINGS_SET",
    payload: { providerModels: { openai: null } }
  });

  controller.elements["provider-select"].value = "openrouter";
  controller.elements["model-input"].value = "";
  const callCount = settingsCalls.length;
  await controller.onModelChange();
  assert.equal(settingsCalls.length, callCount);
  assert.match(controller.elements["model-error"].textContent, /OpenRouter requires/);

  controller.elements["provider-select"].value = "";
  await controller.onProviderChange();
  assert.deepEqual(settingsCalls.at(-1), {
    type: "SETTINGS_SET",
    payload: { selectedProvider: null }
  });
  assert.equal(controller.elements["model-input"].disabled, true);
  assert.equal(controller.elements["model-input"].value, "");
});

test("popup updates character count, clears prompt, disables empty optimization, and switches settings", async () => {
  const settingsCalls = [];
  const { controller } = await createController({
    handlers: {
      PROVIDER_STATUS: () => ({ ok: true, data: providerStatus() }),
      HISTORY_LIST: () => ({ ok: true, data: { entries: [] } }),
      PAGE_READ_PROMPT: () => ({
        ok: true,
        data: { site: "chatgpt", prompt: "" }
      }),
      SETTINGS_SET: (payload, message) => {
        settingsCalls.push(structuredClone(message));
        return { ok: true, data: payload };
      }
    }
  });

  await controller.init();
  assert.equal(controller.elements["optimize-button"].disabled, true);
  assert.equal(controller.elements["char-count"].textContent, "0 / 20,000");

  controller.elements["prompt-input"].value = "Line one\nLine two";
  await input(controller.elements["prompt-input"]);
  assert.equal(controller.elements["char-count"].textContent, "17 / 20,000");
  assert.equal(controller.elements["optimize-button"].disabled, false);

  await click(controller.elements["clear-prompt-button"]);
  assert.equal(controller.elements["prompt-input"].value, "");
  assert.equal(controller.elements["prompt-input"]._focused, true);
  assert.equal(controller.elements["optimize-button"].disabled, true);
  assert.equal(controller.elements["optimize-status"].textContent, "Prompt cleared.");

  controller.elements["provider-select"].value = "openrouter";
  await controller.onProviderChange();
  assert.deepEqual(settingsCalls.at(-1), {
    type: "SETTINGS_SET",
    payload: { selectedProvider: "openrouter" }
  });
  assert.equal(controller.elements["model-input"].disabled, false);
  assert.match(controller.elements["model-hint"].textContent, /namespaced model identifier/);

  await click(controller.elements["settings-button"]);
  await click(controller.elements["open-settings-button"]);
  const second = await createController({
    handlers: {
      PROVIDER_STATUS: () => ({ ok: true, data: providerStatus() }),
      HISTORY_LIST: () => ({ ok: true, data: { entries: [] } }),
      PAGE_READ_PROMPT: () => ({
        ok: true,
        data: { site: "chatgpt", prompt: "" }
      })
    }
  });
  await second.controller.init();
  await click(second.controller.elements["settings-button"]);
  assert.equal(second.browser.optionsOpenCount, 1);
});

test("popup distinguishes provider not selected, missing key, and missing permission; permission requests require explicit click", async () => {
  const notSelected = await createController({
    handlers: {
      PROVIDER_STATUS: () => ({ ok: true, data: providerStatus() }),
      HISTORY_LIST: () => ({ ok: true, data: { entries: [] } }),
      PAGE_READ_PROMPT: () => ({
        ok: true,
        data: { site: "chatgpt", prompt: "" }
      })
    }
  });
  await notSelected.controller.init();
  assert.match(
    notSelected.controller.elements["provider-status"].textContent,
    /not selected/
  );
  assert.match(
    notSelected.controller.elements["key-status"].textContent,
    /no provider selected/
  );
  assert.match(
    notSelected.controller.elements["permission-status"].textContent,
    /no provider selected/
  );
  assert.equal(
    notSelected.controller.elements["grant-permission-button"].hidden,
    true
  );

  const missingKey = await createController({
    handlers: {
      PROVIDER_STATUS: () => ({
        ok: true,
        data: providerStatus({
          selectedProvider: "openai",
          configured: { openai: false },
          granted: { openai: true }
        })
      }),
      HISTORY_LIST: () => ({ ok: true, data: { entries: [] } }),
      PAGE_READ_PROMPT: () => ({
        ok: true,
        data: { site: "chatgpt", prompt: "" }
      })
    }
  });
  await missingKey.controller.init();
  assert.match(
    missingKey.controller.elements["provider-status"].textContent,
    /OpenAI: API key missing/
  );
  assert.match(
    missingKey.controller.elements["key-status"].textContent,
    /not configured/
  );
  assert.match(
    missingKey.controller.elements["permission-status"].textContent,
    /granted/
  );
  assert.equal(
    missingKey.controller.elements["grant-permission-button"].hidden,
    true
  );

  const missingPermission = await createController({
    grantedOrigins: [],
    handlers: {
      PROVIDER_STATUS: () => ({
        ok: true,
        data: providerStatus({
          selectedProvider: "openai",
          configured: { openai: true },
          granted: { openai: false }
        })
      }),
      HISTORY_LIST: () => ({ ok: true, data: { entries: [] } }),
      PAGE_READ_PROMPT: () => ({
        ok: true,
        data: { site: "chatgpt", prompt: "" }
      })
    }
  });
  await missingPermission.controller.init();
  assert.match(
    missingPermission.controller.elements["provider-status"].textContent,
    /OpenAI: permission required/
  );
  assert.match(
    missingPermission.controller.elements["key-status"].textContent,
    /configured for this browser session/
  );
  assert.equal(
    missingPermission.controller.elements["grant-permission-button"].hidden,
    false
  );
  assert.equal(missingPermission.browser.permissionsCalls.request.length, 0);

  await click(missingPermission.controller.elements["grant-permission-button"]);
  assert.equal(missingPermission.browser.permissionsCalls.request.length, 1);
  assert.deepEqual(
    missingPermission.browser.permissionsCalls.request[0],
    { origins: [PROVIDER_PERMISSION_ORIGINS.openai] }
  );
  assert.match(
    missingPermission.controller.elements["permission-status"].textContent,
    /granted/
  );
  assert.equal(
    missingPermission.controller.elements["grant-permission-button"].hidden,
    true
  );
  assert.match(
    missingPermission.controller.elements["permission-status"].textContent,
    /granted/
  );

  const deniedPermission = await createController({
    permissionsApi: {
      async contains() {
        return false;
      },
      async request() {
        return false;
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
      }),
      HISTORY_LIST: () => ({ ok: true, data: { entries: [] } }),
      PAGE_READ_PROMPT: () => ({
        ok: true,
        data: { site: "chatgpt", prompt: "" }
      })
    }
  });
  await deniedPermission.controller.init();
  await click(deniedPermission.controller.elements["grant-permission-button"]);
  assert.match(
    deniedPermission.controller.elements["permission-status"].textContent,
    /Permission was not granted for Anthropic/
  );
  assert.equal(
    deniedPermission.controller.elements["grant-permission-button"].hidden,
    false
  );
});

test("popup renders safe mapped provider errors and never leaks provider error details or keys", async () => {
  const secretDetail = "SECRET_PROVIDER_DETAIL_should_not_render";
  const { controller } = await createController({
    handlers: {
      PROVIDER_STATUS: () => ({
        ok: true,
        data: providerStatus({
          selectedProvider: "openai",
          configured: { openai: true },
          granted: { openai: true }
        })
      }),
      HISTORY_LIST: () => ({ ok: true, data: { entries: [] } }),
      PAGE_READ_PROMPT: () => ({
        ok: true,
        data: { site: "chatgpt", prompt: "" }
      }),
      PROMPT_OPTIMIZE: () => ({
        ok: false,
        error: {
          code: "PROVIDER_AUTH_FAILED",
          message: `Provider rejected key ${secretDetail}`
        }
      })
    }
  });

  await controller.init();
  controller.elements["prompt-input"].value = "Prompt";
  await input(controller.elements["prompt-input"]);
  await controller.runOptimization();

  assert.equal(
    controller.elements["optimize-status"].textContent,
    "The provider rejected the API key. Update it in Settings, then try again."
  );
  assert.equal(
    controller.elements["optimize-status"].getAttribute("data-tone"),
    "error"
  );
  assert.equal(allDomText(controller).includes(secretDetail), false);
  assert.equal(allDomAttributes(controller).includes(secretDetail), false);
  assert.equal(controller.elements["result-view"].hidden, true);
  assert.equal(controller.state.optimizing, false);
});

test("popup copy uses explicit clipboard action and shows fallback failure without crashing", async () => {
  const clipboardWrites = [];
  const harness = createPopupHarness();
  const browser = createUiBrowserMock({
    handlers: {
      PROVIDER_STATUS: () => ({ ok: true, data: providerStatus() }),
      HISTORY_LIST: () => ({ ok: true, data: { entries: [] } }),
      PAGE_READ_PROMPT: () => ({
        ok: true,
        data: { site: "chatgpt", prompt: "" }
      })
    }
  });
  const controller = createPopupController({
    document: harness.document,
    browserApi: browser.browserApi,
    windowApi: {},
    clipboard: {
      async writeText(text) {
        clipboardWrites.push(text);
      }
    },
    confirm: () => true
  });
  await controller.init();
  controller.state.result = { optimizedPrompt: "Copied optimized prompt" };

  assert.equal(clipboardWrites.length, 0);
  await click(controller.elements["copy-result-button"]);
  assert.deepEqual(clipboardWrites, ["Copied optimized prompt"]);
  assert.equal(
    controller.elements["result-action-status"].textContent,
    "Copied the optimized prompt."
  );

  const failingHarness = createPopupHarness();
  failingHarness.document.execCommandResult = false;
  const failing = createPopupController({
    document: failingHarness.document,
    browserApi: browser.browserApi,
    clipboard: {
      async writeText() {
        throw new Error("clipboard denied");
      }
    },
    confirm: () => true
  });
  failing.state.result = { optimizedPrompt: "Copy me manually" };
  await failing.copyResult();
  assert.match(
    failing.elements["result-action-status"].textContent,
    /Copy failed/
  );
  assert.equal(
    failing.elements["result-action-status"].getAttribute("data-tone"),
    "error"
  );

  const fallbackBrowser = createUiBrowserMock({
    handlers: {
      PROVIDER_STATUS: () => ({ ok: true, data: providerStatus() }),
      HISTORY_LIST: () => ({ ok: true, data: { entries: [] } }),
      PAGE_READ_PROMPT: () => ({
        ok: true,
        data: { site: "chatgpt", prompt: "" }
      })
    }
  });
  const fallback = createPopupController({
    document: createPopupHarness().document,
    browserApi: fallbackBrowser.browserApi,
    windowApi: {},
    confirm: () => true
  });
  fallback.state.result = { optimizedPrompt: "Fallback copy" };
  await fallback.copyResult();
  assert.equal(
    fallback.elements["result-action-status"].textContent,
    "Copied the optimized prompt."
  );
});

test("popup inserts only after explicit result action and disables insertion for unsupported pages", async () => {
  const insertCalls = [];
  const { controller } = await createController({
    activeTab: { id: 99, url: "https://chatgpt.com/c/abc" },
    handlers: {
      PROVIDER_STATUS: () => ({
        ok: true,
        data: providerStatus({
          selectedProvider: "openai",
          models: { openai: "gpt-test" },
          configured: { openai: true },
          granted: { openai: true }
        })
      }),
      HISTORY_LIST: () => ({ ok: true, data: { entries: [] } }),
      PAGE_READ_PROMPT: () => ({
        ok: true,
        data: { site: "chatgpt", prompt: "Original page prompt" }
      }),
      PROMPT_OPTIMIZE: () => ({
        ok: true,
        data: aiResult({ optimizedPrompt: "Optimized for insertion" })
      }),
      PAGE_INSERT_PROMPT: (payload) => {
        insertCalls.push(structuredClone(payload));
        return {
          ok: true,
          data: {
            site: "chatgpt",
            inserted: true,
            method: "selection-exec-command"
          }
        };
      }
    }
  });

  await controller.init();
  await controller.runOptimization();
  assert.equal(insertCalls.length, 0);
  assert.equal(controller.elements["insert-result-button"].disabled, false);

  await click(controller.elements["insert-result-button"]);
  assert.equal(insertCalls.length, 1);
  assert.deepEqual(insertCalls[0], {
    tabId: 99,
    text: "Optimized for insertion"
  });
  assert.match(
    controller.elements["result-action-status"].textContent,
    /Inserted into the ChatGPT editor/
  );
  assert.match(
    controller.elements["result-action-status"].textContent,
    /never submits it/
  );

  const unsupported = await createController({
    handlers: {
      PROVIDER_STATUS: () => ({ ok: true, data: providerStatus() }),
      HISTORY_LIST: () => ({ ok: true, data: { entries: [] } }),
      PAGE_READ_PROMPT: () => ({
        ok: false,
        error: {
          code: "SITE_UNSUPPORTED",
          message: "This website is not supported."
        }
      }),
      PAGE_INSERT_PROMPT: () => {
        insertCalls.push({ unsupportedAttempt: true });
        return { ok: true, data: {} };
      }
    }
  });
  await unsupported.controller.init();
  assert.match(
    unsupported.controller.elements["site-status"].textContent,
    /This website is not supported/
  );
  assert.equal(unsupported.controller.state.activeSite, null);
  assert.equal(
    unsupported.controller.elements["insert-result-button"].disabled,
    true
  );
  unsupported.controller.state.result = { optimizedPrompt: "x" };
  await unsupported.controller.insertResult();
  assert.match(
    unsupported.controller.elements["result-action-status"].textContent,
    /Open ChatGPT, Gemini, or Claude/
  );
  assert.equal(insertCalls.some((call) => call.unsupportedAttempt), false);
});

test("popup renders local history, confirms delete and clear-all, and respects history-enabled toggle", async () => {
  let entries = [
    historyEntry(),
    historyEntry({
      id: "hist-2",
      originalPrompt: "second original",
      optimizedPrompt: "second optimized",
      mode: "research",
      provider: null,
      model: null,
      createdAt: 1760000001000
    })
  ];
  let confirmResult = false;
  const confirmMessages = [];
  const historyCalls = [];
  const settingsCalls = [];
  const harness = createPopupHarness();
  const browser = createUiBrowserMock({
    handlers: {
      PROVIDER_STATUS: () => ({ ok: true, data: providerStatus() }),
      HISTORY_LIST: () => ({ ok: true, data: { entries } }),
      PAGE_READ_PROMPT: () => ({
        ok: true,
        data: { site: "claude", prompt: "" }
      }),
      HISTORY_DELETE: (payload) => {
        historyCalls.push({ type: "HISTORY_DELETE", payload });
        entries = entries.filter((entry) => entry.id !== payload.id);
        return { ok: true, data: { deleted: true } };
      },
      HISTORY_CLEAR: () => {
        historyCalls.push({ type: "HISTORY_CLEAR" });
        entries = [];
        return { ok: true, data: { cleared: true } };
      },
      SETTINGS_SET: (payload) => {
        settingsCalls.push(structuredClone(payload));
        return { ok: true, data: payload };
      }
    }
  });
  const controller = createPopupController({
    document: harness.document,
    browserApi: browser.browserApi,
    windowApi: {},
    confirm: (message) => {
      confirmMessages.push(message);
      return confirmResult;
    }
  });

  await controller.init();
  assert.equal(controller.elements["history-count"].textContent, "2");
  assert.equal(controller.elements["history-list"].children.length, 2);
  assert.equal(controller.elements["clear-history-button"].disabled, false);
  assert.equal(controller.elements["history-empty"].hidden, true);
  const firstItem = controller.elements["history-list"].children[0];
  assert.match(
    firstItem.children[1].textContent,
    /Original: first original prompt/
  );
  assert.match(
    firstItem.children[2].textContent,
    /Optimized: first optimized prompt/
  );
  const secondItem = controller.elements["history-list"].children[1];
  assert.match(
    secondItem.children[0].children[0].textContent,
    /Provider not recorded/
  );
  assert.equal(
    secondItem.children[0].children[0].textContent.includes("· Local"),
    false
  );
  const deleteButton = firstItem.children[0].children[1];
  assert.equal(deleteButton.type, "button");
  assert.equal(deleteButton.getAttribute("aria-label").includes("Delete history entry"), true);

  confirmResult = false;
  await click(deleteButton);
  assert.equal(historyCalls.length, 0);
  assert.equal(confirmMessages.length, 1);
  assert.equal(controller.elements["history-count"].textContent, "2");

  confirmResult = true;
  await click(deleteButton);
  assert.equal(historyCalls.length, 1);
  assert.deepEqual(historyCalls[0], {
    type: "HISTORY_DELETE",
    payload: { id: "hist-1" }
  });
  assert.equal(controller.elements["history-count"].textContent, "1");
  assert.equal(controller.elements["history-status"].textContent, "History entry deleted.");

  await click(controller.elements["clear-history-button"]);
  assert.equal(historyCalls.length, 2);
  assert.deepEqual(historyCalls[1], { type: "HISTORY_CLEAR" });
  assert.equal(controller.elements["history-count"].textContent, "0");
  assert.equal(controller.elements["history-empty"].hidden, false);
  assert.equal(controller.elements["clear-history-button"].disabled, true);
  assert.match(
    confirmMessages.at(-1),
    /Clear all local prompt history/
  );

  controller.elements["history-enabled"].checked = false;
  await change(controller.elements["history-enabled"]);
  assert.deepEqual(settingsCalls.at(-1), { historyEnabled: false });
  assert.match(
    controller.elements["history-status"].textContent,
    /History disabled/
  );
});

test("popup keeps history hidden and unread by default until explicitly enabled", async () => {
  let listCalls = 0;
  const { controller } = await createController({
    handlers: {
      PROVIDER_STATUS: () => ({
        ok: true,
        data: providerStatus({ historyEnabled: false })
      }),
      HISTORY_LIST: () => {
        listCalls += 1;
        return { ok: true, data: { entries: [historyEntry()] } };
      },
      PAGE_READ_PROMPT: () => ({
        ok: true,
        data: { site: "chatgpt", prompt: "" }
      }),
      SETTINGS_SET: (payload) => ({ ok: true, data: payload })
    }
  });

  await controller.init();
  assert.equal(controller.elements["history-enabled"].checked, false);
  assert.equal(listCalls, 0);
  assert.equal(controller.elements["history-count"].textContent, "0");
  assert.equal(controller.elements["history-list"].children.length, 0);
  assert.match(
    controller.elements["history-empty"].textContent,
    /History is disabled/
  );

  controller.elements["history-enabled"].checked = true;
  await change(controller.elements["history-enabled"]);
  assert.equal(listCalls, 1);
  assert.equal(controller.elements["history-count"].textContent, "1");
  assert.equal(controller.elements["history-list"].children.length, 1);
});

test("popup history toggle failure restores checkbox and reports a safe error", async () => {
  const { controller } = await createController({
    handlers: {
      PROVIDER_STATUS: () => ({ ok: true, data: providerStatus() }),
      HISTORY_LIST: () => ({ ok: true, data: { entries: [] } }),
      PAGE_READ_PROMPT: () => ({
        ok: true,
        data: { site: "chatgpt", prompt: "" }
      }),
      SETTINGS_SET: () => ({
        ok: false,
        error: { code: "STORAGE_ERROR", message: "storage failed" }
      })
    }
  });

  await controller.init();
  controller.elements["history-enabled"].checked = false;
  await change(controller.elements["history-enabled"]);
  assert.equal(controller.elements["history-enabled"].checked, true);
  assert.match(
    controller.elements["history-status"].textContent,
    /Extension storage is unavailable/
  );
  assert.equal(
    controller.elements["history-status"].getAttribute("data-tone"),
    "error"
  );
});

test("popup handles unavailable background responses and empty editor pages safely", async () => {
  const harness = createPopupHarness();
  const browser = createUiBrowserMock({
    handlers: {
      PROVIDER_STATUS: () => "invalid",
      HISTORY_LIST: () => "invalid",
      PAGE_READ_PROMPT: () => ({
        ok: true,
        data: { site: "chatgpt", prompt: "" }
      })
    }
  });
  const controller = createPopupController({
    document: harness.document,
    browserApi: browser.browserApi,
    windowApi: {},
    confirm: () => true
  });

  await controller.init();
  assert.match(
    controller.elements["provider-status"].textContent,
    /temporarily unavailable/
  );
  assert.match(
    controller.elements["site-status"].textContent,
    /Current page integration|ChatGPT/
  );
  assert.equal(
    controller.elements["prompt-input"].value,
    ""
  );
  assert.equal(controller.elements["history-empty"].hidden, false);

  const noTabHarness = createPopupHarness();
  const noTabBrowser = createUiBrowserMock({ activeTab: null });
  const noTab = createPopupController({
    document: noTabHarness.document,
    browserApi: noTabBrowser.browserApi,
    windowApi: {},
    confirm: () => true
  });
  await noTab.loadActivePagePrompt();
  assert.match(
    noTab.elements["site-status"].textContent,
    /No active tab is available/
  );
});
