// The repository root .env is the only configuration file (see root-env.mjs).
import "./root-env.mjs";
import { defineConfig } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "node prisma/seed.mts",
  },
  datasource: {
    url: process.env.DATABASE_URL,
  },
});
