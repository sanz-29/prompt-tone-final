import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_MODELS,
  PROVIDER_API_ORIGINS,
  PROVIDER_ENDPOINTS,
  PROVIDERS
} from "../prompt-optimizer/background/security/limits.js";
import { validateModelId } from "../prompt-optimizer/background/security/schemas.js";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);
const extensionRoot = path.join(repoRoot, "prompt-optimizer");

const manifest = JSON.parse(
  await fs.readFile(path.join(extensionRoot, "manifest.json"), "utf8")
);

const expectedSiteHostPermissions = [
  "https://chatgpt.com/*",
  "https://chat.openai.com/*",
  "https://gemini.google.com/*",
  "https://claude.ai/*"
];

const expectedProviderHostPermissions = [
  "https://api.openai.com/*",
  "https://generativelanguage.googleapis.com/*",
  "https://api.anthropic.com/*",
  "https://openrouter.ai/*"
];

test("manifest uses Firefox Manifest V3 event page, not a Chrome service worker", () => {
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.background, {
    scripts: ["background/index.js"],
    type: "module"
  });
  assert.equal("service_worker" in manifest.background, false);
});

test("manifest requests only least-privilege permissions", () => {
  assert.deepEqual(manifest.permissions, ["storage"]);

  for (const forbidden of [
    "tabs",
    "activeTab",
    "scripting",
    "webRequest",
    "downloads",
    "clipboardWrite",
    "notifications",
    "<all_urls>"
  ]) {
    assert.equal(manifest.permissions.includes(forbidden), false);
  }
});

test("manifest host permissions are exact HTTPS targets only", () => {
  assert.deepEqual(manifest.host_permissions, expectedSiteHostPermissions);
  assert.deepEqual(
    manifest.optional_host_permissions,
    expectedProviderHostPermissions
  );

  for (const pattern of [
    ...manifest.host_permissions,
    ...manifest.optional_host_permissions
  ]) {
    assert.match(pattern, /^https:\/\//);
    assert.notEqual(pattern, "<all_urls>");
    assert.equal(pattern.startsWith("*://"), false);
  }

  for (const providerPattern of expectedProviderHostPermissions) {
    assert.equal(
      manifest.host_permissions.includes(providerPattern),
      false,
      "Provider hosts must be optional, not granted at install"
    );
  }
});

test("manifest has a restrictive CSP with only exact provider origins", () => {
  const csp = manifest.content_security_policy?.extension_pages;
  assert.equal(typeof csp, "string");

  const directives = Object.fromEntries(
    csp
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const [name, ...values] = part.split(/\s+/);
        return [name, values];
      })
  );

  assert.deepEqual(directives["default-src"], ["'none'"]);
  assert.deepEqual(directives["script-src"], ["'self'"]);
  assert.deepEqual(directives["object-src"], ["'none'"]);
  assert.deepEqual(directives["base-uri"], ["'none'"]);
  assert.deepEqual(directives["form-action"], ["'none'"]);
  assert.deepEqual(directives["img-src"], ["'self'"]);
  assert.deepEqual(directives["style-src"], ["'self'"]);
  assert.deepEqual(directives["font-src"], ["'self'"]);
  assert.deepEqual(
    [...directives["connect-src"]].sort(),
    Object.values(PROVIDER_API_ORIGINS).sort()
  );

  for (const values of Object.values(directives)) {
    for (const value of values) {
      assert.equal(value.includes("*"), false, "CSP must not use wildcards");
      assert.notEqual(value, "'unsafe-eval'");
      assert.notEqual(value, "'unsafe-inline'");
    }
  }

  assert.equal("web_accessible_resources" in manifest, false);
  assert.equal("externally_connectable" in manifest, false);
});

test("manifest declares the transmitted prompt and credential data categories", () => {
  const declaration =
    manifest.browser_specific_settings?.gecko?.data_collection_permissions;
  assert.deepEqual(declaration, {
    required: ["authenticationInfo", "websiteContent"],
    optional: []
  });
  assert.equal(declaration.required.includes("none"), false);
});

test("manifest keyboard shortcut opens the reviewable action popup", () => {
  assert.ok(manifest.commands?._execute_action);
  assert.equal(
    manifest.commands._execute_action.suggested_key?.default,
    "Alt+Shift+O"
  );
});

test("manifest content scripts are limited to approved HTTPS sites and V2 adapters", () => {
  assert.equal(manifest.content_scripts.length, 1);
  const script = manifest.content_scripts[0];
  assert.deepEqual(script.matches, expectedSiteHostPermissions);
  assert.deepEqual(script.js, [
    "content/adapters/common.js",
    "content/adapters/chatgpt.js",
    "content/adapters/gemini.js",
    "content/adapters/claude.js",
    "content/content.js"
  ]);
  assert.equal(script.run_at, "document_idle");
});

test("manifest points action popup and options page to V2 UI paths", () => {
  assert.equal(manifest.action.default_popup, "popup/popup.html");
  assert.equal(manifest.options_ui.page, "options/options.html");
  assert.equal(manifest.options_ui.open_in_tab, true);
});

test("background modules contain no remote code or forbidden browser APIs", async () => {
  const backgroundDir = path.join(extensionRoot, "background");

  async function listJsFiles(dir) {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        files.push(...(await listJsFiles(fullPath)));
      } else if (entry.isFile() && entry.name.endsWith(".js")) {
        files.push(fullPath);
      }
    }
    return files;
  }

  const files = await listJsFiles(backgroundDir);
  assert.ok(files.length > 0);

  const forbidden = [
    /\beval\s*\(/,
    /\bnew\s+Function\s*\(/,
    /\.innerHTML\b/,
    /\.outerHTML\b/,
    /document\.write\s*\(/,
    /\bfetch\s*\(/,
    /\bXMLHttpRequest\b/,
    /\bWebSocket\b/,
    /\blocalStorage\b/,
    /\bsessionStorage\b/,
    /\bconsole\.(log|error|warn|info|debug)\s*\(/
  ];

  for (const file of files) {
    const source = await fs.readFile(file, "utf8");
    for (const pattern of forbidden) {
      assert.equal(
        pattern.test(source),
        false,
        `${path.basename(file)} matched forbidden pattern ${pattern}`
      );
    }
  }
});

test("background entrypoint exists and imports local modules only", async () => {
  const indexSource = await fs.readFile(
    path.join(extensionRoot, "background", "index.js"),
    "utf8"
  );
  const importPaths = Array.from(
    indexSource.matchAll(/from\s+["']([^"']+)["']/g),
    (match) => match[1]
  );

  assert.ok(importPaths.length >= 3);
  for (const importPath of importPaths) {
    assert.equal(importPath.startsWith("."), true);
    const resolved = path.resolve(
      extensionRoot,
      "background",
      importPath
    );
    await fs.access(resolved);
  }
});

test("provider endpoints and default models are fixed, HTTPS, and validated", () => {
  assert.deepEqual(
    Object.keys(PROVIDER_ENDPOINTS).sort(),
    [...PROVIDERS].sort()
  );
  assert.deepEqual(
    Object.keys(PROVIDER_API_ORIGINS).sort(),
    [...PROVIDERS].sort()
  );

  for (const provider of PROVIDERS) {
    const endpoint = new URL(PROVIDER_ENDPOINTS[provider]);
    assert.equal(endpoint.protocol, "https:");
    assert.equal(endpoint.origin, PROVIDER_API_ORIGINS[provider]);
    assert.equal(endpoint.search, "");
    assert.equal(endpoint.hash, "");
    assert.equal(endpoint.username, "");
    assert.equal(endpoint.password, "");

    const model = DEFAULT_MODELS[provider];
    if (provider === "openrouter") {
      assert.equal(model, null);
    } else {
      assert.equal(validateModelId(model), model);
    }
  }
});

test("provider adapters contain no user-controlled endpoints or storage access", async () => {
  const providerDir = path.join(extensionRoot, "background", "providers");

  async function listJsFiles(dir) {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        files.push(...(await listJsFiles(fullPath)));
      } else if (entry.isFile() && entry.name.endsWith(".js")) {
        files.push(fullPath);
      }
    }
    return files;
  }

  const files = await listJsFiles(providerDir);
  assert.ok(files.length >= 6);

  for (const file of files) {
    const source = await fs.readFile(file, "utf8");
    const name = path.basename(file);

    assert.equal(
      /payload\.(url|endpoint)|message\.(url|endpoint)/.test(source),
      false,
      `${name} accepts a user-controlled endpoint`
    );
    assert.equal(
      /\bstorage\.(local|session|sync)\b/.test(source),
      false,
      `${name} accesses storage directly`
    );
    assert.equal(
      /https?:\/\//.test(source),
      false,
      `${name} embeds an endpoint outside the shared constants`
    );
    assert.equal(
      /\b(?:chrome|browser)\.\w+/.test(source),
      false,
      `${name} accesses a browser API directly`
    );
  }
});
