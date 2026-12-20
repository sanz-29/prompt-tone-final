import test from "node:test";
import assert from "node:assert/strict";
import {
  assertTrustedSender,
  isTrustedExtensionPageSender
} from "../prompt-optimizer/background/security/senderGuard.js";
import { ERROR_CODES } from "../prompt-optimizer/background/security/errors.js";

const runtimeId = "prompttone-test";
const extensionBaseUrl = `moz-extension://${runtimeId}/`;
const options = { runtimeId, extensionBaseUrl };

test("trusted V2 popup and options senders are accepted", () => {
  const popup = {
    id: runtimeId,
    url: `${extensionBaseUrl}popup/popup.html`,
    origin: `moz-extension://${runtimeId}`,
    frameId: 0
  };
  const optionsPage = {
    id: runtimeId,
    url: `${extensionBaseUrl}options/options.html?tab=keys`,
    origin: `moz-extension://${runtimeId}`
  };

  assert.equal(isTrustedExtensionPageSender(popup, options), true);
  assert.equal(isTrustedExtensionPageSender(optionsPage, options), true);
  assert.doesNotThrow(() => assertTrustedSender(popup, options));
});

test("legacy root page paths are rejected by the default sender allowlist", () => {
  for (const path of ["popup.html", "options.html"]) {
    const legacySender = {
      id: runtimeId,
      url: `${extensionBaseUrl}${path}`,
      origin: `moz-extension://${runtimeId}`,
      frameId: 0
    };
    assert.equal(
      isTrustedExtensionPageSender(legacySender, options),
      false,
      `Expected legacy sender path to be rejected: ${path}`
    );
  }
});

test("content script senders with a tab are rejected", () => {
  const contentSender = {
    id: runtimeId,
    url: "https://chatgpt.com/",
    tab: { id: 7, url: "https://chatgpt.com/" }
  };

  assert.equal(isTrustedExtensionPageSender(contentSender, options), false);
  assert.throws(
    () => assertTrustedSender(contentSender, options),
    (error) => error.code === ERROR_CODES.UNAUTHORIZED_SENDER
  );
});

test("foreign extension ids and foreign extension hosts are rejected", () => {
  const foreignId = {
    id: "other-extension",
    url: `${extensionBaseUrl}popup.html`
  };
  const foreignHostSameId = {
    id: runtimeId,
    url: "moz-extension://other-host/popup.html"
  };

  assert.equal(isTrustedExtensionPageSender(foreignId, options), false);
  assert.equal(
    isTrustedExtensionPageSender(foreignHostSameId, options),
    false,
    "Extension scheme origins must not compare as equal via URL.origin"
  );
});

test("non-extension pages, wrong paths, wrong frames, and malformed senders are rejected", () => {
  const invalidSenders = [
    null,
    undefined,
    "popup.html",
    [],
    {},
    {
      id: runtimeId,
      url: "https://chatgpt.com/popup.html"
    },
    {
      id: runtimeId,
      url: "http://example.com/popup.html"
    },
    {
      id: runtimeId,
      url: `${extensionBaseUrl}background/index.js`
    },
    {
      id: runtimeId,
      url: `${extensionBaseUrl}../popup/popup.html`
    },
    {
      id: runtimeId,
      url: `${extensionBaseUrl}popup/popup.html`,
      frameId: 1
    },
    {
      id: runtimeId,
      url: `${extensionBaseUrl}popup/popup.html`,
      origin: "https://evil.example"
    },
    {
      id: runtimeId
    },
    {
      url: `${extensionBaseUrl}popup/popup.html`
    }
  ];

  for (const sender of invalidSenders) {
    assert.equal(
      isTrustedExtensionPageSender(sender, options),
      false,
      `Expected sender to be rejected: ${JSON.stringify(sender)}`
    );
  }
});

test("custom allowed sender paths remain explicit and content senders stay rejected", () => {
  const popupV2 = {
    id: runtimeId,
    url: `${extensionBaseUrl}popup/popup.html`,
    origin: `moz-extension://${runtimeId}`,
    frameId: 0
  };
  const optionsV2 = {
    id: runtimeId,
    url: `${extensionBaseUrl}options/options.html?section=keys`,
    origin: `moz-extension://${runtimeId}`
  };

  assert.equal(isTrustedExtensionPageSender(popupV2, options), true);
  assert.equal(isTrustedExtensionPageSender(optionsV2, options), true);
  assert.doesNotThrow(() => assertTrustedSender(popupV2, options));
  assert.doesNotThrow(() => assertTrustedSender(optionsV2, options));
  assert.equal(
    isTrustedExtensionPageSender(
      {
        id: runtimeId,
        url: `${extensionBaseUrl}custom/test.html`
      },
      { ...options, allowedPaths: ["custom/test.html"] }
    ),
    true
  );

  const contentOnSupportedSite = {
    id: runtimeId,
    url: "https://chatgpt.com/c/abc",
    tab: { id: 9, url: "https://chatgpt.com/c/abc" },
    frameId: 0
  };
  assert.equal(
    isTrustedExtensionPageSender(contentOnSupportedSite, options),
    false
  );
  assert.throws(
    () => assertTrustedSender(contentOnSupportedSite, options),
    (error) => error.code === ERROR_CODES.UNAUTHORIZED_SENDER
  );
});

test("sender guard fails closed with incomplete configuration", () => {
  const sender = {
    id: runtimeId,
    url: `${extensionBaseUrl}popup/popup.html`
  };

  assert.equal(isTrustedExtensionPageSender(sender, {}), false);
  assert.equal(
    isTrustedExtensionPageSender(sender, {
      runtimeId,
      extensionBaseUrl: ""
    }),
    false
  );
});
