import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  ".."
);
const extensionRoot = path.join(repoRoot, "prompt-optimizer");
const docsRoot = path.join(repoRoot, "docs");

async function readExtension(file) {
  return fs.readFile(path.join(extensionRoot, file), "utf8");
}

test("keyboard shortcut is the native Alt+Shift+O action command opening the reviewable popup", async () => {
  const manifest = JSON.parse(await readExtension("manifest.json"));

  assert.deepEqual(Object.keys(manifest.commands), ["_execute_action"]);
  assert.deepEqual(manifest.commands._execute_action, {
    suggested_key: { default: "Alt+Shift+O" }
  });
  assert.equal(manifest.action.default_popup, "popup/popup.html");
  assert.equal(manifest.action.default_title, "Optimize Prompt");

  for (const file of [
    "background/index.js",
    "popup/popup.js",
    "options/options.js",
    "content/content.js"
  ]) {
    const source = await readExtension(file);
    for (const forbidden of [
      /openPopup\s*\(/,
      /commands\.update\s*\(/,
      /commands\.onCommand\b/,
      /_execute_action/
    ]) {
      assert.equal(
        forbidden.test(source),
        false,
        `${file} must rely on the browser's native _execute_action popup command`
      );
    }
  }
});

test("shortcut workflow never optimizes, inserts, or submits without explicit review actions", async () => {
  const popupSource = await readExtension("popup/popup.js");
  const initBody = popupSource.slice(
    popupSource.indexOf("async function init()"),
    popupSource.indexOf("return Object.freeze({", popupSource.indexOf("async function init()"))
  );

  assert.ok(initBody.length > 0);
  assert.equal(initBody.includes("PROMPT_OPTIMIZE"), false);
  assert.equal(initBody.includes("PAGE_INSERT_PROMPT"), false);
  assert.equal(initBody.includes("KEYS_SET"), false);
  assert.equal(initBody.includes("openPopup"), false);

  const contentSource = await readExtension("content/content.js");
  assert.equal(/\.(submit|requestSubmit)\s*\(/.test(contentSource), false);
  assert.equal(/\.click\s*\(/.test(contentSource), false);
  assert.equal(/keydown|keypress|keyup/.test(contentSource), false);
});

test("Day 5 documentation explains the shortcut and its reliable fallback", async () => {
  const doc = await fs.readFile(
    path.join(docsRoot, "day-5-ui-browser-integration.md"),
    "utf8"
  );

  assert.match(doc, /Alt\+Shift\+O/);
  assert.match(doc, /_execute_action/);
  assert.match(doc, /toolbar/i);
  assert.match(doc, /Manage Extension Shortcuts|about:addons/i);
  assert.match(doc, /default_popup/);
});
