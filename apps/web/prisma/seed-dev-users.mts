/**
 * Creates or refreshes the single designated administrator account (idempotent).
 * Opt-in only: VERICLAIM_DEV_SEED=true and DEV_ADMIN_PASSWORD in .env.local (never committed);
 * optional ADMIN_EMAIL / ADMIN_NAME. Other accounts are never created, changed or promoted.
 * Usage: npm run seed:dev-users
 */
import { config } from "dotenv";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client.ts";
import { adminAccountFromEnv, seedAccounts } from "../src/lib/auth/seed.ts";
import { hashPassword, verifyPassword } from "../src/lib/auth/password.ts";

config({ path: [".env.local", ".env"], quiet: true });

const accounts = adminAccountFromEnv(process.env);
const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URL is required");
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });

try {
  const result = await seedAccounts(
    accounts,
    {
      find: (email) => db.user.findUnique({ where: { email }, select: { id: true, name: true, role: true, active: true, passwordHash: true } }),
      create: (data) => db.user.create({ data, select: { id: true } }),
      update: async (id, { bumpSession, ...data }) => {
        await db.user.update({ where: { id }, data: { ...data, ...(bumpSession ? { sessionVersion: { increment: 1 } } : {}) } });
      },
      audit: async (action, targetId, metadata) => {
        await db.auditLog.create({ data: { action, metadata: { ...metadata, target_user_id: targetId, outcome: "success" } } });
      },
    },
    { hash: hashPassword, verify: verifyPassword },
  );
  console.log(`Administrator account: ${result.created} created, ${result.updated} updated, ${result.unchanged} unchanged.`);
} finally {
  await db.$disconnect();
}
