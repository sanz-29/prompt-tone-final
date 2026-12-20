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

async function read(relativePath) {
  return fs.readFile(path.join(extensionRoot, relativePath), "utf8");
}

function assertLocalAssets(html, file) {
  const assetAttributes = Array.from(
    html.matchAll(/\b(?:src|href)\s*=\s*"([^"]*)"/g),
    (match) => match[1]
  );
  for (const value of assetAttributes) {
    assert.equal(
      /^(?:https?:)?\/\//.test(value),
      false,
      `${file} references a remote asset: ${value}`
    );
    assert.equal(
      value.startsWith("javascript:"),
      false,
      `${file} contains a javascript URL`
    );
  }

  const scriptTags = Array.from(
    html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi),
    (match) => {
      const openTag = match[1];
      const inlineBody = match[2].trim();
      const srcMatch = openTag.match(/\bsrc\s*=\s*"([^"]+)"/);
      return { openTag, inlineBody, src: srcMatch ? srcMatch[1] : null };
    }
  );
  assert.ok(scriptTags.length > 0, `${file} must load its UI module`);
  for (const tag of scriptTags) {
    assert.equal(tag.inlineBody, "", `${file} contains inline script code`);
    assert.ok(tag.src, `${file} script tag must use src`);
    assert.equal(path.isAbsolute(tag.src), false);
    assert.match(tag.openTag, /\btype\s*=\s*"module"/);
  }

  assert.equal(
    /<[^>]+\son[a-z]+\s*=/i.test(html),
    false,
    `${file} must not use inline event handler attributes`
  );
  assert.equal(/<iframe\b|<object\b|<embed\b/i.test(html), false);
  assert.equal(/<style\b/i.test(html), false);
}

function assertAccessibleFormControls(html, file) {
  const labelTargets = new Set(
    Array.from(html.matchAll(/<label\b[^>]*\bfor\s*=\s*"([^"]+)"/g), (match) => match[1])
  );
  const controlPatterns = [
    /<input\b[^>]*>/gi,
    /<select\b[^>]*>/gi,
    /<textarea\b[^>]*>/gi
  ];
  const controls = controlPatterns.flatMap((pattern) =>
    Array.from(html.matchAll(pattern), (match) => match[0])
  );
  assert.ok(controls.length > 0);

  for (const control of controls) {
    const idMatch = control.match(/\bid\s*=\s*"([^"]+)"/);
    assert.ok(idMatch, `${file} control missing id: ${control}`);
    const id = idMatch[1];
    const wrapped = new RegExp(
      `<label\\b[^>]*>[\\s\\S]*?id="${id}"[\\s\\S]*?<\\/label>`,
      "i"
    ).test(html);
    assert.ok(
      labelTargets.has(id) || wrapped,
      `${file} control is not labelled: ${id}`
    );
  }

  const liveRegions = html.match(/aria-live="polite"/g) || [];
  assert.ok(
    liveRegions.length >= 2,
    `${file} must expose live status regions for async feedback`
  );
  assert.match(html, /role="status"/);
  assert.match(html, /role="alert"/);
}

test("popup and options pages use local assets only, no inline code, and accessible labelled controls", async () => {
  const popupHtml = await read("popup/popup.html");
  const optionsHtml = await read("options/options.html");

  for (const [file, html] of [
    ["popup/popup.html", popupHtml],
    ["options/options.html", optionsHtml]
  ]) {
    assert.match(html, /^<!doctype html>/i);
    assert.match(html, /<html lang="en">/);
    assert.match(html, /<meta charset="utf-8"/);
    assert.match(html, /<meta name="viewport"/);
    assertLocalAssets(html, file);
    assertAccessibleFormControls(html, file);
  }

  for (const mode of [
    "auto",
    "general",
    "coding",
    "learning",
    "research",
    "business",
    "creative"
  ]) {
    assert.match(popupHtml, new RegExp(`<option value="${mode}">`));
  }
  for (const provider of ["openai", "gemini", "anthropic", "openrouter"]) {
    assert.match(popupHtml, new RegExp(`<option value="${provider}">`));
    assert.match(optionsHtml, new RegExp(`<option value="${provider}">`));
  }

  assert.match(popupHtml, /<textarea[\s\S]*?maxlength="20000"/);
  assert.match(popupHtml, /id="prompt-error"[\s\S]*?role="alert"/);
  assert.match(popupHtml, /id="result-output"[\s\S]*?role="region"/);
  assert.match(popupHtml, /id="copy-result-button"/);
  assert.match(popupHtml, /id="insert-result-button"/);
  assert.match(popupHtml, /id="optimize-again-button"/);
  assert.match(popupHtml, /id="edit-again-button"/);
  assert.match(popupHtml, /id="history-enabled"[^>]*type="checkbox"|type="checkbox"[^>]*id="history-enabled"/);
  assert.match(popupHtml, /id="clear-history-button"/);
  assert.equal(/type="password"|api-key/i.test(popupHtml), false);
  assert.match(popupHtml, /<script type="module" src="popup\.js"><\/script>/);
});

test("options page collects API keys only through a cleared password input and explains session-only re-entry", async () => {
  const optionsHtml = await read("options/options.html");

  const keyInput = optionsHtml.match(
    /<input\b[^>]*\bid="api-key-input"[^>]*>/
  );
  assert.ok(keyInput);
  assert.match(keyInput[0], /\btype="password"/);
  assert.match(keyInput[0], /\bautocomplete="new-password"/);
  assert.match(keyInput[0], /\bmaxlength="512"/);
  assert.equal(/\bvalue\s*=/.test(keyInput[0]), false);
  assert.equal(/\bname\s*=/.test(keyInput[0]), false);

  assert.match(optionsHtml, /Session-only/);
  assert.match(optionsHtml, /never written to local or synced browser storage/);
  assert.match(optionsHtml, /restarting Firefox/);
  assert.match(optionsHtml, /never displayed or returned/);
  assert.match(optionsHtml, /id="save-key-button"/);
  assert.match(optionsHtml, /id="clear-key-button"/);
  assert.match(optionsHtml, /id="api-key-input"[\s\S]*?aria-describedby="key-session-note key-status-message"/);
});

test("UI scripts never touch web storage, dynamic HTML execution, or remote requests", async () => {
  const files = [
    "popup/popup.js",
    "options/options.js",
    "popup/popup.html",
    "options/options.html",
    "popup/popup.css",
    "options/options.css",
    "ui/theme.css"
  ];
  const forbidden = [
    /\blocalStorage\b/,
    /\bsessionStorage\b/,
    /\bindexedDB\b/,
    /document\.cookie/,
    /\b(?:browser|chrome)\.storage\b/,
    /\.innerHTML\b/,
    /\.outerHTML\b/,
    /\binsertAdjacentHTML\b/,
    /\bdocument\.write\s*\(/,
    /\beval\s*\(/,
    /\bnew\s+Function\b/,
    /\bfetch\s*\(/,
    /\bXMLHttpRequest\b/,
    /\bWebSocket\b/,
    /\bsendBeacon\b/,
    /console\.(?:log|error|warn|info|debug)\s*\(/,
    /@import\b/,
    /url\(\s*["']?https?:/
  ];

  for (const file of files) {
    const source = await read(file);
    for (const pattern of forbidden) {
      assert.equal(
        pattern.test(source),
        false,
        `${file} matched forbidden pattern ${pattern}`
      );
    }
  }

  const popupJs = await read("popup/popup.js");
  assert.equal(/\bapiKey\b/.test(popupJs), false);
  assert.match(popupJs, /textContent\s*=/);

  const optionsJs = await read("options/options.js");
  assert.equal(/\.textContent\s*=[^\n]*apiKey/.test(optionsJs), false);
  assert.equal(/\.value\s*=\s*apiKey/.test(optionsJs), false);
  assert.match(optionsJs, /api-key-input"\]\.value\s*=\s*""/);
});

test("V2 source contains no local optimization fallback paths or UI indicators", async () => {
  const files = [
    "background/prompt/optimizer.js",
    "background/prompt/templates.js",
    "background/router.js",
    "background/security/errors.js",
    "popup/popup.js",
    "popup/popup.html",
    "options/options.js",
    "options/options.html"
  ];
  const forbidden = [
    /LOCAL_FALLBACK_MARKER/,
    /buildLocalFallbackPrompt/,
    /usedLocalFallback/,
    /fallbackReason/,
    /local-fallback/,
    /NO_PROVIDER_CONFIGURED/,
    /FALLBACK_LABELS/,
    /local optimization/i,
    /Optimizing locally/i
  ];

  for (const file of files) {
    const source = await read(file);
    for (const pattern of forbidden) {
      assert.equal(
        pattern.test(source),
        false,
        `${file} matched forbidden local-optimization pattern ${pattern}`
      );
    }
  }
});

test("UI styles preserve visible keyboard focus, responsive layout, and reduced motion support", async () => {
  const themeCss = await read("ui/theme.css");
  const popupCss = await read("popup/popup.css");
  const optionsCss = await read("options/options.css");

  assert.match(themeCss, /:focus-visible\s*\{[\s\S]*?outline:\s*3px solid/);
  assert.match(themeCss, /prefers-reduced-motion:\s*reduce/);
  assert.match(popupCss, /@media\s*\(max-width:\s*380px\)/);
  assert.match(optionsCss, /@media\s*\(max-width:\s*620px\)/);

  for (const [file, css] of [
    ["ui/theme.css", themeCss],
    ["popup/popup.css", popupCss],
    ["options/options.css", optionsCss]
  ]) {
    assert.equal(/https?:\/\//.test(css), false, `${file} must be local-only CSS`);
  }
});

test("content scripts use safe DOM APIs and never read credentials, call background routes, or auto-submit", async () => {
  const files = [
    "content/content.js",
    "content/adapters/common.js",
    "content/adapters/chatgpt.js",
    "content/adapters/gemini.js",
    "content/adapters/claude.js"
  ];
  const forbidden = [
    /\.innerHTML\b/,
    /\.outerHTML\b/,
    /\binsertAdjacentHTML\b/,
    /\bdocument\.write\s*\(/,
    /\beval\s*\(/,
    /\bnew\s+Function\b/,
    /\bfetch\s*\(/,
    /\bXMLHttpRequest\b/,
    /\bWebSocket\b/,
    /\blocalStorage\b/,
    /\bsessionStorage\b/,
    /\bindexedDB\b/,
    /document\.cookie/,
    /\bapiKey\b/,
    /\bAuthorization\b/,
    /\bsendMessage\s*\(/,
    /\.(?:submit|requestSubmit)\s*\(/,
    /\.click\s*\(/,
    /dispatchEvent\(\s*new\s+(?:MouseEvent|KeyboardEvent)/,
    /\bconsole\.(?:log|error|warn|info|debug)\s*\(/
  ];

  for (const file of files) {
    const source = await read(file);
    for (const pattern of forbidden) {
      assert.equal(
        pattern.test(source),
        false,
        `${file} matched forbidden pattern ${pattern}`
      );
    }
  }

  const common = await read("content/adapters/common.js");
  assert.match(common, /aria-hidden/);
  assert.match(common, /inert/);
  assert.match(common, /getBoundingClientRect/);
  assert.match(common, /getComputedStyle/);
  assert.match(common, /createTextNode/);
  assert.match(common, /dispatchEvent/);
  assert.match(common, /inputType:\s*"insertText"/);
});
