import type { ClaimResult, Evidence, InputFile } from "@/lib/ai/types";
import type { Row } from "./model";

/** The part of `source_ref` before "#": a file id (f1), "claim", a policy id or a contract document. */
export const sourceKey = (e: Evidence) => e.source_ref?.split("#")[0] ?? null;
export const sourcePart = (e: Evidence) => e.source_ref?.split("#").slice(1).join("#") || null;

export function fileOf(r: ClaimResult, e: Evidence): InputFile | undefined {
  const key = sourceKey(e);
  return r.inputs.find((f) => f.file_id === key || f.evidence_ids.includes(e.evidence_id));
}

/** Clause id from structured attributes, else from a "#C-0x" source reference. */
export function clauseOf(e: Evidence): string | null {
  const a = e.attributes?.clause_id;
  if (typeof a === "string") return a;
  const part = sourcePart(e);
  return e.source_type === "contract" && part && /^C-\d+$/i.test(part) ? part.toUpperCase() : null;
}

export function assertionsFor(r: ClaimResult, evidenceId: string) {
  return r.assertions
    .map((a, i) => ({ ...a, index: i }))
    .filter((a) => a.evidence_ids.includes(evidenceId));
}

export const clausesOf = (r: ClaimResult) =>
  r.evidence_store.evidences.filter((e) => clauseOf(e) !== null);

export type Comparison = {
  field: "Amount" | "Date";
  declared: string | number;
  extracted: string | number;
  evidence: Evidence;
  differs: boolean;
};

/**
 * Declared-versus-extracted pairs. Only built when an extracted evidence item carries a structured
 * value (`amount_eur`, or an attribute ending in `_date`) from a non-form source. Nothing is inferred
 * from free text.
 */
export function comparisons(row: Row): Comparison[] {
  const r = row.result;
  if (!r) return [];
  const out: Comparison[] = [];
  for (const e of r.evidence_store.evidences) {
    if (e.source_type === "form" || !e.attributes) continue;
    const amount = e.attributes.amount_eur;
    if (typeof amount === "number" && row.claim.estimated_amount_eur != null)
      out.push({
        field: "Amount",
        declared: row.claim.estimated_amount_eur,
        extracted: amount,
        evidence: e,
        differs: Math.abs(amount - row.claim.estimated_amount_eur) > 0.005,
      });
    for (const [k, v] of Object.entries(e.attributes))
      if (k.endsWith("_date") && typeof v === "string")
        out.push({
          field: "Date",
          declared: row.claim.incident.date,
          extracted: v,
          evidence: e,
          differs: v !== row.claim.incident.date,
        });
  }
  return out;
}

export type EvidenceEntry = { evidence: Evidence; row: Row; result: ClaimResult; file?: InputFile };
export function allEvidence(rows: Row[]): EvidenceEntry[] {
  return rows.flatMap((row) =>
    row.result
      ? row.result.evidence_store.evidences.map((evidence) => ({
          evidence,
          row,
          result: row.result!,
          file: fileOf(row.result!, evidence),
        }))
      : [],
  );
}

/**
 * Preview of an analysed file: the authorized stored copy the analysis used, or for the unsaved
 * synthetic fixtures the bundled sample. Rendered only through <img> or links, never inlined.
 */
export const previewUrl = (row: Row, filename: string) =>
  row.fileUrls?.[filename] ?? (row.originals?.includes(filename) ? "/sample/" + encodeURIComponent(filename) : null);

export const isImage = (name: string) => /\.(png|jpe?g|webp|svg)$/i.test(name);

export const bytes = (n: number) =>
  n < 1024 ? n + " B" : n < 1048576 ? (n / 1024).toFixed(1) + " KB" : (n / 1048576).toFixed(1) + " MB";

export const sourceTypes = ["form", "image", "pdf", "audio", "contract"] as const;
