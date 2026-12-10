import type { Role } from "./permissions.ts";

export type SeedAccount = { email: string; name: string; role: Role; password: string };
export type ExistingAccount = { id: string; name: string; role: string; active: boolean; passwordHash: string | null };
export type SeedStore = {
  find: (email: string) => Promise<ExistingAccount | null>;
  create: (data: { email: string; name: string; role: Role; passwordHash: string }) => Promise<{ id: string }>;
  update: (id: string, data: { name?: string; role?: Role; active?: boolean; passwordHash?: string; bumpSession: boolean }) => Promise<void>;
  audit: (action: string, targetId: string, metadata: Record<string, string>) => Promise<void>;
};
export type Hasher = { hash: (p: string) => Promise<string>; verify: (p: string, h: string | null) => Promise<boolean> };

const demo: [string, string, Role, string][] = [
  ["admin@vericlaim.example", "Demo Insurance Analyst", "ADMIN", "DEV_ADMIN_PASSWORD"],
  ["handler@vericlaim.example", "Demo Claim Handler", "CLAIM_HANDLER", "DEV_HANDLER_PASSWORD"],
  ["analyst@vericlaim.example", "Demo Fraud Analyst", "FRAUD_ANALYST", "DEV_ANALYST_PASSWORD"],
];

/**
 * Synthetic demonstration accounts. Refuses to run unless explicitly enabled outside production,
 * and reads every password from the local environment (never from source control).
 */
export function devAccountsFromEnv(env: Record<string, string | undefined>): SeedAccount[] {
  if (env.NODE_ENV === "production") throw new Error("Refusing to seed demonstration accounts in production.");
  if (env.VERICLAIM_DEV_SEED !== "true") throw new Error("Set VERICLAIM_DEV_SEED=true in your local environment to create demonstration accounts.");
  return demo.map(([email, name, role, key]) => {
    const password = env[key];
    if (!password || password.length < 12) throw new Error(`${key} must be set locally to at least 12 characters.`);
    return { email, name, role, password };
  });
}

/**
 * Idempotent: creates missing accounts and only touches existing ones when their name, role,
 * status or password differ from the requested state. A changed role or password revokes sessions.
 */
export async function seedAccounts(accounts: SeedAccount[], store: SeedStore, hasher: Hasher) {
  const result = { created: 0, updated: 0, unchanged: 0 };
  for (const a of accounts) {
    const existing = await store.find(a.email);
    if (!existing) {
      const { id } = await store.create({ email: a.email, name: a.name, role: a.role, passwordHash: await hasher.hash(a.password) });
      await store.audit("user.created", id, { source: "dev_seed", role: a.role });
      result.created++;
      continue;
    }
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
    if ("role" in change) await store.audit("user.role_changed", existing.id, { source: "dev_seed", from_role: existing.role, to_role: a.role });
    result.updated++;
  }
  return result;
}
