import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { can, permissions, reviewPermission, roles, type Role } from "./permissions.ts";
import { hashPassword, needsRehash, verifyPassword } from "./password.ts";
import { safeReturnTo } from "./redirect.ts";
import { AttemptLimiter } from "./rate-limit.ts";
import { authenticate, sessionValid, SESSION_ABSOLUTE_SECONDS, type SecurityEvent, type StoredUser } from "./credentials.ts";
import { canAccessClaim, canAnalyseClaim, claimWhere, queueAfterReview, queueAfterRoute, type ClaimScope } from "./access.ts";
import { safeMetadata } from "./audit.ts";
import { checkUserChange } from "./users.ts";
import { adminAccountFromEnv, seedAccounts, type ExistingAccount, type SeedStore } from "./seed.ts";

const PASSWORD = "correct horse battery staple";

describe("permission matrix", () => {
  it("grants administrators everything", () => {
    for (const p of permissions) assert.ok(can("ADMIN", p), p);
  });
  it("has a single application role", () => assert.deepEqual([...roles], ["ADMIN"]));
  it("denies the retired roles everywhere", () => {
    for (const r of ["CLAIM_HANDLER", "FRAUD_ANALYST"]) for (const p of permissions) assert.equal(can(r, p), false, r + " " + p);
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
  const user = (id: string, role: Role | null, active = true): StoredUser => ({
    id,
    email: id + "@vericlaim.example",
    name: id,
    role,
    active,
    passwordHash: hash,
    sessionVersion: 3,
  });
  // "handler" is a retired account (no role) that a stale row might still mark active.
  const users = [user("admin", "ADMIN"), user("handler", null), user("gone", null, false), user("off", "ADMIN", false)];

  it("signs in the administrator", async () => {
    for (const u of users.slice(0, 1)) {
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
    assert.deepEqual(await authenticate({ email: "off@vericlaim.example", password: PASSWORD }, "ip", deps), { ok: false, reason: "disabled" });
  });
  it("refuses retired accounts (no role) even with the right password", async () => {
    const { deps, events } = harness(users);
    assert.deepEqual(await authenticate({ email: "handler@vericlaim.example", password: PASSWORD }, "ip", deps), { ok: false, reason: "disabled" });
    assert.equal(events[0].action, "auth.login_denied");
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
  const admin = { id: "a", role: "ADMIN" as const };
  const retired = { id: "h", role: "CLAIM_HANDLER" } as unknown as Parameters<typeof canAccessClaim>[0];
  const claim = (c: Partial<ClaimScope>): ClaimScope => ({ createdById: null, assigneeId: null, queue: null, ...c });
  const cases = [claim({ createdById: "h" }), claim({ assigneeId: "x" }), claim({ queue: "HUMAN_REVIEW" }), claim({ queue: "FRAUD_REVIEW" }), claim({})];
  it("gives the administrator every claim and anyone else none", () => {
    for (const c of cases) {
      assert.ok(canAccessClaim(admin, c));
      assert.equal(canAccessClaim(retired, c), false);
    }
    assert.deepEqual(claimWhere(admin), {});
    assert.deepEqual(claimWhere(retired), { id: { in: [] } });
    assert.ok(canAnalyseClaim(admin, claim({})));
    assert.equal(canAnalyseClaim(retired, claim({ createdById: "h" })), false);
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
  it("blocks self-changes", () => assert.equal(checkUserChange("a1", admin, { active: false }, 3), "self_change"));
  it("keeps one active administrator", () => {
    assert.equal(checkUserChange("a2", admin, { active: false }, 1), "last_admin");
    assert.equal(checkUserChange("a2", admin, { active: false }, 2), null);
  });
  it("never reactivates a retired account", () => {
    assert.equal(checkUserChange("a2", { id: "h", role: null, active: false }, { active: true }, 1), "retired_account");
    assert.equal(checkUserChange("a2", { id: "h", role: null, active: false }, { active: false }, 1), null);
  });
});

describe("administrator seed", () => {
  const env = { VERICLAIM_DEV_SEED: "true", DEV_ADMIN_PASSWORD: "admin-password-1" };
  it("is opt-in, refused in production and needs a strong local password", () => {
    assert.throws(() => adminAccountFromEnv({ ...env, VERICLAIM_DEV_SEED: undefined }), /VERICLAIM_DEV_SEED/);
    assert.throws(() => adminAccountFromEnv({ ...env, NODE_ENV: "production" }), /production/);
    assert.throws(() => adminAccountFromEnv({ ...env, DEV_ADMIN_PASSWORD: "short" }), /DEV_ADMIN_PASSWORD/);
    assert.throws(() => adminAccountFromEnv({ ...env, ADMIN_EMAIL: "not an email" }), /ADMIN_EMAIL/);
    assert.deepEqual(adminAccountFromEnv(env).map((a) => [a.email, a.role]), [["admin@vericlaim.example", "ADMIN"]]);
    assert.equal(adminAccountFromEnv({ ...env, ADMIN_EMAIL: " Ops@Example.TEST " })[0].email, "ops@example.test");
  });
  const harnessStore = () => {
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
    return { rows, store, writes: () => writes };
  };
  const hasher = { hash: hashPassword, verify: verifyPassword };
  it("is idempotent, stores only a hash and creates exactly one administrator", async () => {
    const { rows, store, writes } = harnessStore();
    const accounts = adminAccountFromEnv(env);
    assert.deepEqual(await seedAccounts(accounts, store, hasher), { created: 1, updated: 0, unchanged: 0 });
    assert.deepEqual(await seedAccounts(accounts, store, hasher), { created: 0, updated: 0, unchanged: 1 });
    assert.equal(writes(), 1);
    assert.equal(rows.size, 1);
    assert.match([...rows.values()][0].passwordHash!, /^\$argon2id\$/);
    rows.get("admin@vericlaim.example")!.active = false;
    assert.deepEqual(await seedAccounts(accounts, store, hasher), { created: 0, updated: 1, unchanged: 0 });
  });
  it("never promotes a retired account", async () => {
    const { rows, store } = harnessStore();
    rows.set("admin@vericlaim.example", { id: "x", email: "admin@vericlaim.example", name: "Old handler", role: null, active: false, passwordHash: null });
    await assert.rejects(seedAccounts(adminAccountFromEnv(env), store, hasher), /retired account/);
    assert.equal(rows.get("admin@vericlaim.example")!.role, null);
  });
});
