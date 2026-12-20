import {
  DEFAULT_MODELS,
  LIMITS,
  PROVIDER_ENDPOINTS
} from "../security/limits.js";
import { createProviderAdapter } from "./base.js";
import { normalizeOpenAIResponse } from "./normalize.js";

export function buildOpenAIRequest({ prompt, model, apiKey }) {
  return {
    url: PROVIDER_ENDPOINTS.openai,
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${apiKey}`
    },
    body: {
      model,
      input: prompt,
      max_output_tokens: LIMITS.MAX_PROVIDER_OUTPUT_TOKENS,
      store: false
    }
  };
}

export function createOpenAIProvider(dependencies) {
  return createProviderAdapter({
    ...dependencies,
    provider: "openai",
    defaultModel: DEFAULT_MODELS.openai,
    buildRequest: buildOpenAIRequest,
    normalizeResponse: normalizeOpenAIResponse
  });
}
