import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { can, permissions, reviewPermission, type Role } from "./permissions.ts";
import { hashPassword, needsRehash, verifyPassword } from "./password.ts";
import { safeReturnTo } from "./redirect.ts";
import { AttemptLimiter } from "./rate-limit.ts";
import { authenticate, sessionValid, SESSION_ABSOLUTE_SECONDS, type SecurityEvent, type StoredUser } from "./credentials.ts";
import { canAccessClaim, canAnalyseClaim, claimWhere, queueAfterReview, queueAfterRoute, type ClaimScope } from "./access.ts";
import { safeMetadata } from "./audit.ts";
import { checkUserChange } from "./users.ts";
import { devAccountsFromEnv, seedAccounts, type ExistingAccount, type SeedStore } from "./seed.ts";

const PASSWORD = "correct horse battery staple";

describe("permission matrix", () => {
  it("grants administrators everything", () => {
    for (const p of permissions) assert.ok(can("ADMIN", p), p);
  });
  it("lets the insurance analyst (CLAIM_HANDLER) run the whole claim workflow but not administer", () => {
    for (const p of ["claims:read", "claims:create", "claims:update", "claims:archive", "analysis:read", "evidence:read", "review:human", "claims:escalate", "review:fraud", "evaluation:read"] as const)
      assert.ok(can("CLAIM_HANDLER", p), p);
    for (const p of ["users:manage", "audit:read", "settings:manage"] as const) assert.equal(can("CLAIM_HANDLER", p), false, p);
  });
  it("keeps fraud analysts read-and-investigate only", () => {
    for (const p of ["claims:read", "analysis:read", "evidence:read", "review:fraud", "evaluation:read"] as const) assert.ok(can("FRAUD_ANALYST", p), p);
    for (const p of ["claims:create", "review:human", "claims:escalate", "users:manage", "audit:read"] as const)
      assert.equal(can("FRAUD_ANALYST", p), false, p);
  });
  it("denies unknown roles and missing sessions by default", () => {
    assert.equal(can("SUPERUSER", "claims:read"), false);
    assert.equal(can("__proto__", "claims:read"), false);
    assert.equal(can(null, "profile:self"), false);
    assert.equal(can(undefined, "profile:self"), false);
  });
  it("maps review decisions to the right permission", () => {
    assert.equal(reviewPermission("ESCALATE", "human"), "claims:escalate");
    assert.equal(reviewPermission("APPROVE", "human"), "review:human");
    assert.equal(reviewPermission("DECLINE", "fraud"), "review:fraud");
  });
});

describe("Argon2id passwords", () => {
  it("hashes to a PHC string and verifies", async () => {
    const h = await hashPassword(PASSWORD);
    assert.match(h, /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    assert.ok(!h.includes(PASSWORD));
    assert.equal(await verifyPassword(PASSWORD, h), true);
    assert.equal(await verifyPassword(PASSWORD + "!", h), false);
    assert.equal(needsRehash(h), false);
  });
  it("salts every hash", async () => {
    assert.notEqual(await hashPassword(PASSWORD), await hashPassword(PASSWORD));
  });
  it("never verifies missing or malformed hashes", async () => {
    assert.equal(await verifyPassword(PASSWORD, null), false);
    assert.equal(await verifyPassword(PASSWORD, "plaintext"), false);
    assert.equal(await verifyPassword(PASSWORD, "$2b$10$abcdefghijklmnopqrstuv"), false);
  });
  it("rejects too-short passwords at creation", async () => {
    await assert.rejects(hashPassword("short"), RangeError);
  });
});

describe("safe return URLs", () => {
  it("keeps same-origin paths", () => {
    assert.equal(safeReturnTo("/claims/CLM-SYN-001?source=database"), "/claims/CLM-SYN-001?source=database");
    assert.equal(safeReturnTo("/review#queue"), "/review#queue");
  });
  it("rejects open redirects and unsafe targets", () => {
    for (const bad of [
      "https://evil.example",
      "//evil.example",
      "/\\evil.example",
      "/%2F%2Fevil.example",
      "/%5Cevil.example",
      "javascript:alert(1)",
      " /dashboard",
      "/login",
      "/api/admin/users",
      "",
      undefined,
      42,
      "/" + "a".repeat(600),
    ])
      assert.equal(safeReturnTo(bad), "/dashboard", String(bad));
  });
});

describe("attempt limiter", () => {
  it("blocks after the limit and resets after the window", () => {
    let t = 0;
    const l = new AttemptLimiter(3, 1000, () => t);
    l.hit("a");
    l.hit("a");
    assert.equal(l.blocked("a"), false);
    l.hit("a");
    assert.equal(l.blocked("a"), true);
    assert.equal(l.blocked("b"), false);
    t = 1001;
    assert.equal(l.blocked("a"), false);
  });
});

function harness(users: StoredUser[]) {
  const events: SecurityEvent[] = [];
  const deps = {
    findUser: async (email: string) => users.find((u) => u.email === email) ?? null,
    verify: verifyPassword,
    audit: async (e: SecurityEvent) => void events.push(e),
    accountLimiter: new AttemptLimiter(5, 60_000),
    clientLimiter: new AttemptLimiter(30, 60_000),
  };
  return { deps, events };
}

describe("credential authentication", async () => {
  const hash = await hashPassword(PASSWORD);
  const user = (id: string, role: Role, active = true): StoredUser => ({
    id,
    email: id + "@vericlaim.example",
    name: id,
    role,
    active,
    passwordHash: hash,
    sessionVersion: 3,
  });
  const users = [user("admin", "ADMIN"), user("handler", "CLAIM_HANDLER"), user("analyst", "FRAUD_ANALYST"), user("gone", "CLAIM_HANDLER", false)];

  it("signs in all three roles", async () => {
    for (const u of users.slice(0, 3)) {
      const { deps, events } = harness(users);
      const r = await authenticate({ email: "  " + u.email.toUpperCase() + " ", password: PASSWORD }, "ip", deps);
      assert.ok(r.ok);
      assert.equal(r.user.role, u.role);
      assert.equal(r.user.sessionVersion, 3);
      assert.ok(!("passwordHash" in r.user));
      assert.equal(events[0].action, "auth.login_succeeded");
    }
  });
  it("gives the same answer for a wrong password and an unknown user", async () => {
    const { deps, events } = harness(users);
    const wrong = await authenticate({ email: "admin@vericlaim.example", password: "not the password" }, "ip", deps);
    const unknown = await authenticate({ email: "nobody@vericlaim.example", password: PASSWORD }, "ip", deps);
    assert.deepEqual(wrong, { ok: false, reason: "invalid" });
    assert.deepEqual(unknown, wrong);
    assert.deepEqual(
      events.map((e) => e.action),
      ["auth.login_failed", "auth.login_failed"],
    );
  });
  it("reports a disabled account only after the correct password", async () => {
    const { deps } = harness(users);
    assert.deepEqual(await authenticate({ email: "gone@vericlaim.example", password: "wrong password" }, "ip", deps), { ok: false, reason: "invalid" });
    assert.deepEqual(await authenticate({ email: "gone@vericlaim.example", password: PASSWORD }, "ip", deps), { ok: false, reason: "disabled" });
  });
  it("rejects malformed input without touching the store", async () => {
    const { deps, events } = harness(users);
    for (const raw of [null, {}, { email: "not-an-email", password: "x" }, { email: "a@b.co", password: "" }, { email: "a@b.co", password: "x".repeat(300) }])
      assert.deepEqual(await authenticate(raw, "ip", deps), { ok: false, reason: "invalid" });
    assert.equal(events.length, 0);
  });
  it("throttles an account after five failures, even with the right password", async () => {
    const { deps, events } = harness(users);
    for (let i = 0; i < 5; i++) await authenticate({ email: "handler@vericlaim.example", password: "nope nope" }, "ip-" + i, deps);
    assert.deepEqual(await authenticate({ email: "handler@vericlaim.example", password: PASSWORD }, "fresh-ip", deps), { ok: false, reason: "throttled" });
    assert.equal(events.filter((e) => e.action === "auth.login_throttled").length, 1);
  });
  it("throttles a client spraying many accounts", async () => {
    const { deps } = harness(users);
    for (let i = 0; i < 30; i++) await authenticate({ email: `x${i}@vericlaim.example`, password: "nope nope" }, "spray", deps);
    assert.deepEqual(await authenticate({ email: "admin@vericlaim.example", password: PASSWORD }, "spray", deps), { ok: false, reason: "throttled" });
  });
  it("never puts secrets in audit events", async () => {
    const { deps, events } = harness(users);
    await authenticate({ email: "admin@vericlaim.example", password: "a wrong secret" }, "ip", deps);
    await authenticate({ email: "admin@vericlaim.example", password: PASSWORD }, "ip", deps);
    const text = JSON.stringify(events);
    assert.ok(!text.includes(PASSWORD) && !text.includes("a wrong secret") && !text.includes("argon2"));
    assert.ok(!text.includes("admin@vericlaim.example"));
  });
});

describe("session validity", () => {
  const now = 1_800_000_000;
  const live = { id: "u1", active: true, sessionVersion: 2 };
  it("accepts a fresh session", () => assert.ok(sessionValid({ sub: "u1", sv: 2, at: now - 60 }, live, now)));
  it("expires after the absolute lifetime", () => assert.equal(sessionValid({ sub: "u1", sv: 2, at: now - SESSION_ABSOLUTE_SECONDS - 1 }, live, now), false));
  it("is revoked by a role change, deactivation or logout (version bump)", () => assert.equal(sessionValid({ sub: "u1", sv: 1, at: now }, live, now), false));
  it("rejects deactivated or deleted accounts", () => {
    assert.equal(sessionValid({ sub: "u1", sv: 2, at: now }, { ...live, active: false }, now), false);
    assert.equal(sessionValid({ sub: "u1", sv: 2, at: now }, null, now), false);
  });
  it("rejects tokens missing claims or minted for someone else", () => {
    assert.equal(sessionValid({ sub: "u1", at: now }, live, now), false);
    assert.equal(sessionValid({ sub: "u2", sv: 2, at: now }, live, now), false);
    assert.equal(sessionValid({ sub: "u1", sv: 2, at: now + 3600 }, live, now), false);
  });
});

describe("claim access policy", () => {
  const admin = { id: "a", role: "ADMIN" as const },
    handler = { id: "h", role: "CLAIM_HANDLER" as const },
    other = { id: "h2", role: "CLAIM_HANDLER" as const },
    analyst = { id: "f", role: "FRAUD_ANALYST" as const };
  const claim = (c: Partial<ClaimScope>): ClaimScope => ({ createdById: null, assigneeId: null, queue: null, ...c });
  const cases: [string, ClaimScope][] = [
    ["own", claim({ createdById: "h" })],
    ["assigned to handler", claim({ assigneeId: "h" })],
    ["human pool", claim({ queue: "HUMAN_REVIEW" })],
    ["human, assigned elsewhere", claim({ queue: "HUMAN_REVIEW", assigneeId: "h2" })],
    ["fraud queue", claim({ queue: "FRAUD_REVIEW", createdById: "h2" })],
    ["assigned to analyst", claim({ assigneeId: "f" })],
    ["someone else's", claim({ createdById: "h2" })],
    ["unowned", claim({})],
  ];
  it("matches the documented policy", () => {
    const allowed = (a: Parameters<typeof canAccessClaim>[0]) => cases.filter(([, c]) => canAccessClaim(a, c)).map(([n]) => n);
    assert.equal(allowed(admin).length, cases.length);
    // Unassigned claims in either review queue form the analyst's shared pool.
    assert.deepEqual(allowed(handler), ["own", "assigned to handler", "human pool", "fraud queue"]);
    // h2 created the fraud-queue claim and "someone else's", and is assigned the second human-review claim.
    assert.deepEqual(allowed(other), ["human pool", "human, assigned elsewhere", "fraud queue", "someone else's"]);
    assert.deepEqual(allowed(analyst), ["fraud queue", "assigned to analyst"]);
  });
  it("keeps the Prisma filter equivalent to the check", () => {
    // Minimal evaluator for the filter shapes claimWhere produces.
    type W = Record<string, unknown>;
    const test = (w: W, c: ClaimScope & { id?: string }): boolean =>
      Object.entries(w).every(([k, v]) =>
        k === "OR"
          ? (v as W[]).some((x) => test(x, c))
          : k === "id"
            ? false
            : v && typeof v === "object" && "in" in v
              ? (v.in as unknown[]).includes((c as Record<string, unknown>)[k])
              : (c as Record<string, unknown>)[k] === v,
      );
    for (const actor of [admin, handler, other, analyst])
      for (const [n, c] of cases) assert.equal(test(claimWhere(actor), c), canAccessClaim(actor, c), `${actor.id} / ${n}`);
  });
  it("lets only creators (not analysts) start new analyses", () => {
    assert.ok(canAnalyseClaim(handler, claim({ createdById: "h" })));
    assert.equal(canAnalyseClaim(analyst, claim({ queue: "FRAUD_REVIEW" })), false);
    assert.equal(canAnalyseClaim(other, claim({ createdById: "h" })), false);
  });
  it("moves claims between queues", () => {
    assert.equal(queueAfterRoute("fraud_review"), "FRAUD_REVIEW");
    assert.equal(queueAfterRoute("human_review"), "HUMAN_REVIEW");
    assert.equal(queueAfterRoute("automatic"), null);
    assert.equal(queueAfterReview("ESCALATE", "HUMAN_REVIEW"), "FRAUD_REVIEW");
    assert.equal(queueAfterReview("APPROVE", "FRAUD_REVIEW"), null);
    assert.equal(queueAfterReview("REQUEST_INFORMATION", "HUMAN_REVIEW"), "HUMAN_REVIEW");
  });
});

describe("audit metadata", () => {
  it("drops secret-looking fields and nested values", () => {
    const m = safeMetadata({ outcome: "ok", password: "x", passwordHash: "y", sessionToken: "z", api_key: "k", nested: { a: 1 }, n: 2 });
    assert.deepEqual(m, { outcome: "ok", n: 2 });
  });
});

describe("user administration guards", () => {
  const admin = { id: "a1", role: "ADMIN", active: true };
  it("blocks self-changes", () => assert.equal(checkUserChange("a1", admin, { role: "CLAIM_HANDLER" }, 3), "self_change"));
  it("keeps one active administrator", () => {
    assert.equal(checkUserChange("a2", admin, { active: false }, 1), "last_admin");
    assert.equal(checkUserChange("a2", admin, { role: "FRAUD_ANALYST" }, 1), "last_admin");
    assert.equal(checkUserChange("a2", admin, { active: false }, 2), null);
    assert.equal(checkUserChange("a2", { id: "h", role: "CLAIM_HANDLER", active: true }, { role: "ADMIN" }, 1), null);
  });
});

describe("demonstration account seed", () => {
  const env = { VERICLAIM_DEV_SEED: "true", DEV_ADMIN_PASSWORD: "admin-password-1", DEV_HANDLER_PASSWORD: "handler-password-1", DEV_ANALYST_PASSWORD: "analyst-password-1" };
  it("is opt-in and refused in production", () => {
    assert.throws(() => devAccountsFromEnv({ ...env, VERICLAIM_DEV_SEED: undefined }), /VERICLAIM_DEV_SEED/);
    assert.throws(() => devAccountsFromEnv({ ...env, NODE_ENV: "production" }), /production/);
    assert.throws(() => devAccountsFromEnv({ ...env, DEV_ADMIN_PASSWORD: "short" }), /DEV_ADMIN_PASSWORD/);
  });
  it("is idempotent and stores only hashes", async () => {
    const rows = new Map<string, ExistingAccount & { email: string }>();
    let writes = 0;
    const store: SeedStore = {
      find: async (email) => rows.get(email) ?? null,
      create: async (d) => {
        writes++;
        rows.set(d.email, { id: d.email, email: d.email, name: d.name, role: d.role, active: true, passwordHash: d.passwordHash });
        return { id: d.email };
      },
      update: async (id, d) => {
        writes++;
        const r = [...rows.values()].find((x) => x.id === id)!;
        Object.assign(r, Object.fromEntries(Object.entries(d).filter(([k]) => k !== "bumpSession")));
      },
      audit: async () => {},
    };
    const accounts = devAccountsFromEnv(env);
    const hasher = { hash: hashPassword, verify: verifyPassword };
    assert.deepEqual(await seedAccounts(accounts, store, hasher), { created: 3, updated: 0, unchanged: 0 });
    assert.deepEqual(await seedAccounts(accounts, store, hasher), { created: 0, updated: 0, unchanged: 3 });
    assert.equal(writes, 3);
    assert.deepEqual(
      [...rows.values()].map((r) => r.role),
      ["ADMIN", "CLAIM_HANDLER", "FRAUD_ANALYST"],
    );
    for (const r of rows.values()) assert.match(r.passwordHash!, /^\$argon2id\$/);
    rows.get("handler@vericlaim.example")!.active = false;
    assert.deepEqual(await seedAccounts(accounts, store, hasher), { created: 0, updated: 1, unchanged: 2 });
  });
});
