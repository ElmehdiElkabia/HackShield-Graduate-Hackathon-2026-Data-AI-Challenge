import type { ClaimResult, Evidence, InputFile } from "@/lib/ai/types";
import type { Row } from "./model";

export { sourceKey, sourcePart, fileOf, clauseOf } from "@/lib/analysis/refs";
import { clauseOf, fileOf } from "@/lib/analysis/refs";

export function assertionsFor(r: ClaimResult, evidenceId: string) {
  return r.assertions
    .map((a, i) => ({ ...a, index: i }))
    .filter((a) => a.evidence_ids.includes(evidenceId));
}

export const clausesOf = (r: ClaimResult) =>
  r.evidence_store.evidences.filter((e) => clauseOf(e) !== null);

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
