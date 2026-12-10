/**
 * End-to-end authentication and authorization checks against a running local server
 * (npm run dev) with the demonstration accounts seeded (npm run seed:dev-users).
 * Uses only synthetic data. Creates disposable accounts named itest-*@vericlaim.example and
 * leaves them deactivated (users are never deleted). Run: npm run test:auth-db
 */
import { config } from "dotenv";
import assert from "node:assert/strict";
import pg from "pg";

config({ path: [".env.local", ".env"], quiet: true });
const origin = process.env.CLAIMS_TEST_URL ?? "http://127.0.0.1:3000";
assert.ok(["127.0.0.1", "localhost"].includes(new URL(origin).hostname), "local servers only");
for (const k of ["DEV_ADMIN_PASSWORD", "DEV_HANDLER_PASSWORD", "DEV_ANALYST_PASSWORD"]) assert.ok(process.env[k], k + " missing");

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

const accounts = {
  admin: ["admin@vericlaim.example", process.env.DEV_ADMIN_PASSWORD],
  handler: ["handler@vericlaim.example", process.env.DEV_HANDLER_PASSWORD],
  analyst: ["analyst@vericlaim.example", process.env.DEV_ANALYST_PASSWORD],
};
const as = {};
const anon = new Agent();
const declaration = { policy_id: "POL-SYN-AUTO-004", incident: { date: "2026-11-17", type: "collision" } };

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
  for (const p of ["/api/workspace", "/api/ai/health", "/api/claims/jobs/job-x", "/api/admin/users"]) assert.equal((await anon.fetch(p)).status, 401, p);
  assert.equal((await anon.fetch("/api/claims", { method: "POST", headers: { origin }, body: JSON.stringify(declaration) })).status, 401);
  const r = await anon.send("/api/claims/CLM-SYN-001/reviews", "POST", { decision: "APPROVE", queue: "human", rationale: "nope" });
  assert.equal(r.status, 401);
});

await check("all three roles sign in; the session exposes no role, hash or status", async () => {
  for (const [role, [email, password]] of Object.entries(accounts)) {
    as[role] = new Agent();
    assert.equal(await as[role].login(email, password), "ok", role);
    assert.ok([...as[role].jar.keys()].some((k) => /authjs\.session-token/.test(k)), role + " cookie");
    const s = await (await as[role].fetch("/api/auth/session")).json();
    assert.equal(s.user.email, email);
    assert.ok(!/passwordHash|argon2|"role"|sessionVersion/.test(JSON.stringify(s)));
    assert.equal((await as[role].fetch("/api/workspace")).status, 200, role);
  }
});

await check("session cookie is HttpOnly and SameSite=Lax", async () => {
  const a = new Agent();
  const body = new URLSearchParams({ csrfToken: await a.csrf(), email: accounts.analyst[0], password: accounts.analyst[1] });
  const res = await a.fetch("/api/auth/callback/credentials", { method: "POST", body });
  const cookie = res.headers.getSetCookie().find((c) => c.includes("session-token"));
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /SameSite=Lax/i);
  // Sign-out revokes every session of the user, so keep this one instead of logging out.
  as.analyst = a;
});

await check("signed-in users are bounced from /login only to safe paths", async () => {
  // The redirect happens inside a streamed Suspense boundary, so Next encodes it in the body.
  const target = async (q) => {
    const res = await as.handler.fetch("/login?returnTo=" + encodeURIComponent(q));
    const loc = res.headers.get("location");
    return loc ? new URL(loc, origin).pathname + new URL(loc, origin).search : (await res.text()).match(/NEXT_REDIRECT;replace;([^;]+);/)?.[1];
  };
  assert.equal(await target("//evil.example/x"), "/dashboard");
  assert.equal(await target("https://evil.example"), "/dashboard");
  assert.equal(await target("/claims?status=open"), "/claims?status=open");
});

await check("role-restricted pages render the access-denied screen", async () => {
  const text = async (agent, p) => (await agent.fetch(p)).text();
  assert.match(await text(as.handler, "/audit"), /have access to this page/);
  assert.match(await text(as.analyst, "/claims/new"), /have access to this page/);
  assert.match(await text(as.analyst, "/review"), /have access to this page/);
  // The current handler permission matrix includes investigation of authorized fraud claims.
  assert.doesNotMatch(await text(as.handler, "/fraud"), /have access to this page/);
  assert.equal((await as.handler.fetch("/api/workspace?scope=audit")).status, 403);
  assert.doesNotMatch(await text(as.admin, "/audit"), /have access to this page/);
});

await check("handlers and analysts cannot perform administrator operations", async () => {
  for (const role of ["handler", "analyst"]) {
    assert.equal((await as[role].fetch("/api/admin/users")).status, 403, role);
    const create = await as[role].send("/api/admin/users", "POST", { name: "Escalation", email: `itest-${run}-x@vericlaim.example`, role: "ADMIN", password: "x".repeat(16) });
    assert.equal(create.status, 403, role);
  }
  const users = await (await as.admin.fetch("/api/admin/users")).json();
  const handlerId = users.users.find((u) => u.email === accounts.handler[0]).id;
  assert.equal((await as.handler.send("/api/admin/users/" + handlerId, "PATCH", { role: "ADMIN" })).status, 403);
  assert.ok(!/passwordHash|argon2|sessionVersion/.test(JSON.stringify(users)), "no secrets in user list");
});

await check("cross-origin state changes are rejected (CSRF)", async () => {
  const evil = { origin: "https://evil.example" };
  assert.equal((await as.handler.fetch("/api/claims", { method: "POST", headers: evil, body: JSON.stringify(declaration) })).status, 403);
  assert.equal((await as.admin.send("/api/admin/users", "POST", { name: "X" }, evil)).status, 403);
  assert.equal((await as.handler.fetch("/api/claims", { method: "POST", body: JSON.stringify(declaration) })).status, 403, "no origin");
  // Auth.js endpoints use a double-submit token.
  const a = new Agent();
  const forged = await a.fetch("/api/auth/callback/credentials", {
    method: "POST",
    body: new URLSearchParams({ csrfToken: "forged", email: accounts.handler[0], password: accounts.handler[1] }),
  });
  assert.ok(!(forged.headers.get("location") ?? "").endsWith("/dashboard") || ![...a.jar.keys()].some((k) => k.includes("session-token")));
});

let job;
// The mock engine knows four synthetic cases; 004 routes "automatic", so it never enters a shared
// review queue and stays visible only to its creator (the demo handler) and administrators.
let claimId;
await check("analysts cannot create claims; handlers can", async () => {
  assert.equal((await as.analyst.send("/api/claims", "POST", declaration)).status, 403);
  const created = await as.handler.send("/api/claims", "POST", declaration, { "Idempotency-Key": run });
  assert.equal(created.status, 201);
  claimId = (await created.json()).claim.id;
  const files = new FormData();
  files.append("files", new File(["synthetic"], "quote.txt", { type: "text/plain" }));
  const res = await as.handler.fetch("/api/claims/" + claimId + "/analyses", { method: "POST", headers: { origin, "Idempotency-Key": run }, body: files });
  assert.equal(res.status, 202, await res.clone().text());
  job = await res.json();
});

const users = {};
async function makeUser(key, role) {
  const email = `itest-${run}-${key}@vericlaim.example`,
    password = crypto.randomUUID();
  const res = await as.admin.send("/api/admin/users", "POST", { name: "Itest " + key, email, role, password });
  assert.equal(res.status, 201, await res.clone().text());
  users[key] = { ...(await res.json()).user, email, password, agent: new Agent() };
  assert.equal(await users[key].agent.login(email, password), "ok");
  return users[key];
}

await check("other users cannot read a claim's job or evidence they are not authorized for (IDOR)", async () => {
  const other = await makeUser("peer", "CLAIM_HANDLER");
  // Before the analysis routes the claim, only its creator (and admins) may see it.
  assert.equal((await other.agent.fetch(job.status_url)).status, 404);
  assert.equal((await as.analyst.fetch(job.status_url)).status, 404);
  assert.equal((await as.admin.fetch(job.status_url)).status, 200);
  const own = await as.handler.fetch(job.status_url);
  assert.equal(own.status, 200);
  assert.equal((await as.handler.fetch("/api/claims/jobs/job-does-not-exist")).status, 404);
  const ws = await (await other.agent.fetch("/api/workspace?source=database")).json();
  assert.ok(!JSON.stringify(ws).includes(claimId), "claim hidden from peer workspace");
  const review = await other.agent.send(`/api/claims/${claimId}/reviews`, "POST", { decision: "APPROVE", queue: "human", rationale: "peer approval" });
  assert.equal(review.status, 404);
});

await check("wrong password and unknown account give the same generic answer", async () => {
  const a = new Agent();
  const wrong = await a.login(users.peer.email, "definitely-not-it");
  const unknown = await a.login(`nobody-${run}@vericlaim.example`, "definitely-not-it");
  assert.equal(wrong, "invalid");
  assert.equal(unknown, "invalid");
});

await check("deactivation ends existing sessions and blocks sign-in", async () => {
  const u = await makeUser("gone", "CLAIM_HANDLER");
  assert.equal((await u.agent.fetch("/api/workspace")).status, 200);
  assert.equal((await as.admin.send("/api/admin/users/" + u.id, "PATCH", { active: false })).status, 200);
  assert.equal((await u.agent.fetch("/api/workspace")).status, 401);
  assert.equal(await new Agent().login(u.email, u.password), "disabled");
  assert.equal(await new Agent().login(u.email, "wrong-password-123"), "invalid", "disabled state not revealed without the password");
});

await check("role changes revoke sessions and take effect on next sign-in", async () => {
  const u = await makeUser("moved", "CLAIM_HANDLER");
  assert.equal((await as.admin.send("/api/admin/users/" + u.id, "PATCH", { role: "FRAUD_ANALYST" })).status, 200);
  assert.equal((await u.agent.fetch("/api/workspace")).status, 401);
  const again = new Agent();
  assert.equal(await again.login(u.email, u.password), "ok");
  assert.equal((await again.fetch("/api/claims", { method: "POST", headers: { origin }, body: JSON.stringify(declaration) })).status, 403);
});

await check("administrators cannot change their own account", async () => {
  const me = (await (await as.admin.fetch("/api/admin/users")).json()).users.find((x) => x.email === accounts.admin[0]);
  assert.equal((await as.admin.send("/api/admin/users/" + me.id, "PATCH", { role: "CLAIM_HANDLER" })).status, 409);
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
  const u = users.peer;
  const copy = new Map(u.agent.jar);
  await u.agent.logout();
  assert.equal((await u.agent.fetch("/api/workspace")).status, 401);
  const replay = new Agent();
  replay.jar = copy;
  assert.equal((await replay.fetch("/api/workspace")).status, 401);
  await as.admin.send("/api/admin/users/" + users.peer.id, "PATCH", { active: false });
  await as.admin.send("/api/admin/users/" + users.moved.id, "PATCH", { active: false });
});

await check("security events are audited without secrets", async () => {
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    const { rows } = await db.query('SELECT action, metadata FROM "AuditLog" WHERE "createdAt" >= $1', [started]);
    const actions = new Set(rows.map((r) => r.action));
    for (const a of ["auth.login_succeeded", "auth.login_failed", "auth.login_throttled", "auth.logout", "user.created", "user.deactivated", "user.role_changed", "access.denied"])
      assert.ok(actions.has(a), a);
    const text = JSON.stringify(rows);
    for (const secret of [...Object.values(accounts).map(([, p]) => p), users.peer.password, "argon2", "session-token"]) assert.ok(!text.includes(secret), "secret in audit log");
    await assert.rejects(db.query('UPDATE "AuditLog" SET action = action WHERE id = (SELECT id FROM "AuditLog" LIMIT 1)'), /append-only/i);
  } finally {
    await db.end();
  }
});

for (const a of Object.values(as)) await a.logout();
console.log(`\n${passed} authentication and authorization checks passed against ${origin}.`);
