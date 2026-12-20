import { AppError, ERROR_CODES } from "./errors.js";

const DEFAULT_ALLOWED_PATHS = Object.freeze([
  "popup/popup.html",
  "options/options.html"
]);

/**
 * Accept only top-level V2 extension pages belonging to this extension.
 * Content scripts run in a tab and therefore have sender.tab set; they are
 * rejected here. Webpages cannot pass sender.id/sender.url checks. Unused
 * legacy V1 page paths are deliberately excluded from the default allowlist.
 */
export function isTrustedExtensionPageSender(
  sender,
  { runtimeId, extensionBaseUrl, allowedPaths = DEFAULT_ALLOWED_PATHS } = {}
) {
  if (!sender || typeof sender !== "object" || Array.isArray(sender)) {
    return false;
  }

  if (sender.tab) {
    return false;
  }

  if (typeof runtimeId !== "string" || runtimeId.length === 0) {
    return false;
  }

  if (sender.id !== runtimeId) {
    return false;
  }

  if (typeof extensionBaseUrl !== "string" || typeof sender.url !== "string") {
    return false;
  }

  if (
    typeof sender.frameId === "number" &&
    (!Number.isInteger(sender.frameId) || sender.frameId !== 0)
  ) {
    return false;
  }

  let baseUrl;
  let senderUrl;
  try {
    baseUrl = new URL(extensionBaseUrl);
    senderUrl = new URL(sender.url);
    if (!extensionBaseUrl.endsWith("/")) {
      baseUrl = new URL(`${extensionBaseUrl}/`);
    }
  } catch {
    return false;
  }

  if (
    senderUrl.protocol !== "moz-extension:" &&
    senderUrl.protocol !== "chrome-extension:"
  ) {
    return false;
  }

  // Compare protocol/host explicitly. URL.origin for extension schemes is
  // "null" in some engine implementations, which would make all extension
  // hosts appear identical.
  const extensionOrigin = `${baseUrl.protocol}//${baseUrl.host}`;
  if (
    senderUrl.protocol !== baseUrl.protocol ||
    senderUrl.host !== baseUrl.host ||
    senderUrl.username !== "" ||
    senderUrl.password !== ""
  ) {
    return false;
  }

  // Reject non-canonical URLs containing dot-segments or unusual encodings
  // that normalize into a trusted page path.
  if (senderUrl.href !== sender.url) {
    return false;
  }

  if (typeof sender.origin === "string" && sender.origin !== extensionOrigin) {
    return false;
  }

  if (!senderUrl.pathname.startsWith(baseUrl.pathname)) {
    return false;
  }

  const relativePath = senderUrl.pathname.slice(baseUrl.pathname.length);
  return allowedPaths.includes(relativePath);
}

export function assertTrustedSender(sender, options) {
  if (!isTrustedExtensionPageSender(sender, options)) {
    throw new AppError(ERROR_CODES.UNAUTHORIZED_SENDER);
  }
}
