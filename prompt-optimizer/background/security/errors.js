/**
 * Safe error model. Only AppError instances expose their message to callers.
 * Unexpected errors are replaced with a generic response so internal details,
 * credentials, prompt text, or provider responses cannot leak through messages.
 */

export const ERROR_CODES = Object.freeze({
  UNAUTHORIZED_SENDER: "UNAUTHORIZED_SENDER",
  INVALID_MESSAGE: "INVALID_MESSAGE",
  UNKNOWN_MESSAGE_TYPE: "UNKNOWN_MESSAGE_TYPE",
  INVALID_PAYLOAD: "INVALID_PAYLOAD",
  MESSAGE_TOO_LARGE: "MESSAGE_TOO_LARGE",
  PERMISSION_MISSING: "PERMISSION_MISSING",
  STORAGE_ERROR: "STORAGE_ERROR",
  PROVIDER_REQUIRED: "PROVIDER_REQUIRED",
  PROVIDER_NOT_CONFIGURED: "PROVIDER_NOT_CONFIGURED",
  PROVIDER_TIMEOUT: "PROVIDER_TIMEOUT",
  PROVIDER_AUTH_FAILED: "PROVIDER_AUTH_FAILED",
  PROVIDER_RATE_LIMITED: "PROVIDER_RATE_LIMITED",
  PROVIDER_REQUEST_FAILED: "PROVIDER_REQUEST_FAILED",
  PROVIDER_RESPONSE_INVALID: "PROVIDER_RESPONSE_INVALID",
  PROVIDER_RESPONSE_TOO_LARGE: "PROVIDER_RESPONSE_TOO_LARGE",
  PROVIDER_REQUEST_IN_FLIGHT: "PROVIDER_REQUEST_IN_FLIGHT",
  PROVIDER_REQUEST_COOLDOWN: "PROVIDER_REQUEST_COOLDOWN",
  PROVIDER_SESSION_LIMIT: "PROVIDER_SESSION_LIMIT",
  PAGE_UNAVAILABLE: "PAGE_UNAVAILABLE",
  SITE_UNSUPPORTED: "SITE_UNSUPPORTED",
  EDITOR_NOT_FOUND: "EDITOR_NOT_FOUND",
  CONTENT_UNAVAILABLE: "CONTENT_UNAVAILABLE",
  INSERT_FAILED: "INSERT_FAILED",
  INTERNAL_ERROR: "INTERNAL_ERROR"
});

const DEFAULT_MESSAGES = Object.freeze({
  [ERROR_CODES.UNAUTHORIZED_SENDER]: "Message sender is not authorized.",
  [ERROR_CODES.INVALID_MESSAGE]: "Message format is invalid.",
  [ERROR_CODES.UNKNOWN_MESSAGE_TYPE]: "Message type is not supported.",
  [ERROR_CODES.INVALID_PAYLOAD]: "Message payload is invalid.",
  [ERROR_CODES.MESSAGE_TOO_LARGE]: "Message exceeds the allowed size.",
  [ERROR_CODES.PERMISSION_MISSING]: "Provider host permission is required.",
  [ERROR_CODES.STORAGE_ERROR]: "Extension storage is unavailable.",
  [ERROR_CODES.PROVIDER_REQUIRED]: "Select an AI provider before optimizing.",
  [ERROR_CODES.PROVIDER_NOT_CONFIGURED]:
    "No API key is configured for this provider.",
  [ERROR_CODES.PROVIDER_TIMEOUT]: "The provider request timed out.",
  [ERROR_CODES.PROVIDER_AUTH_FAILED]:
    "The provider rejected the API key.",
  [ERROR_CODES.PROVIDER_RATE_LIMITED]:
    "The provider rate limit was reached. Try again later.",
  [ERROR_CODES.PROVIDER_REQUEST_FAILED]: "The provider request failed.",
  [ERROR_CODES.PROVIDER_RESPONSE_INVALID]:
    "The provider returned an invalid response.",
  [ERROR_CODES.PROVIDER_RESPONSE_TOO_LARGE]:
    "The provider response exceeded the allowed size.",
  [ERROR_CODES.PROVIDER_REQUEST_IN_FLIGHT]:
    "A provider request is already in progress.",
  [ERROR_CODES.PROVIDER_REQUEST_COOLDOWN]:
    "Wait a few seconds before making another provider request.",
  [ERROR_CODES.PROVIDER_SESSION_LIMIT]:
    "The provider request limit for this browser session was reached.",
  [ERROR_CODES.PAGE_UNAVAILABLE]:
    "The active page is unavailable.",
  [ERROR_CODES.SITE_UNSUPPORTED]:
    "This website is not supported.",
  [ERROR_CODES.EDITOR_NOT_FOUND]:
    "No supported prompt editor was found on this page.",
  [ERROR_CODES.CONTENT_UNAVAILABLE]:
    "The page integration is not available. Reload the page and try again.",
  [ERROR_CODES.INSERT_FAILED]:
    "The optimized prompt could not be inserted into the editor.",
  [ERROR_CODES.INTERNAL_ERROR]: "An unexpected error occurred."
});

export class AppError extends Error {
  constructor(code, message) {
    const safeCode = Object.prototype.hasOwnProperty.call(DEFAULT_MESSAGES, code)
      ? code
      : ERROR_CODES.INTERNAL_ERROR;
    super(message || DEFAULT_MESSAGES[safeCode]);
    this.name = "AppError";
    this.code = safeCode;
  }
}

export function errorResponse(error) {
  if (error instanceof AppError) {
    return {
      ok: false,
      error: {
        code: error.code,
        message: error.message
      }
    };
  }

  return {
    ok: false,
    error: {
      code: ERROR_CODES.INTERNAL_ERROR,
      message: DEFAULT_MESSAGES[ERROR_CODES.INTERNAL_ERROR]
    }
  };
}
