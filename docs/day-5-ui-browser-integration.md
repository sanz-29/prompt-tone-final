# Day 5 Implementation Report — UI, Website Integration, Shortcut, and History

Date: 2026-12-17
Branch: `v2-development` (uncommitted working tree)
Scope: Day 5 only — polished popup and settings UI, provider/model
configuration, session-only API key entry, explicit optional provider
permissions, ChatGPT/Gemini/Claude website adapters, native keyboard shortcut
workflow, bounded local prompt history, mocked tests, and documentation.

No commits, pushes, merges, live provider requests, real API keys, or V1 file
changes were made. Day 6 work was not started. Manual Firefox verification was
not performed; this report does not claim screenshots or manual browser test
results.

> API-only update: optimization no longer has a local/offline fallback.
> Submitting requires a selected provider, provider host permission, and a
> session API key. Provider failures show fixed safe errors, preserve the
> original prompt, create no history entry, and can be retried explicitly. The
> result view only ever reports “AI optimized” for valid provider results.

## 1. Architecture

Day 5 adds UI, content-script, and orchestration layers around the existing
Day 2 security boundary, Day 3 provider layer, and Day 4 prompt engine. Provider
network access, credential retrieval, and permission checks remain exclusively
inside `prompt-optimizer/background/`.

### New and updated modules

| Area | File | Responsibility |
| --- | --- | --- |
| Shared theme | `prompt-optimizer/ui/theme.css` | White/lavender theme, accessible focus ring, form and button styles, reduced-motion support. |
| Popup markup | `prompt-optimizer/popup/popup.html` | Accessible popup structure: editor, modes, provider/model, setup status, result view, local history. |
| Popup styles | `prompt-optimizer/popup/popup.css` | Responsive popup layout for a compact browser-action panel. |
| Popup controller | `prompt-optimizer/popup/popup.js` | Editor validation, request assembly, optimization flow, result actions, page read/insert, permissions, history UI. |
| Options markup | `prompt-optimizer/options/options.html` | Provider/model selection, permission explanation/action, password API key input, local preferences. |
| Options styles | `prompt-optimizer/options/options.css` | Responsive settings-page layout. |
| Options controller | `prompt-optimizer/options/options.js` | Provider/model saving, explicit permission requests, session key save/clear, preference saving. |
| Background history | `prompt-optimizer/background/historyStore.js` | Validated local-only history, 50-entry cap, delete/clear, disabled-history behavior. |
| Background bridge | `prompt-optimizer/background/pageBridge.js` | Trusted-UI-to-content bridge with tab URL allowlisting and strict response validation. |
| Content handler | `prompt-optimizer/content/content.js` | Authorized `PT_READ_PROMPT` / `PT_INSERT_PROMPT` handling, size limits, safe errors. |
| Adapter utilities | `prompt-optimizer/content/adapters/common.js` | Visibility checks, plain-text reads, native textarea setter, contenteditable plain-text insertion, input events. |
| Site adapters | `prompt-optimizer/content/adapters/chatgpt.js`, `gemini.js`, `claude.js` | Host matching and site-specific visible editor selectors. |
| Manifest | `prompt-optimizer/manifest.json` | V2 popup/options/content paths, optional provider host permissions, `_execute_action` shortcut, CSP. |

Supporting background extensions:

- `background/security/limits.js`: history storage key, history/message limits,
  and supported site hostname mapping.
- `background/security/errors.js`: safe page/content error codes.
- `background/security/schemas.js`: strict validation for `PROVIDER_STATUS`,
  `PAGE_READ_PROMPT`, `PAGE_INSERT_PROMPT`, `HISTORY_LIST`,
  `HISTORY_DELETE`, `HISTORY_CLEAR`, and `providerModels` settings.
- `background/settingsStore.js`: persists only non-secret settings and
  sanitizes optional `providerModels` entries on read and write.
- `background/router.js`: dispatches the new routes to trusted extension pages,
  saves local history best-effort after successful optimization, and exposes
  page operations only through the page bridge.
- `background/index.js`: wires the history store and page bridge into the
  background router.

The trusted-sender guard remains strict: only top-level extension pages under
the V2 popup/options paths (plus the existing legacy paths) are accepted by the
router. Content scripts and webpages cannot call router routes directly.

> Day 6 update: the default sender allowlist was later narrowed to the two V2
> paths only (`popup/popup.html`, `options/options.html`); stale legacy root
> paths are now rejected. See `docs/day-6-security-audit.md` finding F1.

## 2. Popup UI and optimization flow

### Editor and request assembly

- The prompt editor is a multiline `<textarea>` with `maxlength="20000"`, a
  live character counter (`0 / 20,000`), helper text, an accessible error
  region, and a Clear action.
- Submit is disabled while the trimmed editor is empty and while optimization
  is in progress. Validation errors are shown in text and linked with
  `aria-invalid`; the background remains the final validation authority.
- The mode selector offers Auto, General, Coding, Learning, Research, Business,
  and Creative. Auto is resolved by the existing Day 4 background detector; a
  manual selection overrides detection. The popup does not duplicate detector
  logic.
- The provider selector offers Not selected, OpenAI, Gemini, Anthropic, and
  OpenRouter. Selecting a provider persists `selectedProvider` through
  `SETTINGS_SET`; model edits persist through `SETTINGS_SET` using validated
  `providerModels`.
- Direct providers accept an optional validated model identifier and leave the
  field blank to use the provider default. OpenRouter requires an explicit
  namespaced `author/model` identifier (validated by the existing
  `validateProviderModelId`); no OpenRouter default is hardcoded.
- Opening the popup only reads status and the active page prompt. It never
  triggers optimization, key changes, insertion, or submission automatically.

### Optimize, loading, and error handling

- Submitting the form calls `PROMPT_OPTIMIZE` with `{ prompt, mode, provider }`
  plus an optional validated `model`. If no provider is selected, the popup
  blocks the request client-side with “Select an AI provider before
  optimizing.” and focuses the provider selector; the background also enforces
  `PROVIDER_REQUIRED`.
- One request is allowed at a time (`state.optimizing` guard), including the
  forward button and the Optimize again action. During loading, the form is
  marked `aria-busy="true"`, buttons are disabled, and both a visible spinner
  and the text label “Optimizing…” are shown.
- Success switches to a dedicated result view only after validating
  `status === "optimized"`, `aiOptimized === true`, and non-empty
  `optimizedPrompt`; malformed or fallback-like success payloads are rejected
  with a safe invalid-response message.
- Errors stay in the editor view (or result action status when re-optimizing)
  using fixed safe messages keyed by error code, including missing provider,
  missing API key, missing permission, authentication failure, rate limit,
  timeout, network/request failure, invalid provider response, and oversized
  response. Raw error objects, provider bodies, keys, and headers are not
  rendered; the original prompt is preserved for retry.
- No live provider request is made by UI rendering. Requests are routed through
  the existing background provider layer only when the user submits, and no
  automatic provider switching or local substitution occurs.

### Result view

The result view shows the optimized prompt as plain text, an “AI optimized”
badge, and metadata for resolved mode and whether it was auto-detected or
manual, plus provider and model reported by the validated provider result. It
also reminds the user to review the result and that insertion never sends the
message. No local-optimization label or fallback note exists.

Actions:

- **Copy optimized prompt**: uses `navigator.clipboard.writeText` when
  available, with a temporary plain-text textarea and `execCommand("copy")`
  fallback. No new clipboard permission was added.
- **Insert into page**: the only operation that changes a website editor. It
  sends an explicit `PAGE_INSERT_PROMPT` for the active supported tab and only
  works when that tab has a recognized site/editor. It never submits the page.
- **Optimize again**: reruns optimization with the current editor values and
  the same loading/deduplication rules.
- **Return to editing**: restores the editor without discarding the editor
  contents or the last result.

### Active page prompt loading

On initialization, the popup queries the active tab and calls
`PAGE_READ_PROMPT` through the router. It fills the editor only when the page
prompt is non-empty and the user has not edited the editor and it is still
empty. The explicit **Read current page prompt** button reloads the page prompt;
if the user has a non-empty edited draft, it asks for confirmation before
replacing it. Reading a page never modifies the page.

## 3. Provider settings and credential isolation

The options page (`options/options.html`) is the only UI that accepts API keys:

- **Provider and model**: selecting a provider loads its saved non-secret
  model and enables the model field. Save Provider Settings validates using
  `validateProviderModelId`, including namespaced OpenRouter IDs, and sends
  `SETTINGS_SET` with `selectedProvider` and sanitized `providerModels`.
- **API key entry**: a single `type="password"` input with
  `autocomplete="new-password"`, `maxlength="512"`, no `name` attribute, and no
  prefilled `value`. The Save API key action validates with `validateApiKey`
  and sends the key only through the trusted `KEYS_SET` background route.
- **Clearing**: Clear API key requires confirmation and sends `KEYS_CLEAR`.
  The stored key is never returned or displayed.
- **Cleared after submit**: the password input is explicitly cleared after a
  successful save (and on provider change/clear), and key status is derived
  only from booleans.
- **Session-only storage**: keys are held by the existing background key vault
  in `storage.session`, never in popup `localStorage`/`sessionStorage`, never in
  `storage.local` or `storage.sync`, and never in history or settings. Because
  session storage is cleared when the browser session ends, the UI explains
  that users must enter the key again after restarting Firefox.
- **No leakage paths**: UI scripts never log keys, never place keys in DOM
  text, and never call `fetch`/XHR/WebSocket. `PROVIDER_STATUS` returns only
  `configured` and `granted` booleans plus non-secret settings. Tests assert
  URLs, storage, and message responses contain no test key or credential field.

## 4. Optional provider permissions

- The manifest requests only `storage` as a normal permission and the fixed
  site host permissions for the content scripts. Provider origins are listed
  only under `optional_host_permissions` for OpenAI, Gemini, Anthropic, and
  OpenRouter; Firefox does not grant all of them at install.
- Both popup and options show separate status for provider selection, provider
  permission (`granted` vs required), and API key (`configured` vs missing).
  Missing key, missing permission, no provider selected, and provider failure
  have distinct visible messages; status is communicated with text, not color
  alone.
- Permission requests happen only after an explicit click on **Allow provider
  access** / **Grant permission** and explain why access is needed. The
  background key vault also refuses to save a key without the matching
  permission, and provider requests still enforce the permission gate.
- AI optimization requires a selected provider, provider permission, and a
  session API key; without them the popup shows a clear error and performs no
  provider request. Page reading and explicit insertion remain available
  without any provider permission and never submit the page.

## 5. Website adapters and content-script boundary

Supported pages are `https://chatgpt.com/` (and the manifest’s legacy
`https://chat.openai.com/` host), `https://gemini.google.com/`, and
`https://claude.ai/`.

- **Site-specific detection**: each adapter matches only its exact approved
  hostname and searches site-specific selectors for visible prompt editors.
  Hidden, disabled, read-only, inert, `aria-hidden`, zero-size, `display:none`,
  `visibility:hidden`, and zero-opacity editors are rejected. Unrelated
  textareas outside supported selectors are not used.
- **Safe reads**: reads return plain text from textarea `value` or
  contenteditable `innerText`/`textContent` only. Content is length-limited and
  reported with the site ID.
- **Safe insertion**: insertion requires an explicit popup action. Textareas
  use the native value setter and dispatch a bubbling/composed `input` event.
  Contenteditable editors first try selection plus
  `execCommand("insertText", false, text)`, then fall back to replacing content
  with a plain text node (`createTextNode`) or `textContent`, and dispatch an
  input event. No HTML strings (`innerHTML`, `outerHTML`,
  `insertAdjacentHTML`), scripts, or markup insertion are used.
- **No auto-submit or replacement**: no content script calls click/submit,
  dispatches keyboard events, or modifies the page during a read. The original
  page prompt stays intact until the user explicitly presses Insert.
- **No credentials in content scripts**: content scripts never contain API key
  handling, authorization headers, network calls, web storage, or router
  routes.
- **Routing**: popup/options call router routes `PAGE_READ_PROMPT` /
  `PAGE_INSERT_PROMPT`. The router validates the trusted extension sender and
  strict payload. `pageBridge` verifies the tab URL is exact HTTPS on an
  allowed hostname with no credentials or non-default port before sending
  `PT_READ_PROMPT` / `PT_INSERT_PROMPT` to the tab. Content handlers verify
  `sender.id` matches this extension and reject tab-originated/foreign
  messages, malformed envelopes, unknown types, and invalid payloads. Responses
  are revalidated strictly by the bridge. Missing editors and unsupported
  sites return safe codes (`EDITOR_NOT_FOUND`, `SITE_UNSUPPORTED`,
  `CONTENT_UNAVAILABLE`, `INSERT_FAILED`, `PAGE_UNAVAILABLE`).
- **Limits and route-aware message budgets**: prompt reads are bounded at
  20,000 UTF-16 code units and insert text at 40,000 code units. Inbound router
  messages are JSON-serialized and measured as UTF-8 bytes, with a per-route
  budget instead of a single 16 KiB cap:
  - Small control/history/settings routes keep a 16 KiB limit.
  - `PROMPT_OPTIMIZE` and `PROVIDER_GENERATE` allow 128 KiB, enough for a
    maximum 20,000-code-unit prompt under worst-case JSON escaping (6 bytes
    per code unit = 120,000 bytes) plus envelope overhead.
  - `PAGE_INSERT_PROMPT` is bounded by the absolute 256 KiB ceiling, enough
    for a maximum 40,000-code-unit result under worst-case JSON escaping
    (240,000 bytes) plus envelope overhead.
  - Field schemas run after the envelope check: a validly sized message whose
    field exceeds its character limit returns `INVALID_PAYLOAD`; an envelope
    over its route budget returns `MESSAGE_TOO_LARGE`. This applies to
    popup/options-to-background requests. Background-to-popup responses are
    bounded by output/history schemas (history is capped at 50 entries), and
    background-to-content `PT_INSERT_PROMPT` is bounded by the content
    handler’s 40,000-code-unit check.

## 6. Keyboard shortcut workflow

The manifest defines one native command:

```json
"commands": {
  "_execute_action": {
    "suggested_key": { "default": "Alt+Shift+O" }
  }
}
```

`action.default_popup` points to `popup/popup.html`, so Firefox’s native
`_execute_action` command opens the action popup. Extension code does not call
`openPopup`, register command listeners, or assume it can programmatically open
a popup; it relies on the browser’s native popup opening. Opening via shortcut
only loads the popup (read-only status/page read); optimizing, inserting, and
submitting still require explicit review actions.

Reliable alternatives if `Alt+Shift+O` conflicts or is unavailable:

- Click the PromptTone toolbar icon to open the same popup.
- Open `about:addons` (Manage Extension Shortcuts) and assign or change the
  shortcut for PromptTone.
- Pin the extension button to the toolbar if it is hidden in the extensions
  menu.

## 7. Local prompt history

- **Storage**: local extension storage key `pt.v2.local.history`; local-only,
  never synced, never sent to providers. History is disabled by default. When
  enabled, entries older than 30 days are removed during reads and writes.
- **Record schema**: exactly `{ id, originalPrompt, optimizedPrompt, mode,
  provider, model, createdAt }`. Mode is the resolved executable mode (never
  `auto`); successful API-only results provide provider and model from the
  validated provider result. If an older stored record has `null` provider or
  model, it still validates and the popup displays “Provider not recorded” or
  “Not reported”. Records never contain API keys, headers, raw provider
  responses, request IDs, or diagnostics.
- **Validation and cap**: every stored record is validated on read and write
  against prompt/output/mode/provider/model/id/timestamp schemas. At most
  `LIMITS.MAX_HISTORY_ENTRIES` (50) newest entries are retained; malformed
  stored records are dropped on read.
- **Write flow**: the router saves history only for results that pass an
  API-only guard (`status === "optimized"`, `aiOptimized === true`, non-empty
  `optimizedPrompt`, and a valid `providerResult.provider`). Malformed or
  fallback-like results are rejected with `PROVIDER_RESPONSE_INVALID` and no
  history is written. Failed optimizations (missing provider/key/permission,
  auth failure, rate limit, timeout, network failure, invalid response) never
  create history entries. Persistence failures do not discard a valid
  optimization result. When the `historyEnabled` setting is false, the store
  reads and displays nothing, creates no new records, and preserves existing
  stored entries.
- **UI flow**: the popup lists newest entries first with timestamp, mode,
  provider/model (or “Provider not recorded”/“Not reported” when absent), and
  truncated original/optimized text. Individual **Delete** and **Clear all
  history** require confirmation (`confirm()`), show errors safely, and refresh
  the list. The popup and options both expose the history-enabled toggle,
  persisted through `SETTINGS_SET`.

## 8. Accessibility and visual design

- Semantic landmarks, headings, sections, and labelled form controls. Every
  input, select, and textarea has an associated label or wrapping label.
- Keyboard-accessible native buttons/controls; visible 3px focus outline via
  `:focus-visible` with offset. No keyboard traps or click-only custom widgets.
- Live feedback via `role="status"` / `aria-live="polite"` regions and
  `role="alert"` field errors. The result badge and status lines include text
  and `data-tone`, not color-only signaling.
- Loading state includes text, spinner marked `aria-hidden`, `aria-busy`, and
  disabled actions. Invalid actions are disabled with helpful explanations.
- Empty history state, safe error messages, and confirmation before destructive
  history actions.
- Responsive layouts with compact breakpoints for the popup and options page,
  plus `prefers-reduced-motion` handling in the shared theme.
- Local visual assets only (extension icons/CSS); no remote scripts, fonts,
  styles, frameworks, or CDNs. Popup/options pages contain no inline script or
  inline event handler attributes.

## 9. Security summary

- Existing sender guard and strict schema validation are preserved and
  extended for Day 5 routes; unknown message types and extra fields are
  rejected. Content sender rejection remains enforced.
- Provider credentials stay in the existing session key vault behind
  permission checks; popup/options never use browser web storage APIs or
  persistent extension storage for keys.
- No dynamic HTML/script execution in UI or content scripts. User/provider/
  history text is assigned with `textContent` or plain text nodes.
- Site content scripts read/insert only through background-mediated authorized
  messages; no auto-submit, no page replacement on read, no arbitrary URL
  navigation.
- Manifest keeps fixed site `host_permissions`, optional-only provider hosts,
  `storage` as the only normal permission, and an extension-pages CSP with
  `script-src 'self'`. Router message byte budgets remain bounded per route
  (16 KiB control, 128 KiB prompt routes, 256 KiB maximum) to account for
  UTF-8, Unicode, and JSON escaping without allowing unbounded messages.
- Tests use mocked browser APIs and mocked provider transports only. No real
  API keys, live endpoints, or costs were used.

## 10. Test coverage

New/expanded automated tests (mocked only):

- `tests/ui/popup.test.js`: request validation, missing-provider block, model/
  OpenRouter handling, loading/duplicate protection, AI-only result validation
  and fallback-like response rejection, copy behavior and clipboard fallback,
  explicit insert flow, page loading/draft protection, safe error mapping,
  permissions, history UI delete/clear/confirm/toggle, error paths.
- `tests/prompt/apiOnly.test.js`: API-only optimizer/background regressions for
  missing provider/key/permission, auth failure, rate limit, timeout, network
  failure, malformed response, all four mocked provider successes, no local
  optimization, no provider switching, original prompt preservation, no history
  on failure, provider-backed history, and no key leakage.
- `tests/ui/options.test.js`: provider/model saving and validation, password
  key input/save/clear/confirmation, permission gating, session-only messaging,
  error paths, preference persistence.
- `tests/ui/uiStatic.test.js`: local assets only, no inline scripts/handlers,
  labelled controls, live regions, password input constraints, forbidden
  storage/network/DOM/HTML/logging patterns, focus/responsive/reduced-motion
  CSS, content-script safety scan.
- `tests/content/contentAdapters.test.js`: exact hostname matching, visibility
  rejection, site-specific detection, plain-text reads, textarea native setter
  and input event, contenteditable insertion fallbacks, no auto-submit,
  authorized-only content handling, safe error codes.
- `tests/content/pageBridge.test.js`: exact HTTPS host/port/credential checks
  before tab messaging, strict response validation, route sender/payload
  validation, oversized content messages rejected, maximum Unicode insertion
  accepted, and oversized router envelopes rejected before bridge calls.
- `tests/history/historyStore.test.js`: 50-entry cap/newest ordering, schema
  validation/sanitization, disabled history, delete/clear, storage errors,
  no credential persistence.
- `tests/history/historyIntegration.test.js`: router history after successful
  provider-backed optimization, rejection of fallback-like/malformed optimizer
  results without history, failed-optimization no-history coverage, disabled
  history, write failure preserving results while reads remain independent,
  safe `STORAGE_ERROR` responses for actual history read/delete/clear failures
  without raw error leakage, maximum-length Unicode prompt accepted through the
  router, strict history route validation, missing-store fail-closed behavior.
- `tests/keyboard/shortcut.test.js`: native `Alt+Shift+O`
  `_execute_action`/`default_popup` manifest, no programmatic popup/shortcut
  code, no automatic optimize/insert/submit, documentation assertions.
- Extended `tests/router.test.js`, `tests/schemas.test.js`,
  `tests/settingsStore.test.js`, `tests/senderGuard.test.js`, and
  `tests/manifest.test.js` for Day 5 routes, payloads, provider model settings,
  V2 trusted paths, optional permissions, and content script manifest order.
  `tests/schemas.test.js` also covers route-aware JSON/UTF-8 byte budgets,
  worst-case escaped Unicode at maximum prompt/insertion lengths, small-route
  16 KiB enforcement, and field-length versus envelope-size error codes.

## 11. Verification results

Day 5 was originally verified with 205 passing tests on 2026-12-19. After the
API-only update, verification was rerun on 2026-12-20 in `K:\PromptTone-V2`.

`npm test`:

- Tests: 221
- Passed: 221
- Failed: 0
- Cancelled: 0
- Skipped: 0
- Todo: 0

`npm run lint:firefox` (`web-ext lint --source-dir prompt-optimizer --output text`, using the pinned local devDependency):

- Errors: 0
- Warnings: 0
- Notices: 0

Static security checks:

- UI forbidden-pattern scan (`innerHTML`, `outerHTML`, `insertAdjacentHTML`,
  web storage, `document.cookie`, browser/chrome storage, `fetch`, XHR,
  `sendBeacon`, `console.*`) across `popup/`, `options/`, and `ui/`: no matches.
- Content-script forbidden-pattern scan (`innerHTML`/HTML insertion, web
  storage, cookies, `apiKey`, `Authorization`, `sendMessage`, submit/requestSubmit,
  click, keyboard events, `console.*`) across `content/` and `content/adapters/`:
  no matches.
- UI remote-asset scan (`http(s)://`, `//cdn`, `@import`) across `popup/`,
  `options/`, and `ui/`: no matches.
- `tests/ui/uiStatic.test.js` also scans V2 source for forbidden
  local-optimization identifiers/phrases (`LOCAL_FALLBACK_MARKER`,
  `buildLocalFallbackPrompt`, `usedLocalFallback`, `fallbackReason`,
  `local-fallback`, `NO_PROVIDER_CONFIGURED`, `FALLBACK_LABELS`,
  `local optimization`, `Optimizing locally`): no matches.
- Manifest inspection confirmed `permissions: ["storage"]`, fixed HTTPS site
  `host_permissions`, four provider-only `optional_host_permissions`, and
  `Alt+Shift+O` `_execute_action` configuration; no permissions were expanded.

Repository safety:

- `git status --short` shows only the previously modified
  `prompt-optimizer/manifest.json` plus untracked `docs/`, `package.json`,
  `prompt-optimizer/background/`, `prompt-optimizer/content/`,
  `prompt-optimizer/options/`, `prompt-optimizer/popup/`,
  `prompt-optimizer/ui/`, and `tests/`.
- `git diff --name-only` for the published V1 files (`popup.html`, `popup.js`,
  `content.js`, `optimizer.js`, `background.js`, `styles.css`, `README.md`,
  `prompttone.zip`) shows no changes. No commits, pushes, merges, or day 6 work
  were performed.

## 12. Known limitations

- Manual Firefox verification (temporary add-on load, real toolbar popup,
  shortcut conflict behavior, live permissions prompts, real site DOM changes)
  was not performed in this environment. Automated tests and `web-ext lint`
  verification only cover mocked browser/DOM/provider behavior and static
  checks.
- Site adapters rely on site-specific CSS selectors inferred from current
  ChatGPT, Gemini, and Claude editor structures. Website markup or selector
  changes can cause `EDITOR_NOT_FOUND` or `CONTENT_UNAVAILABLE` until adapters
  are updated; readers should reload the page after extension reload.
- Adapters run at `document_idle` in the top frame only by default. Pages with
  editors inside cross-origin or nested frames may not be detected.
- Provider permissions and session storage are Firefox extension APIs; no
  cross-browser/Chrome verification was performed.
- `_execute_action` uses Firefox’s native popup opening. A conflicting browser
  or OS shortcut must be reassigned through Firefox’s Manage Extension
  Shortcuts; extensions cannot reliably programmatically trigger the action
  popup.
- History is capped at 50 entries with truncation in the UI and has no search,
  export, or undo after clear/delete. Auto-detection remains English-centric
  heuristics with conservative confidence.
- Optimization is API-only: it requires a selected provider, optional host
  permission, and a session API key. There is no offline/local optimization;
  failed provider calls return safe errors without a local substitute and never
  create history entries.
- UI does not provide live model discovery or streaming/cancel; OpenRouter
  still requires manually entering a namespaced model ID.
- Tests do not exercise live provider endpoints or real credentials, and no
  screenshots were produced.
- Day 6 security hardening and integration work are documented separately in
  `docs/day-6-security-audit.md` and `docs/day-6-security-integration.md`.

## 13. Manual Firefox verification instructions (not yet performed)

These steps are provided for a follow-up tester; they were **not** executed for
this report.

1. Open Firefox `about:debugging#/runtime/this-firefox`, choose **Load Temporary
   Add-on…**, and select `prompt-optimizer/manifest.json` from this repository.
   The add-on remains loaded until Firefox restarts.
2. Pin or locate PromptTone in the toolbar. Open a supported page
   (`https://chatgpt.com/`, `https://gemini.google.com/`, or `https://claude.ai/`).
3. Click the PromptTone toolbar icon or press `Alt+Shift+O` to open the popup.
   If the shortcut conflicts, open `about:addons` → gear menu → **Manage
   Extension Shortcuts** and set PromptTone’s action shortcut, or use the
   toolbar icon.
4. In the popup, verify the active-site status, editor character counter,
   empty-submit disabled state, mode options, provider status, and explicit
   **Read current page prompt** action. Verify editing/pasting a prompt works
   and Clear resets it.
5. Open settings via **Settings** / **Manage provider settings**. Select a
   provider, save a model, inspect the permission explanation, and click the
   permission button. Verify permission status changes and that no provider
   permission is requested merely by installing/opening settings.
6. For a provider you consent to test, enter a test API key in the password
   field, verify it is not shown in plain text, save it, and confirm the field
   clears and status reports configured. Do not use a real production key for
   troubleshooting. Confirm the key is absent from local/synced storage and
   history UI. Restart Firefox and verify the session key must be re-entered.
7. Submit a prompt with no provider selected and verify the safe “Select an AI
   provider before optimizing.” error, preserved prompt, no history entry, and
   no provider request/network activity. Then submit with a provider configured
   and verify loading text/spinner, duplicate submit protection, result view
   metadata (“AI optimized” only), Copy, explicit Insert into page, Optimize
   again, and Return to editing. Verify Insert does **not** submit the message
   and that reading a page does not modify its editor. If the provider call
   fails (for example missing key/permission or rate limit), verify only a safe
   error is shown, the original prompt is preserved, no local result appears,
   no history entry is created, and retry is explicit.
8. Verify history lists only successful provider-backed entries, Delete and
   Clear all confirm first, and disabling history stops new entries while
   preserving existing ones.
9. Test keyboard-only navigation and focus visibility through the popup and
   options pages, and verify status/error messages are announced by a screen
   reader if available.
10. Remove the temporary add-on from `about:debugging` when finished.
