/**
 * Shared limits and allowlists for the background security boundary.
 * All values are intentionally centralized so manifest, validation, and
 * storage policies stay aligned.
 */

export const PROVIDERS = Object.freeze([
  "openai",
  "gemini",
  "anthropic",
  "openrouter"
]);

export const MODES = Object.freeze([
  "auto",
  "general",
  "coding",
  "learning",
  "research",
  "business",
  "creative"
]);

export const PROVIDER_PERMISSION_ORIGINS = Object.freeze({
  openai: "https://api.openai.com/*",
  gemini: "https://generativelanguage.googleapis.com/*",
  anthropic: "https://api.anthropic.com/*",
  openrouter: "https://openrouter.ai/*"
});

export const PROVIDER_API_ORIGINS = Object.freeze({
  openai: "https://api.openai.com",
  gemini: "https://generativelanguage.googleapis.com",
  anthropic: "https://api.anthropic.com",
  openrouter: "https://openrouter.ai"
});

/**
 * Fixed provider endpoints. Provider adapters must never accept a URL from a
 * message or settings value; keeping these constants here makes that rule
 * auditable and testable.
 */
export const PROVIDER_ENDPOINTS = Object.freeze({
  openai: "https://api.openai.com/v1/responses",
  gemini: "https://generativelanguage.googleapis.com/v1beta/models",
  anthropic: "https://api.anthropic.com/v1/messages",
  openrouter: "https://openrouter.ai/api/v1/chat/completions"
});

/**
 * Default model identifiers verified against the current provider docs.
 * Callers may override the model per request, but only with a validated model
 * identifier. Defaults are intentionally low-cost models suitable for prompt
 * rewriting, not flagship reasoning models.
 *
 * OpenRouter deliberately has no hardcoded default: its catalog changes over
 * time, so the user must configure an explicit model identifier.
 */
export const DEFAULT_MODELS = Object.freeze({
  openai: "gpt-6-luna",
  gemini: "gemini-4-hydrogen",
  anthropic: "claude-haiku-5-5",
  openrouter: null
});

export const ANTHROPIC_API_VERSION = "2026-10-21";

export const SITE_HOST_PERMISSIONS = Object.freeze([
  "https://chatgpt.com/*",
  "https://chat.openai.com/*",
  "https://gemini.google.com/*",
  "https://claude.ai/*"
]);

export const SITE_ADAPTER_HOSTNAMES = Object.freeze({
  "chatgpt.com": "chatgpt",
  "chat.openai.com": "chatgpt",
  "gemini.google.com": "gemini",
  "claude.ai": "claude"
});

export const STORAGE_KEYS = Object.freeze({
  CREDENTIALS: "pt.v2.session.credentials",
  PROVIDER_GUARD: "pt.v2.session.providerGuard",
  SETTINGS: "pt.v2.local.settings",
  HISTORY: "pt.v2.local.history"
});

export const LIMITS = Object.freeze({
  MAX_API_KEY_LENGTH: 512,
  MAX_PROMPT_LENGTH: 20000,
  MAX_OUTPUT_LENGTH: 40000,
  // Inbound router messages are JSON-serialized and UTF-8 measured. The
  // absolute ceiling covers the largest valid field (40,000 UTF-16 code units
  // in PAGE_INSERT_PROMPT): worst-case JSON escaping of one code unit is 6
  // ASCII bytes (e.g. "\u0000"), so 40,000 * 6 = 240,000 bytes plus a small
  // envelope overhead fits within 256 KiB. Small control routes keep a 16 KiB
  // budget; prompt-carrying routes get 128 KiB for 20,000 * 6 = 120,000 bytes
  // plus overhead. No route may exceed MAX_MESSAGE_BYTES.
  MAX_MESSAGE_BYTES: 256 * 1024,
  MAX_SMALL_MESSAGE_BYTES: 16 * 1024,
  MAX_PROMPT_MESSAGE_BYTES: 128 * 1024,
  MAX_HISTORY_ENTRIES: 50,
  HISTORY_RETENTION_MS: 30 * 24 * 60 * 60 * 1000,
  MAX_HISTORY_ID_LENGTH: 128,
  MAX_MODEL_LENGTH: 128,
  MAX_REQUEST_ID_LENGTH: 256,
  MAX_PROVIDER_RESPONSE_BYTES: 1024 * 1024,
  MAX_PROVIDER_OUTPUT_TOKENS: 2048,
  PROVIDER_TIMEOUT_MS: 30000,
  // Shared by every provider-calling background route. These are abuse
  // protections, not provider retry policy: rejected calls are never retried.
  PROVIDER_REQUEST_COOLDOWN_MS: 3000,
  MAX_PROVIDER_REQUESTS_PER_SESSION: 30
});
