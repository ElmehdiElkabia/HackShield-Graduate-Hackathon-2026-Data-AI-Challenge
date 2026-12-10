// HTTP checks for analysis run history (Task 10) against a running local server with the mock AI
// engine and the demonstration accounts seeded. Creates new synthetic claims only.
import { config } from "dotenv";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import pg from "pg";
import samples from "../../../data/synthetic-dataset/claims.json" with { type: "json" };

config({ path: [".env.local", ".env"], quiet: true });
const origin = process.env.CLAIMS_TEST_URL ?? "http://127.0.0.1:3000";
assert.ok(["127.0.0.1", "localhost"].includes(new URL(origin).hostname));
for (const k of ["DEV_HANDLER_PASSWORD", "DEV_ANALYST_PASSWORD"]) assert.ok(process.env[k], k + " missing: seed the demonstration accounts first");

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
  return (p, init = {}) => fetch(origin + p, { ...init, headers: { cookie: cookie(), origin, ...init.headers } });
}
const handler = await signIn("handler@vericlaim.example", process.env.DEV_HANDLER_PASSWORD);
const analyst = await signIn("analyst@vericlaim.example", process.env.DEV_ANALYST_PASSWORD);
const anon = (p) => fetch(origin + p, { headers: { origin } });
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
test.after(() => db.end());

async function sampleClaim(s) {
  const res = await handler("/api/claims", {
    method: "POST",
    headers: { "content-type": "application/json", "Idempotency-Key": randomUUID() },
    body: JSON.stringify({
      policy_id: s.policy_id,
      incident: s.incident,
      estimated_amount_eur: s.estimated_amount_eur,
      reported_by: s.reported_by,
      intake: { method: "sample", source_id: s.claim_id },
      attachment_references: s.attachments.map((a) => a.split("/").at(-1)),
    }),
  });
  assert.equal(res.status, 201, await res.clone().text());
  return (await res.json()).claim.id;
}
async function analyse(id) {
  const res = await handler(`/api/claims/${id}/analyses`, { method: "POST", headers: { "Idempotency-Key": randomUUID() } });
  assert.equal(res.status, 202, await res.clone().text());
  const ack = await res.json();
  for (let i = 0; i < 60; i++) {
    const job = await (await handler(ack.status_url)).json();
    if (job.status === "done" || job.status === "failed") return { ack, job };
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error("analysis did not finish");
}
const runs = async (id) => (await (await handler(`/api/claims/${id}`)).json()).runs;
const view = async (who, id, runId) => who(`/api/claims/${encodeURIComponent(id)}/analyses/${encodeURIComponent(runId)}`);
const SECRET = /claims\/[0-9a-f-]{36}\/[0-9a-f-]{36}|storageKey|\/home\/|\/var\/|FILE_STORAGE_ROOT|password/i;

const made = [];
test("each sample scenario's run view is self-contained, validated and labelled as mock output", async () => {
  for (const s of samples) {
    const id = await sampleClaim(s);
    const { ack, job } = await analyse(id);
    const [run] = await runs(id);
    const res = await view(handler, id, run.id);
    assert.equal(res.status, 200, await res.clone().text());
    const v = await res.json();
    made.push({ id, run: v, sample: s });
    assert.equal(v.run.jobId, ack.job_id);
    assert.equal(v.run.latest, true);
    // Mock output is never presented as real inference.
    assert.equal(v.run.provenance, "mock", s.claim_id);
    assert.notEqual(v.run.provenance, "live");
    assert.equal(v.validation.status, job.status === "done" ? "valid" : "not_available");
    assert.deepEqual(v.job, job);
    assert.equal(v.input.incident.date, s.incident.date);
    assert.deepEqual(v.files.map((f) => f.file_id), s.attachments.map((_, i) => "f" + (i + 1)));
    for (const f of v.files) {
      assert.ok(f.available && f.url, s.claim_id + " " + f.filename);
      assert.ok(f.url.startsWith(`/api/claims/${encodeURIComponent(id)}/files/`), "only the authorized file endpoint");
      assert.equal((await handler(f.url)).status, 200);
      assert.equal((await anon(f.url)).status, 401);
    }
    assert.doesNotMatch(JSON.stringify(v), SECRET, "no storage keys, paths or credentials");
    assert.equal(v.policy.policy_id, s.policy_id);
  }
});

test("historical runs stay isolated: an earlier run keeps its own snapshot, files and result", async () => {
  const { id } = made[0];
  const before = (await (await view(handler, id, (await runs(id))[0].id)).json());
  // Change the dossier, then analyse again.
  const files = await (await handler(`/api/claims/${id}/files`)).json();
  assert.equal((await handler(files.files[0].url, { method: "DELETE" })).status, 200);
  await analyse(id);
  const list = await runs(id);
  assert.equal(list.length, 2);
  const old = await (await view(handler, id, list[1].id)).json();
  const latest = await (await view(handler, id, list[0].id)).json();
  assert.equal(old.run.latest, false);
  assert.deepEqual(old.job, before.job, "the earlier run's result is unchanged");
  assert.deepEqual(old.files.map((f) => f.filename), before.files.map((f) => f.filename));
  assert.notDeepEqual(latest.files.map((f) => f.filename), old.files.map((f) => f.filename));
  assert.notEqual(latest.run.jobId, old.run.jobId);
  // A file removed later stays openable for the run that used it.
  const removed = old.files.find((f) => f.claim_file_id === files.files[0].id);
  assert.match(removed.note, /Removed from the dossier later/);
  assert.equal((await handler(removed.url)).status, 200);
});

test("runs are only reachable through their own claim and by authorized users", async () => {
  const [a, b] = made;
  // Another claim's run ID through this claim's URL is not found.
  assert.equal((await view(handler, b.id, a.run.run.id)).status, 404);
  assert.equal((await view(handler, a.id, randomUUID())).status, 404);
  assert.equal((await view(handler, a.id, "../files")).status, 404);
  assert.equal((await view(handler, "CLM-0000-999999", a.run.run.id)).status, 404);
  const anonRes = await anon(`/api/claims/${a.id}/analyses/${a.run.run.id}`);
  assert.equal(anonRes.status, 401);
  // The fraud analyst sees a run exactly when they may see the claim.
  const claimStatus = (await analyst(`/api/claims/${a.id}`)).status;
  const runStatus = (await view(analyst, a.id, a.run.run.id)).status;
  assert.equal(runStatus, claimStatus === 200 ? 200 : 404);
  const body = await (await view(handler, b.id, a.run.run.id)).text();
  assert.doesNotMatch(body, SECRET);
  assert.doesNotMatch(body, /prisma|stack|at \//i, "no internal errors");
});

test("a stored result that breaks the contract is reported invalid, never as a decision", async () => {
  // Test-created claim only: corrupt the snapshot of its own run to simulate an invalid engine output.
  const { id, run } = made[3];
  await db.query(`UPDATE "AnalysisRun" SET "jobSnapshot" = jsonb_set("jobSnapshot", '{result,citations}', '["ev-does-not-exist"]') WHERE id=$1`, [run.run.id]);
  const v = await (await view(handler, id, run.run.id)).json();
  assert.equal(v.validation.status, "invalid");
  assert.equal(v.job, null);
  assert.ok(v.validation.issues.length);
  // The workspace list keeps working and shows the claim as failed, without a decision.
  const ws = await handler("/api/workspace");
  assert.equal(ws.status, 200);
  const row = (await ws.json()).rows.find((r) => r.claim.claim_id === id);
  assert.equal(row.result, null);
  assert.equal(row.status, "failed");
  assert.match(row.failure, /does not match the agreed contract/);
});
