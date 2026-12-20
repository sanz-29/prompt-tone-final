import { LIMITS, PROVIDER_ENDPOINTS } from "../security/limits.js";
import { createProviderAdapter } from "./base.js";
import { normalizeOpenRouterResponse } from "./normalize.js";

export function buildOpenRouterRequest({ prompt, model, apiKey }) {
  return {
    url: PROVIDER_ENDPOINTS.openrouter,
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${apiKey}`
    },
    body: {
      model,
      messages: [
        {
          role: "user",
          content: prompt
        }
      ],
      max_completion_tokens: LIMITS.MAX_PROVIDER_OUTPUT_TOKENS,
      stream: false
    }
  };
}

export function createOpenRouterProvider(dependencies) {
  return createProviderAdapter({
    ...dependencies,
    provider: "openrouter",
    // OpenRouter's catalog changes over time, so no model is hardcoded.
    defaultModel: null,
    buildRequest: buildOpenRouterRequest,
    normalizeResponse: normalizeOpenRouterResponse
  });
}
