/**
 * End-to-end authentication and authorization checks against a running local server
 * (npm run dev) with the administrator seeded (npm run seed:dev-users).
 * Uses only synthetic data. Creates disposable accounts named itest-*@vericlaim.example directly in
 * the database (there is no account-creation endpoint) and leaves them retired: role NULL,
 * inactive (users are never deleted). Run: npm run test:auth-db
 */
import { config } from "dotenv";
import assert from "node:assert/strict";
import pg from "pg";
import { hashPassword } from "../src/lib/auth/password.ts";

config({ path: [".env.local", ".env"], quiet: true });
const origin = process.env.CLAIMS_TEST_URL ?? "http://127.0.0.1:3000";
assert.ok(["127.0.0.1", "localhost"].includes(new URL(origin).hostname), "local servers only");
assert.ok(process.env.DEV_ADMIN_PASSWORD, "DEV_ADMIN_PASSWORD missing: seed the administrator first");

const started = new Date();
const run = crypto.randomUUID().slice(0, 8);
let passed = 0;
async function check(name, fn) {
  await fn();
  passed++;
  console.log("✔ " + name);
}

/** Minimal cookie-jar client. */
class Agent {
  jar = new Map();
  async fetch(path, init = {}) {
    const headers = new Headers(init.headers);
    if (this.jar.size) headers.set("cookie", [...this.jar].map(([k, v]) => k + "=" + v).join("; "));
    const res = await fetch(origin + path, { redirect: "manual", ...init, headers });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const i = pair.indexOf("=");
      const value = pair.slice(i + 1);
      if (value && !/max-age=0|expires=thu, 01 jan 1970/i.test(c)) this.jar.set(pair.slice(0, i), value);
      else this.jar.delete(pair.slice(0, i));
    }
    return res;
  }
  async csrf() {
    return (await (await this.fetch("/api/auth/csrf")).json()).csrfToken;
  }
  /** Returns the Auth.js outcome: "ok" or the error code from the redirect. */
  async login(email, password) {
    const body = new URLSearchParams({ csrfToken: await this.csrf(), email, password, callbackUrl: origin + "/dashboard" });
    const res = await this.fetch("/api/auth/callback/credentials", { method: "POST", body });
    const to = new URL(res.headers.get("location"), origin);
    return to.searchParams.get("code") ?? (to.searchParams.get("error") ? "error" : "ok");
  }
  async logout() {
    const body = new URLSearchParams({ csrfToken: await this.csrf(), callbackUrl: origin + "/login" });
    return this.fetch("/api/auth/signout", { method: "POST", body });
  }
  send(path, method, body, extra = {}) {
    return this.fetch(path, {
      method,
      headers: { "content-type": "application/json", origin, ...extra },
      body: JSON.stringify(body),
    });
  }
}

const admin = ["admin@vericlaim.example", process.env.DEV_ADMIN_PASSWORD];
const as = {};
const anon = new Agent();
const declaration = { policy_id: "POL-SYN-AUTO-004", incident: { date: "2026-11-17", type: "collision" } };
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();

/** A disposable account inserted directly (synthetic). role "ADMIN" or null (retired). */
const disposable = [];
async function makeUser(key, role, retiredRole = null) {
  const email = `itest-${run}-${key}@vericlaim.example`,
    password = crypto.randomUUID();
  const { rows } = await db.query(
    `INSERT INTO "User" (id, email, name, role, "retiredRole", active, "passwordHash", "updatedAt")
     VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, now()) RETURNING id`,
    [email, "Itest " + key, role, retiredRole, role !== null, await hashPassword(password)],
  );
  const u = { id: rows[0].id, email, password, agent: new Agent() };
  disposable.push(u.id);
  return u;
}

await check("anonymous pages redirect to /login with a safe return path", async () => {
  const dash = await anon.fetch("/dashboard");
  assert.equal(dash.status, 307);
  assert.equal(new URL(dash.headers.get("location"), origin).pathname, "/login");
  const claim = await anon.fetch("/claims/CLM-SYN-001/evidence?source=database");
  assert.equal(new URL(claim.headers.get("location"), origin).searchParams.get("returnTo"), "/claims/CLM-SYN-001/evidence?source=database");
  for (const p of ["/claims/new", "/review", "/fraud", "/evidence", "/evaluation", "/audit", "/settings", "/profile"])
    assert.equal((await anon.fetch(p)).status, 307, p);
  assert.equal((await anon.fetch("/login")).status, 200);
});

await check("anonymous API calls get 401", async () => {
  for (const p of ["/api/workspace", "/api/claims", "/api/dashboard/stats?days=30", "/api/ai/health", "/api/claims/jobs/job-x", "/api/admin/users"])
    assert.equal((await anon.fetch(p)).status, 401, p);
  assert.equal((await anon.fetch("/api/claims", { method: "POST", headers: { origin }, body: JSON.stringify(declaration) })).status, 401);
  const r = await anon.send("/api/claims/CLM-SYN-001/reviews", "POST", { decision: "APPROVE", queue: "human", rationale: "nope" });
  assert.equal(r.status, 401);
});

await check("the login page offers only email, password and sign-in", async () => {
  const html = await (await anon.fetch("/login")).text();
  assert.match(html, /type="email"/);
  assert.match(html, /type="password"/);
  assert.doesNotMatch(html, /Claim handler|Fraud analyst|Insurance analyst|select your role|register|sign up/i);
});

await check("the administrator signs in; the session exposes no role, hash or status", async () => {
  as.admin = new Agent();
  assert.equal(await as.admin.login(...admin), "ok");
  assert.ok([...as.admin.jar.keys()].some((k) => /authjs\.session-token/.test(k)));
  const s = await (await as.admin.fetch("/api/auth/session")).json();
  assert.equal(s.user.email, admin[0]);
  assert.ok(!/passwordHash|argon2|"role"|sessionVersion/.test(JSON.stringify(s)));
  for (const p of ["/api/workspace", "/api/claims", "/api/dashboard/stats?days=30", "/api/policies", "/api/workspace?scope=audit", "/api/admin/users"])
    assert.equal((await as.admin.fetch(p)).status, 200, p);
});

await check("the administrator reaches every page without an access-denied screen", async () => {
  for (const p of ["/dashboard", "/claims", "/claims/new", "/claims/CLM-SYN-001", "/claims/CLM-SYN-001/analysis", "/claims/CLM-SYN-001/evidence", "/review", "/fraud", "/evidence", "/evaluation", "/audit", "/settings", "/profile"]) {
    const res = await as.admin.fetch(p);
    assert.equal(res.status, 200, p);
    const html = await res.text();
    assert.doesNotMatch(html, /have access to this page/, p);
    assert.doesNotMatch(html, /claims database is unavailable/, p);
  }
});

await check("session cookie is HttpOnly and SameSite=Lax", async () => {
  const a = new Agent();
  const res = await a.fetch("/api/auth/callback/credentials", { method: "POST", body: new URLSearchParams({ csrfToken: await a.csrf(), email: admin[0], password: admin[1] }) });
  const cookie = res.headers.getSetCookie().find((c) => c.includes("session-token"));
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /SameSite=Lax/i);
});

await check("signed-in users are bounced from /login only to safe paths", async () => {
  // The redirect happens inside a streamed Suspense boundary, so Next encodes it in the body.
  const target = async (q) => {
    const res = await as.admin.fetch("/login?returnTo=" + encodeURIComponent(q));
    const loc = res.headers.get("location");
    return loc ? new URL(loc, origin).pathname + new URL(loc, origin).search : (await res.text()).match(/NEXT_REDIRECT;replace;([^;]+);/)?.[1];
  };
  assert.equal(await target("//evil.example/x"), "/dashboard");
  assert.equal(await target("https://evil.example"), "/dashboard");
  assert.equal(await target("/claims?status=open"), "/claims?status=open");
});

await check("there is no registration, account creation or role editing endpoint", async () => {
  const create = await as.admin.send("/api/admin/users", "POST", { name: "Escalation", email: `itest-${run}-x@vericlaim.example`, role: "ADMIN", password: "x".repeat(16) });
  assert.equal(create.status, 405);
  const users = await (await as.admin.fetch("/api/admin/users")).json();
  const me = users.users.find((u) => u.email === admin[0]);
  assert.equal(me.role, "ADMIN");
  assert.equal((await as.admin.send("/api/admin/users/" + me.id, "PATCH", { role: "ADMIN" })).status, 422, "role is not an editable field");
  assert.ok(!/passwordHash|argon2|sessionVersion/.test(JSON.stringify(users)), "no secrets in user list");
  // Retired accounts are listed for traceability, never with a role.
  for (const u of users.users.filter((x) => x.retiredRole)) assert.equal(u.role, null);
});

await check("cross-origin state changes are rejected (CSRF)", async () => {
  const evil = { origin: "https://evil.example" };
  assert.equal((await as.admin.fetch("/api/claims", { method: "POST", headers: evil, body: JSON.stringify(declaration) })).status, 403);
  assert.equal((await as.admin.fetch("/api/claims", { method: "POST", body: JSON.stringify(declaration) })).status, 403, "no origin");
  const me = (await (await as.admin.fetch("/api/admin/users")).json()).users.find((u) => u.email === admin[0]);
  assert.equal((await as.admin.send("/api/admin/users/" + me.id, "PATCH", { active: false }, evil)).status, 403);
  // Auth.js endpoints use a double-submit token.
  const a = new Agent();
  const forged = await a.fetch("/api/auth/callback/credentials", { method: "POST", body: new URLSearchParams({ csrfToken: "forged", email: admin[0], password: admin[1] }) });
  assert.ok(!(forged.headers.get("location") ?? "").endsWith("/dashboard") || ![...a.jar.keys()].some((k) => k.includes("session-token")));
});

let job, claimId;
await check("the administrator creates a claim and launches an analysis", async () => {
  const created = await as.admin.send("/api/claims", "POST", declaration, { "Idempotency-Key": run });
  assert.equal(created.status, 201);
  claimId = (await created.json()).claim.id;
  const files = new FormData();
  files.append("files", new File(["synthetic"], "quote.txt", { type: "text/plain" }));
  const res = await as.admin.fetch("/api/claims/" + claimId + "/analyses", { method: "POST", headers: { origin, "Idempotency-Key": run }, body: files });
  assert.equal(res.status, 202, await res.clone().text());
  job = await res.json();
  assert.equal((await as.admin.fetch(job.status_url)).status, 200);
  assert.equal((await as.admin.fetch("/api/claims/jobs/job-does-not-exist")).status, 404);
});

await check("wrong password and unknown account give the same generic answer", async () => {
  const a = new Agent();
  assert.equal(await a.login(admin[0], "definitely-not-it"), "invalid");
  assert.equal(await a.login(`nobody-${run}@vericlaim.example`, "definitely-not-it"), "invalid");
});

await check("retired (obsolete role) accounts cannot sign in or call the API", async () => {
  const u = await makeUser("retired", null, "TEST_FIXTURE");
  assert.equal(await u.agent.login(u.email, u.password), "disabled");
  assert.equal(await new Agent().login(u.email, "wrong-password-123"), "invalid", "status not revealed without the password");
  assert.equal((await u.agent.fetch("/api/workspace")).status, 401);
  // The database itself refuses an active account without a role.
  await assert.rejects(db.query('UPDATE "User" SET active = true WHERE id = $1', [u.id]), /User_role_active_check/);
  const me = (await (await as.admin.fetch("/api/admin/users")).json()).users.find((x) => x.id === u.id);
  assert.equal((await as.admin.send("/api/admin/users/" + me.id, "PATCH", { active: true })).status, 409, "retired accounts cannot be reactivated");
});

await check("a stale session is rejected once its account loses the role", async () => {
  const u = await makeUser("stale", "ADMIN");
  assert.equal(await u.agent.login(u.email, u.password), "ok");
  assert.equal((await u.agent.fetch("/api/claims")).status, 200);
  // Same transformation as the role-retirement migration, without bumping sessionVersion: the
  // per-request check of role and status alone must end the session.
  await db.query(`UPDATE "User" SET role = NULL, "retiredRole" = 'TEST_FIXTURE', active = false WHERE id = $1`, [u.id]);
  assert.equal((await u.agent.fetch("/api/claims")).status, 401);
  // The proxy only checks that a cookie exists; the page guard validates it and redirects inside the
  // streamed response, so the page renders no workspace for the stale session.
  const page = await (await u.agent.fetch("/dashboard")).text();
  assert.match(page, /NEXT_REDIRECT;replace;\/login/);
  assert.doesNotMatch(page, /VeriClaim Administrator|All Claims/);
});

await check("deactivation ends existing sessions and blocks sign-in", async () => {
  const u = await makeUser("gone", "ADMIN");
  assert.equal(await u.agent.login(u.email, u.password), "ok");
  assert.equal((await u.agent.fetch("/api/workspace")).status, 200);
  assert.equal((await as.admin.send("/api/admin/users/" + u.id, "PATCH", { active: false })).status, 200);
  assert.equal((await u.agent.fetch("/api/workspace")).status, 401);
  assert.equal(await new Agent().login(u.email, u.password), "disabled");
});

await check("administrators cannot change their own account", async () => {
  const me = (await (await as.admin.fetch("/api/admin/users")).json()).users.find((x) => x.email === admin[0]);
  assert.equal((await as.admin.send("/api/admin/users/" + me.id, "PATCH", { active: false })).status, 409);
});

await check("sign-in is throttled after repeated failures", async () => {
  const a = new Agent(),
    email = `throttle-${run}@vericlaim.example`;
  const codes = [];
  for (let i = 0; i < 6; i++) codes.push(await a.login(email, "wrong-password-" + i));
  assert.deepEqual(codes, ["invalid", "invalid", "invalid", "invalid", "invalid", "throttled"]);
});

await check("logout revokes the session, including copies of the cookie", async () => {
  const u = await makeUser("logout", "ADMIN");
  assert.equal(await u.agent.login(u.email, u.password), "ok");
  const copy = new Map(u.agent.jar);
  await u.agent.logout();
  assert.equal((await u.agent.fetch("/api/workspace")).status, 401);
  const replay = new Agent();
  replay.jar = copy;
  assert.equal((await replay.fetch("/api/workspace")).status, 401);
});

await check("security events are audited without secrets", async () => {
  const { rows } = await db.query('SELECT action, metadata FROM "AuditLog" WHERE "createdAt" >= $1', [started]);
  const actions = new Set(rows.map((r) => r.action));
  for (const a of ["auth.login_succeeded", "auth.login_failed", "auth.login_throttled", "auth.login_denied", "auth.logout", "user.deactivated"]) assert.ok(actions.has(a), a);
  const text = JSON.stringify(rows);
  assert.ok(!text.includes(admin[1]) && !text.includes("argon2") && !text.includes("session-token"), "secret in audit log");
  await assert.rejects(db.query('UPDATE "AuditLog" SET action = action WHERE id = (SELECT id FROM "AuditLog" LIMIT 1)'), /append-only/i);
});

// Disposable accounts end retired (kept, never deleted, never able to sign in).
await db.query(`UPDATE "User" SET role = NULL, active = false, "retiredRole" = COALESCE("retiredRole", 'TEST_FIXTURE'), "sessionVersion" = "sessionVersion" + 1 WHERE id = ANY($1::uuid[])`, [disposable]);
await db.end();
console.log(`\n${passed} authentication and authorization checks passed against ${origin}.`);
