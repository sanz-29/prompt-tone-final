# Day 4 Implementation Report — Prompt Intelligence Engine

Date: 2026-12-17
Branch: `v2-development` (uncommitted working tree)
Scope: Day 4 only — local prompt analysis, deterministic intent detection,
six optimization modes, structured API-only provider optimization, provider
error handling, mocked tests, and documentation.

> API-only update: local fallback optimization and local substitute prompt
> generation were removed. Every optimization now requires a selected provider
> and a successful provider response; failures return safe errors only,
> preserve the original prompt, never save history, and can be retried. Legacy
> V1 files remain untouched.

No commits, pushes, merges, live API requests, or V1 edits were made. Day 5 UI
and website integrations were not started.

## 1. Architecture

The engine lives under `prompt-optimizer/background/prompt/` and reuses the
existing Day 2 security boundary and Day 3 provider layer.

### Modules

| File | Responsibility |
| --- | --- |
| `intentDetector.js` | Offline deterministic phrase/keyword/pattern scoring and intent classification. |
| `modes.js` | Selectable mode validation, strict auto/manual resolution, and optimization-mode guards. |
| `analyzer.js` | Local structural analysis of one prompt. |
| `templates.js` | Six distinct mode-specific optimization instructions only; no local fallback formatter. |
| `normalizePrompt.js` | Strict validation of the normalized provider result contract. |
| `optimizer.js` | Orchestrates validation, mode selection, analysis, instruction generation, required provider dispatch, and normalization; provider failures propagate as safe errors. |

Supporting integration changes:

- `background/security/schemas.js`: adds the `PROMPT_OPTIMIZE` message type and
  strict payload validation.
- `background/router.js`: dispatches `PROMPT_OPTIMIZE` to the injected prompt
  optimizer after sender and schema validation.
- `background/index.js`: builds one `promptOptimizer` from the existing
  providers/settings store and exposes it on the background object.
- `package.json`: test script now also runs `tests/prompt/*.test.js`.

The prompt modules never contain provider endpoints, authentication headers,
network calls, storage access, or logging. Network access remains exclusively
in `background/providers/`, behind the existing permission gate, session key
vault, fixed endpoints, timeout, redirect rejection, and response-size limits.

### Data separation contract

The engine keeps four concepts separate in every result:

1. `originalPrompt`: the exact string supplied by the caller, never overwritten
   or passed back as the improved result.
2. `optimizationInstruction`: the locally built instruction sent to the
   provider; it contains the original prompt as delimited data to rewrite, not
   as a task to execute.
3. `providerRequest`: the request object passed to `providers.generate`
   (`{ provider, prompt: optimizationInstruction, model? }`). It is always
   present on a successful result because a provider is required.
4. `providerResult` / `optimizedPrompt`: the validated normalized provider
   result and its plain-text output. No locally generated substitute is ever
   returned.

A successful `PROMPT_OPTIMIZE` result has this shape:

```js
{
  status: "optimized",
  aiOptimized: true,
  originalPrompt,
  mode,
  modeSelection,        // mode, requestedMode, source, confidence, reason, ...
  analysis,
  optimizationInstruction,
  providerRequest,
  providerResult,       // { provider, model, text, usage, requestId }
  optimizedPrompt       // providerResult.text
}
```

Missing provider selection throws `PROVIDER_REQUIRED`. Any provider failure
(missing key, missing permission, authentication failure, rate limit, timeout,
network failure, invalid or oversized provider response) is returned as a safe
`AppError` with no data payload. There is no `"local-fallback"` status, no
`usedLocalFallback` or `fallbackReason` field, and no local substitute prompt.

### Request shape

`PROMPT_OPTIMIZE` accepts exactly these payload fields:

- `prompt` (required): non-empty string within the existing prompt limit.
- `mode` (optional): one of `auto`, `general`, `coding`, `learning`,
  `research`, `business`, `creative`. Omitted defaults to the settings
  `defaultMode`, then to `auto`.
- `provider` (optional in the payload): one of the four providers or `null`.
  Omitted uses the settings `selectedProvider`; if no provider is selected after
  resolution, the request is rejected with `PROVIDER_REQUIRED`.
- `model` (optional): validated with the same provider-aware validator as Day 3;
  OpenRouter requires an explicit namespaced model and direct providers may use
  their documented default or a valid override.

## 2. Intent detection algorithm

`detectIntent(prompt)` is deterministic, synchronous, local, and network-free.
It validates/trims the prompt through the existing `validatePromptText`
schema, lowercases it, collapses whitespace, and scores five domain modes:
`coding`, `learning`, `research`, `business`, `creative`.

Each mode has explainable static signals:

- Multi-word phrases such as "write a function", "step by step",
  "business plan", or "short story" carry weight 4.
- Strong single keywords carry weight 2 (for example `python`, `hypothesis`,
  `stakeholder`, `poem`).
- Common/weak keywords carry weight 1.
- A few contextual patterns add weight 2–3 (for example a fenced code block,
  an arrow function, a source-file extension, a shell command, learner age or
  grade level, or a scholarly identifier like DOI/ISBN).

Each signal contributes at most once so repeated words cannot inflate a score.
Modes are sorted by score descending, then by a fixed mode order to break ties
deterministically.

Selection thresholds:

- **high**: winning score >= 4 and lead over the runner-up >= 2.
- **medium**: winning score >= 3 and lead >= 1.
- Otherwise the detector returns `general` with **low** confidence.

`confidence` is a categorical label (`"high"`, `"medium"`, `"low"`), not a
statistical probability. `heuristicScore` is the raw additive heuristic score
and is documented as uncalibrated. The result also includes `reason` (the
matched signal labels, never a network or hidden model explanation),
`alternatives` (up to two other positively scored modes with their heuristic
scores), and `method: "local-heuristic"`. This design favors avoiding false
positives: generic, short, tied, or weakly hinted prompts default to
`general`.

## 3. Six optimization modes

`templates.js` combines shared guardrails, mode-specific guidance, local
analysis hints, and the delimited original prompt. The six modes are not an
identical template: each has distinct guidance while sharing the same safety
and anti-fabrication rules.

| Mode | Purpose and template focus |
| --- | --- |
| `general` | Clarity, structure, specificity, explicit objective, useful output format. |
| `coding` | Preserve technical context; clarify functional requirements, constraints, edge cases, expected output, and testing requirements **only when supplied or implied**; never choose or invent languages, frameworks, libraries, APIs, or test frameworks. |
| `learning` | Learning objective, step-by-step explanation, examples, exercises, expected learning outcome; include learner level **only when known** and never assume age/proficiency/background. |
| `research` | Research question, scope, evidence requirements, source-quality expectations, comparison criteria, limitations, structured findings; never invent sources/citations/data and never instruct anyone to fabricate references. |
| `business` | Business objective, target audience, relevant context, deliverables, constraints, success criteria, professional structure; never invent organizations, metrics, budgets, audiences, or market facts. |
| `creative` | Creative objective, audience, tone, style, format, constraints, desired outcome; no invented plot facts, brand names, or stylistic requirements. |

Shared instruction rules require the future model to preserve the user's
intent/facts/constraints/language, return only an improved prompt instead of
answering or executing the task, avoid invented details, use neutral
placeholders only when useful, treat the original prompt as untrusted data to
rewrite, and return concise plain text without HTML or commentary.

## 4. Analyzer design

`analyzePrompt(prompt)` is local and deterministic. It reuses
`validatePromptText`, so empty, non-string, and oversized inputs (over
`LIMITS.MAX_PROMPT_LENGTH`) are rejected with safe `AppError` responses rather
than analyzed with coercion.

The returned analysis contains:

- `charCount`, `wordCount`.
- `objectiveClarity`: `"clear"`, `"partial"`, or `"vague"` based on action
  verbs/question form and explicit vague phrases or greetings.
- `contextAvailability`: `"present"`, `"limited"`, or `"missing"` based on
  context headers/markers, length, and soft context words.
- `missingConstraints`: whether constraint markers such as must/should/avoid/
  under N words are present.
- `outputFormatSpecified` plus `outputFormatHints` found from format terms
  (JSON, table, bullet list, diff, outline, step-by-step, etc.).
- `specificity`: `"high"`, `"medium"`, or `"low"` from a small additive count of
  observed dimensions (length, context, constraints, format, domain signal,
  quantities).
- `ambiguity`: `"low"`, `"medium"`, or `"high"` (high for a vague objective;
  medium when at least two information categories are missing).
- `domainSignals`: ordered domain labels with positive detector evidence.
- `missingInformation`: categories to leave neutral or omit, such as
  `"clear objective"`, `"context"`, `"constraints"`, `"output format"`.

The analyzer reports only observed structure and never fills missing facts.
Missing information is expressed to the provider as explicit "do not invent"
guidance in the optimization instruction; no local prompt substitute is built
from it.

## 5. Optimization workflow

1. A trusted extension page sends `PROMPT_OPTIMIZE`.
2. The router validates the sender (`assertTrustedSender`) and validates the
   message envelope/payload (`validateMessage`) before any engine work.
3. The optimizer validates the request shape, prompt type/length, mode,
   provider, and provider-specific model. Invalid security/validation input is
   rejected safely.
4. Mode resolution runs: explicit valid manual mode wins; `auto` invokes the
   local detector. Omitted mode/provider may be loaded from the settings store.
5. The prompt is analyzed locally and a mode-specific optimization instruction
   is built.
6. Provider selection is required. If neither the request nor settings provides
   a provider, the engine throws `AppError(PROVIDER_REQUIRED)` without a
   provider request. Otherwise it builds `providerRequest` and calls the
   existing `providers.generate`.
7. The existing Day 3 adapter handles permission, session key retrieval, fixed
   endpoint, hardened fetch, timeout, redirect rejection, bounded response
   reads, and provider-specific response normalization.
8. The engine validates the normalized provider result again with
   `normalizeProviderResult` (exact keys, provider agreement, model
   validation, bounded non-empty plain text, safe usage integers, bounded safe
   request ID). Malformed/oversized provider results are rejected as safe
   errors.
9. On success the engine returns the separated fields described above. Any
   provider `AppError` is rethrown by code as a fresh `AppError`, discarding
   any custom/raw message. Failed optimizations return no result payload and are
   never replaced by a locally generated prompt. The router also verifies
   `status === "optimized"`, `aiOptimized === true`, non-empty
   `optimizedPrompt`, and a valid `providerResult.provider` before treating a
   result as successful or saving history.

The user can retry a failed optimization explicitly; the engine performs no
automatic retry and never switches to a different provider.

## 6. Manual override behavior

`resolveMode` implements mode selection:

- `requestedMode === "auto"` calls the local detector (injectable for tests)
  and returns `source: "auto"` with the detector's mode, categorical
  confidence, reason, heuristic score, and alternatives.
- Any valid explicit mode (`general`, `coding`, `learning`, `research`,
  `business`, `creative`) returns `source: "manual"`, `confidence: "manual"`,
  and skips automatic detection, guaranteeing the user's selection overrides
  detection.
- The request payload `mode` takes precedence over settings; if omitted, the
  settings `defaultMode` is used (itself validated by the settings store), then
  `auto`.
- Invalid identifiers (unknown strings, wrong case, whitespace variants, null,
  numbers, objects, or `auto` where an executable mode is required) throw
  `AppError(INVALID_PAYLOAD)`. The schema also rejects them before dispatch.
  They are never silently converted to `general`.

## 7. API-only failure behavior and retry

Optimization is API-only. There is no local/offline optimizer, no fallback
prompt generator, no automatic provider switching, and no automatic retry.

Safe failure codes returned to the UI are:

- `PROVIDER_REQUIRED` (no provider selected in the request or settings),
- `PERMISSION_MISSING` (optional provider host permission absent),
- `PROVIDER_NOT_CONFIGURED` (no session API key for the selected provider),
- `PROVIDER_AUTH_FAILED` (provider rejected the API key),
- `PROVIDER_RATE_LIMITED` (provider rate limit reached),
- `PROVIDER_TIMEOUT` (provider did not respond within the timeout),
- `PROVIDER_REQUEST_FAILED` (network or provider request failure),
- `PROVIDER_RESPONSE_INVALID` / `PROVIDER_RESPONSE_TOO_LARGE` (malformed or
  oversized provider response).

Other security/validation failures — including `INVALID_PAYLOAD`,
`INVALID_MESSAGE`, `UNAUTHORIZED_SENDER`, `MESSAGE_TOO_LARGE`,
`UNKNOWN_MESSAGE_TYPE`, `STORAGE_ERROR`, and `INTERNAL_ERROR` — are also
returned as safe errors without raw details.

On every failure:

- `originalPrompt` is preserved unchanged in the UI/editor; no partial result
  is shown.
- No history entry is created.
- No raw provider response, request header, API key, or internal error message
  is exposed; popup maps codes to fixed user-facing messages.
- The user may explicitly retry or change provider settings; the engine never
  switches providers or calls a substitute.

For connectivity failures (timeout/network/rate limit), the provider layer may
have attempted one request before reporting the safe error; there is no
automatic retry and no additional fallback request. For missing
provider/key/permission, the provider layer fails before any fetch (zero
network requests).

## 8. Security decisions

- **Existing Day 2 boundary preserved:** sender validation and strict schema
  validation still run in the router before dispatch. `PROMPT_OPTIMIZE` uses
  exact-key payload validation and rejects extra fields.
- **No bypass or weakening:** provider generation still goes only through the
  existing provider registry; no prompt module imports provider adapters or
  contains endpoint/auth/network code.
- **Credentials:** prompt modules never call `getKey` or touch storage. Keys
  remain session-only in the existing vault and are never included in engine
  results, error responses, or history; tests assert responses contain no test
  keys.
- **Offline local analysis only:** analyzer and intent detector are pure local
  functions. Tests replace `globalThis.fetch` with a throwing spy and confirm
  detection performs zero requests. No external service is contacted for
  intent detection or analysis; this does not generate an optimized prompt
  locally.
- **Untrusted provider output:** provider text is validated as a bounded
  plain string only. It is never evaluated, coerced from another type, or
  rendered as HTML; prompt modules contain no `innerHTML`, DOM access, `eval`,
  `new Function`, or dynamic code execution. Static tests scan every prompt
  module for network/logging/storage/eval/HTML patterns.
- **Strict contracts and no coercion:** `normalizeProviderResult` requires a
  plain object with exact keys, provider from the allowlist matching the
  requested provider, provider-appropriate model validation, non-empty text
  within `LIMITS.MAX_OUTPUT_LENGTH`, usage containing only null or
  non-negative safe integers, and a null or bounded safe request ID.
- **Safe errors and no logging:** failures are safe `AppError` codes; raw
  provider bodies/details are not returned. Provider `AppError`s are rethrown
  as fresh errors using only their safe code, stripping custom messages. Prompt
  modules contain no `console.*`; a test monkey-patches console methods and
  confirms prompt contents and keys are not logged during success or failure.
- **Limits:** existing prompt limit (20,000 chars), output limit (40,000
  chars), provider response cap (1 MiB), model/request-ID limits, and
  route-aware router message budgets remain enforced. Oversized
  messages/prompts/outputs are rejected.
- **No new permissions:** no manifest changes were made on Day 4. Existing
  permissions remain `storage`, fixed site `host_permissions`, and optional
  provider `optional_host_permissions` only; no network or host permission was
  added for local analysis.
- **No local optimizer:** templates expose only provider-instruction builders;
  no local substitute prompt generator, fallback marker, or local-result labels
  remain in V2 source. Static scans in `tests/ui/uiStatic.test.js` forbid
  local-optimization identifiers and phrases.

## 9. Test coverage

Automated tests were added under `tests/prompt/` (36 new tests):

- `intentDetector.test.js`: clear coding/learning/research/business/creative
  prompts, general/ambiguous/short/tied defaults, deterministic repetition,
  zero network requests, categorical confidence/reasons/alternatives.
- `modes.test.js`: manual Coding overriding automatic Learning, manual Research
  overriding automatic General, auto detector invocation with spy, deterministic
  auto selection, invalid manual modes rejected, `auto` rejected where an
  executable mode is required.
- `analyzer.test.js`: missing context, missing format, vague objective,
  detailed prompt, empty/oversized/wrong-type rejection, determinism/no
  mutation.
- `templates.test.js`: six distinct mode-specific templates, guardrails,
  anti-fabrication language, original-prompt preservation, rejection of
  `auto`/invalid modes, and assertions that fallback exports are absent.
- `optimizer.test.js`: separation of original/instruction/provider
  request/provider result, unchanged frozen input, all four provider result
  contracts with auto detection, settings-derived provider/mode, custom model,
  strict provider-result normalization, and absence of fallback result fields.
- `apiOnly.test.js` (replaces the removed `fallback.test.js`): required
  provider at construction and request time (`PROVIDER_REQUIRED`), missing key,
  missing permission, authentication failure, rate limit, timeout, network
  failure, malformed provider response, no local optimization under any failure,
  no automatic provider switching, original prompt preservation, no history for
  failures, provider-backed history on success, successful mocked responses
  from all four providers, malformed prompt-output guard, and no API key
  leakage.
- `router.test.js`: end-to-end `PROMPT_OPTIMIZE` through the router and all four
  existing adapters with mocked fetch (OpenAI, Gemini, Anthropic, OpenRouter),
  strict schema validation, untrusted sender rejection, malformed request and
  oversized message rejection, malformed provider output safe error, and
  closed failure when the optimizer is not wired.
- `security.test.js`: static scans of all prompt modules for forbidden
  network/logging/storage/eval/HTML patterns, console no-logging test, safe
  provider error sanitization, plain string provider text, and oversized-output
  rejection.

Existing Day 2/Day 3 test files were left intact and continue to run.

## 10. Verification results

The Day 4 original implementation was verified with 136 passing tests. After
the API-only update (which replaced the obsolete fallback suite and updated
integration/UI/history coverage), verification was rerun on 2026-12-20 in
`K:\PromptTone-V2`:

`npm test`:

- Tests: 221
- Passed: 221
- Failed: 0
- Cancelled: 0
- Skipped: 0
- Todo: 0

`npm run lint:firefox`:

- Errors: 0
- Warnings: 0
- Notices: 0

Static checks and repository safety:

- Prompt module list: `analyzer.js`, `intentDetector.js`, `modes.js`,
  `normalizePrompt.js`, `optimizer.js`, `templates.js`.
- Forbidden-pattern search in prompt modules found no `console.`, `eval(`,
  `new Function`, `fetch(`, `XMLHttpRequest`, `WebSocket`, `localStorage`,
  `sessionStorage`, `innerHTML`, `outerHTML`, `document.`,
  `https?://`, `getKey`, or `storageArea` matches.
- V2 source scan in `tests/ui/uiStatic.test.js` confirms no
  `LOCAL_FALLBACK_MARKER`, `buildLocalFallbackPrompt`, `usedLocalFallback`,
  `fallbackReason`, `local-fallback`, `NO_PROVIDER_CONFIGURED`,
  `FALLBACK_LABELS`, `local optimization`, or `Optimizing locally` remains in
  V2 sources.
- Manifest inspection confirmed `permissions: ["storage"]`, only the four
  fixed site `host_permissions`, and only the four provider
  `optional_host_permissions`; no Day 4 permission changes.
- `git status --short` shows only the previously modified
  `prompt-optimizer/manifest.json` plus untracked `docs/`, `package.json`,
  `prompt-optimizer/` V2 subdirectories, and `tests/`. Tracked V1 files were
  not modified, and no Git mutations (adds, commits, pushes, resets, checkouts,
  cleans, or stashes) were performed.
- No real API keys, live provider requests, or costs were involved; all
  provider tests used injected mocks.

## 11. Known limitations

- Intent detection and analysis are deterministic English-centric
  keyword/phrase/regex heuristics. They can miss other languages, unusual
  domains, sarcasm, or novel phrasing and may default to `general`.
- `confidence` is a qualitative heuristic label and `heuristicScore` is not a
  calibrated probability; thresholds are intentionally conservative to avoid
  false positives.
- The analyzer reports structural signals, not deep semantic understanding. It
  cannot know unstated context, constraints, or output format.
- Provider output quality depends on the selected model and prompt; structural
  validation cannot guarantee the model perfectly preserves intent. Users
  should review optimized prompts before use.
- Router message budgets are route-aware: ordinary routes are capped at 16 KiB
  while `PROMPT_OPTIMIZE` / `PROVIDER_GENERATE` allow 128 KiB and
  `PAGE_INSERT_PROMPT` allows up to 256 KiB; provider output remains capped at
  40,000 characters.
- OpenRouter still requires an explicit configured namespaced model and has no
  hardcoded default; model discovery UI is not implemented.
- Optimization requires a selected provider, optional host permission, and a
  session API key. There is no offline/local optimization and no local
  substitute when provider calls fail; failed attempts return safe errors,
  preserve the original prompt, and can be retried explicitly.
- Streaming, automatic retries, and automatic provider switching are not
  implemented. Explicit history and UI flow are covered in the Day 5/6 reports.
- Tests use mocked transports only; real Firefox UI interaction and live
  provider endpoints were not exercised.

## 12. Examples of before-and-after prompts

The six provider examples below are illustrative target shapes for the
optimization instruction (no live provider call was made). PromptTone does not
generate example output locally; real optimized text comes only from the
selected provider.

### General

Before:

```text
Help me plan a weekend trip.
```

Illustrative optimized prompt:

```text
Plan a weekend trip. State the destination if known, include budget and travel
constraints if applicable, and present the result as a short day-by-day
checklist.
```

### Coding

Before:

```text
write a python function to reverse a list
```

Illustrative optimized prompt (no language/framework/testing tool invented
beyond what the user supplied):

```text
Write a Python function that reverses a list. Include the expected input and
output, handle edge cases such as an empty list, and return the code with a
brief usage example.
```

### Learning

Before:

```text
teach me fractions
```

Illustrative optimized prompt (no learner level assumed):

```text
Teach fractions step by step with a practical example and a few practice
exercises. If my current level matters, ask me for it first; otherwise keep the
explanation beginner-friendly without assuming a specific grade or age.
```

### Research

Before:

```text
research remote work productivity
```

Illustrative optimized prompt (no fabricated sources):

```text
Research how remote work affects productivity. Clarify scope (population,
time period, and work types), summarize evidence, compare findings across
credible sources, note limitations and disagreements, and list verifiable
references without inventing citations.
```

### Business

Before:

```text
write a business plan for a coffee shop
```

Illustrative optimized prompt:

```text
Write a concise business plan for a coffee shop. Include the business objective,
target audience assumptions clearly marked as assumptions, deliverables,
operating constraints, success criteria, and a professional section structure.
```

### Creative

Before:

```text
write a short story about a lighthouse
```

Illustrative optimized prompt:

```text
Write a short story about a lighthouse keeper. Use a clear narrative arc, a
consistent tone, and a concise length; do not add unrelated characters or
setting details unless they serve the story.
```

### Failure behavior (no local fallback)

Input: `Make it better.` with mode `creative` and no provider selected (or a
provider failure such as missing key, permission, auth, rate limit, timeout,
network failure, or invalid response):

- No optimized prompt is generated locally.
- `originalPrompt` stays unchanged in the editor.
- No history entry is saved.
- A fixed safe error message is shown (for example, “Select an AI provider
  before optimizing.” or “The provider rate limit was reached. Try again
  later.”).
- Raw provider responses, API keys, authorization headers, and internal
  details are never shown.
- The user may fix settings or explicitly retry; no provider switching or
  automatic retry occurs.

