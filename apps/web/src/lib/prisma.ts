import "server-only";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";

/*
 * In development the client is cached on globalThis so hot reloads do not open a new pool each
 * time. The cache is tied to the generated PrismaClient class: after `prisma generate` the module
 * is reloaded with a new class, and a client built from the previous schema must not be reused
 * (it rejects every query on new models or fields with PrismaClientValidationError, which surfaced
 * as "claims database unavailable (500)" until the dev server was restarted).
 */
type CacheEntry = { client: PrismaClient; generatedClass: typeof PrismaClient };
// A versioned key: earlier builds stored a bare client under "vericlaimPrisma", and code compiled
// before this change may still be running in the same dev process.
const KEY = "vericlaimPrismaV2";
const globalForPrisma = globalThis as typeof globalThis & { [KEY]?: unknown };
const isEntry = (v: unknown): v is CacheEntry =>
  typeof v === "object" && v !== null && "client" in v && "generatedClass" in v && typeof (v as CacheEntry).client?.$disconnect === "function";

let prisma: PrismaClient | undefined;

export function getPrisma(): PrismaClient {
  if (prisma) return prisma;
  const cached = globalForPrisma[KEY];
  if (isEntry(cached) && cached.generatedClass === PrismaClient) return (prisma = cached.client);
  // A client built from a previous `prisma generate` is never reused. It is not disconnected either:
  // route chunks that have not reloaded yet may still hold it (development only).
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
    globalForPrisma[KEY] = { client: prisma, generatedClass: PrismaClient } satisfies CacheEntry;
  }
  return prisma;
}
