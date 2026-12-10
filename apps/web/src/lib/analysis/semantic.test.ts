import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mockFixture } from "../ai/fixtures.ts";
import type { ClaimInput, ClaimResult } from "../ai/types.ts";
import { checkAssessment, checkLetter, checkOutcome, checkTarget, humanDecisionOf, isOverride, semanticMetrics } from "./semantic.ts";
import { regionsOf } from "./localization.ts";
import { traceability } from "./traceability.ts";

const samples = JSON.parse(readFileSync(new URL("../../../../../data/synthetic-dataset/claims.json", import.meta.url), "utf8")) as (ClaimInput & {
  attachments: string[];
})[];
const run = (i: number): ClaimResult =>
  structuredClone(
    mockFixture(
      samples[i],
      samples[i].attachments.map((a) => new File(["x"], a.split("/").pop()!)),
    ),
  );
const ok = (r: ClaimResult) => r.evidence_store.evidences.map((e) => e.evidence_id);
const clause = (r: ClaimResult) => String(r.evidence_store.evidences.find((e) => e.source_type === "contract")!.attributes!.clause_id);

test("semantic metrics count only human assessments; unreviewed is never supported", () => {
  const m = semanticMetrics(4, [
    { index: 0, verdict: "SUPPORTED" },
    { index: 1, verdict: "UNSUPPORTED" },
    { index: 2, verdict: "INSUFFICIENT_EVIDENCE" },
  ]);
  assert.deepEqual([m.reviewed, m.unreviewed, m.supported, m.unsupported, m.insufficient], [3, 1, 1, 1, 1]);
  assert.deepEqual(m.percent, { reviewed: 75, supported: 25, unsupported: 25, insufficient: 25 });
  assert.match(m.basis, /not an automated accuracy/);
  assert.equal(semanticMetrics(3, []).supported, 0);
  // Assessments for indexes that do not exist in the run are ignored.
  assert.equal(semanticMetrics(1, [{ index: 5, verdict: "SUPPORTED" }]).reviewed, 0);
  assert.equal(semanticMetrics(0, []).percent.reviewed, 0);
});

test("assertion assessments require real evidence and justification", () => {
  const r = run(1);
  const ids = ok(r);
  assert.deepEqual(checkAssessment(r, { index: 0, verdict: "SUPPORTED", evidenceIds: [ids[0]] }), []);
  assert.match(checkAssessment(r, { index: 0, verdict: "SUPPORTED", evidenceIds: [] }).join(), /must name the evidence/);
  assert.match(checkAssessment(r, { index: 0, verdict: "UNSUPPORTED", justification: "no", evidenceIds: [] }).join(), /at least 10/);
  assert.deepEqual(checkAssessment(r, { index: 0, verdict: "INSUFFICIENT_EVIDENCE", justification: "Photo does not show the door.", evidenceIds: [] }), []);
  assert.match(checkAssessment(r, { index: 0, verdict: "SUPPORTED", evidenceIds: ["ev-from-another-run"] }).join(), /Unknown evidence IDs/);
  assert.match(checkAssessment(r, { index: 99, verdict: "SUPPORTED", evidenceIds: [ids[0]] }).join(), /does not belong to this analysis run/);
});

test("confirming coverage is refused on unreviewed, unsupported or structurally broken results", () => {
  const r = run(1);
  const base = { justification: "Checked declaration against clause.", evidenceIds: [ok(r)[0]], clauseIds: [clause(r)] };
  const all = (v: "SUPPORTED" | "UNSUPPORTED") => r.assertions.map((_, index) => ({ index, verdict: v }));
  assert.match(checkOutcome(r, { outcome: "CONFIRM_COVERAGE", ...base }, []).join(), /not reviewed yet/);
  assert.match(checkOutcome(r, { outcome: "CONFIRM_COVERAGE", ...base }, all("UNSUPPORTED")).join(), /cannot be confirmed/);
  assert.deepEqual(checkOutcome(r, { outcome: "CONFIRM_COVERAGE", ...base }, all("SUPPORTED")), []);
  const broken = structuredClone(r);
  broken.assertions[0].evidence_ids.push("ev-ghost");
  assert.match(checkOutcome(broken, { outcome: "CONFIRM_COVERAGE", ...base }, all("SUPPORTED")).join(), /ev-ghost is missing/);
  // Consequential decisions need clauses and evidence; other outcomes need a justification.
  assert.match(checkOutcome(r, { outcome: "DECLINE_COVERAGE", ...base, clauseIds: [] }, []).join(), /at least one contract clause/);
  assert.match(checkOutcome(r, { outcome: "DECLINE_COVERAGE", ...base, clauseIds: ["C-99"] }, []).join(), /C-99/);
  assert.deepEqual(checkOutcome(r, { outcome: "REQUEST_EVIDENCE", justification: "Need the repair invoice.", evidenceIds: [], clauseIds: [] }, []), []);
  assert.match(checkOutcome(r, { outcome: "ESCALATE", justification: "short", evidenceIds: [], clauseIds: [] }, []).join(), /justification/);
});

test("overrides compare the human decision with the AI decision without changing it", () => {
  const r = run(1);
  const before = JSON.stringify(r);
  assert.equal(isOverride("covered", humanDecisionOf("DECLINE_COVERAGE")), true);
  assert.equal(isOverride("covered", humanDecisionOf("CONFIRM_COVERAGE")), false);
  assert.equal(isOverride("undetermined", humanDecisionOf("KEEP_UNDETERMINED")), false);
  assert.equal(isOverride("not_covered", humanDecisionOf("REQUEST_EVIDENCE")), false, "no decision is not an override");
  assert.equal(JSON.stringify(r), before);
});

test("a letter is approved only with a final decision and, on override, a revised text", () => {
  const ai = "Dear policyholder, your claim is covered under clause C-01.";
  assert.match(checkLetter({ status: "REVIEWED", text: ai }, { aiLetter: ai, aiDecision: "covered", humanDecision: null }).join(), /final coverage decision/);
  assert.match(checkLetter({ status: "REVIEWED", text: ai }, { aiLetter: ai, aiDecision: "covered", humanDecision: "UNDETERMINED" }).join(), /final coverage decision/);
  assert.match(checkLetter({ status: "REVIEWED", text: ai }, { aiLetter: ai, aiDecision: "covered", humanDecision: "DECLINE_COVERAGE" }).join(), /revise the AI draft/);
  assert.deepEqual(checkLetter({ status: "REVIEWED", text: ai }, { aiLetter: ai, aiDecision: "covered", humanDecision: "CONFIRM_COVERAGE" }), []);
  assert.deepEqual(checkLetter({ status: "REQUIRES_REVISION", text: ai }, { aiLetter: ai, aiDecision: "covered", humanDecision: null }), []);
});

test("annotation targets must exist in the run", () => {
  const r = run(2);
  assert.ok(checkTarget(r, "EVIDENCE", ok(r)[0]));
  assert.ok(!checkTarget(r, "EVIDENCE", "ev-elsewhere"));
  assert.equal(checkTarget(r, "FRAUD_SIGNAL", "signal:0"), r.fraud_signals.length > 0);
  assert.ok(!checkTarget(r, "FRAUD_SIGNAL", "signal:99"));
  assert.ok(!checkTarget(r, "CONSISTENCY_ISSUE", "signal:0"));
  assert.ok(checkTarget(r, "COMPARISON", "comparison:amount"));
  assert.ok(!checkTarget(r, "COMPARISON", "comparison:../x"));
});

test("no localization is invented, even from coordinate-like attributes", () => {
  const r = run(0);
  const e = { ...r.evidence_store.evidences[0], attributes: { bbox: [0.1, 0.2, 0.3, 0.4], x: 1, y: 2 } };
  assert.deepEqual(regionsOf(e), []);
});

test("traceability keeps structural failures visible next to human support", () => {
  const r = run(1);
  r.assertions[0].evidence_ids.push("ev-ghost");
  const t = traceability(r, { schemaValid: true, semantic: semanticMetrics(r.assertions.length, r.assertions.map((_, index) => ({ index, verdict: "SUPPORTED" as const }))) });
  assert.equal(t.checks.find((c) => c.id === "references")!.status, "fail");
  assert.equal(t.checks.find((c) => c.id === "semantic")!.status, "pass");
  assert.match(t.checks.find((c) => c.id === "semantic")!.detail, /not an automated accuracy/);
  const none = traceability(r, { schemaValid: true, semantic: semanticMetrics(r.assertions.length, []) });
  assert.equal(none.checks.find((c) => c.id === "semantic")!.status, "not_verified");
});
