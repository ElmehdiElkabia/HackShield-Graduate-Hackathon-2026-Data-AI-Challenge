// HTTP checks for human review, fraud investigation and evidence annotations (Task 11) against a
// running local server with the mock AI engine and seeded demonstration accounts. Creates new
// synthetic claims only; never modifies existing records.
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
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
test.after(() => db.end());

const sample = (id) => samples.find((s) => s.claim_id === id);
async function sampleClaim(s) {
  const res = await admin.json("/api/claims", "POST", {
    policy_id: s.policy_id,
    incident: s.incident,
    estimated_amount_eur: s.estimated_amount_eur,
    reported_by: s.reported_by,
    intake: { method: "sample", source_id: s.claim_id },
    attachment_references: s.attachments.map((a) => a.split("/").at(-1)),
  }, { "Idempotency-Key": randomUUID() });
  assert.equal(res.status, 201, await res.clone().text());
  return (await res.json()).claim.id;
}
async function analyse(id) {
  const res = await admin(`/api/claims/${id}/analyses`, { method: "POST", headers: { "Idempotency-Key": randomUUID() } });
  assert.equal(res.status, 202, await res.clone().text());
  const ack = await res.json();
  for (let i = 0; i < 60; i++) {
    const job = await (await admin(ack.status_url)).json();
    if (job.status === "done" || job.status === "failed") return job;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error("analysis did not finish");
}
async function analysedClaim(sampleId) {
  const id = await sampleClaim(sample(sampleId));
  const job = await analyse(id);
  assert.equal(job.status, "done");
  const runId = (await (await admin(`/api/claims/${id}`)).json()).runs[0].id;
  return { id, runId, r: job.result, base: `/api/claims/${encodeURIComponent(id)}/analyses/${runId}/review` };
}
const state = async (who, base) => {
  const res = await who(base);
  assert.equal(res.status, 200, await res.clone().text());
  return res.json();
};
const snapshot = async (runId) => (await db.query('SELECT "jobSnapshot", "evidenceStore" FROM "AnalysisRun" WHERE id=$1', [runId])).rows[0];
const audits = async (id, action) =>
  (await db.query('SELECT a.metadata FROM "AuditLog" a JOIN "Claim" c ON c.id=a."claimId" WHERE c.reference=$1 AND a.action=$2 ORDER BY a."createdAt"', [id, action])).rows.map((r) => r.metadata);
const claimRow = async (id) => (await db.query('SELECT status, queue, "decisionStatus", "coverageDecision" FROM "Claim" WHERE reference=$1', [id])).rows[0];

const human = await analysedClaim("CLM-SYN-002");
const fraud = await analysedClaim("CLM-SYN-003");
const evId = (r, type) => r.evidence_store.evidences.find((e) => (type ? e.source_type === type : e.source_type !== "contract")).evidence_id;

test("CLM-SYN-002 is routed to human review and the review task is created once", async () => {
  assert.equal(human.r.route, "human_review");
  assert.equal((await claimRow(human.id)).queue, "HUMAN_REVIEW");
  const before = await state(admin, human.base);
  assert.deepEqual(before.tasks, []);
  assert.equal(before.metrics.reviewed, 0);
  assert.equal(before.metrics.unreviewed, human.r.assertions.length);
  // Concurrent and repeated starts never create a second active review for the same run.
  const results = await Promise.all([1, 2, 3].map(() => admin.json(human.base, "POST", { type: "HUMAN" })));
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 200, 201]);
  const ids = new Set(await Promise.all(results.map(async (r) => (await r.json()).task.id)));
  assert.equal(ids.size, 1);
  assert.equal((await db.query('SELECT count(*)::int n FROM "ReviewTask" WHERE "analysisRunId"=$1', [human.runId])).rows[0].n, 1);
  const s = await state(admin, human.base);
  assert.equal(s.tasks[0].status, "IN_PROGRESS");
  assert.equal(s.tasks[0].aiDecision, "undetermined");
  assert.equal((await audits(human.id, "review.started")).length, 1);
  // A claim outside the fraud queue cannot get a fraud review.
  assert.equal((await admin.json(human.base, "POST", { type: "FRAUD" })).status, 409);
});

test("assertion assessments are validated, revisable with history, and protected against lost updates", async () => {
  const path = human.base + "/assertions";
  const ev = evId(human.r);
  const bad = async (body, code = 422) => assert.equal((await admin.json(path, "POST", { index: 0, expected: null, ...body })).status, code, JSON.stringify(body));
  await bad({ verdict: "SUPPORTED", evidence_ids: [] });
  await bad({ verdict: "SUPPORTED", evidence_ids: ["ev-not-in-this-run"] });
  await bad({ verdict: "UNSUPPORTED", evidence_ids: [], justification: "no" });
  await bad({ index: 99, verdict: "SUPPORTED", evidence_ids: [ev] });
  await bad({ verdict: "MAYBE", evidence_ids: [ev] });
  // Fraud-run evidence is not accepted on the human run.
  await bad({ verdict: "SUPPORTED", evidence_ids: [evId(fraud.r, "form") + "-x"] });

  const first = await admin.json(path, "POST", { index: 0, verdict: "SUPPORTED", evidence_ids: [ev], expected: null });
  assert.equal(first.status, 201, await first.clone().text());
  const a1 = (await first.json()).id;
  // Same submission again is a replay, not a duplicate.
  const replay = await admin.json(path, "POST", { index: 0, verdict: "SUPPORTED", evidence_ids: [ev], expected: null });
  assert.equal((await replay.json()).replayed, true);
  // A stale client (still believes nothing is assessed) cannot overwrite the assessment.
  assert.equal((await admin.json(path, "POST", { index: 0, verdict: "UNSUPPORTED", justification: "The photo shows another car.", evidence_ids: [], expected: null })).status, 409);
  // Two reviewers revising the same version at once: exactly one wins.
  const race = await Promise.all(
    ["The repair estimate is missing from the dossier.", "No document confirms the damage location."].map((j) =>
      admin.json(path, "POST", { index: 0, verdict: "INSUFFICIENT_EVIDENCE", justification: j, evidence_ids: [ev], expected: a1 }),
    ),
  );
  assert.deepEqual(race.map((r) => r.status).sort(), [201, 409]);
  const s = await state(admin, human.base);
  assert.equal(s.assessments.length, 1);
  assert.equal(s.assessments[0].verdict, "INSUFFICIENT_EVIDENCE");
  assert.equal(s.history.length, 1);
  assert.equal(s.history[0].verdict, "SUPPORTED");
  assert.equal(s.metrics.insufficient, 1);
  assert.equal(s.metrics.supported, 0);
  const rows = (await db.query('SELECT id, "revisesId", verdict FROM "AssertionReview" WHERE "analysisRunId"=$1 ORDER BY "createdAt"', [human.runId])).rows;
  assert.equal(rows.length, 2);
  assert.equal(rows[1].revisesId, rows[0].id, "revisions keep the chain");
  const logged = await audits(human.id, "assertion.reviewed");
  assert.deepEqual(logged.map((m) => m.verdict), ["SUPPORTED", "INSUFFICIENT_EVIDENCE"]);
  assert.equal(logged[1].previous_verdict, "SUPPORTED");
});

test("evidence annotations stay on their run, keep revisions and are audited", async () => {
  const path = human.base + "/annotations";
  const ev = evId(human.r);
  assert.equal((await admin.json(path, "POST", { target_type: "EVIDENCE", target: "ev-unknown", category: "CONCERN", body: "Not in this run" })).status, 422);
  assert.equal((await admin.json(path, "POST", { target_type: "EVIDENCE", target: ev, category: "CONCERN", body: "" })).status, 422);
  assert.equal((await admin.json(path, "POST", { target_type: "FRAUD_SIGNAL", target: "signal:0", category: "CONCERN", body: "No signals in this run" })).status, 422);
  const created = await admin.json(path, "POST", { target_type: "EVIDENCE", target: ev, category: "MISSING_INFORMATION", body: "No repair estimate supports this damage." });
  assert.equal(created.status, 201, await created.clone().text());
  const { id } = await created.json();
  // Cross-claim: the same annotation path under another claim's run is not found.
  assert.equal((await admin.json(`/api/claims/${encodeURIComponent(fraud.id)}/analyses/${human.runId}/review/annotations`, "POST", { target_type: "EVIDENCE", target: ev, category: "CONCERN", body: "cross claim" })).status, 404);
  const edit = await admin.json(path + "/" + id, "PATCH", { category: "CONCERN", body: "Repair estimate missing; photo alone is insufficient.", version: 0 });
  assert.equal(edit.status, 200, await edit.clone().text());
  assert.equal((await admin.json(path + "/" + id, "PATCH", { category: "OBSERVATION", body: "stale edit", version: 0 })).status, 409);
  const s = await state(admin, human.base);
  const a = s.annotations.find((x) => x.id === id);
  assert.equal(a.category, "CONCERN");
  assert.equal(a.version, 1);
  assert.equal(a.revisions, 1);
  const rev = (await db.query('SELECT body, version FROM "EvidenceAnnotationRevision" WHERE "annotationId"=$1', [id])).rows;
  assert.deepEqual(rev, [{ body: "No repair estimate supports this damage.", version: 0 }]);
  assert.equal((await audits(human.id, "evidence.annotated")).length, 1);
  assert.equal((await audits(human.id, "evidence.annotation_updated")).length, 1);
  // The AI EvidenceStore is untouched by annotations.
  assert.doesNotMatch(JSON.stringify((await snapshot(human.runId)).evidenceStore), /repair estimate missing/i);
});

test("requesting evidence closes the review; re-analysis starts a new run without carrying approvals over", async () => {
  const before = await snapshot(human.runId);
  const task = (await state(admin, human.base)).tasks[0];
  const out = human.base + "/outcome";
  assert.equal((await admin.json(out, "POST", { type: "HUMAN", outcome: "CONFIRM_COVERAGE", justification: "Looks fine to me overall.", evidence_ids: [evId(human.r)], clause_ids: ["C-03"], version: task.version })).status, 422, "no approval while assertions are insufficient or unreviewed");
  assert.equal((await admin.json(out, "POST", { type: "HUMAN", outcome: "DECLINE_COVERAGE", justification: "Declining without clause reference.", evidence_ids: [evId(human.r)], clause_ids: [], version: task.version })).status, 422);
  assert.equal((await admin.json(out, "POST", { type: "HUMAN", outcome: "REQUEST_EVIDENCE", justification: "short", version: task.version })).status, 422);
  assert.equal((await admin.json(out, "POST", { type: "HUMAN", outcome: "REQUEST_EVIDENCE", justification: "Please provide the repair estimate.", version: task.version + 5 })).status, 409, "stale version");
  const body = { type: "HUMAN", outcome: "REQUEST_EVIDENCE", justification: "Please provide the repair estimate.", version: task.version };
  const res = await admin.json(out, "POST", body);
  assert.equal(res.status, 200, await res.clone().text());
  assert.equal((await (await admin.json(out, "POST", body)).json()).replayed, true, "repeating the submission is safe");
  assert.equal((await admin.json(out, "POST", { ...body, outcome: "KEEP_UNDETERMINED" })).status, 409);
  const s = await state(admin, human.base);
  assert.equal(s.tasks[0].status, "EVIDENCE_REQUESTED");
  assert.equal(s.tasks[0].humanDecision, null);
  assert.deepEqual(await claimRow(human.id), { status: "AWAITING_REVIEW", queue: "HUMAN_REVIEW", decisionStatus: "PENDING", coverageDecision: "UNDETERMINED" });
  assert.deepEqual(await snapshot(human.runId), before, "the AI result is never modified");
  assert.equal((await audits(human.id, "review.evidence_requested")).length, 1);

  // New evidence through the Task 08 upload, then a new analysis run.
  const form = new FormData();
  form.append("files", new File(["Repair estimate EUR 1,200"], "repair-estimate-2.txt", { type: "text/plain" }));
  assert.equal((await admin(`/api/claims/${human.id}/files`, { method: "POST", body: form })).status, 201);
  await analyse(human.id);
  const newRun = (await (await admin(`/api/claims/${human.id}`)).json()).runs[0].id;
  assert.notEqual(newRun, human.runId);
  const fresh = await state(admin, `/api/claims/${human.id}/analyses/${newRun}/review`);
  assert.deepEqual([fresh.tasks.length, fresh.assessments.length, fresh.annotations.length, fresh.metrics.reviewed], [0, 0, 0, 0]);
  // The old run keeps its review history but is read-only.
  const old = await state(admin, human.base);
  assert.equal(old.latest, false);
  assert.equal(old.assessments.length, 1);
  assert.equal(old.annotations.length, 1);
  assert.equal((await admin.json(human.base + "/assertions", "POST", { index: 0, verdict: "SUPPORTED", evidence_ids: [evId(human.r)], expected: old.assessments[0].id })).status, 409);
});

test("CLM-SYN-003 fraud investigation: annotate signals and comparisons, record a justified override", async () => {
  assert.equal(fraud.r.route, "fraud_review");
  assert.ok(fraud.r.fraud_score >= 0.5);
  const before = await snapshot(fraud.runId);
  assert.equal((await admin.json(fraud.base, "POST", { type: "FRAUD" })).status, 201);
  const notes = fraud.base + "/annotations";
  for (const [target_type, target] of [["FRAUD_SIGNAL", "signal:0"], ["CONSISTENCY_ISSUE", "issue:0"], ["COMPARISON", "comparison:amount"]]) {
    const r = await admin.json(notes, "POST", { target_type, target, category: "CONTRADICTION", body: "Estimate dated before the incident; further investigation required." });
    assert.equal(r.status, 201, target);
  }
  const task = (await state(admin, fraud.base)).tasks[0];
  const contract = fraud.r.evidence_store.evidences.find((e) => e.source_type === "contract");
  const res = await admin.json(fraud.base + "/outcome", "POST", {
    type: "FRAUD",
    outcome: "DECLINE_COVERAGE",
    justification: "Suspected inconsistency between estimate date and incident date confirmed by documents.",
    evidence_ids: [contract.evidence_id],
    clause_ids: [contract.attributes.clause_id],
    version: task.version,
  });
  assert.equal(res.status, 200, await res.clone().text());
  const s = await state(admin, fraud.base);
  assert.equal(s.tasks[0].status, "COMPLETED");
  assert.equal(s.tasks[0].humanDecision, "DECLINE_COVERAGE");
  assert.equal(s.tasks[0].aiDecision, "undetermined", "the AI decision is shown beside, not replaced");
  assert.equal(s.tasks[0].override, true);
  assert.equal(s.tasks[0].letter.status, "REQUIRES_REVISION");
  assert.equal(s.aiLetterRequiresRevision, true);
  assert.deepEqual(await snapshot(fraud.runId), before, "fraud score, assertions and EvidenceStore unchanged");
  const claim = await claimRow(fraud.id);
  assert.deepEqual([claim.status, claim.decisionStatus, claim.coverageDecision], ["COMPLETED", "DECLINED", "UNDETERMINED"]);
  assert.equal((await audits(fraud.id, "decision.overridden"))[0].human_decision, "DECLINE_COVERAGE");
  assert.equal((await audits(fraud.id, "review.completed")).length, 1);

  // Letter: the unchanged AI draft cannot be approved after an override; a revised one can.
  const letter = fraud.base + "/letter";
  const v = s.tasks[0].version;
  assert.equal((await admin.json(letter, "PUT", { type: "FRAUD", status: "REVIEWED", text: fraud.r.letter.text, version: v })).status, 422);
  const revised = "Dear policyholder, after review your claim is declined under clause " + contract.attributes.clause_id + ". You may provide further documents.";
  const saved = await admin.json(letter, "PUT", { type: "FRAUD", status: "REVIEWED", text: revised, version: v });
  assert.equal(saved.status, 200, await saved.clone().text());
  const after = await state(admin, fraud.base);
  assert.equal(after.tasks[0].letter.status, "REVIEWED");
  assert.equal(after.tasks[0].letter.text, revised);
  assert.equal((await snapshot(fraud.runId)).jobSnapshot.result.letter.text, fraud.r.letter.text, "AI draft unchanged");
  assert.equal((await audits(fraud.id, "letter.reviewed")).length, 1);
});

test("confirming coverage works only after every assertion is supported", async () => {
  const c = await analysedClaim("CLM-SYN-002");
  await admin.json(c.base, "POST", { type: "HUMAN" });
  const ev = evId(c.r);
  for (let i = 0; i < c.r.assertions.length; i++)
    assert.equal((await admin.json(c.base + "/assertions", "POST", { index: i, verdict: "SUPPORTED", evidence_ids: [ev], expected: null })).status, 201);
  const task = (await state(admin, c.base)).tasks[0];
  const res = await admin.json(c.base + "/outcome", "POST", { type: "HUMAN", outcome: "CONFIRM_COVERAGE", justification: "All assertions verified against the photo and clause C-03.", evidence_ids: [ev], clause_ids: ["C-03"], version: task.version });
  assert.equal(res.status, 200, await res.clone().text());
  const s = await state(admin, c.base);
  assert.equal(s.metrics.supported, c.r.assertions.length);
  assert.equal(s.tasks[0].humanDecision, "CONFIRM_COVERAGE");
  assert.equal((await claimRow(c.id)).decisionStatus, "APPROVED");
  const rows = (await db.query('SELECT decision, "reviewTaskId" FROM "Review" WHERE "analysisRunId"=$1', [c.runId])).rows;
  assert.deepEqual(rows, [{ decision: "APPROVE", reviewTaskId: s.tasks[0].id }]);
});

test("authorization: session, claim and origin checks; browser identity is ignored", async () => {
  const c = await analysedClaim("CLM-SYN-002");
  // Anonymous and cross-origin requests.
  assert.equal((await fetch(origin + c.base, { headers: { origin } })).status, 401);
  assert.equal((await fetch(origin + c.base, { method: "POST", headers: { origin, "content-type": "application/json" }, body: '{"type":"HUMAN"}' })).status, 401);
  assert.equal((await admin(c.base, { method: "POST", headers: { origin: "https://evil.example", "content-type": "application/json" }, body: '{"type":"HUMAN"}' })).status, 403);
  // A spoofed reviewer ID in the body is ignored: the task records the signed-in user.
  const started = await admin.json(c.base, "POST", { type: "HUMAN", startedById: randomUUID(), reviewerId: randomUUID() });
  assert.equal(started.status, 201);
  const row = (await db.query('SELECT t."startedById", u.email FROM "ReviewTask" t JOIN "User" u ON u.id=t."startedById" WHERE t."analysisRunId"=$1', [c.runId])).rows[0];
  assert.equal(row.email, "admin@vericlaim.example");
  // Unknown or foreign run IDs.
  assert.equal((await admin(`/api/claims/${c.id}/analyses/${randomUUID()}/review`)).status, 404);
  assert.equal((await admin(`/api/claims/${c.id}/analyses/${fraud.runId}/review`)).status, 404);
  // Legacy decision endpoint applies the same rules.
  assert.equal((await admin.json(`/api/claims/${c.id}/reviews`, "POST", { decision: "APPROVE", queue: "human", rationale: "ok" })).status, 422);
  // No internal details leak in errors.
  const err = await (await admin.json(c.base + "/assertions", "POST", { index: "x" })).text();
  assert.doesNotMatch(err, /prisma|stack|\/home\//i);
});

test("review data is reported with mock provenance and never as live inference", async () => {
  const view = await (await admin(`/api/claims/${human.id}/analyses/${human.runId}`)).json();
  assert.equal(view.run.provenance, "mock");
  const ws = await (await admin("/api/workspace?scope=review")).json();
  const row = ws.rows.find((r) => r.claim.claim_id === human.id);
  assert.ok(row, "the reviewed claim appears in the review workspace");
  assert.equal(row.engineMode, "mock");
  assert.deepEqual(row.reviewTasks, []); // latest run is the re-analysed one: no review yet
});

test("a completed review can be reopened with a justification, preserving its closed state", async () => {
  const c = await analysedClaim("CLM-SYN-002");
  await admin.json(c.base, "POST", { type: "HUMAN" });
  const ev = evId(c.r);
  for (let i = 0; i < c.r.assertions.length; i++) await admin.json(c.base + "/assertions", "POST", { index: i, verdict: "SUPPORTED", evidence_ids: [ev], expected: null });
  let task = (await state(admin, c.base)).tasks[0];
  const reopen = (body) => admin.json(c.base + "/reopen", "POST", { type: "HUMAN", version: task.version, ...body });
  assert.equal((await reopen({ justification: "Reopening an unfinished review." })).status, 409, "only completed reviews");
  await admin.json(c.base + "/outcome", "POST", { type: "HUMAN", outcome: "CONFIRM_COVERAGE", justification: "All assertions verified against the photo and clause C-03.", evidence_ids: [ev], clause_ids: ["C-03"], version: task.version });
  task = (await state(admin, c.base)).tasks[0];
  const letter = "Dear customer, after human review your claim is covered under clause C-03.";
  assert.equal((await admin.json(c.base + "/letter", "PUT", { type: "HUMAN", status: "REVIEWED", text: letter, version: task.version })).status, 200);
  task = (await state(admin, c.base)).tasks[0];
  assert.equal(task.letter.status, "REVIEWED");
  const before = await snapshot(c.runId);

  // Letter and record export of the completed review.
  const html = await admin(c.base + "/letter/export?type=HUMAN&format=html");
  assert.equal(html.status, 200);
  assert.match(html.headers.get("content-security-policy"), /default-src 'none'/);
  const body = await html.text();
  assert.match(body, /Synthetic hackathon prototype output/);
  assert.match(body, /Verified/);
  assert.ok(body.includes(c.r.letter.text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;")), "original AI draft preserved");
  const rec = await (await admin(c.base + "/export?type=HUMAN")).json();
  assert.equal(rec.review.human_decision, "CONFIRM_COVERAGE");
  assert.doesNotMatch(JSON.stringify(rec), /storageKey|\/home\/|passwordHash|DATABASE_URL/);
  assert.equal((await admin(c.base + "/export?type=HUMAN&format=html")).status, 200);

  assert.equal((await reopen({ justification: "short" })).status, 422);
  assert.equal((await reopen({ justification: "Stale version reopening attempt.", version: task.version + 3 })).status, 409);
  const res = await reopen({ justification: "New repair invoice contradicts the estimate." });
  assert.equal(res.status, 200, await res.clone().text());
  const s = await state(admin, c.base);
  const t = s.tasks[0];
  assert.equal(t.status, "IN_PROGRESS");
  assert.equal(t.humanDecision, null);
  assert.equal(t.revision, 1);
  assert.equal(t.letter.status, "REQUIRES_REVISION", "letter must be verified again");
  assert.equal(t.letter.text, letter, "working copy kept");
  assert.equal(t.revisions.length, 1);
  assert.equal(t.revisions[0].humanDecision, "CONFIRM_COVERAGE");
  assert.equal(t.revisions[0].letterStatus, "REVIEWED");
  assert.equal(t.revisions[0].reviewedLetter, letter);
  assert.equal(t.revisions[0].reopenReason, "New repair invoice contradicts the estimate.");
  assert.equal(s.metrics.supported, c.r.assertions.length, "assessments untouched");
  assert.deepEqual(await claimRow(c.id), { status: "AWAITING_REVIEW", queue: "HUMAN_REVIEW", decisionStatus: "PENDING", coverageDecision: "UNDETERMINED" });
  assert.deepEqual(await snapshot(c.runId), before, "the AI result is never modified");
  assert.equal((await audits(c.id, "review.reopened")).length, 1);
  // Revisions are append-only in the database.
  await assert.rejects(db.query('UPDATE "ReviewTaskRevision" SET "reopenReason"=$1 WHERE "reviewTaskId"=$2', ["x", t.id]), /append-only/);
  // A reopened letter export is a draft, not verified.
  assert.match(await (await admin(c.base + "/letter/export?type=HUMAN&format=txt")).text(), /DRAFT, NOT VERIFIED/);
  assert.ok((await audits(c.id, "letter.exported")).length >= 2);
  const exportFormats = (await audits(c.id, "review.exported")).map(event => event.format).sort();
  assert.deepEqual(exportFormats, ["html", "json"]);

  // Completing again finalizes it; the claim decision is restored by the new completion.
  const again = await admin.json(c.base + "/outcome", "POST", { type: "HUMAN", outcome: "DECLINE_COVERAGE", justification: "The new invoice shows damage outside clause C-03.", evidence_ids: [ev], clause_ids: ["C-03"], version: t.version });
  assert.equal(again.status, 200, await again.clone().text());
  const done = (await state(admin, c.base)).tasks[0];
  assert.equal(done.status, "COMPLETED");
  assert.equal(done.humanDecision, "DECLINE_COVERAGE");
  assert.equal(done.revisions.length, 1);
  assert.equal((await claimRow(c.id)).decisionStatus, "DECLINED");
});
