import {
  DEFAULT_MODELS,
  LIMITS,
  PROVIDER_ENDPOINTS
} from "../security/limits.js";
import { createProviderAdapter } from "./base.js";
import { normalizeGeminiResponse } from "./normalize.js";

export function buildGeminiRequest({ prompt, model, apiKey }) {
  return {
    url: `${PROVIDER_ENDPOINTS.gemini}/${encodeURIComponent(
      model
    )}:generateContent`,
    headers: {
      "content-type": "application/json",
      "x-goog-api-key": apiKey
    },
    body: {
      contents: [
        {
          role: "user",
          parts: [{ text: prompt }]
        }
      ],
      generationConfig: {
        maxOutputTokens: LIMITS.MAX_PROVIDER_OUTPUT_TOKENS
      }
    }
  };
}

export function createGeminiProvider(dependencies) {
  return createProviderAdapter({
    ...dependencies,
    provider: "gemini",
    defaultModel: DEFAULT_MODELS.gemini,
    buildRequest: buildGeminiRequest,
    normalizeResponse: normalizeGeminiResponse
  });
}
