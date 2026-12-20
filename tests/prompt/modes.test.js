import test from "node:test";
import assert from "node:assert/strict";
import {
  assertOptimizationMode,
  resolveMode
} from "../../prompt-optimizer/background/prompt/modes.js";
import { ERROR_CODES } from "../../prompt-optimizer/background/security/errors.js";

function expectAppError(fn, code) {
  assert.throws(fn, (error) => {
    assert.equal(error.name, "AppError");
    assert.equal(error.code, code);
    return true;
  });
}

test("manual coding mode overrides an automatic learning prompt", () => {
  let detectorCalls = 0;
  const selection = resolveMode({
    requestedMode: "coding",
    prompt: "Teach me fractions step by step with practice exercises.",
    detectIntent: () => {
      detectorCalls += 1;
      return {
        mode: "learning",
        confidence: "high",
        reason: "learning signals",
        heuristicScore: 8,
        alternatives: []
      };
    }
  });

  assert.equal(selection.mode, "coding");
  assert.equal(selection.source, "manual");
  assert.equal(selection.requestedMode, "coding");
  assert.equal(detectorCalls, 0);
});

test("manual research mode overrides an automatic general prompt", () => {
  const selection = resolveMode({
    requestedMode: "research",
    prompt: "hello"
  });

  assert.equal(selection.mode, "research");
  assert.equal(selection.source, "manual");
  assert.equal(selection.confidence, "manual");
  assert.deepEqual(selection.alternatives, []);
});

test("auto mode invokes the local detector", () => {
  let detectorCalls = 0;
  const selection = resolveMode({
    requestedMode: "auto",
    prompt: "Teach me fractions step by step.",
    detectIntent: (prompt) => {
      detectorCalls += 1;
      assert.equal(prompt, "Teach me fractions step by step.");
      return {
        mode: "learning",
        confidence: "high",
        reason: "matched teach me",
        heuristicScore: 8,
        alternatives: [{ mode: "general", heuristicScore: 0 }]
      };
    }
  });

  assert.equal(detectorCalls, 1);
  assert.equal(selection.mode, "learning");
  assert.equal(selection.source, "auto");
  assert.equal(selection.requestedMode, "auto");
  assert.equal(selection.confidence, "high");
});

test("auto mode selects the local detector result deterministically", () => {
  const prompt = "Write a Python function and include unit tests.";
  const first = resolveMode({ requestedMode: "auto", prompt });
  const second = resolveMode({ requestedMode: "auto", prompt });
  assert.deepEqual(first, second);
  assert.equal(first.mode, "coding");
});

test("invalid manual mode identifiers are rejected, never converted to general", () => {
  for (const mode of [
    "",
    "Coding",
    "auto ",
    "general\n",
    "education",
    "code",
    null,
    42,
    {}
  ]) {
    expectAppError(
      () =>
        resolveMode({
          requestedMode: mode,
          prompt: "hello"
        }),
      ERROR_CODES.INVALID_PAYLOAD
    );
  }

  expectAppError(
    () => assertOptimizationMode("auto"),
    ERROR_CODES.INVALID_PAYLOAD
  );
});
