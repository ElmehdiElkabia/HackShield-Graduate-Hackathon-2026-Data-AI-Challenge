// Loads the repository's root .env for host-side tools: Next.js (via next.config.ts), the Prisma
// CLI (prisma.config.ts), the seeders and the HTTP test suites. Docker never uses this: Compose
// passes each container only the variables it needs, and no .env file is in any image.
//
// The file is parsed with dotenv, never executed. A variable already in the environment wins
// (CI, Compose, an explicit `export`), and an empty value in the file counts as unset, so the
// code's own default applies. VERICLAIM_ENV_FILE names another file; set it empty to read none
// (the isolated test runner does, so a developer's settings cannot reach a disposable database).
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse } from "dotenv";

export const ROOT_ENV_FILE = fileURLToPath(new URL("../../.env", import.meta.url));

export function loadRootEnv(env = process.env) {
  const file = env.VERICLAIM_ENV_FILE ?? ROOT_ENV_FILE;
  if (file && existsSync(file)) {
    for (const [key, value] of Object.entries(parse(readFileSync(file)))) {
      if (env[key] === undefined && value !== "") env[key] = value;
    }
  }
  // Host-side processes reach the Compose PostgreSQL on its loopback port (make dev publishes it).
  // Inside Docker, prisma/docker-env.sh derives the same URL with the "postgres" service name.
  const { POSTGRES_USER: user, POSTGRES_PASSWORD: password, POSTGRES_DB: db } = env;
  if (!env.DATABASE_URL && user && password && db) {
    const port = env.POSTGRES_PORT || "5432";
    env.DATABASE_URL = `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@127.0.0.1:${port}/${encodeURIComponent(db)}?schema=public`;
  }
  return env;
}

loadRootEnv();
