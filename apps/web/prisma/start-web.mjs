import { constants } from "node:fs";
import { access, realpath, stat } from "node:fs/promises";
import path from "node:path";

function checkUrl(name, protocols) {
  const raw = process.env[name];
  let url;
  try { url = new URL(raw); } catch {}
  if (!url?.hostname || !protocols.includes(url.protocol)) throw Error(name + " has an invalid URL");
}

try {
  checkUrl("DATABASE_URL", ["postgres:", "postgresql:"]);
  checkUrl("AUTH_URL", ["http:", "https:"]);
  if ((process.env.AUTH_SECRET ?? "").length < 32) throw Error("AUTH_SECRET must be at least 32 characters");
  if (!["mock", "live"].includes(process.env.AI_ENGINE_MODE)) throw Error("AI_ENGINE_MODE must be mock or live");
  if (process.env.AI_ENGINE_MODE === "live") checkUrl("AI_ENGINE_URL", ["http:", "https:"]);
  const storage = process.env.FILE_STORAGE_ROOT ?? "";
  const actual = path.isAbsolute(storage) ? await realpath(storage) : "";
  const relative = path.relative(path.resolve("../.."), actual);
  if (!actual || !relative.startsWith(".." + path.sep) || !(await stat(actual)).isDirectory())
    throw Error("FILE_STORAGE_ROOT must be a private mounted directory outside the application");
  await access(storage, constants.R_OK | constants.W_OK | constants.X_OK);
} catch (error) {
  // Filesystem exceptions can contain internal paths.
  console.error("[startup] " + (error.code ? "Private storage is unavailable" : error.message));
  process.exit(1);
}

await import("./server.js");
