import type { Role } from "./permissions.ts";

export type SeedAccount = { email: string; name: string; role: Role; password: string };
export type ExistingAccount = { id: string; name: string; role: string | null; active: boolean; passwordHash: string | null };
export type SeedStore = {
  find: (email: string) => Promise<ExistingAccount | null>;
  create: (data: { email: string; name: string; role: Role; passwordHash: string }) => Promise<{ id: string }>;
  update: (id: string, data: { name?: string; role?: Role; active?: boolean; passwordHash?: string; bumpSession: boolean }) => Promise<void>;
  audit: (action: string, targetId: string, metadata: Record<string, string>) => Promise<void>;
};
export type Hasher = { hash: (p: string) => Promise<string>; verify: (p: string, h: string | null) => Promise<boolean> };

/**
 * The single designated administrator. Refuses to run unless explicitly enabled outside production.
 * The password always comes from the local environment (never from source control):
 *   VERICLAIM_DEV_SEED=true, DEV_ADMIN_PASSWORD (12+ characters),
 *   optional ADMIN_EMAIL (default admin@vericlaim.example) and ADMIN_NAME.
 */
export function adminAccountFromEnv(env: Record<string, string | undefined>): SeedAccount[] {
  if (env.NODE_ENV === "production") throw new Error("Refusing to seed the development administrator in production.");
  if (env.VERICLAIM_DEV_SEED !== "true") throw new Error("Set VERICLAIM_DEV_SEED=true in your local environment to create the administrator account.");
  const password = env.DEV_ADMIN_PASSWORD;
  if (!password || password.length < 12) throw new Error("DEV_ADMIN_PASSWORD must be set locally to at least 12 characters.");
  return [configuredAdmin(env, password)];
}

export function productionAdminFromEnv(env: Record<string, string | undefined>): SeedAccount {
  const password = env.ADMIN_PASSWORD;
  if (!password || password.length < 12) throw new Error("ADMIN_PASSWORD must be at least 12 characters.");
  return configuredAdmin(env, password);
}

function configuredAdmin(env: Record<string, string | undefined>, password: string): SeedAccount {
  const email = (env.ADMIN_EMAIL ?? "admin@vericlaim.example").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("ADMIN_EMAIL is not a valid email address.");
  return { email, name: env.ADMIN_NAME?.trim() || "VeriClaim Administrator", role: "ADMIN", password };
}

/**
 * Idempotent: creates missing accounts and only touches existing ones when their name, role,
 * status or password differ from the requested state. A changed role or password revokes sessions.
 */
export async function seedAccounts(accounts: SeedAccount[], store: SeedStore, hasher: Hasher, source = "dev_seed") {
  const result = { created: 0, updated: 0, unchanged: 0 };
  for (const a of accounts) {
    const existing = await store.find(a.email);
    if (!existing) {
      const { id } = await store.create({ email: a.email, name: a.name, role: a.role, passwordHash: await hasher.hash(a.password) });
      await store.audit("user.created", id, { source, role: a.role });
      result.created++;
      continue;
    }
    // No automatic privilege escalation: a retired account (no role) is never turned into an administrator.
    if (existing.role === null) throw new Error(`${a.email} is a retired account kept for traceability; choose another ADMIN_EMAIL.`);
    const passwordOk = await hasher.verify(a.password, existing.passwordHash);
    const change = {
      ...(existing.name !== a.name ? { name: a.name } : {}),
      ...(existing.role !== a.role ? { role: a.role } : {}),
      ...(!existing.active ? { active: true } : {}),
      ...(!passwordOk ? { passwordHash: await hasher.hash(a.password) } : {}),
    };
    if (!Object.keys(change).length) {
      result.unchanged++;
      continue;
    }
    await store.update(existing.id, { ...change, bumpSession: !passwordOk || "role" in change });
    if ("role" in change) await store.audit("user.role_changed", existing.id, { source, from_role: existing.role, to_role: a.role });
    result.updated++;
  }
  return result;
}
