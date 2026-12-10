import { createHash } from "node:crypto";
import { z } from "zod";
import { MAX_PASSWORD_LENGTH } from "./password.ts";
import type { AttemptLimiter } from "./rate-limit.ts";
import { isRole, type Role } from "./permissions.ts";

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

export const credentialsSchema = z.object({
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
  password: z.string().min(1).max(MAX_PASSWORD_LENGTH),
});

export type StoredUser = {
  id: string;
  email: string;
  name: string;
  role: Role | null;
  active: boolean;
  passwordHash: string | null;
  sessionVersion: number;
};

export type SecurityEvent = {
  action: "auth.login_succeeded" | "auth.login_failed" | "auth.login_throttled" | "auth.login_denied";
  actorId?: string;
  metadata: Record<string, string | number | boolean>;
};

export type AuthDeps = {
  findUser: (email: string) => Promise<StoredUser | null>;
  verify: (password: string, hash: string | null) => Promise<boolean>;
  audit: (event: SecurityEvent) => Promise<void>;
  accountLimiter: AttemptLimiter;
  clientLimiter: AttemptLimiter;
};

export type AuthResult =
  | { ok: true; user: Pick<StoredUser, "id" | "email" | "name" | "role" | "sessionVersion"> }
  | { ok: false; reason: "invalid" | "disabled" | "throttled" };

/** Stable, non-reversible reference to an attempted email for audit records. */
export const emailRef = (email: string) => createHash("sha256").update(normalizeEmail(email)).digest("hex").slice(0, 16);

/**
 * Verifies an email/password pair.
 * - Unknown email and wrong password produce the same result and comparable timing.
 * - "disabled" is only reported after the correct password, so it cannot be used to probe accounts.
 * - Failures count against both the account and the client; audit records are capped per window.
 */
export async function authenticate(raw: unknown, client: string, deps: AuthDeps): Promise<AuthResult> {
  const parsed = credentialsSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, reason: "invalid" };
  const { email, password } = parsed.data;
  const ref = emailRef(email);
  if (deps.accountLimiter.blocked(email) || deps.clientLimiter.blocked(client)) return { ok: false, reason: "throttled" };

  const user = await deps.findUser(email);
  const valid = await deps.verify(password, user?.passwordHash ?? null);
  if (!user || !valid) {
    const n = deps.accountLimiter.hit(email);
    deps.clientLimiter.hit(client);
    if (n <= deps.accountLimiter.limit)
      await deps.audit({
        action: "auth.login_failed",
        actorId: user?.id,
        metadata: { outcome: "failure", reason: "invalid_credentials", email_ref: ref, attempt: n },
      });
    if (n === deps.accountLimiter.limit)
      await deps.audit({ action: "auth.login_throttled", actorId: user?.id, metadata: { outcome: "blocked", email_ref: ref } });
    return { ok: false, reason: "invalid" };
  }
  // Retired accounts (no application role) are refused like disabled ones.
  if (!user.active || !isRole(user.role)) {
    await deps.audit({ action: "auth.login_denied", actorId: user.id, metadata: { outcome: "failure", reason: "account_disabled" } });
    return { ok: false, reason: "disabled" };
  }
  deps.accountLimiter.clear(email);
  await deps.audit({ action: "auth.login_succeeded", actorId: user.id, metadata: { outcome: "success" } });
  return { ok: true, user: { id: user.id, email: user.email, name: user.name, role: user.role as Role, sessionVersion: user.sessionVersion } };
}

/** Absolute session lifetime, independent of the sliding JWT expiry. */
export const SESSION_IDLE_SECONDS = 8 * 60 * 60;
export const SESSION_ABSOLUTE_SECONDS = 12 * 60 * 60;

export type TokenClaims = { sub?: string | null; sv?: unknown; at?: unknown };
export type LiveUser = { id: string; active: boolean; sessionVersion: number };

/**
 * A session is only honoured while the account is active, its session version is unchanged
 * (role change, deactivation and password change bump it) and the absolute lifetime has not passed.
 */
export function sessionValid(token: TokenClaims, user: LiveUser | null, nowSeconds: number) {
  if (!token.sub || !user || user.id !== token.sub || !user.active) return false;
  if (typeof token.sv !== "number" || token.sv !== user.sessionVersion) return false;
  if (typeof token.at !== "number" || nowSeconds - token.at > SESSION_ABSOLUTE_SECONDS || token.at > nowSeconds + 60) return false;
  return true;
}
