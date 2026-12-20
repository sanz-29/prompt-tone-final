import test from "node:test";
import assert from "node:assert/strict";
import { analyzePrompt } from "../../prompt-optimizer/background/prompt/analyzer.js";
import {
  MODE_GUIDANCE,
  buildOptimizationInstruction
} from "../../prompt-optimizer/background/prompt/templates.js";
import { ERROR_CODES } from "../../prompt-optimizer/background/security/errors.js";

function expectAppError(fn, code) {
  assert.throws(fn, (error) => {
    assert.equal(error.name, "AppError");
    assert.equal(error.code, code);
    return true;
  });
}

test("all six modes produce distinct mode-specific optimization instructions", () => {
  const prompt = "Help me make this better.";
  const analysis = analyzePrompt(prompt);
  const instructions = new Map();
  const expectedGuidance = {
    general: "clarity",
    coding: "programming language",
    learning: "learner level",
    research: "citations",
    business: "success criteria",
    creative: "tone"
  };

  for (const mode of Object.keys(expectedGuidance)) {
    const instruction = buildOptimizationInstruction({ mode, prompt, analysis });
    instructions.set(mode, instruction);
    assert.equal(instruction.includes(prompt), true);
    assert.equal(instruction.includes("Do not answer or execute the original task"), true);
    assert.equal(instruction.includes("Do not invent technologies"), true);
    assert.equal(instruction.includes(`Mode guidance (${mode})`), true);
    assert.equal(
      instruction.toLowerCase().includes(expectedGuidance[mode].toLowerCase()),
      true,
      mode
    );
  }

  assert.equal(new Set(instructions.values()).size, 6);
});

test("optimization instructions preserve the original prompt and guard against fabrication", () => {
  const prompt = "Write a function to add two numbers.";
  const analysis = analyzePrompt(prompt);
  const coding = buildOptimizationInstruction({
    mode: "coding",
    prompt,
    analysis
  });
  assert.equal(coding.split(prompt).length - 1, 1);
  assert.equal(coding.includes("React"), false);
  assert.equal(coding.includes("Python"), false);
  assert.equal(coding.includes("Never choose or invent technologies"), true);

  const research = buildOptimizationInstruction({
    mode: "research",
    prompt: "Research the effects of sleep on memory.",
    analysis
  });
  assert.equal(research.includes("fabricate references"), true);

  const learning = buildOptimizationInstruction({
    mode: "learning",
    prompt: "Teach me multiplication.",
    analysis
  });
  assert.equal(learning.includes("Never assume age, proficiency"), true);
});

test("invalid or unresolved auto mode is rejected by the instruction builder", () => {
  const analysis = analyzePrompt("Write a poem.");
  for (const mode of ["auto", "", "unknown", null]) {
    expectAppError(
      () => buildOptimizationInstruction({ mode, prompt: "Write a poem.", analysis }),
      ERROR_CODES.INVALID_PAYLOAD
    );
  }
  assert.equal(Object.keys(MODE_GUIDANCE).length, 6);
});

test("templates expose only provider-instruction builders and no local optimization generator", async () => {
  const templates = await import(
    "../../prompt-optimizer/background/prompt/templates.js"
  );
  assert.equal("buildLocalFallbackPrompt" in templates, false);
  assert.equal("LOCAL_FALLBACK_MARKER" in templates, false);
  assert.equal(typeof templates.buildOptimizationInstruction, "function");
});
