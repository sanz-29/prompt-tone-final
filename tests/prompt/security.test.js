import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPromptOptimizer } from "../../prompt-optimizer/background/prompt/optimizer.js";
import { AppError, ERROR_CODES } from "../../prompt-optimizer/background/security/errors.js";
import { LIMITS } from "../../prompt-optimizer/background/security/limits.js";

const promptDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "prompt-optimizer",
  "background",
  "prompt"
);

function validResult(provider, model, text) {
  return {
    provider,
    model,
    text,
    usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
    requestId: "req_security"
  };
}

test("prompt intelligence modules contain no network, logging, storage, eval or HTML rendering", async () => {
  const files = (await fs.readdir(promptDir)).filter((name) =>
    name.endsWith(".js")
  );
  assert.deepEqual(files.sort(), [
    "analyzer.js",
    "intentDetector.js",
    "modes.js",
    "normalizePrompt.js",
    "optimizer.js",
    "templates.js"
  ]);

  const forbidden = [
    /\bconsole\s*\./,
    /\bdebugger\b/,
    /\beval\s*\(/,
    /\bnew\s+Function\b/,
    /\bfetch\s*\(/,
    /\bXMLHttpRequest\b/,
    /\bWebSocket\b/,
    /\blocalStorage\b/,
    /\bsessionStorage\b/,
    /\bstorageArea\b/,
    /\bgetKey\b/,
    /\binnerHTML\b/,
    /\bouterHTML\b/,
    /\bdocument\s*\./,
    /\binsertAdjacentHTML\b/,
    /https?:\/\//i,
    /\bauthorization\b/i,
    /\bx-api-key\b/i,
    /\bx-goog-api-key\b/i
  ];

  for (const file of files) {
    const source = await fs.readFile(path.join(promptDir, file), "utf8");
    for (const pattern of forbidden) {
      assert.equal(
        pattern.test(source),
        false,
        `${file} matched forbidden pattern ${pattern}`
      );
    }
  }
});

test("optimizer never logs prompt contents, keys or provider details", async () => {
  const methods = ["log", "info", "warn", "error", "debug"];
  const original = Object.fromEntries(
    methods.map((name) => [name, console[name]])
  );
  const calls = [];
  for (const name of methods) {
    console[name] = (...args) => {
      calls.push({ name, args });
    };
  }

  try {
    const prompt = "private prompt text that must not be logged";
    const secretKey = "provider-secret-key-123456";
    const successOptimizer = createPromptOptimizer({
      providers: {
        async generate() {
          return validResult("openai", "gpt-6-luna", "  Improved private prompt  ");
        }
      }
    });
    const success = await successOptimizer.optimize({
      prompt,
      mode: "general",
      provider: "openai"
    });
    assert.equal(success.status, "optimized");

    const failingOptimizer = createPromptOptimizer({
      providers: {
        async generate() {
          throw new AppError(
            ERROR_CODES.PROVIDER_REQUEST_FAILED,
            `unsafe ${secretKey} ${prompt}`
          );
        }
      }
    });
    await assert.rejects(
      failingOptimizer.optimize({
        prompt,
        mode: "general",
        provider: "openai"
      }),
      (error) => {
        assert.equal(error.name, "AppError");
        assert.equal(error.code, ERROR_CODES.PROVIDER_REQUEST_FAILED);
        assert.equal(error.message, "The provider request failed.");
        assert.equal(JSON.stringify(error.message).includes(secretKey), false);
        assert.equal(JSON.stringify(error.message).includes("unsafe"), false);
        return true;
      }
    );
    assert.equal(calls.length, 0);
  } finally {
    for (const name of methods) {
      console[name] = original[name];
    }
  }
});

test("provider text stays plain string output and oversized output is rejected", async () => {
  const htmlLikeText = "<script>alert('x')</script> useful prompt";
  const optimizer = createPromptOptimizer({
    providers: {
      async generate() {
        return validResult("openai", "gpt-6-luna", htmlLikeText);
      }
    }
  });

  const result = await optimizer.optimize({
    prompt: "hello",
    mode: "general",
    provider: "openai"
  });
  assert.equal(typeof result.optimizedPrompt, "string");
  assert.equal(result.optimizedPrompt, htmlLikeText);
  assert.equal("innerHTML" in result, false);

  const oversizedOptimizer = createPromptOptimizer({
    providers: {
      async generate() {
        return validResult(
          "openai",
          "gpt-6-luna",
          "x".repeat(LIMITS.MAX_OUTPUT_LENGTH + 1)
        );
      }
    }
  });
  await assert.rejects(
    oversizedOptimizer.optimize({
      prompt: "hello",
      mode: "general",
      provider: "openai"
    }),
    (error) => {
      assert.equal(error.name, "AppError");
      assert.equal(error.code, ERROR_CODES.PROVIDER_RESPONSE_TOO_LARGE);
      return true;
    }
  );
});
