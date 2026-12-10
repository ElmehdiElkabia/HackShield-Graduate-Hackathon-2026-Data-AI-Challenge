// Contract checks against real responses of the agents service (see agents-responses/README.md).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { jobSchema, resultSchema } from "./validation.ts";
import type { ClaimInput, ClaimResult, Job } from "./types.ts";
import { buildGraph } from "../analysis/graph.ts";
import { compareClaim } from "../analysis/contradictions.ts";
import { fileWarning, inferenceSources } from "../analysis/inference.ts";

const load = (name: string) => JSON.parse(readFileSync(new URL(`./agents-responses/${name}.json`, import.meta.url), "utf8")) as Job;
const fraud = load("clm-syn-003"),
  overLimit = load("covered-human-review"),
  noVision = load("vision-unavailable");
const input = (r: ClaimResult): ClaimInput => ({ claim_id: r.claim_id, policy_id: "POL-SYN-AUTO-003", incident: { date: "2026-11-25", type: "collision" }, estimated_amount_eur: 9800 });
const clone = <T>(v: T): T => structuredClone(v);

test("real agents jobs pass the web contract and keep the engine's extra fields", () => {
  for (const job of [fraud, overLimit, noVision]) {
    const parsed = jobSchema.safeParse(job);
    assert.ok(parsed.success, JSON.stringify(!parsed.success && parsed.error.issues));
    const r = parsed.data.result!;
    assert.deepEqual(r.cited_clauses, [...new Set(r.assertions.flatMap((a) => a.clause_ids))]);
  }
  const kept = jobSchema.parse(fraud).result!.evidence_store;
  assert.equal(kept.fraud.details?.length, 3, "fraud.details survives validation");
  assert.equal(kept.consistency.details?.length, 3, "consistency.details survives validation");
  assert.equal(kept.fraud.risk, "high");
});

test("a covered claim routed to a person is valid; undetermined must still go to a person", () => {
  const r = overLimit.result!;
  assert.equal(r.decision, "covered");
  assert.equal(r.route, "human_review");
  assert.ok(resultSchema.safeParse(r).success);
  const automatic = clone(fraud.result!);
  Object.assign(automatic, { route: "automatic", needs_human_review: false });
  assert.equal(resultSchema.safeParse(automatic).success, false);
});

test("details and cited clauses are checked strictly when present", () => {
  const unknownRef = clone(fraud.result!);
  unknownRef.evidence_store.fraud.details![0].evidence_ids = ["ev-does-not-exist"];
  assert.equal(resultSchema.safeParse(unknownRef).success, false, "a detail citing absent evidence is rejected");
  const badClauses = clone(fraud.result!);
  badClauses.cited_clauses = ["C-02"];
  assert.equal(resultSchema.safeParse(badClauses).success, false, "cited_clauses must match the assertions");
  const noExtras = clone(fraud.result!);
  delete noExtras.cited_clauses;
  delete noExtras.evidence_store.fraud.details;
  delete noExtras.evidence_store.consistency.details;
  assert.ok(resultSchema.safeParse(noExtras).success, "the extensions stay optional (mock output has none)");
});

test("signals and issues link to the evidence their details compare", () => {
  const r = fraud.result!;
  const g = buildGraph(input(r), r);
  for (const prefix of ["signal:", "issue:"]) {
    const nodes = g.nodes.filter((n) => n.id.startsWith(prefix));
    assert.equal(nodes.length, 3);
    for (const n of nodes) {
      assert.ok(!n.unlinked, n.id);
      const into = g.edges.filter((e) => e.target === n.id);
      assert.ok(into.length >= 1 && into.every((e) => !e.broken && /details\[\]\.evidence_ids$/.test(e.basis)), n.id);
    }
  }
  const quote = g.edges.filter((e) => e.target === "signal:0").map((e) => e.source).sort();
  assert.deepEqual(quote, ["ev:ev-form-incident-date", "ev:ev-pdf-estimate-date"]);
});

test("declared vs extracted uses the engine's structured attributes and nothing else", () => {
  const rows = compareClaim(input(fraud.result!), fraud.result!, null);
  const amount = rows.find((c) => c.topic === "amount")!;
  assert.equal(amount.observed, "EUR 1,850.00");
  assert.deepEqual(amount.sources.map((s) => s.evidence_id), ["ev-pdf-estimate-amount"]);
  assert.equal(rows.find((c) => c.topic === "date")!.observed, "2026-11-18");
  const zones = rows.filter((c) => c.topic === "component");
  assert.deepEqual(zones.map((c) => c.observed), ["aile avant gauche et portiere avant gauche", "portiere avant gauche"]);
  assert.ok(zones.every((c) => c.status === "not_comparable" && c.declared === null), "no declared component is invented");
  const period = rows.find((c) => c.topic === "policy_period")!;
  assert.equal(period.status, "within");
  assert.deepEqual(period.sources.map((s) => s.evidence_id), ["ev-policy-period"]);
});

test("provenance is read from documented fields; a failed vision call is explained", () => {
  const rules = inferenceSources(fraud.result!).map((s) => s.key);
  assert.deepEqual(rules, ["rules", "kit_drawing", "no_photos"], "no model is credited for kit drawings");
  const failed = inferenceSources(noVision.result!).map((s) => s.key);
  assert.ok(failed.includes("vision_failed") && !failed.includes("vision"));
  const warning = fileWarning(noVision.result!.errors[0], noVision.result!);
  assert.match(warning, /vision model was unavailable or too slow/);
  assert.match(warning, /the vision model is not available/, "the engine's own message is kept");
  const vision = clone(noVision.result!);
  vision.evidence_store.evidences.push({ evidence_id: "ev-photo-f1", source_type: "image", source_ref: "f1#photo", claim: "The photo shows minor damage on the door.", confidence: 0.6, attributes: { method: "vision-model" } });
  const seen = inferenceSources(vision).find((s) => s.key === "vision")!;
  assert.match(seen.detail, /does not say whether the answer was computed now or read from the engine's photo cache/);
  const other = clone(fraud.result!);
  other.produced_by = "something-else";
  assert.equal(inferenceSources(other)[0].key, "unknown");
});
