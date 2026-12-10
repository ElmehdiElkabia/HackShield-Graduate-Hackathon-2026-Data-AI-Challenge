import "../root-env.mjs";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client.ts";
import { seedPolicies } from "./seed-policies.mts";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URL is required");
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
try {
  await seedPolicies(db);
  console.log("Seeded the official policy catalog and standalone sample policy.");
} finally {
  await db.$disconnect();
}
