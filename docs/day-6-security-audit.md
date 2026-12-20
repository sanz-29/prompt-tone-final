# Day 6 Security Audit — PromptTone V2

Date: 2026-12-19
Branch: `v2-development` (uncommitted working tree)
Scope: Phase 1 read-only audit performed before any Day 6 code or test change.

No live provider requests, real API keys, paid services, remote assets, Git
commits, or V1 file edits were used during this audit.

> API-only update: local fallback optimization was removed after this audit.
> Provider failures now always return safe errors, preserve the original
> prompt, save no history, and can be retried explicitly; there is no local
> substitute prompt.

## 1. Audited Architecture

PromptTone V2 is a Firefox Manifest V3 extension with four isolated runtime
contexts:

| Context | Files | Role |
| --- | --- | --- |
| Popup UI | `popup/popup.html`, `popup/popup.js` | User-triggered prompt editing, optimization requests, result display, copy, explicit insertion, and local history controls. |
| Options UI | `options/options.html`, `options/options.js` | Provider/model settings, explicit optional provider permission requests, session API key entry/clear, and local preferences. |
| Background event page | `background/index.js`, `background/router.js`, `background/keyVault.js`, `background/settingsStore.js`, `background/historyStore.js`, `background/pageBridge.js`, `background/providerPermissions.js` | Sole holder of credential retrieval, provider network access, storage access, message validation, and page bridge checks. Also hosts the prompt intelligence engine and provider adapters. |
| Website content script | `content/content.js`, `content/adapters/{common,chatgpt,gemini,claude}.js` | Read visible supported editor text and explicitly insert optimized plain text into that editor. No credentials, storage, network, or submission actions. |

Data flow:

1. Popup or options calls `runtime.sendMessage({ type, payload })`.
2. Background verifies sender identity and canonical extension URL, validates
   payload shape and byte size, then dispatches through `router.js`.
3. `PROMPT_OPTIMIZE` runs local analysis and requires a selected provider. The
   provider is contacted only through `background/providers/` after permission
   and key checks; any provider failure returns a safe error with no local
   fallback, no automatic provider switching, and no history entry.
4. `PAGE_READ_PROMPT` / `PAGE_INSERT_PROMPT` go through `pageBridge.js`, which
   validates the target tab URL before messaging the content script.
5. Content script verifies the same-extension background sender and exact
   message shape before touching the supported editor.
6. Local settings and optional prompt history live in `storage.local`; API keys
   live only in `storage.session` with `TRUSTED_CONTEXTS` access level.

## 2. Trust Boundaries

| Boundary | Untrusted / lower-trust side | Enforcing component |
| --- | --- | --- |
| Extension messaging | Web pages, content scripts, foreign extensions, non-top-level frames | `background/security/senderGuard.js`, `background/router.js` |
| Message content | Any malformed, oversized, extra-key, or wrong-type payload | `background/security/schemas.js`, `background/security/limits.js` |
| Credentials | UI, content scripts, settings, history, error responses, logs | `background/keyVault.js`, `background/providers/base.js`, `background/security/errors.js` |
| Provider network | Redirects, non-HTTPS or variable endpoints, oversized/slow/malformed responses | `background/providers/http.js`, `background/providers/normalize.js` |
| Website tab | Unsupported origins, non-HTTPS, credentials in URL, non-default ports, hidden or missing editors | `background/pageBridge.js`, `content/adapters/common.js`, site adapters |
| Provider text into UI/editor | HTML/script/instruction-like output | `popup/popup.js` (`textContent`), `background/prompt/normalizePrompt.js` (plain string), content adapters (text nodes / native value setter; no submit/click/keyboard events) |
| Stored local data | Corrupted or credential-like records | `background/settingsStore.js`, `background/historyStore.js`, `background/security/schemas.js` |

## 3. Sensitive Components Reviewed

- `background/keyVault.js`: session-only credential read/write/delete,
  provider allowlist, key validation, permission gate on save.
- `background/providers/http.js`: fixed-origin URL check, hardened fetch
  options, abort timeout, redirect rejection, bounded response reads.
- `background/providers/{base,normalize,openai,gemini,anthropic,openrouter}.js`:
  permission check, key retrieval inside background only, fixed endpoints,
  provider-specific request/response normalization.
- `background/pageBridge.js`: tab lookup, exact HTTPS/port/credential/hostname
  checks, strict content-response validation.
- `content/content.js` and `content/adapters/*`: sender/message checks,
  visibility filtering, plain-text insertion, no auto-submit.
- `popup/popup.js` and `options/options.js`: text-only DOM rendering, explicit
  per-click permission requests, API key input cleared after save, history
  rendering via DOM nodes with `textContent`.
- `manifest.json`: permissions, host permissions, optional host permissions,
  content script matches, CSP, action, options page.

## 4. Existing Protections Verified

- Manifest permissions are minimal: `storage`, fixed site host permissions,
  four optional provider host permissions, no `tabs`, `scripting`, `<all_urls>`,
  or remote assets. CSP restricts scripts to `'self'` and sets `object-src`,
  `base-uri`, and `form-action`.
- Background message handling rejects content-script senders (`sender.tab`),
  foreign runtime IDs, foreign extension hosts, non-extension schemes,
  non-canonical URLs, embedded credentials, non-top-level frames, and paths
  outside the allowlist.
- All messages are exact-key validated and route-size limited: 16 KiB ordinary
  routes, 128 KiB prompt routes, 256 KiB absolute ceiling, with UTF-8 byte
  measurement.
- API keys are excluded from router responses (booleans only), local settings,
  history, and error messages. `storage.session` is hardened to
  `TRUSTED_CONTEXTS`; keys require explicit provider permission before save.
- Provider requests use fixed HTTPS endpoints, validated model identifiers,
  `redirect: "error"`, `credentials: "omit"`, `cache: "no-store"`,
  `referrerPolicy: "no-referrer"`, timeout abort, bounded streaming reads, and
  status-only safe error mapping.
- Provider responses are strict plain objects normalized into the fixed
  `{ provider, model, text, usage, requestId }` contract and rendered as plain
  text. No `innerHTML`, `eval`, `new Function`, or remote assets were found in
  V2 UI/content source.
- Page bridge and adapters use exact host allowlists, visibility/disabled/
  readOnly/inert checks, textarea native setter or plain text node fallbacks,
  and never click submit buttons or dispatch submit/Enter/keyboard events.
- History is local-only, validated on every read, capped at 50 entries, respects
  the history-enabled setting, and never stores credentials or raw provider
  responses. History write failure does not discard a safe optimization result.

## 5. Findings and Planned Remediations

### F1 — Stale legacy sender allowlist entries (Low severity)

`background/security/senderGuard.js` accepts `popup.html` and `options.html`
in addition to the V2 paths `popup/popup.html` and `options/options.html`.
The V1 root page `popup.html` remains packaged because V1 files are preserved,
but V2's manifest exposes only the V2 popup and options pages. Granting
background API access to unused legacy page paths is unnecessary privilege and
increases the trusted sender surface.

Planned fix: restrict the default sender allowlist to the two V2 UI pages only,
keep explicit caller-supplied allowlists supported for tests/integration, and
add regression coverage that legacy root paths are rejected.

### F2 — Error responses evaluated for Content-Length before HTTP status (Low severity)

`background/providers/http.js` checks the declared `Content-Length` before
mapping non-2xx statuses. An error response (for example 401, 429, or 408) with
a missing or misleading oversized `Content-Length` is reported as
`PROVIDER_RESPONSE_TOO_LARGE` instead of the safe status-derived error. Header
metadata could therefore mask the correct provider error code even though no
error body is ever read. (Under API-only optimization this would surface the
wrong safe error message rather than causing a fallback, but the status mapping
should still be accurate.)

Planned fix: map non-2xx statuses before inspecting `Content-Length`, and add a
regression test for an oversized declared length on an error response. Success
responses keep declared and actual size enforcement.

## 6. Observations Reviewed Without Planned Code Change

- **Site adapter hostname-only matching (mitigated, no change):** Content
  adapters match on exact approved hostnames; protocol, default-port, and
  credential checks are enforced by `manifest.json` HTTPS match patterns and
  by `pageBridge.js` before any content message is sent. Content handlers also
  require a same-extension, non-tab sender. Adding duplicate checks inside
  adapters is not required for the current manifest and would add churn without
  a concrete exploit path.
- **CSP breadth (adequate, no change):** The extension page CSP already blocks
  remote scripts, objects, base-URI changes, and form actions, while HTML uses
  only local scripts/styles/assets. Broadening CSP with `connect-src 'none'`
  would conflict with background provider fetches, and no inline script/style
  or remote asset path was found.
- **Provider response headers returned internally (safe, no change):** Only
  normalized `requestId` is extracted from provider headers; raw headers never
  leave the adapter boundary or router response.
- **Optional `sender.origin` / `sender.frameId` (safe, no change):** Trust is
  anchored on same runtime ID plus canonical extension URL scheme/host/base
  path, and any present frame ID must be `0`. Missing optional fields do not
  grant access to non-extension origins.

## 7. Residual Risks and Follow-Up

- Manual Firefox verification (temporary add-on load, keyboard shortcut,
  content-script behavior on live supported websites, optional provider
  permission UI) remains **PENDING** user evidence and is not claimed by the
  automated audit.
- Live provider requests were not made. Provider protocol behavior remains
  verified only with mocked `fetch`, timers, and response streams.
- Website DOM selectors are heuristic and can break when third-party sites
  change markup; failures must stay graceful (`EDITOR_NOT_FOUND` /
  `INSERT_FAILED`) without auto-submit or unsafe fallbacks.
- Day 6 Phase 6 end-to-end integration coverage must exercise the full mock
  stack across background, popup/options, content adapters, storage restart,
  provider error and retry behavior (never a local substitute), plain-text
  rendering, and history lifecycle.
