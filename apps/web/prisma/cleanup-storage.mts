import "../root-env.mjs";
import { lstat, readdir, realpath, unlink } from "node:fs/promises";
import path from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client.ts";
import { isStorageKey, storageRoot } from "../src/lib/files/storage.ts";

const apply = process.argv[2] === "--apply";
if (process.argv.length > 2 && !apply) throw Error("Use no arguments for dry run or --apply for deletion.");
if (!process.env.DATABASE_URL) throw Error("DATABASE_URL is required.");
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
try {
  const root = await realpath(storageRoot());
  if (root !== storageRoot()) throw Error("The storage root must not resolve through a symlink.");
  // Evidence files and kept voice recordings are both referenced objects; neither is ever an orphan.
  const references = new Set([
    ...(await db.claimFile.findMany({ select: { storageKey: true } })).map(row => row.storageKey),
    ...(await db.voiceDeclaration.findMany({ where: { audioKey: { not: null } }, select: { audioKey: true } })).flatMap(row => row.audioKey ?? []),
  ]);
  const cutoff = Date.now() - 7 * 86400000;
  let candidates = 0;
  const directory = path.join(root, "claims");
  const children = await lstat(directory).then(async stat =>
    stat.isDirectory() ? readdir(directory, { withFileTypes: true }) : [],
    error => { if (error.code === "ENOENT") return []; throw error; },
  );
  for (const child of children) {
    if (!child.isDirectory() || !isStorageKey(`claims/${child.name}/${child.name}`)) continue;
    const base = path.join(directory, child.name);
    if (await realpath(base) !== base) continue;
    for (const object of await readdir(base, { withFileTypes: true })) {
      if (!object.isFile()) continue;
      const key = `claims/${child.name}/${object.name}`;
      const staged = object.name.match(/^(.+)\.staged-[0-9a-f-]{36}$/);
      if (staged ? !isStorageKey(`claims/${child.name}/${staged[1]}`) : !isStorageKey(key) || references.has(key)) continue;
      const filename = path.join(base, object.name);
      const stat = await lstat(filename);
      if (!stat.isFile() || stat.mtimeMs >= cutoff) continue;
      candidates++;
      if (apply) await unlink(filename);
      console.log(`${apply ? "removed" : "candidate"} ${key}`);
    }
  }
  console.log(`${candidates} ${apply ? "removed" : "eligible"} storage objects older than seven days.`);
} finally {
  await db.$disconnect();
}
