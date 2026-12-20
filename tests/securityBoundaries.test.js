import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);
const extensionRoot = path.join(repoRoot, "prompt-optimizer");

test("V2 content, popup, and prompt optimizer do not access credentials or extension storage", async () => {
  const files = [
    "content/content.js",
    "content/adapters/common.js",
    "content/adapters/chatgpt.js",
    "content/adapters/gemini.js",
    "content/adapters/claude.js",
    "popup/popup.js",
    "background/prompt/optimizer.js"
  ];

  for (const file of files) {
    const source = await fs.readFile(path.join(extensionRoot, file), "utf8");
    assert.equal(
      /\b(?:browser|chrome)\s*\.\s*storage\b/.test(source),
      false,
      `${file} accesses extension storage APIs`
    );
    assert.equal(
      /\bstorage\s*\.\s*(?:local|session|sync|managed)\b/.test(source),
      false,
      `${file} accesses a storage area directly`
    );
    assert.equal(
      /\b(?:localStorage|sessionStorage|indexedDB)\b/.test(source),
      false,
      `${file} accesses web storage`
    );
    assert.equal(/apiKey/i.test(source), false, `${file} references apiKey`);
    assert.equal(/KEYS_SET|KEYS_STATUS|KEYS_CLEAR/.test(source), false);
  }
});

test("background router never invokes raw key retrieval", async () => {
  const source = await fs.readFile(
    path.join(extensionRoot, "background", "router.js"),
    "utf8"
  );
  assert.equal(source.includes("getKey"), false);
  assert.equal(source.includes("storage.local"), false);
  assert.equal(source.includes("storage.session"), false);
});

test("background router contains no provider endpoints or credential headers", async () => {
  const source = await fs.readFile(
    path.join(extensionRoot, "background", "router.js"),
    "utf8"
  );
  assert.equal(/https?:\/\//.test(source), false);
  assert.equal(/authorization|x-api-key|x-goog-api-key/i.test(source), false);
  assert.equal(/PROVIDER_ENDPOINTS|PROVIDER_API_ORIGINS/.test(source), false);
});

test("manifest and popup do not load remote scripts", async () => {
  const popupHtml = await fs.readFile(
    path.join(extensionRoot, "popup", "popup.html"),
    "utf8"
  );
  assert.equal(/<script[^>]+src=["']https?:/i.test(popupHtml), false);
  assert.equal(/<script(?![^>]*\bsrc=)[^>]*>/i.test(popupHtml), false);
  assert.equal(/https?:\/\//i.test(popupHtml), false);

  const manifest = JSON.parse(
    await fs.readFile(path.join(extensionRoot, "manifest.json"), "utf8")
  );
  assert.equal(JSON.stringify(manifest).includes("http://"), false);
});

test("keyVault source documents session-only storage and never references local storage APIs", async () => {
  const source = await fs.readFile(
    path.join(extensionRoot, "background", "keyVault.js"),
    "utf8"
  );
  const codeWithoutComments = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");

  assert.equal(/storage\.(local|sync)/.test(codeWithoutComments), false);
  assert.equal(/chrome\.storage|browser\.storage/.test(codeWithoutComments), false);
});
