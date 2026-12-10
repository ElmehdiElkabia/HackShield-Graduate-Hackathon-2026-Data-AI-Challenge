import { config } from "dotenv";
import assert from "node:assert/strict";
import pg from "pg";

config({ path: [".env.local", ".env"], quiet: true });
const origin = process.env.CLAIMS_TEST_URL ?? "http://127.0.0.1:3000";
assert.ok(["127.0.0.1", "localhost"].includes(new URL(origin).hostname));
assert.ok(process.env.DEV_ADMIN_PASSWORD, "seed the administrator first (npm run seed:dev-users)");

// Sign in as the administrator through Auth.js (double-submit CSRF token).
const jar = new Map();
const remember = (res) => {
  for (const c of res.headers.getSetCookie()) {
    const [pair] = c.split(";");
    const i = pair.indexOf("=");
    jar.set(pair.slice(0, i), pair.slice(i + 1));
  }
  return res;
};
const cookie = () => [...jar].map(([k, v]) => k + "=" + v).join("; ");
const { csrfToken } = await remember(await fetch(origin + "/api/auth/csrf")).json();
remember(
  await fetch(origin + "/api/auth/callback/credentials", {
    method: "POST",
    redirect: "manual",
    headers: { cookie: cookie() },
    body: new URLSearchParams({ csrfToken, email: "admin@vericlaim.example", password: process.env.DEV_ADMIN_PASSWORD }),
  }),
);
assert.ok([...jar.keys()].some((k) => k.includes("session-token")), "administrator sign-in failed");
const headers = { cookie: cookie(), origin, "Idempotency-Key": crypto.randomUUID() };
const health = await fetch(origin + "/api/ai/health", { headers });
assert.equal((await health.json()).mode, "mock");
const declaration = { policy_id: "POL-SYN-AUTO-001", incident: { date: "2026-11-17", type: "collision" } };
const create = () => fetch(origin + "/api/claims", {
  method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(declaration),
});
const saved = await create();
assert.equal(saved.status, 201, await saved.clone().text());
const { claim } = await saved.json();
assert.equal((await (await create()).json()).claim.id, claim.id);
const analysisUrl = origin + "/api/claims/" + claim.id + "/analyses";
const body = new FormData();
body.append(
  "files",
  new File(["synthetic"], "quote.txt", { type: "text/plain" }),
);
const submit = () =>
  fetch(analysisUrl, { method: "POST", headers, body });
assert.equal(
  (await fetch(analysisUrl, { method: "POST", headers: { origin }, body })).status,
  401,
);
const accepted = await submit();
assert.equal(accepted.status, 202, await accepted.clone().text());
const ack = await accepted.json();
assert.equal((await (await submit()).json()).job_id, ack.job_id);
await new Promise((resolve) => setTimeout(resolve, 1200));
const read = async () => {
  const response = await fetch(origin + ack.status_url, { headers });
  assert.equal(response.status, 200, await response.clone().text());
  return response.json();
};
const [first, second] = await Promise.all([read(), read()]);
assert.equal(first.status, "done");
assert.deepEqual(first, second);
assert.deepEqual(first, await read());
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
try {
  const {
    rows: [run],
  } = await db.query('SELECT * FROM "AnalysisRun" WHERE "externalJobId"=$1', [
    ack.job_id,
  ]);
  assert.deepEqual(run.jobSnapshot, first);
  assert.deepEqual(run.evidenceStore, first.result.evidence_store);
  assert.equal(run.fileManifest[0].file_id, "f1");
  const audit = await db.query(
    'SELECT id FROM "AuditLog" WHERE action=$1 AND metadata->>$2=$3',
    ["analysis.done", "run_id", run.id],
  );
  assert.equal(audit.rowCount, 1);
  console.log(
    "Verified access control, replay, file mapping, saved result and one completion audit event.",
  );
} finally {
  await db.end();
}
