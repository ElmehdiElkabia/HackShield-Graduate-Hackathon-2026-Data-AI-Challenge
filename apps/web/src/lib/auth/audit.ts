const SENSITIVE = /pass(word)?|hash|secret|token|cookie|credential|authorization|session|api[_-]?key|private/i;

export type AuditMetadata = Record<string, string | number | boolean | null>;

/**
 * Keeps only flat scalar metadata and drops any field whose name suggests a secret, so a caller
 * cannot accidentally persist a password, hash, token or cookie. Long strings are truncated.
 */
export function safeMetadata(input: Record<string, unknown>): AuditMetadata {
  const out: AuditMetadata = {};
  for (const [k, v] of Object.entries(input)) {
    if (SENSITIVE.test(k)) continue;
    if (v === null || typeof v === "number" || typeof v === "boolean") out[k] = v;
    else if (typeof v === "string") out[k] = v.slice(0, 200);
  }
  return out;
}
