/**
 * Creates or refreshes the single designated administrator account (idempotent).
 * Opt-in only: VERICLAIM_DEV_SEED=true and DEV_ADMIN_PASSWORD in .env.local (never committed);
 * optional ADMIN_EMAIL / ADMIN_NAME. Other accounts are never created, changed or promoted.
 * Development: npm run seed:dev-users
 * Deployment: invoke explicitly with --deployment and ADMIN_PASSWORD.
 */
import { config } from "dotenv";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client.ts";
import { adminAccountFromEnv, productionAdminFromEnv, seedAccounts } from "../src/lib/auth/seed.ts";
import { hashPassword, verifyPassword } from "../src/lib/auth/password.ts";

config({ path: [".env.local", ".env"], quiet: true });

const deployment = process.argv[2] === "--deployment";
const accounts = deployment ? [productionAdminFromEnv(process.env)] : adminAccountFromEnv(process.env);
const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URL is required");
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });

try {
  const result = await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(13013)`;
    if (deployment && await tx.user.count({ where: { role: "ADMIN", email: { not: accounts[0].email } } })) {
      throw new Error("An administrator already exists under a different address. Use the designated account.");
    }
    return seedAccounts(
      accounts,
      {
        find: (email) => tx.user.findUnique({ where: { email }, select: { id: true, name: true, role: true, active: true, passwordHash: true } }),
        create: (data) => tx.user.create({ data, select: { id: true } }),
        update: async (id, { bumpSession, ...data }) => {
          await tx.user.update({ where: { id }, data: { ...data, ...(bumpSession ? { sessionVersion: { increment: 1 } } : {}) } });
        },
        audit: async (action, targetId, metadata) => {
          await tx.auditLog.create({ data: { action, metadata: { ...metadata, target_user_id: targetId, outcome: "success" } } });
        },
      },
      { hash: hashPassword, verify: verifyPassword },
      deployment ? "deployment_seed" : "dev_seed",
    );
  }, { timeout: 15000 });
  console.log(`Administrator account: ${result.created} created, ${result.updated} updated, ${result.unchanged} unchanged.`);
} finally {
  await db.$disconnect();
}
