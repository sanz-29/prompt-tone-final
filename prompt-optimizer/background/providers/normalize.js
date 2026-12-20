import { AppError, ERROR_CODES } from "../security/errors.js";
import { LIMITS } from "../security/limits.js";
import { readResponseHeader } from "./http.js";

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function invalidResponse() {
  return new AppError(ERROR_CODES.PROVIDER_RESPONSE_INVALID);
}

function finalizeText(value) {
  if (typeof value !== "string") {
    throw invalidResponse();
  }
  const text = value.trim();
  if (text.length === 0) {
    throw invalidResponse();
  }
  if (text.length > LIMITS.MAX_OUTPUT_LENGTH) {
    throw new AppError(ERROR_CODES.PROVIDER_RESPONSE_TOO_LARGE);
  }
  return text;
}

function usageNumber(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function normalizeUsage({ input, output, total }) {
  const inputTokens = usageNumber(input);
  const outputTokens = usageNumber(output);
  const explicitTotal = usageNumber(total);
  const totalTokens =
    explicitTotal !== null
      ? explicitTotal
      : inputTokens !== null && outputTokens !== null
        ? inputTokens + outputTokens
        : null;

  return {
    inputTokens,
    outputTokens,
    totalTokens
  };
}

function normalizeRequestId(headers, bodyCandidates) {
  const candidates = [
    readResponseHeader(headers, "x-request-id"),
    readResponseHeader(headers, "request-id"),
    ...bodyCandidates
  ];

  for (const candidate of candidates) {
    if (typeof candidate !== "string") {
      continue;
    }
    const value = candidate.trim();
    if (
      value.length > 0 &&
      value.length <= LIMITS.MAX_REQUEST_ID_LENGTH &&
      /^[A-Za-z0-9._:-]+$/.test(value)
    ) {
      return value;
    }
  }

  return null;
}

function collectTextParts(parts) {
  const textParts = [];
  for (const part of parts) {
    if (
      isPlainObject(part) &&
      part.type === "output_text" &&
      typeof part.text === "string"
    ) {
      textParts.push(part.text);
    }
  }
  return textParts.join("\n");
}

/**
 * OpenAI Responses API: output[].content[] blocks with type "output_text".
 */
export function normalizeOpenAIResponse({ data, model, headers }) {
  if (!isPlainObject(data) || !Array.isArray(data.output)) {
    throw invalidResponse();
  }

  const parts = [];
  for (const item of data.output) {
    if (!isPlainObject(item) || !Array.isArray(item.content)) {
      continue;
    }
    parts.push(...item.content);
  }

  const text = finalizeText(collectTextParts(parts));
  const usage = isPlainObject(data.usage)
    ? normalizeUsage({
        input: data.usage.input_tokens,
        output: data.usage.output_tokens,
        total: data.usage.total_tokens
      })
    : normalizeUsage({});

  return {
    provider: "openai",
    model,
    text,
    usage,
    requestId: normalizeRequestId(headers, [data.id])
  };
}

/**
 * Gemini generateContent: candidates[0].content.parts[].text.
 */
export function normalizeGeminiResponse({ data, model, headers }) {
  if (
    !isPlainObject(data) ||
    !Array.isArray(data.candidates) ||
    data.candidates.length === 0
  ) {
    throw invalidResponse();
  }

  const candidate = data.candidates[0];
  if (
    !isPlainObject(candidate) ||
    !isPlainObject(candidate.content) ||
    !Array.isArray(candidate.content.parts)
  ) {
    throw invalidResponse();
  }

  const textParts = [];
  for (const part of candidate.content.parts) {
    if (isPlainObject(part) && typeof part.text === "string") {
      textParts.push(part.text);
    }
  }

  const text = finalizeText(textParts.join(""));
  const usage = isPlainObject(data.usageMetadata)
    ? normalizeUsage({
        input: data.usageMetadata.promptTokenCount,
        output: data.usageMetadata.candidatesTokenCount,
        total: data.usageMetadata.totalTokenCount
      })
    : normalizeUsage({});

  return {
    provider: "gemini",
    model,
    text,
    usage,
    requestId: normalizeRequestId(headers, [data.responseId])
  };
}

/**
 * Anthropic Messages: content[] blocks with type "text".
 */
export function normalizeAnthropicResponse({ data, model, headers }) {
  if (!isPlainObject(data) || !Array.isArray(data.content)) {
    throw invalidResponse();
  }

  const textParts = [];
  for (const block of data.content) {
    if (
      isPlainObject(block) &&
      block.type === "text" &&
      typeof block.text === "string"
    ) {
      textParts.push(block.text);
    }
  }

  const text = finalizeText(textParts.join("\n"));
  const usage = isPlainObject(data.usage)
    ? normalizeUsage({
        input: data.usage.input_tokens,
        output: data.usage.output_tokens
      })
    : normalizeUsage({});

  return {
    provider: "anthropic",
    model,
    text,
    usage,
    requestId: normalizeRequestId(headers, [data.id])
  };
}

/**
 * OpenRouter Chat Completions: choices[0].message.content.
 * Only the first normalized assistant message is accepted; streaming deltas
 * and non-string/multimodal content are rejected because this client requests
 * non-streaming text completions only.
 */
export function normalizeOpenRouterResponse({ data, model, headers }) {
  if (
    !isPlainObject(data) ||
    !Array.isArray(data.choices) ||
    data.choices.length === 0
  ) {
    throw invalidResponse();
  }

  const choice = data.choices[0];
  if (
    !isPlainObject(choice) ||
    !isPlainObject(choice.message) ||
    typeof choice.message.content !== "string"
  ) {
    throw invalidResponse();
  }

  const text = finalizeText(choice.message.content);
  const usage = isPlainObject(data.usage)
    ? normalizeUsage({
        input: data.usage.prompt_tokens,
        output: data.usage.completion_tokens,
        total: data.usage.total_tokens
      })
    : normalizeUsage({});

  return {
    provider: "openrouter",
    model,
    text,
    usage,
    requestId: normalizeRequestId(headers, [data.id])
  };
}
