import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mockFixture } from "../ai/fixtures.ts";
import { resultSchema } from "../ai/validation.ts";
import type { ClaimInput, ClaimResult } from "../ai/types.ts";
import { buildGraph, layout, lineage } from "./graph.ts";
import { resolveSource } from "./refs.ts";
import { traceability } from "./traceability.ts";
import { compareClaim } from "./contradictions.ts";

const samples = JSON.parse(readFileSync(new URL("../../../../../data/synthetic-dataset/claims.json", import.meta.url), "utf8")) as (ClaimInput & {
  attachments: string[];
})[];
const run = (c: (typeof samples)[number]) =>
  mockFixture(
    c,
    c.attachments.map((a) => new File(["x"], a.split("/").pop()!)),
  );
const clone = (r: ClaimResult): ClaimResult => structuredClone(r);
const basic = () => clone(run(samples[0]));

test("graphs for all four synthetic scenarios have unique IDs and only valid edges", () => {
  assert.equal(samples.length, 4);
  for (const c of samples) {
    const r = run(c);
    assert.ok(resultSchema.safeParse(r).success, c.claim_id + " fixture must satisfy the contract");
    const g = buildGraph(c, r);
    const ids = g.nodes.map((n) => n.id);
    assert.equal(new Set(ids).size, ids.length, c.claim_id + ": duplicate node IDs");
    assert.equal(new Set(g.edges.map((e) => e.id)).size, g.edges.length);
    for (const e of g.edges) assert.ok(ids.includes(e.source) && ids.includes(e.target), c.claim_id + ": dangling edge " + e.id);
    // Every evidence item becomes exactly one node; nothing is invented.
    assert.equal(g.nodes.filter((n) => n.evidence).length, r.evidence_store.evidences.length);
    assert.equal(g.nodes.filter((n) => n.kind === "missing").length, 0);
    assert.equal(g.nodes.filter((n) => n.kind === "assertion").length, r.assertions.length);
    assert.equal(g.nodes.filter((n) => n.kind === "signal").length, r.fraud_signals.length);
    // Each edge names the result field that justifies it.
    for (const e of g.edges) assert.match(e.basis, /inputs|source_ref|assertions|fraud_signals|consistency/);
    const { pos } = layout(g.nodes, g.edges);
    assert.equal(pos.size, g.nodes.length);
    // The decision's lineage reaches the cited evidence.
    const lit = lineage("decision", g.edges);
    for (const id of r.assertions.flatMap((a) => a.evidence_ids)) assert.ok(lit.has("ev:" + id));
  }
});

test("signals and issues without evidence IDs stay unlinked; named IDs are linked", () => {
  const c = samples.find((s) => run(s).fraud_signals.length)!;
  const r = clone(run(c));
  let g = buildGraph(c, r);
  const signal = g.nodes.find((n) => n.kind === "signal")!;
  assert.ok(signal.unlinked);
  assert.equal(g.edges.filter((e) => e.target === signal.id).length, 0);
  r.fraud_signals = ["Amount on " + r.evidence_store.evidences[0].evidence_id + " is unusual"];
  g = buildGraph(c, r);
  assert.deepEqual(
    g.edges.filter((e) => e.target === "signal:0").map((e) => e.source),
    ["ev:" + r.evidence_store.evidences[0].evidence_id],
  );
});

test("missing evidence and clause references become broken edges to missing nodes", () => {
  const r = basic();
  r.assertions[0].evidence_ids.push("ev-ghost");
  r.assertions[0].clause_ids.push("C-99");
  const g = buildGraph(samples[0], r);
  const ghost = g.nodes.find((n) => n.id === "missing:ev-ghost")!;
  assert.equal(ghost.kind, "missing");
  assert.ok(g.edges.find((e) => e.source === "missing:ev-ghost" && e.broken));
  assert.ok(g.edges.find((e) => e.source === "missing:C-99" && e.broken));
  const t = traceability(r, { schemaValid: false, schemaIssues: ["citation ev-ghost missing"] });
  assert.deepEqual(t.missingReferences, ["ev-ghost"]);
  assert.equal(t.checks.find((c) => c.id === "references")!.status, "fail");
  assert.equal(t.checks.find((c) => c.id === "schema")!.status, "fail");
  assert.equal(t.clauseReferences.find((c) => c.id === "C-99")!.resolved, false);
});

test("citation validation keeps existence, availability and semantic support apart", () => {
  const r = basic();
  const t = traceability(r, { schemaValid: true });
  assert.equal(t.existingReferences, t.evidenceReferences);
  assert.equal(t.checks.find((c) => c.id === "references")!.status, "pass");
  assert.equal(t.checks.find((c) => c.id === "sources")!.status, "not_available");
  // An existing ID is never reported as proof.
  assert.equal(t.checks.find((c) => c.id === "semantic")!.status, "not_verified");
  const reviewed = traceability(r, { schemaValid: true, files: r.inputs.map((f) => ({ file_id: f.file_id, available: false })), review: { decision: "APPROVE", reviewer: "Reviewer" } });
  assert.equal(reviewed.checks.find((c) => c.id === "semantic")!.status, "human_reviewed");
  if (r.inputs.length) assert.equal(reviewed.checks.find((c) => c.id === "sources")!.status, "fail");
});

test("broken source references are reported, not attached to a guessed source", () => {
  const r = basic();
  const e = r.evidence_store.evidences[0];
  e.source_type = "image";
  e.source_ref = "f9#region";
  assert.equal(resolveSource(r, e).type, "unresolved");
  const g = buildGraph(samples[0], r);
  const node = g.nodes.find((n) => n.id === "ev:" + e.evidence_id)!;
  assert.match(node.warnings.join(), /f9 is not among the analysed input files/);
  assert.equal(g.edges.filter((x) => x.target === node.id && x.basis === "evidence.source_ref").length, 0);
  delete e.source_ref;
  assert.match((resolveSource(r, e) as { reason: string }).reason, /no source reference/);
  assert.equal(traceability(r, { schemaValid: true }).unresolvedSources.length, 1);
});

test("empty EvidenceStore yields a graph with no evidence and no invented edges", () => {
  const r = basic();
  r.evidence_store.evidences = [];
  r.assertions = [];
  r.citations = [];
  const g = buildGraph(samples[0], r);
  assert.equal(g.nodes.filter((n) => n.evidence || n.kind === "missing").length, 0);
  assert.ok(g.edges.every((e) => e.basis === "inputs[]"));
});

test("graphs of different runs never share evidence", () => {
  const a = buildGraph(samples[0], run(samples[0]));
  const b = buildGraph(samples[2], run(samples[2]));
  const r1 = run(samples[0]);
  r1.evidence_store.evidences[0].claim = "changed in run 1 only";
  const again = buildGraph(samples[0], run(samples[0]));
  assert.notEqual(again.nodes.find((n) => n.evidence)?.subtitle, "changed in run 1 only");
  assert.ok(a.nodes.find((n) => n.id === "claim")!.title !== b.nodes.find((n) => n.id === "claim")!.title);
});

test("contradiction comparisons use only structured attributes and never decide", () => {
  const c = samples[0];
  const r = basic();
  const before = JSON.stringify(r);
  let list = compareClaim(c, r, { policy_id: c.policy_id, effective_from: "2026-01-01", effective_to: "2026-12-31" });
  // The mock extracts no amounts or dates: comparisons say so instead of guessing from text.
  assert.equal(list.find((x) => x.topic === "amount")!.status, "not_extracted");
  assert.equal(list.find((x) => x.topic === "date")!.status, "not_extracted");
  assert.equal(list.find((x) => x.topic === "component")!.status, "not_extracted");
  assert.equal(list.find((x) => x.topic === "policy_period")!.status, "within");
  assert.equal(JSON.stringify(r), before, "comparisons must not modify the engine result");

  r.evidence_store.evidences.push({
    evidence_id: "ev-estimate",
    source_type: "pdf",
    source_ref: "f2#total",
    claim: "Estimate total",
    confidence: 0.9,
    attributes: { amount_eur: 2100, document_date: "2026-11-10", component: "rear bumper" },
  });
  r.evidence_store.evidences[0].attributes = { component: "left door" };
  list = compareClaim(c, r, { policy_id: c.policy_id, effective_from: "2026-12-01", effective_to: "2027-11-30" });
  const amount = list.find((x) => x.topic === "amount")!;
  assert.equal(amount.status, "differs");
  assert.match(amount.difference!, /\+EUR 250\.00 \(13\.5%\)/);
  assert.deepEqual(amount.sources, [{ evidence_id: "ev-estimate", source_ref: "f2#total" }]);
  const date = list.find((x) => x.topic === "date")!;
  assert.equal(date.status, "differs");
  assert.match(date.difference!, /7 days before/);
  assert.equal(list.find((x) => x.topic === "component")!.status, "differs");
  const period = list.find((x) => x.topic === "policy_period")!;
  assert.equal(period.status, "outside");
  assert.match(period.difference!, /before cover starts/);
  assert.equal(compareClaim(c, r, null).find((x) => x.topic === "policy_period")!.status, "not_comparable");
});
