import {
  ANTHROPIC_API_VERSION,
  DEFAULT_MODELS,
  LIMITS,
  PROVIDER_ENDPOINTS
} from "../security/limits.js";
import { createProviderAdapter } from "./base.js";
import { normalizeAnthropicResponse } from "./normalize.js";

export function buildAnthropicRequest({ prompt, model, apiKey }) {
  return {
    url: PROVIDER_ENDPOINTS.anthropic,
    headers: {
      "content-type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": ANTHROPIC_API_VERSION,
      "anthropic-dangerous-direct-browser-access": "true"
    },
    body: {
      model,
      max_tokens: LIMITS.MAX_PROVIDER_OUTPUT_TOKENS,
      messages: [
        {
          role: "user",
          content: prompt
        }
      ]
    }
  };
}

export function createAnthropicProvider(dependencies) {
  return createProviderAdapter({
    ...dependencies,
    provider: "anthropic",
    defaultModel: DEFAULT_MODELS.anthropic,
    buildRequest: buildAnthropicRequest,
    normalizeResponse: normalizeAnthropicResponse
  });
}
