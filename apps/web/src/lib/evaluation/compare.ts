import type { ClaimResult } from "../ai/types.ts";
import { clauseOf, resolveSource } from "../analysis/refs.ts";
import { traceability } from "../analysis/traceability.ts";
import type { Label } from "./dataset.ts";

/**
 * Scores one finished analysis result against its label. Pure: the result is the engine's output as
 * persisted on the AnalysisRun, the label comes from the dataset and is never part of the input.
 * Structural citation checks are computed here; semantic support is never inferred (it comes only
 * from human assertion assessments, aggregated elsewhere).
 */

/** A percentage-point delta is meaningful only for matching case sets and known matching provenance. */
export function comparableRuns(
  current: { provenance: string; caseIds: string[] },
  previous: { provenance: string; caseIds: string[] },
) {
  return current.provenance !== "UNKNOWN" && current.provenance === previous.provenance &&
    current.caseIds.length === previous.caseIds.length &&
    current.caseIds.every(id => previous.caseIds.includes(id));
}

/** Clause IDs a result actually cites: on assertions, or through evidence an assertion references. */
export function citedClauses(r: ClaimResult) {
  const cited = new Set(r.assertions.flatMap((a) => a.clause_ids));
  const used = new Set(r.assertions.flatMap((a) => a.evidence_ids));
  for (const e of r.evidence_store.evidences) {
    const c = clauseOf(e);
    if (c && used.has(e.evidence_id)) cited.add(c);
  }
  return cited;
}

export type CaseScore = {
  actual: {
    decision: ClaimResult["decision"];
    route: ClaimResult["route"];
    fraud_risk: ClaimResult["fraud_risk"];
    fraud_score: number;
    fraud_signals: string[];
    confidence: number;
    needs_human_review: boolean;
    eligible_amount_eur: number | null;
    citations: string[];
    produced_by: string;
  };
  decisionCorrect: boolean;
  routeCorrect: boolean;
  riskCorrect: boolean;
  requiredClauses: { required: string[]; cited: string[]; missing: string[] };
  evidence: {
    items: number;
    /** Evidence IDs referenced by assertions, and how many exist in the EvidenceStore. */
    references: number;
    existingReferences: number;
    missingReferences: string[];
    /** Clause IDs cited by assertions, and how many are clauses of the supplied contract. */
    clauseReferences: number;
    contractClauseReferences: number;
    unknownClauses: string[];
    /** Evidence items whose source_ref resolves to an input file, the declaration or a contract. */
    sources: number;
    resolvedSources: number;
    /** Top-level citations and the ones that do not exist in the EvidenceStore. */
    citations: number;
    missingCitations: string[];
    /** A coverage decision (covered / not_covered) without at least one valid, fully resolving citation. */
    decisionWithoutValidCitation: boolean;
    /** The engine itself rejected an unsupported decision (error code citation_invalid). */
    rejectedByCitationCheck: boolean;
  };
  timings: { total: number; stages: Record<string, number> };
  errorCodes: string[];
};

export function scoreCase(label: Label, r: ClaimResult, contract: readonly string[]): CaseScore {
  const t = traceability(r, { schemaValid: true });
  const cited = citedClauses(r);
  const assertionClauses = [...new Set(r.assertions.flatMap((a) => a.clause_ids))];
  const validCitations = r.citations.filter((id) => r.evidence_store.evidences.some((e) => e.evidence_id === id));
  const decisive = r.decision !== "undetermined";
  const resolved = r.evidence_store.evidences.filter((e) => resolveSource(r, e).type !== "unresolved").length;
  const stages = Object.fromEntries(Object.entries(r.timings_ms).filter(([k, v]) => k !== "total" && typeof v === "number")) as Record<string, number>;
  return {
    actual: {
      decision: r.decision,
      route: r.route,
      fraud_risk: r.fraud_risk,
      fraud_score: r.fraud_score,
      fraud_signals: r.fraud_signals,
      confidence: r.confidence,
      needs_human_review: r.needs_human_review,
      eligible_amount_eur: r.eligible_amount_eur,
      citations: r.citations,
      produced_by: r.produced_by,
    },
    decisionCorrect: r.decision === label.coverage_decision,
    routeCorrect: r.route === label.route,
    riskCorrect: r.fraud_risk === label.fraud_risk,
    requiredClauses: {
      required: label.required_citations,
      cited: [...cited].sort(),
      missing: label.required_citations.filter((c) => !cited.has(c)),
    },
    evidence: {
      items: r.evidence_store.evidences.length,
      references: t.evidenceReferences,
      existingReferences: t.existingReferences,
      missingReferences: t.missingReferences,
      clauseReferences: assertionClauses.length,
      contractClauseReferences: assertionClauses.filter((c) => contract.includes(c)).length,
      unknownClauses: assertionClauses.filter((c) => !contract.includes(c)),
      sources: r.evidence_store.evidences.length,
      resolvedSources: resolved,
      citations: r.citations.length,
      missingCitations: t.citations.missing,
      decisionWithoutValidCitation: decisive && (validCitations.length === 0 || t.missingReferences.length > 0 || t.citations.missing.length > 0),
      rejectedByCitationCheck: r.errors.some((e) => e.code === "citation_invalid"),
    },
    timings: { total: r.timings_ms.total, stages },
    errorCodes: r.errors.map((e) => e.code),
  };
}

/** The decision summary format of RESULTS_EXPECTATIONS.md, built from an actual result (never from a label). */
export function decisionSummary(r: ClaimResult, claimId: string) {
  return {
    claim_id: claimId,
    decision: r.decision,
    route: r.route,
    fraud_score: r.fraud_score,
    fraud_signals: r.fraud_signals,
    eligible_amount_eur: r.eligible_amount_eur,
    citations: r.citations,
    confidence: r.confidence,
    needs_human_review: r.needs_human_review,
    explanation: r.explanation,
  };
}
