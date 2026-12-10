import assert from "node:assert/strict";
import { test } from "node:test";
import claims from "../../../../../data/synthetic-dataset/claims.json" with { type: "json" };
import labels from "../../../../../data/synthetic-dataset/expected-results.json" with { type: "json" };
import { mockFixture } from "../ai/fixtures.ts";
import { semanticMetrics } from "../analysis/semantic.ts";
import { agreementReport, type ReviewRecord } from "./agreement.ts";
import { comparableRuns, decisionSummary, scoreCase } from "./compare.ts";
import { caseSchema, officialDataset } from "./dataset.ts";
import { binary, computeMetrics, latencyStats, type CaseInput } from "./metrics.ts";
import { applyPerturbation, compareSides, type Side } from "./perturb.ts";
import { provenanceFor } from "./provenance.ts";
import { formatBenchmark } from "./report.ts";

const dataset = officialDataset(claims, labels);
const [first, second] = dataset.cases;
const firstLabel = dataset.labels.find(l => l.claim_id === first.claim_id)!;
const secondLabel = dataset.labels.find(l => l.claim_id === second.claim_id)!;
const fixture = mockFixture(first, []);
const clauses = ["C-01", "C-02", "C-03", "C-04", "C-05"];

test("the official cases keep expected labels out of the engine input", () => {
  assert.equal(dataset.cases.length, 4);
  assert.equal(dataset.labels.length, 4);
  assert.equal(caseSchema.safeParse({ ...first, coverage_decision: firstLabel.coverage_decision }).success, false);
});

test("decision and route accuracy include failures, while abstention uses completed results", () => {
  const unavailable: CaseInput = { caseId: "unavailable", label: secondLabel, status: "SUCCEEDED", score: null, wallMs: null };
  const cases: CaseInput[] = [
    { caseId: first.claim_id, label: firstLabel, status: "SUCCEEDED", score: scoreCase(firstLabel, fixture, clauses), wallMs: 40 },
    { caseId: second.claim_id, label: secondLabel, status: "SUCCEEDED", score: scoreCase(secondLabel, mockFixture(second, []), clauses), wallMs: 20 },
    { ...unavailable, caseId: "failed", status: "FAILED", errorCode: "timeout", wallMs: 80, failedSteps: ["vision"] },
    unavailable,
  ];
  const m = computeMetrics(cases);
  assert.deepEqual([m.counts.total, m.counts.succeeded, m.counts.failed], [4, 2, 2]);
  assert.equal(m.decision.accuracy.value, 0.5);
  assert.equal(m.routing.accuracyCompleted.value, 1);
  assert.equal(m.decision.abstentionRate.value, 0.5);
  assert.deepEqual(m.decision.confusion.matrix, [[1, 0, 0, 0], [0, 0, 0, 0], [0, 0, 1, 2]]);
  assert.deepEqual(m.routing.confusion.matrix, [[1, 0, 0, 0], [0, 1, 0, 2], [0, 0, 0, 0]]);
  assert.deepEqual(m.execution.failureCodes, { timeout: 1, unknown: 1 });
  assert.equal(m.fraud.verified.available, false);
  assert.equal(m.evidence.requiredClauseRetrieval.d, firstLabel.required_citations.length + 3 * secondLabel.required_citations.length);
  assert.deepEqual(latencyStats([40, 20, 80]), { n: 3, mean: 46.667, median: 40, p95: 80, min: 20, max: 80 });
  assert.deepEqual(latencyStats([0.01, 0.02]), { n: 2, mean: 0.015, median: 0.015, p95: 0.02, min: 0.01, max: 0.02 });
  assert.equal(m.performance.endToEnd.n, 3);
  assert.equal(m.performance.engine.n, 2);
  assert.equal(m.performance.stepFailures.vision, 1);
});

test("empty data, unpredicted categories and binary F1 denominators", () => {
  const empty = computeMetrics([]);
  assert.equal(empty.decision.accuracy.value, null);
  assert.equal(empty.evidence.requiredClauseRetrieval.value, null);
  assert.equal(empty.performance.engine.p95, null);
  assert.equal(empty.routing.perRoute[0].precision.value, null);
  const scored = binary(2, 1, 2, 3, "example");
  assert.equal(scored.precision.value, 2 / 3);
  assert.equal(scored.recall.value, 0.5);
  assert.equal(scored.f1, 4 / 7);
  assert.equal(binary(0, 2, 1, 3, "example").f1, 0);
  assert.equal(binary(0, 0, 0, 3, "example").f1, null);
});

test("scoring finds missing references, unknown clauses and incomplete required coverage", () => {
  const result = structuredClone(fixture);
  result.assertions[0].evidence_ids.push("absent");
  result.assertions[0].clause_ids.push("C-99");
  result.citations = [...new Set([...result.citations, "absent"])];
  const required = { ...firstLabel, required_citations: [...firstLabel.required_citations, "C-02"] };
  const scored = scoreCase(required, result, clauses);
  assert.deepEqual(scored.evidence.missingReferences, ["absent"]);
  assert.deepEqual(scored.evidence.missingCitations, ["absent"]);
  assert.deepEqual(scored.evidence.unknownClauses, ["C-99"]);
  assert.equal(scored.evidence.decisionWithoutValidCitation, true);
  assert.ok(scored.requiredClauses.missing.includes("C-02"));
  assert.equal(decisionSummary(result, first.claim_id).explanation, result.explanation);
});

test("agreement excludes unresolved reviews and separates provenance; only assessed assertions contribute support", () => {
  const base: ReviewRecord = { taskId: "task", claim: "claim", runId: "run", type: "HUMAN", status: "COMPLETED", aiDecision: "covered", humanDecision: "CONFIRM_COVERAGE", provenance: "MOCK", revision: 1 };
  const semantic = semanticMetrics(4, [{ index: 0, verdict: "SUPPORTED" }, { index: 1, verdict: "INSUFFICIENT_EVIDENCE" }]);
  const [live, mock] = agreementReport([
    base, { ...base, status: "IN_PROGRESS" }, { ...base, status: "EVIDENCE_REQUESTED" }, { ...base, status: "ESCALATED" },
    { ...base, provenance: "LIVE_CONFIRMED", humanDecision: "DECLINE_COVERAGE" },
  ], { MOCK: semantic });
  assert.equal(mock.agreementRate.value, 1);
  assert.equal(mock.eligible, 1);
  assert.deepEqual(mock.excluded, { inProgress: 1, evidenceRequested: 1, escalated: 1 });
  assert.equal(mock.semantic.supported, 1);
  assert.equal(mock.semantic.unreviewed, 2);
  assert.equal(semantic.percent.supported, 25);
  assert.equal(live.disagreements, 1);
  assert.equal(live.overrides.matrix[0][1], 1);
});

test("benchmark deltas require the same case IDs and matching established provenance", () => {
  const run = { provenance: provenanceFor("mock"), caseIds: ["a", "b"] };
  assert.equal(provenanceFor("live"), "UNKNOWN");
  assert.equal(comparableRuns(run, { ...run, caseIds: ["b", "a"] }), true);
  assert.equal(comparableRuns(run, { ...run, caseIds: ["a"] }), false);
  assert.equal(comparableRuns(run, { ...run, provenance: "LIVE_CONFIRMED" }), false);
  const unconfirmed = { ...run, provenance: provenanceFor("live") };
  assert.equal(comparableRuns(unconfirmed, unconfirmed), false);
});

test("stress changes only the copy and leaves unavailable results blank", () => {
  const original = structuredClone(first);
  const removed = applyPerturbation(first, { kind: "remove_repair_estimate" });
  const changed = applyPerturbation(first, { kind: "change_incident_date", date: "2026-01-04" });
  assert.deepEqual(first, original);
  assert.deepEqual(removed.removed, ["repair-estimate.txt"]);
  assert.ok(!removed.input.attachments.includes("repair-estimate.txt"));
  assert.equal(changed.input.incident.date, "2026-01-04");
  const baseline: Side = { input: first, files: first.attachments, status: "SUCCEEDED", result: fixture, errorCode: null, wallMs: 10 };
  const failed: Side = { ...baseline, input: removed.input, files: removed.input.attachments, status: "FAILED", result: null, errorCode: "unavailable", wallMs: null };
  const comparison = compareSides(baseline, failed);
  assert.equal(comparison.find(r => r.field === "Coverage decision")?.perturbed, null);
  assert.equal(comparison.find(r => r.field === "Available files")?.changed, true);
});

test("JSON and CSV exports serialize actual and failed outcomes, preserving zeroes and escaping cells", () => {
  const score = scoreCase(firstLabel, { ...fixture, fraud_score: 0 }, clauses);
  const baseCase = { caseId: '=HYPERLINK("test")', status: "SUCCEEDED" as const, claimReference: "CLM-1", analysisRunId: "run", expected: firstLabel, outcome: score, wallMs: 0, errorCode: null, errorMessage: null, startedAt: null, finishedAt: null };
  const failed = { ...baseCase, caseId: "failed", status: "FAILED" as const, outcome: null, wallMs: null, errorCode: "timeout", errorMessage: "No result" };
  const benchmark = {
    run: { id: "benchmark-id", provenance: "MOCK", status: "PARTIAL", engineMode: "mock", dataset: { id: "dataset" }, limitations: ["Fixtures"] },
    cases: [baseCase, failed], semantic: semanticMetrics(0, []), previous: null,
  } as Parameters<typeof formatBenchmark>[0];
  const timestamp = "2026-12-10T00:00:00.000Z";
  const json = JSON.parse(formatBenchmark(benchmark, "json", timestamp).body);
  assert.equal(json.generated_at, timestamp);
  assert.equal(json.cases[0].actual.fraud_score, 0);
  assert.equal(json.cases[0].end_to_end_ms, 0);
  assert.equal(json.cases[1].actual, null);
  assert.deepEqual(json.failed_scenarios, [{ case_id: "failed", code: "timeout", message: "No result" }]);
  assert.match(json.notice, /workflow validation/);
  const csv = formatBenchmark(benchmark, "csv", timestamp).body;
  assert.match(csv, /"'=HYPERLINK\(""test""\)","SUCCEEDED","MOCK"/);
  assert.match(csv, /"failed","FAILED","MOCK","covered","",""/);
  assert.ok(csv.endsWith("\r\n"));
});
