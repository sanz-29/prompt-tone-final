# Day 3 Implementation Report — Secure AI Provider Integration

Date: 2026-12-17
Branch: `v2-development` (uncommitted working tree)
Scope: Day 3 only — provider adapters, background router integration, mocked
tests, and documentation.

No commits, pushes, merges, or live provider requests were made. V1 files and
existing Day 2 behavior were preserved.

## 1. Summary

PromptTone V2 now has a background-only provider layer for OpenAI, Google
Gemini, Anthropic Claude, and OpenRouter. The router accepts a strict
`PROVIDER_GENERATE` message, invokes the matching adapter, and returns only a
normalized `{ provider, model, text, usage, requestId }` result.

The three direct provider adapters (OpenAI, Gemini, Anthropic) are preserved.
OpenRouter is added as a fourth adapter using its fixed Chat Completions
endpoint and a user-configured model identifier, with no hardcoded default
model. Credentials remain session-only in the existing key vault. Provider
requests run only in the background context and only after the optional host
permission for the selected provider is granted. No raw provider response
object, API key, prompt text, or provider error body is returned to callers.

## 2. Files

### Added

- `prompt-optimizer/background/providers/http.js`
  - Fixed-endpoint validation, hardened `POST` fetch helper, timeout, redirect
    rejection, bounded body reads, and status-code mapping.
- `prompt-optimizer/background/providers/base.js`
  - Shared adapter contract: payload validation, provider-aware model
    validation, permission check, key retrieval, request execution, and
    response normalization. Supports providers that require an explicit model.
- `prompt-optimizer/background/providers/normalize.js`
  - Strict OpenAI, Gemini, Anthropic, and OpenRouter response normalizers and
    safe usage / request-ID extraction.
- `prompt-optimizer/background/providers/openai.js`
  - OpenAI Responses API request builder.
- `prompt-optimizer/background/providers/gemini.js`
  - Gemini `generateContent` request builder.
- `prompt-optimizer/background/providers/anthropic.js`
  - Anthropic Messages API request builder.
- `prompt-optimizer/background/providers/openrouter.js`
  - OpenRouter Chat Completions request builder; requires an explicit model.
- `prompt-optimizer/background/providers/index.js`
  - Frozen provider registry with allowlisted dispatch by provider name for
    all four providers.
- `tests/providers/http.test.js`
- `tests/providers/adapters.test.js`
- `tests/providers/router.test.js`
- `tests/providers/openrouter.test.js`
- `docs/day-3-provider-integration.md` (this report)

### Updated

- `prompt-optimizer/background/security/limits.js`
  - Added OpenRouter as the fourth provider: optional permission origin
    `https://openrouter.ai/*`, API origin `https://openrouter.ai`, fixed
    endpoint `https://openrouter.ai/api/v1/chat/completions`, and `null`
    default model (deliberately no hardcoded model).
  - Existing limits retained: 1 MiB response cap, 2048 output tokens, 30 s
    timeout, model/request-ID lengths.
- `prompt-optimizer/background/security/errors.js`
  - Added safe provider error codes and default messages.
- `prompt-optimizer/background/security/schemas.js`
  - Added `PROVIDER_GENERATE`, strict payload validation, `validateModelId`,
    `validateOpenRouterModelId`, and `validateProviderModelId`.
  - OpenRouter payloads require an explicit namespaced model identifier.
- `prompt-optimizer/background/router.js`
  - Added `PROVIDER_GENERATE` dispatch to the injected provider registry.
  - Router still never reads key values or embeds endpoints/credential headers.
- `prompt-optimizer/background/index.js`
  - Builds the provider registry with the key vault and permissions API and
    passes it to the router.
  - Supports an injected `fetchImpl` for tests.
- `prompt-optimizer/manifest.json`
  - Added `https://openrouter.ai/*` to `optional_host_permissions` only; it is
    not an install-time host permission.
- `tests/helpers/mocks.js`
  - Added fetch stub, JSON response mock, and streaming response mock.
- `tests/keyVault.test.js`, `tests/schemas.test.js`, `tests/background.test.js`,
  `tests/router.test.js`, `tests/manifest.test.js`,
  `tests/securityBoundaries.test.js`
  - Added OpenRouter provider coverage, permission expectations, and static
    security checks.
- `package.json`
  - Test script covers `tests/*.test.js` and `tests/providers/*.test.js`.

## 3. Request flow

1. A trusted extension page sends `PROVIDER_GENERATE` with
   `{ provider, prompt, model? }`.
2. The router validates the sender, then the message schema:
   - Provider must be `openai`, `gemini`, `anthropic`, or `openrouter`.
   - Prompt must be non-empty text within the existing prompt length limit.
   - Direct-provider model (optional, falls back to the documented default)
     must pass `validateModelId`: bounded, alphanumeric start, only letters,
     digits, `.`, `_`, `-`; no slashes, `?`, `#`, spaces, or percent escapes.
   - OpenRouter model is **required** and must pass
     `validateOpenRouterModelId`: bounded namespaced form `author/model`,
     optionally with a `:variant` suffix; no whitespace, `?`, `#`, backslashes,
     or extra path segments.
   - Extra payload fields are rejected.
3. The matching adapter:
   - Revalidates prompt and provider-appropriate model.
   - Rejects missing OpenRouter models before any fetch.
   - Checks the provider-specific optional host permission.
   - Reads the API key from `storage.session` through the key vault.
   - Builds a fixed-endpoint request.
   - Sends it through the shared hardened HTTP helper.
   - Normalizes only the fields needed for the safe result.

## 4. Provider mapping

| Provider | Endpoint | Auth | Model | Output cap |
| --- | --- | --- | --- | --- |
| OpenAI | `POST https://api.openai.com/v1/responses` | `Authorization: Bearer` | default `gpt-6-luna`, overridable | `max_output_tokens: 2048`, `store: false` |
| Gemini | `POST https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent` | `x-goog-api-key` | default `gemini-4-hydrogen`, overridable | `generationConfig.maxOutputTokens: 2048` |
| Anthropic | `POST https://api.anthropic.com/v1/messages` | `x-api-key` | default `claude-haiku-5-5`, overridable | `max_tokens: 2048` |
| OpenRouter | `POST https://openrouter.ai/api/v1/chat/completions` | `Authorization: Bearer` | **required user-configured** namespaced ID; no default | `max_completion_tokens: 2048`, `stream: false` |

Anthropic requests also send:

- `anthropic-version: 2026-10-21`
- `anthropic-dangerous-direct-browser-access: true`

OpenRouter request body:

```json
{
  "model": "<configured author/model>",
  "messages": [{ "role": "user", "content": "<prompt>" }],
  "max_completion_tokens": 2048,
  "stream": false
}
```

Normalized result:

```js
{
  provider,
  model,
  text,
  usage: { inputTokens, outputTokens, totalTokens },
  requestId
}
```

Response extraction:

- OpenAI: `output[].content[]` blocks with `type: "output_text"`; usage from
  `usage.input_tokens`, `usage.output_tokens`, `usage.total_tokens`; request ID
  from `x-request-id` or body `id`.
- Gemini: `candidates[0].content.parts[].text`; usage from
  `usageMetadata.promptTokenCount`, `candidatesTokenCount`, `totalTokenCount`;
  request ID from `x-request-id` or body `responseId`.
- Anthropic: `content[]` blocks with `type: "text"`; usage from
  `usage.input_tokens` / `usage.output_tokens` (total computed when safe);
  request ID from `x-request-id`, `request-id`, or body `id`.
- OpenRouter: `choices[0].message.content` (must be a string); usage from
  `usage.prompt_tokens`, `completion_tokens`, `total_tokens`; request ID from
  `x-request-id`, `request-id`, or body `id`. Streaming `delta` responses,
  non-string/array content, empty text, and malformed shapes are rejected.

## 5. Direct provider access vs aggregator-based access

### Direct provider access (OpenAI, Gemini, Anthropic)

- PromptTone calls each provider's fixed API host directly.
- Each provider has its own optional host permission and its own API key stored
  in the session-only vault.
- Authentication, request shape, response shape, and default low-cost model are
  provider-specific.
- The user's prompt and key are sent only to that provider's API origin.
- Turning on one provider's permission does not grant access to another
  provider's host.

### Aggregator-based access (OpenRouter)

- PromptTone calls only the fixed OpenRouter host `https://openrouter.ai`;
  OpenRouter then routes the request to the selected upstream model/provider.
- OpenRouter uses its own optional host permission
  (`https://openrouter.ai/*`) and its own API key in the same session-only vault.
- OpenRouter normalizes an OpenAI-compatible Chat Completions request and
  response across upstream models. The client requests non-streaming text only
  (`stream: false`) and enforces the same timeout, redirect rejection, and
  bounded-response limits as direct providers.
- **No model is hardcoded.** OpenRouter's catalog changes over time, so the user
  must configure a namespaced model identifier such as `author/model` (an
  optional `:variant` suffix is accepted). This avoids silently routing to an
  unavailable or unexpectedly costly model. Model discovery UI is intentionally
  deferred to the UI phase.
- The trust and data-flow boundary is broader by design: prompt data leaves the
  extension for OpenRouter and is then forwarded to the upstream provider chosen
  by OpenRouter. The extension still never exposes the OpenRouter key to content
  scripts or webpages; the key is sent only in the background `Authorization`
  header to the fixed OpenRouter endpoint.
- Requests may incur costs according to the configured OpenRouter model. No
  live requests or cost-incurring tests are performed.

## 6. Security controls

- **Background-only network access**: provider calls live in background
  modules; popup/content scripts remain isolated from credentials and provider
  traffic.
- **Session-only credentials**: keys are still read only through
  `keyVault.getKey(provider)` in `storage.session`; no provider module touches
  storage APIs directly.
- **Permission gate**: each generation request checks the matching optional
  provider host permission first, including `https://openrouter.ai/*` for
  OpenRouter. Permissions are never requested from the background; the existing
  user-gesture helper remains the only request path.
- **Fixed endpoints**: provider URLs are constants in `limits.js`. The HTTP
  helper enforces HTTPS, exact allowed origin, no userinfo, no query, and no
  fragment. OpenRouter model input is validated and sent only in the JSON body,
  never used to construct a URL.
- **Fetch hardening**: `method: "POST"`, `redirect: "error"`,
  `credentials: "omit"`, `cache: "no-store"`, `referrerPolicy: "no-referrer"`,
  and an `AbortController` timeout (30 s).
- **Redirect rejection**: fetch redirect mode is `error`; responses marked
  `redirected` or `opaqueredirect` are rejected.
- **Bounded response reads**: declared `content-length` is checked first.
  Streamed bodies are read chunk-by-chunk and cancelled as soon as the 1 MiB
  cap is crossed; non-stream fallbacks enforce the same cap before parsing.
- **Untrusted provider responses**: JSON must parse to a plain object and match
  the provider-specific expected shape. Text is trimmed, must be non-empty, and
  is capped at the existing output limit (40,000 chars). Usage values must be
  safe non-negative integers. Request IDs are length-bounded and restricted to
  `[A-Za-z0-9._:-]`. Only the normalized result is returned.
- **Safe errors**: provider status codes map to fixed application errors:
  - 401/403 → `PROVIDER_AUTH_FAILED`
  - 429 → `PROVIDER_RATE_LIMITED`
  - 408 → `PROVIDER_TIMEOUT`
  - Other non-2xx → `PROVIDER_REQUEST_FAILED`
  - Malformed/empty → `PROVIDER_RESPONSE_INVALID`
  - Oversized → `PROVIDER_RESPONSE_TOO_LARGE`
  - Missing key → `PROVIDER_NOT_CONFIGURED`
  - Missing permission → `PERMISSION_MISSING`
  - Missing/invalid model → `INVALID_PAYLOAD`
  - Misconfigured/missing fetch or unwired provider layer → safe
    `INTERNAL_ERROR`
- **No secret logging**: background modules contain no console logging,
  `localStorage`/`sessionStorage`, `XMLHttpRequest`, `WebSocket`, or `eval`.

## 7. Verification

### Automated tests

Command:

```text
npm test
```

Result:

- Tests: 100
- Passed: 100
- Failed: 0
- Cancelled: 0
- Skipped: 0

Coverage added for:

- Fixed endpoint/HTTPS/query/hash/userinfo rejection
- Hardened fetch options and abort timeout
- Redirect and opaque redirect rejection
- Status-to-error mapping
- Declared and actual response-size limits, including streaming cancellation
- Malformed JSON and shape rejection
- Request headers and body shapes for all four providers
- Default/custom model handling and invalid model rejection
- OpenRouter explicit-model requirement, invalid model rejection, and
  user-configured model variant handling
- OpenRouter success, unauthorized key, rate limit, timeout, malformed/empty/
  oversized response, missing permission, and missing key behavior
- OpenRouter key non-leakage in router responses and rejection of untrusted
  content-script senders before fetch
- Optional permission enforcement and OpenRouter optional host permission
- Usage and request-ID normalization
- Untrusted sender rejection through the router
- Strict payload rejection (extra fields, invalid provider/model)
- No key, prompt, raw provider body, or internal detail in responses
- Background event-page wiring and suspension behavior
- Static checks for forbidden background APIs and fixed endpoints

### Firefox lint

Command:

```text
npm run lint:firefox
```

Result:

- Errors: 0
- Warnings: 0
- Notices: 0

### Static security checks

- No real-looking API key patterns (`sk-...`, `AIza...`, `sk-ant-...`,
  `sk-or-...`) found in repository source/tests.
- Provider endpoint hostnames (including `openrouter.ai`) appear only in
  `prompt-optimizer/background/security/limits.js`.
- Provider auth headers appear only in their respective adapter modules.
- No `console.*`, `localStorage`, `sessionStorage`, `XMLHttpRequest`,
  `WebSocket`, or `eval` in `prompt-optimizer/background`.
- No `payload.url`/`payload.endpoint`/`message.url`/`message.endpoint` access in
  background code.
- No `http://` in the extension manifest, popup HTML, or background/provider
  code. The only `http://` strings are XML namespace declarations in existing
  SVG icons.
- OpenRouter is present only in `optional_host_permissions`, not install-time
  `host_permissions`.
- Working tree changes are limited to Day 2/Day 3 V2 files:
  `prompt-optimizer/manifest.json`, new `prompt-optimizer/background/`,
  new `tests/`, new `docs/`, and `package.json`. V1 source files are unchanged.

## 8. Explicit non-goals / deferred work

Per the Day 3 boundary:

- No Day 4 prompt intelligence or mode-specific optimization logic.
- No popup redesign or popup provider workflow integration.
- No OpenRouter model discovery UI or live catalog validation yet; reserved for
  the UI phase. An unavailable configured model surfaces a safe provider error.
- No website adapter integration for ChatGPT, Gemini, Claude, or OpenRouter
  pages.
- No prompt history implementation.
- No streaming responses, retries, or provider-side tool calls.
- No live API verification; all provider tests use injected mocks and incur no
  costs.
- No commit, push, merge, or branch operations.

The safe provider error codes are shown to the user in the popup as fixed
messages; optimization fails safely with no local substitute or automatic
provider switch, preserves the original prompt for retry, and never leaks
provider details.
