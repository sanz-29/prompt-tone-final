import test from "node:test";
import assert from "node:assert/strict";
import {
  createPromptOptimizer
} from "../../prompt-optimizer/background/prompt/optimizer.js";
import {
  normalizeProviderResult
} from "../../prompt-optimizer/background/prompt/normalizePrompt.js";
import { ERROR_CODES } from "../../prompt-optimizer/background/security/errors.js";
import { LIMITS } from "../../prompt-optimizer/background/security/limits.js";

function normalizedResponse(provider, model, text = "  Improved prompt.  ") {
  return {
    provider,
    model,
    text,
    usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
    requestId: "req_test_123"
  };
}

function createMockProviders(resultOrError) {
  const calls = [];
  return {
    calls,
    providers: {
      async generate(request) {
        calls.push(structuredClone(request));
        if (resultOrError instanceof Error) {
          throw resultOrError;
        }
        return resultOrError;
      }
    }
  };
}

test("optimizer separates original prompt, instruction, provider request, and provider result", async () => {
  const mock = createMockProviders(
    normalizedResponse("openai", "gpt-6-luna", "  Improved story prompt.  ")
  );
  const optimizer = createPromptOptimizer({ providers: mock.providers });
  const rawPrompt = "  Write a short story about a lighthouse.  ";
  const request = Object.freeze({
    prompt: rawPrompt,
    mode: "creative",
    provider: "openai"
  });

  const result = await optimizer.optimize(request);

  assert.equal(result.status, "optimized");
  assert.equal(result.aiOptimized, true);
  assert.equal("usedLocalFallback" in result, false);
  assert.equal("fallbackReason" in result, false);
  assert.equal(result.originalPrompt, rawPrompt);
  assert.equal(request.prompt, rawPrompt);
  assert.equal(result.mode, "creative");
  assert.equal(result.modeSelection.source, "manual");
  assert.equal(result.analysis.objectiveClarity, "clear");

  assert.equal(typeof result.optimizationInstruction, "string");
  assert.equal(result.optimizationInstruction.includes("Write a short story about a lighthouse."), true);
  assert.notEqual(result.optimizationInstruction, result.originalPrompt);
  assert.deepEqual(result.providerRequest, mock.calls[0]);
  assert.equal(result.providerRequest.provider, "openai");
  assert.equal(result.providerRequest.prompt, result.optimizationInstruction);
  assert.equal("model" in result.providerRequest, false);

  assert.deepEqual(result.providerResult, {
    provider: "openai",
    model: "gpt-6-luna",
    text: "Improved story prompt.",
    usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
    requestId: "req_test_123"
  });
  assert.equal(result.optimizedPrompt, "Improved story prompt.");
  assert.equal(result.optimizedPrompt, result.providerResult.text);
  assert.equal(mock.calls.length, 1);
});

test("optimizer works through all four provider result contracts with auto detection", async () => {
  const cases = [
    ["openai", "gpt-6-luna"],
    ["gemini", "gemini-4-hydrogen"],
    ["anthropic", "claude-haiku-5-5"],
    ["openrouter", "example/model-v1"]
  ];
  const prompt =
    "Research the effects of sleep on memory and summarize the evidence with sources and limitations.";

  for (const [provider, model] of cases) {
    const mock = createMockProviders(
      normalizedResponse(provider, model, `  Improved ${provider} prompt.  `)
    );
    const optimizer = createPromptOptimizer({ providers: mock.providers });
    const request = {
      prompt,
      mode: "auto",
      provider
    };
    if (provider === "openrouter") {
      request.model = model;
    }

    const result = await optimizer.optimize(request);
    assert.equal(result.status, "optimized", provider);
    assert.equal(result.aiOptimized, true, provider);
    assert.equal(result.mode, "research", provider);
    assert.equal(result.modeSelection.source, "auto", provider);
    assert.equal(result.providerRequest.provider, provider, provider);
    assert.equal(result.providerResult.provider, provider, provider);
    assert.equal(result.providerResult.model, model, provider);
    assert.equal(result.optimizedPrompt, `Improved ${provider} prompt.`, provider);
    assert.equal(result.optimizationInstruction.includes(prompt), true, provider);
    assert.equal(mock.calls.length, 1, provider);
    assert.deepEqual(result.providerRequest, mock.calls[0], provider);
  }
});

test("optimizer resolves provider and mode from settings when omitted", async () => {
  const mock = createMockProviders(
    normalizedResponse("openai", "gpt-6-luna", "Improved from settings.")
  );
  const settingsStore = {
    async getSettings() {
      return { selectedProvider: "openai", defaultMode: "coding" };
    }
  };
  const optimizer = createPromptOptimizer({
    providers: mock.providers,
    settingsStore
  });

  const result = await optimizer.optimize({ prompt: "Teach me fractions." });
  assert.equal(result.status, "optimized");
  assert.equal(result.mode, "coding");
  assert.equal(result.modeSelection.source, "manual");
  assert.equal(result.providerRequest.provider, "openai");
  assert.equal(result.optimizedPrompt, "Improved from settings.");
});

test("optimizer passes a validated custom model through the provider request", async () => {
  const mock = createMockProviders(
    normalizedResponse("openai", "custom-model-v1", "Improved custom.")
  );
  const optimizer = createPromptOptimizer({ providers: mock.providers });

  const result = await optimizer.optimize({
    prompt: "hello",
    provider: "openai",
    model: "custom-model-v1"
  });

  assert.equal(result.providerRequest.model, "custom-model-v1");
  assert.equal(result.providerResult.model, "custom-model-v1");
});

test("normalizeProviderResult rejects malformed contracts and oversized output", () => {
  const valid = normalizedResponse("openai", "gpt-6-luna", "Improved prompt.");
  assert.deepEqual(normalizeProviderResult(valid, { expectedProvider: "openai" }), {
    ...valid,
    text: "Improved prompt."
  });

  const malformed = [
    null,
    {},
    { ...valid, extra: true },
    { ...valid, provider: "unknown" },
    { ...valid, model: "../escape" },
    { ...valid, text: 42 },
    { ...valid, text: "   " },
    { ...valid, usage: null },
    { ...valid, usage: { inputTokens: -1, outputTokens: 1, totalTokens: 0 } },
    { ...valid, usage: { inputTokens: 1, outputTokens: 1 } },
    { ...valid, requestId: "bad id with spaces" },
    { ...valid, requestId: "x".repeat(LIMITS.MAX_REQUEST_ID_LENGTH + 1) }
  ];

  for (const value of malformed) {
    assert.throws(
      () => normalizeProviderResult(value, { expectedProvider: "openai" }),
      (error) => {
        assert.equal(error.name, "AppError");
        assert.equal(error.code, ERROR_CODES.PROVIDER_RESPONSE_INVALID);
        return true;
      }
    );
  }

  assert.throws(
    () =>
      normalizeProviderResult(
        { ...valid, text: "x".repeat(LIMITS.MAX_OUTPUT_LENGTH + 1) },
        { expectedProvider: "openai" }
      ),
    (error) => {
      assert.equal(error.name, "AppError");
      assert.equal(error.code, ERROR_CODES.PROVIDER_RESPONSE_TOO_LARGE);
      return true;
    }
  );

  assert.throws(
    () =>
      normalizeProviderResult(
        normalizedResponse("gemini", "gemini-4-hydrogen"),
        { expectedProvider: "openai" }
      ),
    (error) => error.code === ERROR_CODES.PROVIDER_RESPONSE_INVALID
  );
});
