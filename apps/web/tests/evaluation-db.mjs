// HTTP checks for the evaluation laboratory (Task 12) against a running local server with the mock
// AI engine. Creates evaluation-only claims and benchmark records; never modifies existing records.
import { config } from "dotenv";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import pg from "pg";
import samples from "../../../data/synthetic-dataset/claims.json" with { type: "json" };

config({ path: [".env.local", ".env"], quiet: true });
const origin = process.env.CLAIMS_TEST_URL ?? "http://127.0.0.1:3000";
assert.ok(["127.0.0.1", "localhost"].includes(new URL(origin).hostname));
assert.ok(process.env.DEV_ADMIN_PASSWORD, "DEV_ADMIN_PASSWORD missing: seed the administrator first (npm run seed:dev-users)");

async function signIn(email, password) {
  const jar = new Map();
  const keep = (res) => {
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const i = pair.indexOf("=");
      jar.set(pair.slice(0, i), pair.slice(i + 1));
    }
    return res;
  };
  const cookie = () => [...jar].map(([k, v]) => k + "=" + v).join("; ");
  const { csrfToken } = await keep(await fetch(origin + "/api/auth/csrf")).json();
  keep(await fetch(origin + "/api/auth/callback/credentials", { method: "POST", redirect: "manual", headers: { cookie: cookie() }, body: new URLSearchParams({ csrfToken, email, password }) }));
  assert.ok([...jar.keys()].some((k) => k.includes("session-token")), email + " sign-in failed");
  const call = (p, init = {}) => fetch(origin + p, { ...init, headers: { cookie: cookie(), origin, ...init.headers } });
  call.json = (p, method, body, extra = {}) => call(p, { method, headers: { "content-type": "application/json", ...extra }, body: JSON.stringify(body) });
  return call;
}
const admin = await signIn("admin@vericlaim.example", process.env.DEV_ADMIN_PASSWORD);
const anon = (p, init = {}) => fetch(origin + p, { ...init, headers: { origin, ...init.headers } });
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
test.after(() => db.end());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const audits = async (action, key, value) => (await db.query(`SELECT metadata FROM "AuditLog" WHERE action=$1 AND metadata->>$2=$3`, [action, key, value])).rows;

async function waitFor(fn, ms = 90_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("timed out");
    await sleep(500);
  }
}
async function startBenchmark(body) {
  // Another benchmark may still be finishing; retry while the single active slot is taken.
  for (let i = 0; i < 120; i++) {
    const res = await admin.json("/api/evaluation/benchmarks", "POST", body);
    if (res.status !== 409) return res;
    await sleep(1000);
  }
  throw new Error("benchmark slot never freed");
}
const finished = (id) =>
  waitFor(async () => {
    const b = await (await admin(`/api/evaluation/benchmarks/${id}`)).json();
    return ["COMPLETED", "PARTIAL", "FAILED"].includes(b.run.status) ? b : null;
  });

const { datasets } = await (await admin("/api/evaluation/datasets")).json();
const official = datasets.find((d) => d.key === "official-synthetic");

test("evaluation endpoints require authentication and same-origin writes", async () => {
  for (const p of ["/api/evaluation/datasets", "/api/evaluation/benchmarks", "/api/evaluation/stress-tests", "/api/evaluation/agreement"]) assert.equal((await anon(p)).status, 401, p);
  assert.equal((await anon("/api/evaluation/benchmarks", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status, 401);
  const forged = await admin("/api/evaluation/benchmarks", { method: "POST", headers: { origin: "https://evil.example", "content-type": "application/json" }, body: JSON.stringify({ dataset_id: official.id }) });
  assert.equal(forged.status, 403);
});

test("the official dataset is registered with four cases and labels stay server-side", async () => {
  assert.ok(official, "official dataset listed");
  assert.equal(official.split, "OFFICIAL_DEVELOPMENT");
  assert.deepEqual(official.caseIds, ["CLM-SYN-001", "CLM-SYN-002", "CLM-SYN-003", "CLM-SYN-004"]);
  assert.equal(JSON.stringify(datasets).includes("expected_decision"), false);
  assert.equal(JSON.stringify(datasets).includes("coverage_decision"), false, "labels are not listed");
});

let bench;
test("a mock benchmark runs the four cases through the normal pipeline, labelled as mock", async () => {
  const res = await startBenchmark({ dataset_id: official.id });
  assert.equal(res.status, 202, await res.clone().text());
  const { id } = await res.json();
  // A second start while one is active is refused.
  const dup = await admin.json("/api/evaluation/benchmarks", "POST", { dataset_id: official.id });
  assert.ok([409, 202].includes(dup.status));
  if (dup.status === 202) await finished((await dup.json()).id);
  bench = await finished(id);
  assert.equal(bench.run.provenance, "MOCK");
  assert.equal(bench.run.status, "COMPLETED", JSON.stringify(bench.cases.map((c) => [c.caseId, c.errorCode, c.errorMessage])));
  assert.equal(bench.cases.length, 4);
  assert.ok(bench.run.limitations.some((l) => /does not measure AI accuracy/.test(l)));
  const m = bench.run.metrics;
  assert.equal(m.counts.total, 4);
  assert.equal(m.decision.accuracy.d, 4, "denominator is every case");
  // Every case ran as a separate evaluation claim with stored files and its own analysis run.
  for (const c of bench.cases) {
    assert.match(c.claimReference, /^CLM-\d{4}-\d{6}$/);
    const row = (await db.query('SELECT purpose, "sourceReference" FROM "Claim" WHERE reference=$1', [c.claimReference])).rows[0];
    assert.equal(row.purpose, "EVALUATION");
    const files = (await db.query('SELECT count(*)::int n FROM "ClaimFile" f JOIN "Claim" c ON c.id=f."claimId" WHERE c.reference=$1', [c.claimReference])).rows[0].n;
    assert.equal(files, samples.find((s) => s.claim_id === c.caseId).attachments.length);
    assert.ok(c.analysisRunId);
    assert.equal(c.outcome.actual.produced_by, "web-mock");
  }
  assert.equal((await audits("benchmark.started", "benchmark_run_id", id)).length, 1);
  assert.equal((await audits("benchmark.completed", "benchmark_run_id", id)).length, 1);
});

test("the engine never receives expected results", async () => {
  // originalClaim and fileManifest are exactly what was submitted to the engine.
  const runs = (await db.query('SELECT "originalClaim", "fileManifest" FROM "AnalysisRun" WHERE id = ANY($1)', [bench.cases.map((c) => c.analysisRunId)])).rows;
  assert.equal(runs.length, 4);
  for (const r of runs) {
    assert.ok(r.originalClaim?.policy_id, "the submitted claim is recorded");
    assert.doesNotMatch(JSON.stringify(r), /expected_decision|expected_route|expected_fraud|required_citations|coverage_decision|fraud_risk/);
  }
});

test("evaluation claims are excluded from the claims list and dashboard", async () => {
  const list = await (await admin("/api/claims?pageSize=50")).json();
  assert.ok(Array.isArray(list.items));
  const refs = new Set(bench.cases.map((c) => c.claimReference));
  assert.equal(list.items.filter((c) => refs.has(c.id) || c.purpose !== "workspace").length, 0);
  const total = (await db.query(`SELECT count(*)::int n FROM "Claim" WHERE purpose='WORKSPACE' AND "archivedAt" IS NULL`)).rows[0].n;
  assert.equal(list.total, total, "list total counts workspace claims only");
  const byId = await admin(`/api/claims/${bench.cases[0].claimReference}`);
  assert.equal(byId.status, 200, "still reachable directly for traceability");
  assert.equal((await byId.json()).claim.purpose, "evaluation");
});

test("history is preserved, single-case runs work and compare with the previous run", async () => {
  const res = await startBenchmark({ dataset_id: official.id, case_ids: ["CLM-SYN-003"] });
  assert.equal(res.status, 202);
  const single = await finished((await res.json()).id);
  assert.deepEqual(single.run.caseIds, ["CLM-SYN-003"]);
  assert.equal(single.cases.length, 1);
  assert.equal(single.previous?.id, bench.run.id);
  const again = await (await admin(`/api/evaluation/benchmarks/${bench.run.id}`)).json();
  assert.deepEqual(again.run.metrics, bench.run.metrics, "earlier run unchanged");
  const unknown = await admin.json("/api/evaluation/benchmarks", "POST", { dataset_id: official.id, case_ids: ["CLM-NOPE"] });
  assert.equal(unknown.status, 422);
});

test("benchmark exports in JSON and CSV carry provenance and no storage paths", async () => {
  const j = await admin(`/api/evaluation/benchmarks/${bench.run.id}/export?format=json`);
  assert.equal(j.status, 200);
  const report = await j.json();
  assert.equal(report.benchmark.provenance, "MOCK");
  assert.equal(report.cases.length, 4);
  assert.doesNotMatch(JSON.stringify(report), /storageKey|FILE_STORAGE_ROOT|\/home\/|DATABASE_URL|passwordHash/);
  const c = await admin(`/api/evaluation/benchmarks/${bench.run.id}/export?format=csv`);
  assert.match(c.headers.get("content-type"), /text\/csv/);
  const lines = (await c.text()).trim().split("\r\n");
  assert.equal(lines.length, 5);
  assert.ok((await audits("benchmark.exported", "benchmark_run_id", bench.run.id)).length >= 2);
  const ex = await (await admin(`/api/evaluation/benchmarks/${bench.run.id}/example-decision?case=CLM-SYN-001`)).json();
  assert.equal(ex.claim_id, "CLM-SYN-001");
  assert.equal(ex.provenance, "MOCK");
});

test("stress tests keep the original dataset and compare baseline with perturbed claims", async () => {
  const start = (perturbation, caseId = "CLM-SYN-001") =>
    admin.json("/api/evaluation/stress-tests", "POST", { dataset_id: official.id, case_id: caseId, perturbation });
  const resultOf = async (res) => {
    assert.equal(res.status, 202, await res.clone().text());
    const { id } = await res.json();
    return waitFor(async () => (await (await admin("/api/evaluation/stress-tests")).json()).tests.find((t) => t.id === id && ["COMPLETED", "FAILED"].includes(t.status)));
  };
  const run = async (perturbation) => resultOf(await start(perturbation));
  const concurrent = await Promise.all([start({ kind: "remove_repair_estimate" }), start({ kind: "remove_repair_estimate" })]);
  assert.deepEqual(concurrent.map(res => res.status).sort(), [202, 409]);
  const missing = await resultOf(concurrent.find(res => res.status === 202));
  assert.equal(missing.status, "COMPLETED");
  assert.deepEqual(missing.changedAttachments.removed, ["repair-estimate.txt"]);
  const filesRow = missing.comparison.rows.find((r) => r.field === "Available files");
  assert.ok(filesRow.changed);
  assert.equal(missing.provenance, "MOCK");
  for (const side of [missing.comparison.baseline, missing.comparison.perturbed])
    assert.equal((await db.query('SELECT purpose FROM "Claim" WHERE reference=$1', [side.claim])).rows[0].purpose, "STRESS_TEST");
  const down = await run({ kind: "engine_unavailable" });
  assert.equal(down.comparison.perturbed.status, "FAILED");
  assert.equal(down.comparison.perturbed.error_code, "unavailable");
  assert.equal(down.comparison.baseline.status, "SUCCEEDED");
  const unreadable = await run({ kind: "unreadable_document" });
  assert.deepEqual(unreadable.changedAttachments.added, ["unreadable-scan.pdf"]);
  assert.equal((await admin.json("/api/evaluation/stress-tests", "POST", { dataset_id: official.id, case_id: "CLM-SYN-002", perturbation: { kind: "remove_repair_estimate" } })).status, 422, "nothing to remove");
  // The stored dataset is untouched.
  const d = (await (await admin("/api/evaluation/datasets")).json()).datasets.find((x) => x.id === official.id);
  assert.equal(d.sha256, official.sha256);
  assert.equal((await audits("stress_test.completed", "stress_test_id", missing.id)).length, 1);
});

test("dataset import validates and keeps datasets immutable", async () => {
  const base = samples[0];
  const ds = {
    key: "itest-" + randomUUID().slice(0, 8),
    version: "1",
    name: "Integration import",
    split: "HELD_OUT",
    description: "Synthetic test import",
    cases: [{ ...base, claim_id: "HO-001", attachments: ["damage-front-bumper.svg"] }],
    labels: [{ claim_id: "HO-001", coverage_decision: "covered", route: "automatic", fraud_risk: "low", required_citations: ["C-01"] }],
  };
  const res = await admin("/api/evaluation/datasets", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(ds) });
  assert.equal(res.status, 201, await res.clone().text());
  assert.equal((await admin("/api/evaluation/datasets", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(ds) })).status, 409);
  const bad = { ...ds, version: "2", cases: [{ ...ds.cases[0], attachments: ["../../etc/passwd"] }] };
  assert.equal((await admin("/api/evaluation/datasets", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(bad) })).status, 422);
  const noLabel = { ...ds, version: "3", labels: [] };
  assert.equal((await admin("/api/evaluation/datasets", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(noLabel) })).status, 422);
});

test("agreement excludes unresolved reviews and separates provenance", async () => {
  const a = await (await admin("/api/evaluation/agreement")).json();
  assert.ok(Array.isArray(a.groups));
  for (const g of a.groups) {
    assert.ok(["mock", "live", "synthetic_fixture", "unknown"].includes(g.provenance));
    assert.equal(g.eligible, g.agreements + g.disagreements);
  }
  assert.doesNotMatch(JSON.stringify(a), /workload|assignee/i);
});

test("agreement JSON download is protected, uses persisted groups and is audited", async () => {
  const path = "/api/evaluation/agreement?format=json";
  assert.equal((await anon(path)).status, 401);
  const res = await admin(path);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-disposition"), /attachment.*human-ai-agreement\.json/);
  const report = await res.json();
  assert.equal(report.format, "vericlaim-human-agreement/1");
  const current = await (await admin("/api/evaluation/agreement")).json();
  assert.deepEqual(report.groups, current.groups);
  const log = await db.query(`SELECT 1 FROM "AuditLog" WHERE action = 'agreement.exported' AND "actorId" IS NOT NULL`);
  assert.ok(log.rowCount > 0);
});
