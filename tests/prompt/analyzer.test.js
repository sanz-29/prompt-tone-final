import test from "node:test";
import assert from "node:assert/strict";
import { analyzePrompt } from "../../prompt-optimizer/background/prompt/analyzer.js";
import { ERROR_CODES } from "../../prompt-optimizer/background/security/errors.js";
import { LIMITS } from "../../prompt-optimizer/background/security/limits.js";

function expectAppError(fn, code) {
  assert.throws(fn, (error) => {
    assert.equal(error.name, "AppError");
    assert.equal(error.code, code);
    return true;
  });
}

test("analyzer reports missing context and missing output format conservatively", () => {
  const analysis = analyzePrompt("Write a poem.");
  assert.equal(analysis.objectiveClarity, "clear");
  assert.equal(analysis.contextAvailability, "missing");
  assert.equal(analysis.missingConstraints, true);
  assert.equal(analysis.outputFormatSpecified, false);
  assert.deepEqual(analysis.outputFormatHints, []);
  assert.equal(analysis.missingInformation.includes("context"), true);
  assert.equal(analysis.missingInformation.includes("constraints"), true);
  assert.equal(analysis.missingInformation.includes("output format"), true);
  assert.equal(analysis.specificity, "low");
  assert.equal(analysis.ambiguity, "medium");
});

test("analyzer detects a vague objective", () => {
  const analysis = analyzePrompt("Help me with this.");
  assert.equal(analysis.objectiveClarity, "vague");
  assert.equal(analysis.ambiguity, "high");
  assert.equal(analysis.missingInformation.includes("clear objective"), true);
  assert.equal(analysis.domainSignals.length, 0);
});

test("analyzer recognizes a detailed structured prompt without inventing data", () => {
  const prompt =
    "Context: We run a small bakery business. Rewrite our menu description as JSON with three bullet points. Keep it under 80 words and avoid jargon.";
  const analysis = analyzePrompt(prompt);
  assert.equal(analysis.objectiveClarity, "clear");
  assert.equal(analysis.contextAvailability, "present");
  assert.equal(analysis.missingConstraints, false);
  assert.equal(analysis.outputFormatSpecified, true);
  assert.equal(analysis.outputFormatHints.includes("json"), true);
  assert.equal(analysis.outputFormatHints.includes("bullet list"), true);
  assert.equal(analysis.specificity, "high");
  assert.equal(analysis.ambiguity, "low");
  assert.equal(analysis.domainSignals.includes("business"), true);
  assert.deepEqual(analysis.missingInformation, []);
});

test("analyzer rejects empty, oversized and non-string inputs safely", () => {
  expectAppError(() => analyzePrompt(""), ERROR_CODES.INVALID_PAYLOAD);
  expectAppError(() => analyzePrompt("   "), ERROR_CODES.INVALID_PAYLOAD);
  expectAppError(
    () => analyzePrompt("x".repeat(LIMITS.MAX_PROMPT_LENGTH + 1)),
    ERROR_CODES.INVALID_PAYLOAD
  );
  for (const value of [null, undefined, 42, true, {}, [], ["prompt"]]) {
    expectAppError(() => analyzePrompt(value), ERROR_CODES.INVALID_PAYLOAD);
  }
});

test("analyzer is deterministic and does not mutate its input", () => {
  const prompt = "Write a short story about a lighthouse.";
  const first = analyzePrompt(prompt);
  const second = analyzePrompt(prompt);
  assert.deepEqual(first, second);
  assert.equal(prompt, "Write a short story about a lighthouse.");
});
