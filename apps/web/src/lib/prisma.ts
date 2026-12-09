import "server-only";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";

const globalForPrisma = globalThis as typeof globalThis & {
  vericlaimPrisma?: PrismaClient;
};

let prisma = globalForPrisma.vericlaimPrisma;

export function getPrisma(): PrismaClient {
  if (!prisma) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error("DATABASE_URL is required");
    }

    const adapter = new PrismaPg({
      connectionString,
      connectionTimeoutMillis: 3000,
      query_timeout: 3000,
    });
    prisma = new PrismaClient({ adapter });

    if (process.env.NODE_ENV === "development") {
      globalForPrisma.vericlaimPrisma = prisma;
    }
  }
  return prisma;
}
