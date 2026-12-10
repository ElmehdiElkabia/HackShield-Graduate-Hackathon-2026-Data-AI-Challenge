import type { getBenchmark } from "./runner.ts";

const csvCell = (v: unknown) => {
  const s = v == null ? "" : Array.isArray(v) ? v.join(" ") : String(v);
  // Neutralize spreadsheet formulas and quote every cell.
  return '"' + (/^[=+\-@\t\r]/.test(s) ? "'" + s : s).replace(/"/g, '""') + '"';
};

export function formatBenchmark(b: Awaited<ReturnType<typeof getBenchmark>>, format: "json" | "csv", generatedAt: string) {
  const id = b.run.id;
  if (format === "csv") {
    const head = ["case_id", "status", "provenance", "expected_decision", "actual_decision", "decision_correct", "expected_route", "actual_route", "route_correct", "expected_fraud_risk", "actual_fraud_risk", "fraud_score", "required_clauses", "missing_required_clauses", "evidence_items", "missing_references", "engine_ms", "end_to_end_ms", "error_code", "claim_reference", "analysis_run_id"];
    const lines = b.cases.map((c) => {
      const o = c.outcome && "actual" in c.outcome ? c.outcome : null;
      return [
        c.caseId, c.status, b.run.provenance, c.expected.coverage_decision, o?.actual.decision, o?.decisionCorrect, c.expected.route, o?.actual.route, o?.routeCorrect,
        c.expected.fraud_risk, o?.actual.fraud_risk, o?.actual.fraud_score, c.expected.required_citations, o?.requiredClauses.missing, o?.evidence.items,
        o?.evidence.missingReferences, o?.timings.total, c.wallMs, c.errorCode, c.claimReference, c.analysisRunId,
      ].map(csvCell).join(",");
    });
    return { body: [head.join(","), ...lines].join("\r\n") + "\r\n", type: "text/csv; charset=utf-8", name: `benchmark-${id.slice(0, 8)}.csv` };
  }
  const report = {
    format: "vericlaim-benchmark-report/1",
    generated_at: generatedAt,
    notice: "Synthetic hackathon prototype output. " + (b.run.provenance === "MOCK" ? "Mock engine: workflow validation only, not AI accuracy." : b.run.provenance === "UNKNOWN" ? "Engine provenance unconfirmed." : ""),
    benchmark: { id: b.run.id, status: b.run.status, provenance: b.run.provenance, engine_mode: b.run.engineMode, engine_config: b.run.engineConfig, app_version: b.run.appVersion, model_version: b.run.modelVersion, started_at: b.run.startedAt, finished_at: b.run.finishedAt, duration_ms: b.run.durationMs, concurrency: b.run.concurrency },
    dataset: b.run.dataset,
    cases: b.cases.map((c) => ({
      case_id: c.caseId,
      status: c.status,
      expected: c.expected,
      actual: c.outcome && "actual" in c.outcome ? c.outcome.actual : null,
      pass: c.outcome && "actual" in c.outcome ? c.outcome.decisionCorrect && c.outcome.routeCorrect && c.outcome.riskCorrect && !c.outcome.requiredClauses.missing.length : false,
      scoring: c.outcome,
      end_to_end_ms: c.wallMs,
      error: c.errorCode ? { code: c.errorCode, message: c.errorMessage } : null,
      claim_reference: c.claimReference,
      analysis_run_id: c.analysisRunId,
    })),
    metrics: b.run.metrics,
    human_semantic_support: b.semantic,
    failed_scenarios: b.cases.filter((c) => c.status !== "SUCCEEDED").map((c) => ({ case_id: c.caseId, code: c.errorCode, message: c.errorMessage })),
    limitations: b.run.limitations,
  };
  return { body: JSON.stringify(report, null, 2), type: "application/json; charset=utf-8", name: `benchmark-${id.slice(0, 8)}.json` };
}
