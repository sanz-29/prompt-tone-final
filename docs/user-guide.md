# PromptTone V2 User Guide — API-Only Optimization

PromptTone V2 is a Firefox Manifest V3 extension that improves prompts for
ChatGPT, Gemini, Claude, and other AI tools. Optimization is **API-only**:
PromptTone sends your prompt to an AI provider you configure and returns that
provider's improved prompt. It does **not** optimize prompts locally or
offline, and it never substitutes a locally generated prompt when a provider
call fails.

The legacy V1 extension files, including the original
`prompt-optimizer/README.md`, are preserved unchanged for the published V1
package. This guide documents the V2 extension behavior.

## Privacy and third-party transmission

- When you optimize, your prompt text (whether typed in the popup or read from
  a supported ChatGPT, Gemini, or Claude editor) is sent to the AI provider you
  selected. Prompt content therefore does not remain exclusively inside your
  browser.
- Your API key is sent to that selected provider as authentication for the
  request. PromptTone stores it only in Firefox session storage and never writes
  it to settings, prompt history, the UI, or extension messages.
- The PromptTone developer does not operate a prompt-collection backend.
  Requests go from your browser directly to the provider origin you allowed.
- Each provider has its own retention, training, and data-processing policies.
  They are not identical, so consult the privacy policy of the provider you
  choose. PromptTone cannot control a provider's retention of a submitted
  prompt.
- The Firefox data-collection declaration reflects the transmitted data:
  `authenticationInfo` for the provider credential and `websiteContent` for
  prompt and page-editor content carried in provider requests.

## Quick start (BYOK)

PromptTone uses bring-your-own-key (BYOK) configuration. You choose one of the
supported providers and supply your own API key for it:

- OpenAI
- Gemini
- Anthropic
- OpenRouter (requires a namespaced model identifier such as
  `author/model-name`)

1. Load the V2 extension temporarily in Firefox from
   `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on…** →
   `prompt-optimizer/manifest.json`.
2. Open PromptTone **Settings** (options page).
3. Select your provider and optionally save a model identifier. Direct
   providers use their documented default model when left blank; OpenRouter
   requires an explicit namespaced model.
4. Press the provider permission button to grant access only to the provider
   origin you selected. PromptTone asks for provider host permission only on
   this explicit click.
5. Enter your API key in the password field and save it. The field clears after
   a successful save and the key is never displayed or returned.
6. Open the popup on ChatGPT, Gemini, or Claude, enter or read a prompt, choose
   Auto or one of the six modes (General, Coding, Learning, Research, Business,
   Creative), and press Optimize. Review the result before using **Copy
   optimized prompt** or **Insert into page**. Insertion never submits the
   page.

## API-only optimization

Every successful optimization requires:

- a selected provider,
- permission for that provider's fixed HTTPS origin,
- a configured session API key for that provider, and
- a successful, validated provider response.

A valid result is marked `status: "optimized"`, `aiOptimized: true`, and
`optimizedPrompt` contains the provider's plain-text output. PromptTone still
performs local prompt analysis and intent detection to choose guidance and the
Auto mode, but that analysis only shapes the instruction sent to the provider;
it never produces an optimized prompt itself.

There is no offline mode, local fallback formatter, local substitute prompt, or
automatic provider switching. If the selected provider fails, PromptTone shows
a safe error, keeps your original prompt unchanged in the editor, saves no
history entry, and lets you explicitly retry or fix settings.

## Conservative provider errors and retry behavior

PromptTone maps failures to fixed, safe user messages and never shows raw
provider responses, API keys, authorization headers, or internal error details:

- **Provider not selected:** “Select an AI provider before optimizing.”
- **API key missing:** “No API key is configured for this provider. Add an API
  key in Settings, then try again.”
- **Permission missing:** “Provider permission is required. Allow provider
  access, then try again.”
- **Authentication failure:** “The provider rejected the API key. Update it in
  Settings, then try again.”
- **Rate limit:** “The provider rate limit was reached. Try again later.”
- **Timeout:** “The provider request timed out. Try again.”
- **Network/request failure:** “The provider request failed. Check your
  connection and try again.”
- **Invalid response:** “The provider returned an invalid response. Try
  again.”
- **Oversized response:** “The provider response was too large. Try again.”
- **Request already running:** “A provider request is already in progress.”
- **Cooldown:** “Wait a few seconds before making another provider request.”
- **Session limit:** “The provider request limit for this browser session was
  reached.”

Failures are never automatically retried and never switch to another provider.
Retrying is always an explicit user action. Failed optimizations create no
history entries; successful provider-backed results may be saved to local
history when history is enabled.

## Background request limits

The trusted background event page enforces these limits independently of the
popup button state, across both provider-calling routes:

- only one provider request may be in flight at a time;
- at most one accepted request every 3 seconds; and
- at most 30 accepted provider requests per browser session.

The counters use Firefox session storage, not permanent local storage, and
reset when the browser session ends. Rejected requests return a safe error and
are not retried or redirected to another provider. The in-flight lock is
released after success, timeout, provider rejection, or an unexpected error.

## Session-only API keys and storage

- API keys are stored only in Firefox `storage.session` with trusted-context
  access, behind the background event page. Keys are not written to
  `storage.local`, `storage.sync`, settings, history, popup/options DOM, or
  extension messages.
- Because session storage is cleared when the browser session ends, you must
  enter your key again after restarting Firefox.
- Saving a key requires the matching provider permission and is only performed
  through the background key vault.
- Prompt history is **disabled by default**. When you explicitly enable it,
  original and optimized prompts are stored locally in `storage.local`, capped
  at 50 entries, kept for at most 30 days, and can be individually deleted or
  cleared. While disabled, stored entries are hidden and no new entries are
  created; existing stored entries are not silently erased. History contains
  prompts and non-secret metadata (mode, provider, model, timestamp) but never
  API keys, headers, raw provider responses, or diagnostics.
- Extension pages use a restrictive Content Security Policy. Scripts, styles,
  images, and fonts are extension-local, and `connect-src` allows only the four
  exact provider API origins. This is defence in depth and does not replace the
  provider endpoint validation in the background code.
- Reading a page prompt and explicitly inserting an optimized prompt remain
  available without provider permission, but inserting never auto-submits.

## Troubleshooting

- **“Select an AI provider before optimizing.”** Choose a provider in the
  popup or save one in Settings.
- **“No API key is configured for this provider.”** Add a session key for the
  selected provider in Settings; after a Firefox restart, re-enter it.
- **“Provider permission is required.”** Click the permission action for the
  selected provider in Settings or the popup.
- **Authentication or rate-limit errors:** check the key/provider account or
  wait before retrying; PromptTone does not switch providers automatically.
- **Cooldown or session-limit errors:** wait at least 3 seconds between
  requests. After 30 accepted provider requests in one browser session,
  restart Firefox to reset the session counter.
- **Provider returns an invalid response:** retry; if it persists, check that
  the selected model is valid for that provider (OpenRouter requires a
  namespaced model ID).

For architecture and verification details, see the Day 3–Day 6 reports in this
`docs/` directory. Manual Firefox verification remains a separate checklist
item.
