import { MODES } from "../security/limits.js";
import { AppError, ERROR_CODES } from "../security/errors.js";
import { detectIntent } from "./intentDetector.js";

export const OPTIMIZATION_MODES = Object.freeze([
  "general",
  "coding",
  "learning",
  "research",
  "business",
  "creative"
]);

export function isSelectableMode(mode) {
  return typeof mode === "string" && MODES.includes(mode);
}

export function isOptimizationMode(mode) {
  return typeof mode === "string" && OPTIMIZATION_MODES.includes(mode);
}

export function assertOptimizationMode(mode) {
  if (!isOptimizationMode(mode)) {
    throw new AppError(ERROR_CODES.INVALID_PAYLOAD, "Optimization mode is invalid.");
  }
  return mode;
}

function normalizeDetection(detection) {
  if (
    detection === null ||
    typeof detection !== "object" ||
    Array.isArray(detection) ||
    !isOptimizationMode(detection.mode) ||
    typeof detection.confidence !== "string" ||
    typeof detection.reason !== "string" ||
    !Number.isFinite(detection.heuristicScore) ||
    detection.heuristicScore < 0 ||
    !Array.isArray(detection.alternatives)
  ) {
    throw new AppError(ERROR_CODES.INTERNAL_ERROR);
  }

  const alternatives = detection.alternatives.map((item) => {
    if (
      item === null ||
      typeof item !== "object" ||
      Array.isArray(item) ||
      !isOptimizationMode(item.mode) ||
      !Number.isFinite(item.heuristicScore) ||
      item.heuristicScore < 0
    ) {
      throw new AppError(ERROR_CODES.INTERNAL_ERROR);
    }
    return {
      mode: item.mode,
      heuristicScore: item.heuristicScore
    };
  });

  return {
    mode: detection.mode,
    requestedMode: "auto",
    source: "auto",
    confidence: detection.confidence,
    reason: detection.reason,
    heuristicScore: detection.heuristicScore,
    alternatives
  };
}

/**
 * Select an optimization mode deterministically.
 *
 * `auto` invokes the injected (or built-in) local detector. Any valid explicit
 * mode overrides detection before the detector is called. Invalid identifiers
 * are rejected instead of being silently converted to `general`.
 */
export function resolveMode({
  requestedMode = "auto",
  prompt,
  detectIntent: detector = detectIntent
} = {}) {
  if (!isSelectableMode(requestedMode)) {
    throw new AppError(ERROR_CODES.INVALID_PAYLOAD, "Optimization mode is invalid.");
  }

  if (requestedMode !== "auto") {
    return {
      mode: requestedMode,
      requestedMode,
      source: "manual",
      confidence: "manual",
      reason: `Explicit ${requestedMode} mode selected; automatic detection skipped.`,
      heuristicScore: null,
      alternatives: []
    };
  }

  if (typeof detector !== "function") {
    throw new AppError(ERROR_CODES.INTERNAL_ERROR);
  }

  return normalizeDetection(detector(prompt));
}
