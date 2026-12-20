import test from "node:test";
import assert from "node:assert/strict";
import { detectIntent } from "../../prompt-optimizer/background/prompt/intentDetector.js";

const CONFIDENCE_LABELS = new Set(["high", "medium", "low"]);

test("intent detector identifies clear domain prompts", () => {
  const cases = [
    [
      "coding",
      "Write a Python function to reverse a linked list and include unit tests."
    ],
    [
      "learning",
      "Teach me fractions step by step with practice exercises and examples."
    ],
    [
      "research",
      "Research the effects of remote work and summarize the evidence with sources and limitations."
    ],
    [
      "business",
      "Draft a business plan with target audience, key deliverables, and success criteria for a bakery."
    ],
    [
      "creative",
      "Write a short story about a lighthouse keeper in a hopeful tone."
    ]
  ];

  for (const [mode, prompt] of cases) {
    const result = detectIntent(prompt);
    assert.equal(result.mode, mode, prompt);
    assert.equal(CONFIDENCE_LABELS.has(result.confidence), true);
    assert.notEqual(result.confidence, "low", "clear fixture should be confident");
    assert.equal(typeof result.reason, "string");
    assert.equal(result.method, "local-heuristic");
    assert.equal(Array.isArray(result.alternatives), true);
  }
});

test("intent detector defaults to general for general, ambiguous, short and tied prompts", () => {
  for (const prompt of [
    "What is a good recipe for dinner?",
    "Help me with my project.",
    "hello",
    "marketing research"
  ]) {
    const result = detectIntent(prompt);
    assert.equal(result.mode, "general", prompt);
    assert.equal(result.confidence, "low", prompt);
    assert.equal(result.heuristicScore, 0, prompt);
    assert.equal(result.reason.includes("defaulted to general"), true);
  }
});

test("intent detector is deterministic and performs no network request", () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = () => {
    fetchCalls += 1;
    throw new Error("network is forbidden");
  };

  try {
    const prompt = "Debug this JavaScript function and add unit tests.";
    const first = detectIntent(prompt);
    const second = detectIntent(prompt);
    assert.deepEqual(first, second);
    assert.equal(first.mode, "coding");
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
