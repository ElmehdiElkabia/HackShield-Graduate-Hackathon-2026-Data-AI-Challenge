import type { CaseScore } from "./compare.ts";
import { DECISIONS, ROUTES, type Label } from "./dataset.ts";

/**
 * Benchmark metrics. Every rate carries its numerator, denominator and the basis of the count, so a
 * number is never shown without what it was computed over. Rules:
 * - Failed or unavailable cases are never dropped. "Over all cases" metrics count them as not
 *   correct; "over completed analyses" variants exist only beside them, with their own denominator.
 * - A rate with a zero denominator is null ("not measurable"), never 0 or 100 %.
 * - Nothing here distinguishes mock from live results: callers label every metric with the run's
 *   provenance, and mock runs are presented as integration checks, not accuracy.
 */
export type Rate = { n: number; d: number; value: number | null; basis: string };
export const rate = (n: number, d: number, basis: string): Rate => ({ n, d, value: d ? n / d : null, basis });

export type CaseInput = {
  caseId: string;
  label: Label;
  status: "SUCCEEDED" | "FAILED";
  score: CaseScore | null;
  /** Runner-measured end-to-end time (submission to terminal job state), when the job reached one. */
  wallMs: number | null;
  errorCode?: string | null;
  /** Engine steps reported as failed in the job progress, for per-agent failure counts. */
  failedSteps?: string[];
};

/** Nearest-rank percentile (p in 0..100) of a non-empty sample; null for an empty one. */
export function percentile(values: number[], p: number) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];
}
export function latencyStats(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  return {
    n: values.length,
    mean: values.length ? Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(3)) : null,
    median: values.length ? Number(median.toFixed(3)) : null,
    p95: percentile(values, 95),
    min: values.length ? Math.min(...values) : null,
    max: values.length ? Math.max(...values) : null,
  };
}

/** Rows = expected class, columns = actual class plus "failed" (no result). */
export function confusion<C extends string>(classes: readonly C[], pairs: { expected: C; actual: C | null }[]) {
  const columns = [...classes, "failed"] as const;
  const matrix = classes.map((e) => columns.map((a) => pairs.filter((p) => p.expected === e && (p.actual ?? "failed") === a).length));
  return { rows: [...classes], columns: [...columns], matrix, n: pairs.length };
}

/** Precision, recall and F1 for one positive class; null where the denominator is zero. */
export function binary(tp: number, fp: number, fn: number, tn: number, basis: string) {
  const precision = rate(tp, tp + fp, basis),
    recall = rate(tp, tp + fn, basis);
  const f1Denominator = 2 * tp + fp + fn;
  const f1 = f1Denominator ? 2 * tp / f1Denominator : null;
  return { tp, fp, fn, tn, precision, recall, f1 };
}

export function computeMetrics(cases: CaseInput[]) {
  const total = cases.length;
  const done = cases.filter((c): c is CaseInput & { score: CaseScore } => c.status === "SUCCEEDED" && !!c.score);
  const failed = cases.filter((c) => !(c.status === "SUCCEEDED" && c.score));
  const ALL = `over all ${total} labelled cases; failed cases count as not correct`;
  const DONE = `over ${done.length} completed analyses`;

  const correct = (k: "decisionCorrect" | "routeCorrect" | "riskCorrect") => done.filter((c) => c.score[k]).length;
  const perRoute = ROUTES.map((r) => {
    const predicted = done.filter((c) => c.score.actual.route === r).length;
    const expected = cases.filter((c) => c.label.route === r).length;
    const tp = done.filter((c) => c.score.actual.route === r && c.label.route === r).length;
    return {
      route: r,
      predicted,
      expected,
      truePositives: tp,
      precision: rate(tp, predicted, `cases routed ${r} that were expected ${r}`),
      recall: rate(tp, expected, `cases expected ${r} that were routed ${r}; failed cases count as missed`),
    };
  });

  // Fraud-review routing (synthetic expected routes), always available when labels exist.
  const fraudExpected = (c: CaseInput) => c.label.route === "fraud_review";
  const fraudRouted = (c: CaseInput) => c.status === "SUCCEEDED" && c.score?.actual.route === "fraud_review";
  const tp = cases.filter((c) => fraudExpected(c) && fraudRouted(c));
  const fp = cases.filter((c) => !fraudExpected(c) && fraudRouted(c));
  const fn = cases.filter((c) => fraudExpected(c) && !fraudRouted(c));
  const tn = cases.filter((c) => !fraudExpected(c) && c.status === "SUCCEEDED" && !fraudRouted(c));
  const fraudRouting = {
    ...binary(tp.length, fp.length, fn.length, tn.length, "fraud_review route vs the expected route; failed cases count as not routed"),
    falsePositives: fp.map((c) => c.caseId),
    falseNegatives: fn.map((c) => c.caseId),
    excludedFailed: failed.filter((c) => !fraudExpected(c)).map((c) => c.caseId),
    basis: "Agreement of the fraud-review route with the synthetic expected route. These labels are expected review outcomes, not verified fraud.",
  };

  // Verified fraud labels exist only if every case carries one; otherwise the metric is unavailable.
  const verifiedLabelled = cases.filter((c) => typeof c.label.verified_fraud === "boolean");
  const verifiedFraud =
    verifiedLabelled.length && verifiedLabelled.length === total
      ? (() => {
          const v = (c: CaseInput) => c.label.verified_fraud === true;
          const vtp = cases.filter((c) => v(c) && fraudRouted(c)),
            vfp = cases.filter((c) => !v(c) && fraudRouted(c)),
            vfn = cases.filter((c) => v(c) && !fraudRouted(c)),
            vtn = cases.filter((c) => !v(c) && c.status === "SUCCEEDED" && !fraudRouted(c));
          return {
            available: true as const,
            ...binary(vtp.length, vfp.length, vfn.length, vtn.length, "fraud_review route vs verified fraud labels"),
            falsePositives: vfp.map((c) => c.caseId),
            falseNegatives: vfn.map((c) => c.caseId),
          };
        })()
      : {
          available: false as const,
          reason: verifiedLabelled.length
            ? `Only ${verifiedLabelled.length} of ${total} cases carry a verified fraud label.`
            : "No case carries a verified fraud label, so fraud detection accuracy cannot be measured. Fraud-review routing is reported instead.",
        };

  const scores = done.map((c) => ({ caseId: c.caseId, score: c.score.actual.fraud_score, route: c.score.actual.route, expectedRoute: c.label.route }));
  const routedScores = scores.filter((s) => s.route === "fraud_review").map((s) => s.score);
  const otherScores = scores.filter((s) => s.route !== "fraud_review").map((s) => s.score);
  const threshold = {
    lowestFraudRouted: routedScores.length ? Math.min(...routedScores) : null,
    highestNotFraudRouted: otherScores.length ? Math.max(...otherScores) : null,
    /** Whether a single score threshold separates the observed fraud-review routes from the others. */
    separable: routedScores.length && otherScores.length ? Math.min(...routedScores) > Math.max(...otherScores) : null,
    basis: "Observed scores and routes only; the engine's actual threshold is not part of the contract.",
  };

  const sum = (f: (s: CaseScore) => number) => done.reduce((a, c) => a + f(c.score), 0);
  const requiredTotal = cases.reduce((a, c) => a + c.label.required_citations.length, 0);
  const requiredFound = done.reduce((a, c) => a + c.score.requiredClauses.required.length - c.score.requiredClauses.missing.length, 0);
  const decisive = done.filter((c) => c.score.actual.decision !== "undetermined");

  const engine = done.map((c) => c.score.timings.total);
  const stageNames = [...new Set(done.flatMap((c) => Object.keys(c.score.timings.stages)))].sort();
  const stepFailures: Record<string, number> = {};
  for (const c of cases) for (const s of c.failedSteps ?? []) stepFailures[s] = (stepFailures[s] ?? 0) + 1;
  const errorCodes: Record<string, number> = {};
  for (const c of done) for (const code of c.score.errorCodes) errorCodes[code] = (errorCodes[code] ?? 0) + 1;
  const failureCodes: Record<string, number> = {};
  for (const c of failed) failureCodes[c.errorCode ?? "unknown"] = (failureCodes[c.errorCode ?? "unknown"] ?? 0) + 1;

  return {
    counts: { total, succeeded: done.length, failed: failed.length, failedCases: failed.map((c) => ({ caseId: c.caseId, errorCode: c.errorCode ?? null })) },
    execution: {
      successRate: rate(done.length, total, "completed analyses with a contract-valid result, over all cases"),
      failureRate: rate(failed.length, total, "cases without a valid result (engine failure, timeout, invalid result), over all cases"),
      failureCodes,
    },
    decision: {
      correct: correct("decisionCorrect"),
      incorrect: done.length - correct("decisionCorrect"),
      unavailable: failed.length,
      accuracy: rate(correct("decisionCorrect"), total, ALL),
      accuracyCompleted: rate(correct("decisionCorrect"), done.length, DONE),
      confusion: confusion(DECISIONS, cases.map((c) => ({ expected: c.label.coverage_decision, actual: c.score && c.status === "SUCCEEDED" ? c.score.actual.decision : null }))),
      abstentionRate: rate(done.filter((c) => c.score.actual.decision === "undetermined").length, done.length, `undetermined decisions ${DONE}`),
    },
    routing: {
      correct: correct("routeCorrect"),
      incorrect: done.length - correct("routeCorrect"),
      unavailable: failed.length,
      accuracy: rate(correct("routeCorrect"), total, ALL),
      accuracyCompleted: rate(correct("routeCorrect"), done.length, DONE),
      perRoute,
      reviewRate: rate(done.filter((c) => c.score.actual.route !== "automatic").length, done.length, `human or fraud review routes ${DONE}`),
      confusion: confusion(ROUTES, cases.map((c) => ({ expected: c.label.route, actual: c.score && c.status === "SUCCEEDED" ? c.score.actual.route : null }))),
    },
    fraud: {
      riskAccuracy: rate(correct("riskCorrect"), total, `fraud risk level equal to the expected level, ${ALL}`),
      routing: fraudRouting,
      verified: verifiedFraud,
      scores,
      threshold,
    },
    evidence: {
      schemaValid: rate(done.length, total, "results passing the response contract and EvidenceStore schema, over all cases (invalid results are rejected before scoring and count as failed)"),
      evidenceItems: { total: sum((s) => s.evidence.items), meanPerCase: done.length ? sum((s) => s.evidence.items) / done.length : null },
      referenceExistence: rate(sum((s) => s.evidence.existingReferences), sum((s) => s.evidence.references), "evidence IDs referenced by assertions that exist in the EvidenceStore"),
      citationExistence: rate(sum((s) => s.evidence.citations - s.evidence.missingCitations.length), sum((s) => s.evidence.citations), "top-level citations that exist in the EvidenceStore"),
      clauseValidity: rate(sum((s) => s.evidence.contractClauseReferences), sum((s) => s.evidence.clauseReferences), "clause IDs cited by assertions that exist in the supplied contract"),
      sourceResolution: rate(sum((s) => s.evidence.resolvedSources), sum((s) => s.evidence.sources), "evidence items whose source resolves to an input file, the declaration or a contract"),
      requiredClauseRetrieval: rate(requiredFound, requiredTotal, "required clauses cited, over the required clauses of all cases (failed cases count as not cited)"),
      decisionsWithoutValidCitation: rate(decisive.filter((c) => c.score.evidence.decisionWithoutValidCitation).length, decisive.length, "coverage decisions without a fully resolving citation, over coverage decisions made (target: 0)"),
      rejectedByCitationCheck: done.filter((c) => c.score.evidence.rejectedByCitationCheck).length,
      missingReferences: done.flatMap((c) => c.score.evidence.missingReferences.map((id) => ({ caseId: c.caseId, id }))),
      errorCodes,
    },
    performance: {
      endToEnd: { ...latencyStats(cases.map((c) => c.wallMs).filter((v): v is number => typeof v === "number")), basis: "runner wall-clock from submission to a terminal job state" },
      engine: { ...latencyStats(engine), basis: "engine-reported timings_ms.total of completed analyses" },
      stages: stageNames.map((s) => ({ stage: s, ...latencyStats(done.map((c) => c.score.timings.stages[s]).filter((v): v is number => typeof v === "number")) })),
      stepFailures,
      coldWarm: { available: false as const, reason: "The analysis contract does not report whether a run was cached or warm." },
    },
  };
}
export type BenchmarkMetrics = ReturnType<typeof computeMetrics>;
