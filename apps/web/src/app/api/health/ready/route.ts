import { randomUUID } from "node:crypto";
import { open, unlink } from "node:fs/promises";
import path from "node:path";
import { connection } from "next/server";
import { storageRoot } from "@/lib/files/storage";
import { getPrisma } from "@/lib/prisma";

async function checkStorage() {
  const probe = path.join(/* turbopackIgnore: true */ storageRoot(), ".ready-" + randomUUID());
  const file = await open(probe, "wx", 0o600);
  try {
    await file.writeFile("ready");
  } finally {
    try { await file.close(); } finally { await unlink(probe); }
  }
}

export async function GET() {
  await connection();
  const [database, storage] = await Promise.allSettled([
    Promise.resolve().then(() => getPrisma().claim.findFirst({ select: { id: true, purpose: true } })),
    checkStorage(),
  ]);
  const ok = database.status === "fulfilled" && storage.status === "fulfilled";
  return Response.json({
    status: ok ? "ok" : "unavailable",
    database: database.status === "fulfilled" ? "ok" : "unavailable",
    storage: storage.status === "fulfilled" ? "ok" : "unavailable",
  }, { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store" } });
}
