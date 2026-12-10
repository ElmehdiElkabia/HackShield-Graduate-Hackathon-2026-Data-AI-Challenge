import type { ClaimResult } from "../ai/types.ts";
import { clauseOf, resolveSource } from "./refs.ts";
import type { SemanticMetrics } from "./semantic.ts";

export type CheckStatus = "pass" | "fail" | "not_verified" | "human_reviewed" | "not_available";
export type Check = { id: "schema" | "references" | "sources" | "semantic"; label: string; status: CheckStatus; detail: string };
export type FileAvailability = { file_id: string; available: boolean };

/**
 * Citation and source traceability for one analysis result. Three questions are kept apart:
 * 1. Do the cited IDs exist in the EvidenceStore? (reference existence)
 * 2. Can the analyst open the source each evidence item came from? (source availability)
 * 3. Does the evidence actually support the conclusion? (semantic support): never inferred here;
 *    only a recorded human review is reported, and even that applies to the decision, not each assertion.
 */
export function traceability(
  r: ClaimResult,
  opts: {
    schemaValid: boolean;
    schemaIssues?: string[];
    files?: FileAvailability[];
    review?: { decision: string; reviewer: string } | null;
    /** Per-assertion human assessments of this run (Task 11). Takes precedence over a decision-level review. */
    semantic?: SemanticMetrics;
  } = { schemaValid: true },
) {
  const ids = new Set(r.evidence_store.evidences.map((e) => e.evidence_id));
  const refs = r.assertions.flatMap((a) => a.evidence_ids);
  const missingRefs = [...new Set(refs.filter((id) => !ids.has(id)))];
  const clauseRefs = [...new Set(r.assertions.flatMap((a) => a.clause_ids))].map((id) => ({
    id,
    resolved: r.evidence_store.evidences.some((e) => clauseOf(e) === id),
  }));
  const cited = new Set(refs);
  const citations = {
    total: r.citations.length,
    missing: r.citations.filter((id) => !ids.has(id)),
    notUsedByAssertions: r.citations.filter((id) => !cited.has(id)),
    citedButNotListed: [...cited].filter((id) => !r.citations.includes(id)),
  };
  const unresolvedSources = r.evidence_store.evidences.flatMap((e) => {
    const s = resolveSource(r, e);
    return s.type === "unresolved" ? [{ evidence_id: e.evidence_id, source_ref: e.source_ref ?? null, reason: s.reason }] : [];
  });
  const unavailableFiles = r.inputs.filter((f) => opts.files && !opts.files.find((x) => x.file_id === f.file_id)?.available).map((f) => f.file_id);
  const refsOk = !missingRefs.length && clauseRefs.every((c) => c.resolved) && !citations.missing.length && !citations.citedButNotListed.length;
  const checks: Check[] = [
    {
      id: "schema",
      label: "Analysis schema validation",
      status: opts.schemaValid ? "pass" : "fail",
      detail: opts.schemaValid
        ? "The result matches the agreed response contract and the official EvidenceStore schema."
        : "The stored result does not match the contract: " + (opts.schemaIssues?.join("; ") || "unknown issue") + ".",
    },
    {
      id: "references",
      label: "Reference existence",
      status: refsOk ? "pass" : "fail",
      detail: refsOk
        ? `All ${refs.length} evidence references and ${clauseRefs.length} clause references resolve to EvidenceStore entries.`
        : `${missingRefs.length + clauseRefs.filter((c) => !c.resolved).length + citations.missing.length} cited IDs do not exist in the EvidenceStore.`,
    },
    {
      id: "sources",
      label: "Source availability",
      status: !opts.files ? "not_available" : unresolvedSources.length || unavailableFiles.length ? "fail" : "pass",
      detail: !opts.files
        ? "Stored source files are not linked to this result."
        : unresolvedSources.length || unavailableFiles.length
          ? `${unresolvedSources.length} evidence sources cannot be resolved; ${unavailableFiles.length} input files are not available for inspection.`
          : "Every evidence source resolves to an input file, the declaration or a contract document, and every input file can be opened.",
    },
    opts.semantic && opts.semantic.reviewed > 0
      ? {
          id: "semantic",
          label: "Semantic support (human)",
          status: opts.semantic.reviewed === opts.semantic.total && opts.semantic.supported === opts.semantic.total ? "pass" : opts.semantic.unsupported ? "fail" : "human_reviewed",
          detail: `${opts.semantic.reviewed} of ${opts.semantic.total} assertions assessed by a reviewer: ${opts.semantic.supported} supported, ${opts.semantic.insufficient} insufficient, ${opts.semantic.unsupported} unsupported, ${opts.semantic.unreviewed} unreviewed. Human judgement, not an automated accuracy measure.`,
        }
      : opts.review
      ? {
          id: "semantic",
          label: "Semantic support",
          status: "human_reviewed",
          detail: `${opts.review.reviewer} recorded "${opts.review.decision}" for this analysis. That review covers the decision as a whole, not each assertion.`,
        }
      : {
          id: "semantic",
          label: "Semantic support",
          status: "not_verified",
          detail: "An existing evidence ID does not prove the conclusion it is cited for. No reviewer has assessed this analysis yet.",
        },
  ];
  return {
    assertions: r.assertions.length,
    evidenceReferences: refs.length,
    existingReferences: refs.filter((id) => ids.has(id)).length,
    missingReferences: missingRefs,
    clauseReferences: clauseRefs,
    citations,
    unresolvedSources,
    unavailableFiles,
    checks,
  };
}
export type Traceability = ReturnType<typeof traceability>;
