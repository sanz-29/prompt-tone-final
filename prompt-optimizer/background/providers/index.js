import { AppError, ERROR_CODES } from "../security/errors.js";
import { createAnthropicProvider } from "./anthropic.js";
import { createGeminiProvider } from "./gemini.js";
import { createOpenAIProvider } from "./openai.js";
import { createOpenRouterProvider } from "./openrouter.js";

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function createProviders(dependencies) {
  const adapters = Object.freeze({
    openai: createOpenAIProvider(dependencies),
    gemini: createGeminiProvider(dependencies),
    anthropic: createAnthropicProvider(dependencies),
    openrouter: createOpenRouterProvider(dependencies)
  });

  async function generate(payload) {
    if (!isPlainObject(payload)) {
      throw new AppError(ERROR_CODES.INVALID_PAYLOAD);
    }

    if (
      typeof payload.provider !== "string" ||
      !Object.prototype.hasOwnProperty.call(adapters, payload.provider)
    ) {
      throw new AppError(ERROR_CODES.INVALID_PAYLOAD);
    }

    return adapters[payload.provider].generate({
      prompt: payload.prompt,
      model: payload.model
    });
  }

  return Object.freeze({
    generate,
    adapters
  });
}
