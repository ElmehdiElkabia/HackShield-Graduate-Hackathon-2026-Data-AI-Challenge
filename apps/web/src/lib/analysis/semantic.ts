import type { ClaimResult } from "../ai/types.ts";
import { clauseOf } from "./refs.ts";

/**
 * Human review rules over one immutable analysis result. Pure: shared by the server (which enforces
 * them) and the UI (which explains them). Nothing here judges evidence automatically; semantic
 * support exists only where a person recorded it.
 */
export type Verdict = "SUPPORTED" | "UNSUPPORTED" | "INSUFFICIENT_EVIDENCE";
export type Outcome = "CONFIRM_COVERAGE" | "DECLINE_COVERAGE" | "REQUEST_EVIDENCE" | "ESCALATE" | "KEEP_UNDETERMINED";
export type HumanDecision = "CONFIRM_COVERAGE" | "DECLINE_COVERAGE" | "UNDETERMINED";

export const MIN_JUSTIFICATION = 10;
export const needsJustification = (v: Verdict) => v !== "SUPPORTED";

/** Semantic support counts from human assessments only. Unreviewed assertions are never counted as supported. */
export function semanticMetrics(total: number, current: { index: number; verdict: Verdict }[]) {
  const latest = new Map<number, Verdict>();
  for (const c of current) if (c.index >= 0 && c.index < total) latest.set(c.index, c.verdict);
  const count = (v: Verdict) => [...latest.values()].filter((x) => x === v).length;
  const reviewed = latest.size;
  const pct = (n: number) => (total ? Math.round((1000 * n) / total) / 10 : 0);
  return {
    total,
    reviewed,
    unreviewed: total - reviewed,
    supported: count("SUPPORTED"),
    unsupported: count("UNSUPPORTED"),
    insufficient: count("INSUFFICIENT_EVIDENCE"),
    percent: { reviewed: pct(reviewed), supported: pct(count("SUPPORTED")), unsupported: pct(count("UNSUPPORTED")), insufficient: pct(count("INSUFFICIENT_EVIDENCE")) },
    /** Basis of these numbers, shown with them. */
    basis: "Human assessments of this analysis run; not an automated accuracy measurement.",
  };
}
export type SemanticMetrics = ReturnType<typeof semanticMetrics>;

/** Problems with an assertion assessment, or [] when it may be saved. */
export function checkAssessment(r: ClaimResult, input: { index: number; verdict: Verdict; justification?: string | null; evidenceIds: string[] }) {
  const errors: string[] = [];
  const a = r.assertions[input.index];
  if (!a) return ["The assertion does not belong to this analysis run."];
  const ids = new Set(r.evidence_store.evidences.map((e) => e.evidence_id));
  const unknown = input.evidenceIds.filter((id) => !ids.has(id));
  if (unknown.length) errors.push("Unknown evidence IDs for this run: " + unknown.join(", ") + ".");
  if (new Set(input.evidenceIds).size !== input.evidenceIds.length) errors.push("Evidence IDs are repeated.");
  if (input.verdict === "SUPPORTED" && !input.evidenceIds.length) errors.push("A supported assertion must name the evidence that supports it.");
  if (needsJustification(input.verdict) && (input.justification ?? "").trim().length < MIN_JUSTIFICATION)
    errors.push(`Explain why (at least ${MIN_JUSTIFICATION} characters).`);
  return errors;
}

export const humanDecisionOf = (o: Outcome): HumanDecision | null =>
  o === "CONFIRM_COVERAGE" ? "CONFIRM_COVERAGE" : o === "DECLINE_COVERAGE" ? "DECLINE_COVERAGE" : o === "KEEP_UNDETERMINED" ? "UNDETERMINED" : null;
const aiAs: Record<string, HumanDecision> = { covered: "CONFIRM_COVERAGE", not_covered: "DECLINE_COVERAGE", undetermined: "UNDETERMINED" };
/** True when a human coverage decision differs from the engine's. */
export const isOverride = (aiDecision: string, human: HumanDecision | null) => !!human && aiAs[aiDecision] !== human;

/** Structural problems that block confirming coverage (missing citations, unresolved clauses). */
export function structuralProblems(r: ClaimResult) {
  const ids = new Set(r.evidence_store.evidences.map((e) => e.evidence_id));
  const missing = [...new Set(r.assertions.flatMap((a) => a.evidence_ids).filter((id) => !ids.has(id)))];
  const clauses = [...new Set(r.assertions.flatMap((a) => a.clause_ids))].filter((c) => !r.evidence_store.evidences.some((e) => clauseOf(e) === c));
  return [...missing.map((m) => "Cited evidence " + m + " is missing."), ...clauses.map((c) => "Cited clause " + c + " is missing.")];
}

/** Problems with a review outcome, or [] when it may be recorded. */
export function checkOutcome(
  r: ClaimResult,
  input: { outcome: Outcome; justification: string; evidenceIds: string[]; clauseIds: string[] },
  verdicts: { index: number; verdict: Verdict }[],
) {
  const errors: string[] = [];
  if (input.justification.trim().length < MIN_JUSTIFICATION) errors.push(`A justification of at least ${MIN_JUSTIFICATION} characters is required.`);
  const ids = new Set(r.evidence_store.evidences.map((e) => e.evidence_id));
  const unknown = input.evidenceIds.filter((id) => !ids.has(id));
  if (unknown.length) errors.push("Unknown evidence IDs for this run: " + unknown.join(", ") + ".");
  const known = new Set(r.evidence_store.evidences.map(clauseOf).filter(Boolean));
  const badClauses = input.clauseIds.filter((c) => !known.has(c));
  if (badClauses.length) errors.push("Clauses not in this run's contract evidence: " + badClauses.join(", ") + ".");
  if (input.outcome === "CONFIRM_COVERAGE" || input.outcome === "DECLINE_COVERAGE") {
    if (!input.evidenceIds.length) errors.push("A coverage decision must cite at least one evidence item.");
    if (!input.clauseIds.length) errors.push("A coverage decision must cite at least one contract clause.");
  }
  if (input.outcome === "CONFIRM_COVERAGE") {
    // No approval on missing or unverified evidence.
    errors.push(...structuralProblems(r));
    const m = semanticMetrics(r.assertions.length, verdicts);
    if (m.unreviewed) errors.push(`${m.unreviewed} assertion(s) are not reviewed yet.`);
    if (m.unsupported || m.insufficient) errors.push("Coverage cannot be confirmed while assertions are assessed unsupported or insufficient.");
    const unusable = r.inputs.filter((f) => f.status === "unreadable");
    if (unusable.length) errors.push("Unreadable files: " + unusable.map((f) => f.file_id).join(", ") + ". Request the evidence again.");
  }
  return errors;
}

/** Letter review rules: an approved letter must match a final human decision. */
export function checkLetter(
  input: { status: "REVIEWED" | "REQUIRES_REVISION"; text: string },
  ctx: { aiLetter: string; aiDecision: string; humanDecision: HumanDecision | null },
) {
  const errors: string[] = [];
  if (input.text.trim().length < 20) errors.push("The reviewed letter is too short.");
  if (input.status === "REVIEWED") {
    if (!ctx.humanDecision || ctx.humanDecision === "UNDETERMINED") errors.push("Record a final coverage decision before approving the letter.");
    else if (isOverride(ctx.aiDecision, ctx.humanDecision) && input.text.trim() === ctx.aiLetter.trim())
      errors.push("The human decision differs from the AI decision: revise the AI draft before approving it.");
  }
  return errors;
}

/** Annotation targets inside one result: an evidence ID, issue:N, signal:N or comparison:<topic>. */
export function checkTarget(r: ClaimResult, type: "EVIDENCE" | "CONSISTENCY_ISSUE" | "FRAUD_SIGNAL" | "COMPARISON", target: string) {
  if (type === "EVIDENCE") return r.evidence_store.evidences.some((e) => e.evidence_id === target);
  const m = /^(issue|signal|comparison):([a-z_0-9]+)$/.exec(target);
  if (!m) return false;
  if (type === "CONSISTENCY_ISSUE") return m[1] === "issue" && Number(m[2]) < r.evidence_store.consistency.issues.length;
  if (type === "FRAUD_SIGNAL") return m[1] === "signal" && Number(m[2]) < r.fraud_signals.length;
  return m[1] === "comparison" && ["amount", "date", "component", "policy_period"].includes(m[2]);
}

export const checkAnnotationBody = (body: string) => (body.trim().length < 3 ? ["An annotation needs at least 3 characters."] : []);
