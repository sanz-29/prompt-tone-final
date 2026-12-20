import {
  LIMITS,
  MODES,
  PROVIDERS,
  STORAGE_KEYS
} from "./security/limits.js";
import { AppError, ERROR_CODES } from "./security/errors.js";
import {
  validateHistoryId,
  validateOptimizedText,
  validatePromptText,
  validateProviderModelId
} from "./security/schemas.js";

const RECORD_KEYS = Object.freeze([
  "id",
  "originalPrompt",
  "optimizedPrompt",
  "mode",
  "provider",
  "model",
  "createdAt"
]);

const ENTRY_INPUT_KEYS = Object.freeze([
  "originalPrompt",
  "optimizedPrompt",
  "mode",
  "provider",
  "model"
]);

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

function validateProvider(provider) {
  if (provider === null) {
    return null;
  }
  if (typeof provider !== "string" || !PROVIDERS.includes(provider)) {
    throw new AppError(ERROR_CODES.INVALID_PAYLOAD);
  }
  return provider;
}

function validateRecord(raw) {
  try {
    if (!isPlainObject(raw)) {
      return null;
    }
    const keys = Object.keys(raw);
    if (
      keys.length !== RECORD_KEYS.length ||
      RECORD_KEYS.some((key) => !hasOwn(raw, key))
    ) {
      return null;
    }

    const id = validateHistoryId(raw.id);
    const originalPrompt = validatePromptText(raw.originalPrompt);
    const optimizedPrompt = validateOptimizedText(raw.optimizedPrompt);
    if (
      typeof raw.mode !== "string" ||
      !MODES.includes(raw.mode) ||
      raw.mode === "auto"
    ) {
      return null;
    }
    const provider = validateProvider(raw.provider);
    let model;
    if (raw.model === null) {
      model = null;
    } else {
      if (provider === null) {
        return null;
      }
      model = validateProviderModelId(provider, raw.model);
    }
    if (
      typeof raw.createdAt !== "number" ||
      !Number.isFinite(raw.createdAt) ||
      raw.createdAt <= 0
    ) {
      return null;
    }

    return {
      id,
      originalPrompt,
      optimizedPrompt,
      mode: raw.mode,
      provider,
      model,
      createdAt: raw.createdAt
    };
  } catch {
    return null;
  }
}

function readTimestamp(now) {
  const timestamp = now();
  if (
    typeof timestamp !== "number" ||
    !Number.isFinite(timestamp) ||
    timestamp <= 0
  ) {
    throw new AppError(ERROR_CODES.INTERNAL_ERROR);
  }
  return timestamp;
}

function isExpired(record, timestamp) {
  return timestamp - record.createdAt >= LIMITS.HISTORY_RETENTION_MS;
}

/**
 * Local-only prompt history. Records are validated on every read and write,
 * capped at LIMITS.MAX_HISTORY_ENTRIES, and never include credentials or raw
 * provider metadata. The store fails closed with safe AppError codes.
 */
export function createHistoryStore({
  storageArea,
  settingsStore,
  now = () => Date.now(),
  createId
} = {}) {
  if (
    !storageArea ||
    typeof storageArea.get !== "function" ||
    typeof storageArea.set !== "function"
  ) {
    throw new Error("History store requires a local storage area.");
  }

  const idFactory =
    typeof createId === "function"
      ? createId
      : () =>
          `${Date.now().toString(36)}-${Math.random()
            .toString(36)
            .slice(2, 10)}`;

  async function readEntries({ timestamp } = {}) {
    let stored;
    try {
      stored = await storageArea.get(STORAGE_KEYS.HISTORY);
    } catch {
      throw new AppError(ERROR_CODES.STORAGE_ERROR);
    }

    const raw =
      isPlainObject(stored) && Array.isArray(stored[STORAGE_KEYS.HISTORY])
        ? stored[STORAGE_KEYS.HISTORY]
        : [];

    const current = timestamp ?? readTimestamp(now);
    const entries = [];
    let removedExpired = false;
    for (const item of raw) {
      const record = validateRecord(item);
      if (!record) {
        continue;
      }
      if (isExpired(record, current)) {
        removedExpired = true;
        continue;
      }
      entries.push(record);
      if (entries.length >= LIMITS.MAX_HISTORY_ENTRIES) {
        break;
      }
    }

    if (removedExpired) {
      await writeEntries(entries, { timestamp: current });
    }
    return entries;
  }

  async function writeEntries(entries, { timestamp } = {}) {
    const current = timestamp ?? readTimestamp(now);
    const retained = entries
      .filter((entry) => !isExpired(entry, current))
      .slice(0, LIMITS.MAX_HISTORY_ENTRIES);
    try {
      await storageArea.set({
        [STORAGE_KEYS.HISTORY]: retained
      });
    } catch {
      throw new AppError(ERROR_CODES.STORAGE_ERROR);
    }
  }

  async function isHistoryEnabled() {
    if (!settingsStore || typeof settingsStore.getSettings !== "function") {
      return false;
    }
    const settings = await settingsStore.getSettings();
    return isPlainObject(settings) && settings.historyEnabled === true;
  }

  async function addEntry(input) {
    if (!isPlainObject(input)) {
      throw new AppError(ERROR_CODES.INVALID_PAYLOAD);
    }
    const keys = Object.keys(input);
    if (
      keys.some((key) => !ENTRY_INPUT_KEYS.includes(key)) ||
      !hasOwn(input, "originalPrompt") ||
      !hasOwn(input, "optimizedPrompt") ||
      !hasOwn(input, "mode")
    ) {
      throw new AppError(ERROR_CODES.INVALID_PAYLOAD);
    }

    const originalPrompt = validatePromptText(input.originalPrompt);
    const optimizedPrompt = validateOptimizedText(input.optimizedPrompt);
    if (
      typeof input.mode !== "string" ||
      !MODES.includes(input.mode) ||
      input.mode === "auto"
    ) {
      throw new AppError(ERROR_CODES.INVALID_PAYLOAD);
    }
    const provider = hasOwn(input, "provider")
      ? validateProvider(input.provider)
      : null;
    let model = null;
    if (hasOwn(input, "model") && input.model !== null) {
      if (provider === null) {
        throw new AppError(ERROR_CODES.INVALID_PAYLOAD);
      }
      model = validateProviderModelId(provider, input.model);
    }

    if (!(await isHistoryEnabled())) {
      return { saved: false };
    }

    const timestamp = readTimestamp(now);
    const entries = await readEntries({ timestamp });
    let id = idFactory();
    try {
      id = validateHistoryId(id);
    } catch {
      throw new AppError(ERROR_CODES.INTERNAL_ERROR);
    }
    if (entries.some((entry) => entry.id === id)) {
      id = `${id}-${entries.length}`;
      id = validateHistoryId(id);
    }

    const record = {
      id,
      originalPrompt,
      optimizedPrompt,
      mode: input.mode,
      provider,
      model,
      createdAt: timestamp
    };

    const next = [record, ...entries].slice(0, LIMITS.MAX_HISTORY_ENTRIES);
    await writeEntries(next, { timestamp });
    return { saved: true };
  }

  async function listEntries() {
    if (!(await isHistoryEnabled())) {
      return [];
    }
    const entries = await readEntries();
    return entries.map((entry) => ({ ...entry }));
  }

  async function deleteEntry(id) {
    const validatedId = validateHistoryId(id);
    if (!(await isHistoryEnabled())) {
      return false;
    }
    const entries = await readEntries();
    const next = entries.filter((entry) => entry.id !== validatedId);
    if (next.length === entries.length) {
      return false;
    }
    await writeEntries(next);
    return true;
  }

  async function clearEntries() {
    try {
      if (typeof storageArea.remove === "function") {
        await storageArea.remove(STORAGE_KEYS.HISTORY);
      } else {
        await storageArea.set({ [STORAGE_KEYS.HISTORY]: [] });
      }
    } catch {
      throw new AppError(ERROR_CODES.STORAGE_ERROR);
    }
  }

  return Object.freeze({
    addEntry,
    listEntries,
    deleteEntry,
    clearEntries
  });
}
