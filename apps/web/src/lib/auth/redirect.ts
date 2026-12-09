export const DEFAULT_AFTER_LOGIN = "/dashboard";

/**
 * Returns a same-origin path safe to redirect to after sign-in, or the default.
 * Rejects absolute URLs, protocol-relative and backslash tricks, control characters, encoded
 * slashes that browsers normalise, and auth/API routes.
 */
export function safeReturnTo(value: unknown, fallback = DEFAULT_AFTER_LOGIN): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 512) return fallback;
  if (!value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return fallback;
  // Control characters, whitespace and backslashes can be rewritten into another origin.
  if (/[\u0000- \u007f\\]/.test(value)) return fallback;
  let decoded = value;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return fallback;
  }
  if (decoded.startsWith("//") || decoded.startsWith("/\\") || /[\u0000-\u001f\\]/.test(decoded)) return fallback;
  let url: URL;
  try {
    url = new URL(value, "http://vericlaim.invalid");
  } catch {
    return fallback;
  }
  if (url.origin !== "http://vericlaim.invalid") return fallback;
  if (url.pathname === "/login" || url.pathname.startsWith("/api/")) return fallback;
  return url.pathname + url.search + url.hash;
}
