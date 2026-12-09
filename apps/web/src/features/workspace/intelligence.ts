import type { Row } from "./model";
export const percentage = (n: number, total: number) =>
  total ? Math.round((100 * n) / total) + "%" : "—";
export function attention(row: Row) {
  const r = row.result;
  if (row.status.toLowerCase() === "failed" || row.failure)
    return {
      rank: 0,
      priority: "High",
      reason: row.failure ?? "Analysis failed",
      action: "Inspect run",
    };
  if (["APPROVE", "DECLINE"].includes(row.review?.decision ?? "")) return null;
  if (r?.errors.some((e) => e.code === "citation_invalid"))
    return {
      rank: 0,
      priority: "High",
      reason: "Invalid evidence citation",
      action: "Check citations",
    };
  if (r?.route === "fraud_review" || row.review?.decision === "ESCALATE")
    return {
      rank: 1,
      priority: "High",
      reason: r?.fraud_signals[0] ?? "Fraud review requested",
      action: "Investigate",
    };
  if (
    row.review?.decision === "REQUEST_INFORMATION" ||
    r?.needs_human_review ||
    r?.inputs.some((f) => ["low_quality", "unreadable"].includes(f.status))
  )
    return {
      rank: 2,
      priority: "Review",
      reason:
        r?.errors[0]?.message ??
        r?.explanation ??
        "Supporting evidence requested",
      action: "Review",
    };
  return null;
}
export function measurements(rows: Row[]) {
  const results = rows.flatMap((r) => (r.result ? [r.result] : []));
  let references = 0,
    valid = 0;
  for (const r of results) {
    const ids = new Set(r.evidence_store.evidences.map((e) => e.evidence_id));
    for (const a of r.assertions)
      for (const id of a.evidence_ids) {
        references++;
        if (ids.has(id)) valid++;
      }
  }
  const counts = [
    results.filter((r) => r.decision === "covered").length,
    results.filter((r) => r.route === "human_review").length,
    results.filter((r) => r.route === "fraud_review").length,
    results.filter((r) => r.decision === "not_covered").length,
  ];
  return {
    results,
    counts,
    automatic: percentage(
      results.filter((r) => r.route === "automatic").length,
      results.length,
    ),
    citations: percentage(valid, references),
    references,
    latency: results.length
      ? (
          results.reduce((n, r) => n + r.timings_ms.total, 0) /
          results.length /
          1000
        ).toFixed(1)
      : null,
  };
}
