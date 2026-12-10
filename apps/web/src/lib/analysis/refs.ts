import type { ClaimResult, Evidence, InputFile } from "../ai/types.ts";

/**
 * Reference helpers for the official result contract (API_README). A `source_ref` is
 * "<source>#<part>": a file ID (f1…), "claim" for the declaration, or a contract document.
 * Nothing here interprets free text.
 */
export const sourceKey = (e: Evidence) => e.source_ref?.split("#")[0] || null;
export const sourcePart = (e: Evidence) => e.source_ref?.split("#").slice(1).join("#") || null;
export const isFileKey = (key: string | null) => !!key && /^f\d+$/.test(key);

/** Clause ID from structured attributes, else from a "#C-0x" contract source reference. */
export function clauseOf(e: Evidence): string | null {
  const a = e.attributes?.clause_id;
  if (typeof a === "string") return a;
  const part = sourcePart(e);
  return e.source_type === "contract" && part && /^C-\d+$/i.test(part) ? part.toUpperCase() : null;
}

export function fileOf(r: ClaimResult, e: Evidence): InputFile | undefined {
  const key = sourceKey(e);
  return r.inputs.find((f) => f.file_id === key || f.evidence_ids.includes(e.evidence_id));
}

export type SourceResolution =
  | { type: "file"; file: InputFile }
  | { type: "declaration"; part: string | null }
  | { type: "contract"; document: string; part: string | null }
  | { type: "unresolved"; key: string | null; reason: string };

/** Where an evidence item came from, or why that cannot be determined from the result. */
export function resolveSource(r: ClaimResult, e: Evidence): SourceResolution {
  const key = sourceKey(e);
  const file = fileOf(r, e);
  if (file) return { type: "file", file };
  if (isFileKey(key)) return { type: "unresolved", key, reason: `${key} is not among the analysed input files` };
  if (key === "claim") return { type: "declaration", part: sourcePart(e) };
  if (e.source_type === "contract" && key) return { type: "contract", document: key, part: sourcePart(e) };
  if (!key) return { type: "unresolved", key: null, reason: "the evidence has no source reference" };
  return { type: "unresolved", key, reason: `"${key}" does not identify an input file, the declaration or a contract` };
}

/** Evidence IDs mentioned verbatim in a free-text signal or issue (an explicit reference, not inference). */
export function mentionedEvidence(text: string, ids: Iterable<string>) {
  return [...ids].filter((id) => id.length > 2 && text.includes(id));
}
