// HTTP checks for claim management against a running local server with the demonstration accounts
// seeded. Creates new synthetic claims only; never modifies or deletes existing records.
import { config } from "dotenv";
import assert from "node:assert/strict";
import { test } from "node:test";
import pg from "pg";
import samples from "../../../data/synthetic-dataset/claims.json" with { type: "json" };
import policies from "../../../data/synthetic-dataset/policies.json" with { type: "json" };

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
  const call = (path, init = {}) => fetch(origin + path, { ...init, headers: { cookie: cookie(), origin, ...init.headers } });
  call.json = (path, method, body, headers = {}) => call(path, { method, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  return call;
}

const admin = await signIn("admin@vericlaim.example", process.env.DEV_ADMIN_PASSWORD);
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
const key = () => ({ "Idempotency-Key": crypto.randomUUID() });
const audit = async (reference, action) =>
  (await db.query('SELECT a.metadata, a."actorId" FROM "AuditLog" a JOIN "Claim" c ON c.id=a."claimId" WHERE c.reference=$1 AND a.action=$2', [reference, action])).rows;

test.after(() => db.end());

test("the official policy catalog is seeded and served read-only", async () => {
  const res = await admin("/api/policies");
  assert.equal(res.status, 200);
  const { policies: served } = await res.json();
  for (const p of policies) {
    const s = served.find((x) => x.policy_id === p.policy_id);
    assert.ok(s, p.policy_id + " missing");
    assert.equal(s.product, p.product);
    assert.deepEqual(s.coverage, p.coverage);
    assert.equal(Number(s.deductible_eur), p.deductible_eur);
    assert.equal(s.effective_from, p.effective_from);
  }
  assert.equal((await admin("/api/policies", { method: "POST" })).status, 405);
});

test("manual claim: created with server-assigned ID, creator from the session, audited", async () => {
  const res = await admin.json("/api/claims", "POST", { policy_id: "POL-SYN-AUTO-001", incident: { date: "2026-11-17", type: "collision" } }, key());
  assert.equal(res.status, 201);
  const { claim } = await res.json();
  assert.match(claim.id, /^CLM-\d{4}-\d{6}$/);
  assert.equal(claim.status, "received");
  assert.equal(claim.decision, null, "a new claim carries no decision");
  assert.equal(claim.eligibleAmountEur, null);
  const [event] = await audit(claim.id, "claim.created");
  assert.ok(event?.actorId);
});

test("duplicate submissions with one key return the same claim; changed facts conflict", async () => {
  const headers = key();
  const body = { policy_id: "POL-SYN-AUTO-002", incident: { date: "2026-11-20", type: "collision" }, estimated_amount_eur: 4200 };
  const first = await (await admin.json("/api/claims", "POST", body, headers)).json();
  const again = await admin.json("/api/claims", "POST", body, headers);
  assert.equal(again.status, 200);
  assert.equal((await again.json()).claim.id, first.claim.id);
  const changed = await admin.json("/api/claims", "POST", { ...body, estimated_amount_eur: 9999 }, headers);
  assert.equal(changed.status, 409);
});

test("all four official sample dossiers save as new claims with their declared values unchanged", async () => {
  for (const s of samples) {
    const res = await admin.json("/api/claims", "POST", {
      policy_id: s.policy_id,
      incident: s.incident,
      estimated_amount_eur: s.estimated_amount_eur,
      reported_by: s.reported_by,
      intake: { method: "sample", source_id: s.claim_id },
      attachment_references: s.attachments.map((a) => a.split("/").at(-1)),
    }, key());
    assert.equal(res.status, 201, s.claim_id);
    const { claim } = await res.json();
    assert.notEqual(claim.id, s.claim_id, "samples never overwrite the official IDs");
    assert.equal(Number(claim.estimatedAmountEur), s.estimated_amount_eur);
    assert.equal(claim.decision, null, "expected results are never copied into a live claim");
    const detail = await (await admin("/api/claims/" + claim.id)).json();
    assert.equal(detail.claim.intakeMethod, "SAMPLE");
    assert.equal(detail.claim.sourceReference, s.claim_id);
    assert.equal(detail.policy.policy_id, s.policy_id);
    assert.equal(detail.runs.length, 0);
    assert.equal((await audit(claim.id, "dossier.imported")).length, 1);
  }
});

test("JSON import is audited; a dossier without supporting files is accepted", async () => {
  const res = await admin.json("/api/claims", "POST", { policy_id: "POL-SYN-AUTO-003", incident: { date: "2026-11-25", type: "collision" }, intake: { method: "import", source_id: "EXT-42" } }, key());
  assert.equal(res.status, 201);
  const { claim } = await res.json();
  const [event] = await audit(claim.id, "dossier.imported");
  assert.equal(event.metadata.method, "IMPORT");
});

test("unknown policies, invalid data and traversal references are rejected with 422", async () => {
  const bad = [
    { policy_id: "POL-UNKNOWN-9", incident: { date: "2026-11-17", type: "collision" } },
    { policy_id: "POL-SYN-AUTO-001", incident: { date: "2999-01-01", type: "collision" } },
    { policy_id: "POL-SYN-AUTO-001", incident: { date: "2026-11-17", type: "collision" }, estimated_amount_eur: -5 },
    { policy_id: "POL-SYN-AUTO-001", incident: { date: "2026-11-17", type: "collision" }, attachment_references: ["../../.env"] },
    { policy_id: "POL-SYN-AUTO-001", incident: { date: "2026-11-17", type: "collision" }, coverage_decision: "covered" },
  ];
  for (const body of bad) {
    const res = await admin.json("/api/claims", "POST", body, key());
    assert.equal(res.status, 422, JSON.stringify(body));
    const err = await res.json();
    assert.equal(err.status, "error");
    assert.doesNotMatch(JSON.stringify(err), /prisma|postgres|stack|at \w+ \(/i);
  }
  const malformed = await admin("/api/claims", { method: "POST", headers: { "content-type": "application/json" }, body: "{" });
  assert.equal(malformed.status, 422);
});

test("search, filters, sorting and bounded pagination", async () => {
  const res = await admin("/api/claims?q=CLM-&status=received&sort=reference&dir=asc&page=1&pageSize=2");
  assert.equal(res.status, 200);
  const list = await res.json();
  assert.ok(list.items.length <= 2);
  assert.ok(list.total >= list.items.length);
  assert.equal(list.totalPages, Math.max(1, Math.ceil(list.total / 2)));
  assert.ok(list.items.every((c) => c.status === "received"));
  const ids = list.items.map((c) => c.id);
  assert.deepEqual(ids, [...ids].sort());
  assert.equal((await admin("/api/claims?pageSize=500")).status, 422);
  assert.equal((await admin("/api/claims?sort=passwordHash")).status, 422);
});

test("edit with version, conflict on stale version, archive keeps history", async () => {
  const { claim } = await (await admin.json("/api/claims", "POST", { policy_id: "POL-SYN-AUTO-001", incident: { date: "2026-11-17", type: "collision" } }, key())).json();
  const url = "/api/claims/" + claim.id;
  const edited = await admin.json(url, "PATCH", { version: 0, estimated_amount_eur: "1200.50" });
  assert.equal(edited.status, 200);
  assert.equal((await admin.json(url, "PATCH", { version: 0, reported_by: "broker" })).status, 409);
  assert.equal((await admin.json(url + "/archive", "POST", { version: 1, reason: "Duplicate test claim" })).status, 200);
  assert.equal((await admin.json(url, "PATCH", { version: 2, reported_by: "broker" })).status, 409);
  const { events } = await (await admin(url + "/history")).json();
  const actions = events.map((e) => e.action);
  for (const a of ["claim.created", "claim.updated", "claim.archived"]) assert.ok(actions.includes(a), a);
  const active = await (await admin("/api/claims?q=" + claim.id)).json();
  assert.equal(active.total, 0, "archived claims leave the active list");
  const archived = await (await admin("/api/claims?archived=only&q=" + claim.id)).json();
  assert.equal(archived.total, 1);
});

test("signed-out and cross-site callers cannot read, create or edit claims", async () => {
  const { claim } = await (await admin.json("/api/claims", "POST", { policy_id: "POL-SYN-AUTO-001", incident: { date: "2026-11-17", type: "collision" } }, key())).json();
  const anon = (p, init = {}) => fetch(origin + p, { ...init, headers: { origin, "content-type": "application/json", ...init.headers } });
  assert.equal((await anon("/api/claims", { method: "POST", body: JSON.stringify({ policy_id: "POL-SYN-AUTO-001", incident: { date: "2026-11-17", type: "collision" } }) })).status, 401);
  assert.equal((await anon("/api/claims/" + claim.id, { method: "PATCH", body: JSON.stringify({ version: 0, reported_by: "x" }) })).status, 401);
  assert.equal((await anon("/api/claims/" + claim.id)).status, 401);
  assert.equal((await anon("/api/claims/" + claim.id + "/history")).status, 401);
  assert.equal((await fetch(origin + "/api/claims")).status, 401);
  assert.equal((await admin.json("/api/claims/" + claim.id, "PATCH", { version: 0, reported_by: "x" }, { origin: "https://evil.example" })).status, 403);
  assert.equal((await admin("/api/claims/CLM-0000-999999")).status, 404);
});

test("dashboard figures match the authorized list and report their denominators", async () => {
  const stats = await (await admin("/api/dashboard/stats")).json();
  const list = await (await admin("/api/claims?pageSize=1")).json();
  assert.equal(stats.counts.total, list.counts.all);
  const r = stats.counts.rates.automaticResolution;
  assert.equal(r.denominator, stats.counts.analysed);
  assert.equal(r.value, r.denominator ? r.numerator / r.denominator : null);
  assert.equal((await admin("/api/dashboard/stats?days=13")).status, 422);
});
