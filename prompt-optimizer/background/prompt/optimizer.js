import { AppError, ERROR_CODES } from "../security/errors.js";
import { PROVIDERS } from "../security/limits.js";
import {
  validatePromptText,
  validateProviderModelId
} from "../security/schemas.js";
import { analyzePrompt } from "./analyzer.js";
import { detectIntent } from "./intentDetector.js";
import {
  assertOptimizationMode,
  isSelectableMode,
  resolveMode
} from "./modes.js";
import { normalizeProviderResult } from "./normalizePrompt.js";
import { buildOptimizationInstruction } from "./templates.js";

const REQUEST_KEYS = Object.freeze(["prompt", "mode", "provider", "model"]);

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function invalidPayload(message) {
  return new AppError(ERROR_CODES.INVALID_PAYLOAD, message);
}

function assertRequestShape(request) {
  if (!isPlainObject(request)) {
    throw invalidPayload("Optimization request is invalid.");
  }
  const keys = Object.keys(request);
  if (
    !hasOwn(request, "prompt") ||
    keys.some((key) => !REQUEST_KEYS.includes(key))
  ) {
    throw invalidPayload("Optimization request is invalid.");
  }
}

/**
 * Prompt Intelligence Engine orchestrator.
 *
 * Keeps the original prompt, provider optimization instruction, provider
 * request object, and normalized provider result as separate fields. Every
 * optimization requires a selected provider and a successful provider
 * response; provider failures propagate as safe errors and are never replaced
 * with a locally generated prompt.
 */
export function createPromptOptimizer({
  providers,
  settingsStore,
  detectIntent: detectIntentImpl = detectIntent,
  analyzePrompt: analyzePromptImpl = analyzePrompt
} = {}) {
  if (
    !providers ||
    typeof providers !== "object" ||
    typeof providers.generate !== "function"
  ) {
    throw new Error("Prompt optimizer providers are invalid.");
  }
  if (
    settingsStore !== undefined &&
    settingsStore !== null &&
    (typeof settingsStore !== "object" ||
      typeof settingsStore.getSettings !== "function")
  ) {
    throw new Error("Prompt optimizer settings store is invalid.");
  }
  if (
    typeof detectIntentImpl !== "function" ||
    typeof analyzePromptImpl !== "function"
  ) {
    throw new Error("Prompt optimizer detectors must be functions.");
  }

  function buildBase({
    originalPrompt,
    mode,
    modeSelection,
    analysis,
    optimizationInstruction
  }) {
    return {
      originalPrompt,
      mode,
      modeSelection,
      analysis,
      optimizationInstruction
    };
  }

  async function optimize(request) {
    assertRequestShape(request);

    const originalPrompt = request.prompt;
    const prompt = validatePromptText(request.prompt);

    if (hasOwn(request, "mode") && !isSelectableMode(request.mode)) {
      throw invalidPayload("Optimization mode is invalid.");
    }
    if (
      hasOwn(request, "provider") &&
      request.provider !== null &&
      (typeof request.provider !== "string" ||
        !PROVIDERS.includes(request.provider))
    ) {
      throw invalidPayload("Provider is invalid.");
    }

    const needsSettings =
      settingsStore &&
      (!hasOwn(request, "provider") || !hasOwn(request, "mode"));
    const settings = needsSettings
      ? await settingsStore.getSettings()
      : null;

    const requestedMode = hasOwn(request, "mode")
      ? request.mode
      : isPlainObject(settings) && typeof settings.defaultMode === "string"
        ? settings.defaultMode
        : "auto";

    const modeSelection = resolveMode({
      requestedMode,
      prompt,
      detectIntent: detectIntentImpl
    });
    const mode = assertOptimizationMode(modeSelection.mode);
    const analysis = analyzePromptImpl(prompt);
    if (!isPlainObject(analysis)) {
      throw new AppError(ERROR_CODES.INTERNAL_ERROR);
    }
    const optimizationInstruction = buildOptimizationInstruction({
      mode,
      prompt,
      analysis
    });

    const base = buildBase({
      originalPrompt,
      mode,
      modeSelection,
      analysis,
      optimizationInstruction
    });

    let requestedProvider;
    if (hasOwn(request, "provider")) {
      requestedProvider = request.provider;
    } else {
      requestedProvider =
        isPlainObject(settings) && typeof settings.selectedProvider === "string"
          ? settings.selectedProvider
          : null;
    }

    const hasModel = hasOwn(request, "model");
    if (requestedProvider === null) {
      if (hasModel) {
        throw invalidPayload("A model cannot be used without a provider.");
      }
      throw new AppError(ERROR_CODES.PROVIDER_REQUIRED);
    }
    if (
      typeof requestedProvider !== "string" ||
      !PROVIDERS.includes(requestedProvider)
    ) {
      throw invalidPayload("Provider is invalid.");
    }

    let model;
    if (hasModel) {
      model = validateProviderModelId(requestedProvider, request.model);
    } else if (requestedProvider === "openrouter") {
      throw invalidPayload("A model identifier is required for OpenRouter.");
    }

    const providerRequest =
      model === undefined
        ? Object.freeze({ provider: requestedProvider, prompt: optimizationInstruction })
        : Object.freeze({
            provider: requestedProvider,
            prompt: optimizationInstruction,
            model
          });

    let rawResult;
    try {
      rawResult = await providers.generate(providerRequest);
    } catch (error) {
      if (error instanceof AppError) {
        throw new AppError(error.code);
      }
      throw error;
    }
    const providerResult = normalizeProviderResult(rawResult, {
      expectedProvider: requestedProvider
    });

    return {
      status: "optimized",
      aiOptimized: true,
      ...base,
      providerRequest,
      providerResult,
      optimizedPrompt: providerResult.text
    };
  }

  return Object.freeze({ optimize });
}
