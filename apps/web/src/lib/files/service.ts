import "server-only";
import { BUNDLED_ATTACHMENTS } from "@/lib/evaluation/dataset";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import samples from "../../../../../data/synthetic-dataset/claims.json" with { type: "json" };
import { getPrisma } from "@/lib/prisma";
import { Prisma, type ClaimFile, type FileOrigin } from "@/generated/prisma/client";
import { can } from "@/lib/auth/permissions";
import { claimWhere, type Actor } from "@/lib/auth/access";
import { safeMetadata } from "@/lib/auth/audit";
import { ClaimError, forbidden, notFound } from "@/lib/claims/errors";
import { canStartAnalysis } from "@/lib/claims/state";
import { MAX_BYTES, MAX_FILES } from "@/lib/claim-files";
import { detectFile, FileRejected, type Detected } from "./detect";
import { getStorage, storageKey } from "./storage";
import type { ClaimFiles, StoredFileInfo } from "./types";

/**
 * Evidence files of a claim. Bytes live in private storage under server-generated keys; PostgreSQL
 * holds the verified metadata. Every function takes the session actor and checks claim access first.
 * Uploads are staged to storage before the database commit and removed again if the commit fails.
 */
export const MAX_TOTAL_BYTES = MAX_FILES * MAX_BYTES;
const ACCESS_AUDIT_WINDOW_MS = 15 * 60_000;
const db = () => getPrisma();
type Tx = Prisma.TransactionClient;
export type Incoming = { name: string; bytes: Uint8Array };

const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const fileUrl = (reference: string, id: string) => `/api/claims/${encodeURIComponent(reference)}/files/${id}`;

async function accessibleClaim(actor: Actor, reference: string) {
  const claim = await db().claim.findFirst({
    where: { AND: [{ reference }, claimWhere(actor) as Prisma.ClaimWhereInput] },
    select: { id: true, reference: true, status: true, archivedAt: true, attachmentReferences: true },
  });
  if (!claim) throw notFound();
  return claim;
}

const lifecycleError = (c: { archivedAt: Date | null }) =>
  new ClaimError(409, "invalid_state", c.archivedAt ? "Archived claims cannot change their evidence." : "Evidence cannot change while an analysis is running.");

/** Claim files referenced by any analysis run (their bytes are kept even after removal). */
async function referencedIds(claimId: string) {
  const runs = await db().analysisRun.findMany({ where: { claimId, fileManifest: { not: Prisma.AnyNull } }, select: { fileManifest: true } });
  const ids = new Set<string>();
  for (const r of runs)
    if (Array.isArray(r.fileManifest))
      for (const m of r.fileManifest) if (m && typeof m === "object" && "claim_file_id" in m) ids.add(String(m.claim_file_id));
  return ids;
}

function info(reference: string, f: ClaimFile & { uploadedBy?: { name: string } | null }, used: Set<string>, removable: boolean): StoredFileInfo {
  return {
    id: f.id,
    name: f.fileName,
    kind: f.type,
    mime: f.contentType,
    extension: f.extension,
    size: f.sizeBytes,
    sha256: f.sha256?.trim() ?? null,
    width: f.width,
    height: f.height,
    status: f.status,
    origin: f.origin,
    uploadedBy: f.uploadedBy?.name ?? null,
    uploadedAt: f.createdAt.toISOString(),
    removedAt: f.removedAt?.toISOString() ?? null,
    usedInAnalysis: used.has(f.id),
    url: f.status === "METADATA_ONLY" ? null : fileUrl(reference, f.id),
    removable: removable && f.status === "STORED",
  };
}

export async function listFiles(actor: Actor, reference: string): Promise<ClaimFiles> {
  if (!can(actor.role, "evidence:read")) throw forbidden();
  const claim = await accessibleClaim(actor, reference);
  const [files, used] = await Promise.all([
    db().claimFile.findMany({ where: { claimId: claim.id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], include: { uploadedBy: { select: { name: true } } } }),
    referencedIds(claim.id),
  ]);
  const editable = can(actor.role, "claims:update") && canStartAnalysis(claim);
  const stored = files.filter((f) => f.status === "STORED");
  return {
    files: files.map((f) => info(claim.reference, f, used, editable)),
    declared: claim.attachmentReferences.map((name) => ({ name, status: stored.some((f) => f.fileName === name) ? "uploaded" : "missing" })),
    limits: { maxFiles: MAX_FILES, maxBytes: MAX_BYTES, maxTotalBytes: MAX_TOTAL_BYTES, used: stored.length, usedBytes: stored.reduce((n, f) => n + (f.sizeBytes ?? 0), 0) },
    allowed: { upload: editable, remove: editable },
  };
}

async function auditRejected(actor: Actor, claimId: string, name: string, size: number, reason: string) {
  await db().auditLog.create({
    data: { claimId, actorId: actor.id, action: "file.rejected", metadata: safeMetadata({ file_name: name.slice(0, 120), size_bytes: size, reason, outcome: "rejected" }) },
  });
}

/**
 * Verifies and stores files for a claim. All-or-nothing: if one file is invalid or a limit would be
 * exceeded, nothing is stored. Content already stored on the claim (same SHA-256) is returned instead
 * of being duplicated, which makes retries and double submissions safe.
 */
export async function uploadFiles(actor: Actor, reference: string, incoming: Incoming[], origin: FileOrigin = "UPLOAD") {
  if (!can(actor.role, "claims:update")) throw forbidden();
  const claim = await accessibleClaim(actor, reference);
  if (!incoming.length) throw new ClaimError(422, "invalid_input", "Select at least one file.", "files");
  if (incoming.length > MAX_FILES) throw new ClaimError(422, "too_many_files", `A dossier holds at most ${MAX_FILES} files.`, "files");

  const checked: (Incoming & { detected: Detected; sha256: string })[] = [];
  for (const f of incoming) {
    try {
      checked.push({ ...f, detected: detectFile(f.name, f.bytes), sha256: sha256(f.bytes) });
    } catch (e) {
      if (!(e instanceof FileRejected)) throw e;
      await auditRejected(actor, claim.id, f.name, f.bytes.length, e.reason);
      throw new ClaimError(422, "invalid_file", `${f.name.slice(0, 120)}: ${e.reason}.`, "files");
    }
  }
  if (!canStartAnalysis(claim)) {
    // While evidence is locked, a retry of files that are all already stored is answered as a replay.
    const existing = await db().claimFile.findMany({ where: { claimId: claim.id, status: "STORED" } });
    const match = checked.map((f) => existing.find((e) => e.sha256?.trim() === f.sha256));
    if (!match.every(Boolean)) throw lifecycleError(claim);
    const used = await referencedIds(claim.id);
    return { files: match.map((f) => info(claim.reference, f!, used, false)), created: 0, replayed: checked.length };
  }
  // Identical content within one request is stored once.
  const unique = checked.filter((f, i) => checked.findIndex((g) => g.sha256 === f.sha256) === i);
  const staged = unique.map((f) => ({ ...f, id: randomUUID() }));
  const storage = getStorage();
  const written: string[] = [];
  try {
    for (const f of staged) {
      const key = storageKey(claim.id, f.id);
      await storage.put(key, f.bytes);
      written.push(key);
    }
    const result = await db().$transaction(async (tx: Tx) => {
      // Serialize uploads per claim so concurrent requests cannot exceed the limits together.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"files:" + claim.id}, 0))`;
      const current = await tx.claim.findUniqueOrThrow({ where: { id: claim.id }, select: { status: true, archivedAt: true } });
      if (!canStartAnalysis(current)) throw lifecycleError(current);
      const existing = await tx.claimFile.findMany({ where: { claimId: claim.id, status: "STORED" } });
      const fresh = staged.filter((f) => !existing.some((e) => e.sha256?.trim() === f.sha256));
      if (existing.length + fresh.length > MAX_FILES)
        throw new ClaimError(422, "too_many_files", `A dossier holds at most ${MAX_FILES} files (${existing.length} already stored).`, "files");
      const total = existing.reduce((n, e) => n + (e.sizeBytes ?? 0), 0) + fresh.reduce((n, f) => n + f.bytes.length, 0);
      if (total > MAX_TOTAL_BYTES) throw new ClaimError(422, "files_too_large", "The dossier's files would exceed 60 MB in total.", "files");
      const created: ClaimFile[] = [];
      for (const f of fresh) {
        created.push(
          await tx.claimFile.create({
            data: {
              id: f.id,
              claimId: claim.id,
              type: f.detected.kind,
              fileName: f.name,
              storageKey: storageKey(claim.id, f.id),
              contentType: f.detected.mime,
              extension: f.detected.extension,
              sizeBytes: f.bytes.length,
              sha256: f.sha256,
              width: f.detected.width ?? null,
              height: f.detected.height ?? null,
              origin,
              uploadedById: actor.id,
            },
          }),
        );
        await tx.auditLog.create({
          data: {
            claimId: claim.id,
            actorId: actor.id,
            action: "file.uploaded",
            metadata: safeMetadata({ file_id: f.id, file_name: f.name.slice(0, 120), mime: f.detected.mime, size_bytes: f.bytes.length, sha256: f.sha256, origin, outcome: "success" }),
          },
        });
      }
      return { created, existing };
    });
    // Remove staged copies of content that was already stored.
    const kept = new Set(result.created.map((c) => c.storageKey));
    await Promise.all(written.filter((k) => !kept.has(k)).map((k) => storage.remove(k)));
    const byHash = new Map([...result.existing, ...result.created].map((f) => [f.sha256?.trim(), f]));
    const used = await referencedIds(claim.id);
    return {
      files: checked.map((f) => info(claim.reference, byHash.get(f.sha256)!, used, true)),
      created: result.created.length,
      replayed: checked.length - result.created.length,
    };
  } catch (error) {
    // Compensating cleanup: nothing staged survives a failed commit.
    await Promise.all(written.map((k) => storage.remove(k).catch(() => {})));
    throw error;
  }
}

/** Bytes of one file of an accessible claim, verified against its recorded SHA-256. */
export async function readFileContent(actor: Actor, reference: string, fileId: string, audit = true) {
  if (!can(actor.role, "evidence:read")) throw forbidden();
  const claim = await accessibleClaim(actor, reference);
  const file = /^[0-9a-f-]{36}$/.test(fileId) ? await db().claimFile.findFirst({ where: { id: fileId, claimId: claim.id } }) : null;
  if (!file) throw new ClaimError(404, "file_not_found", "File not found.");
  if (file.status === "METADATA_ONLY") throw new ClaimError(404, "file_not_stored", "This file was recorded before evidence storage existed; its content is not available.");
  let bytes: Uint8Array;
  try {
    bytes = await getStorage().get(file.storageKey);
  } catch {
    throw new ClaimError(404, "file_not_stored", "The file content is no longer available.");
  }
  if (sha256(bytes) !== file.sha256?.trim()) {
    console.error("[files] integrity check failed");
    throw new ClaimError(500, "integrity_error", "The stored file failed its integrity check.");
  }
  if (audit) {
    // One access event per user and file per window, so previews do not flood the audit trail.
    const recent = await db().auditLog.findFirst({
      where: { actorId: actor.id, claimId: claim.id, action: "file.accessed", createdAt: { gt: new Date(Date.now() - ACCESS_AUDIT_WINDOW_MS) }, metadata: { path: ["file_id"], equals: file.id } },
      select: { id: true },
    });
    if (!recent)
      await db().auditLog.create({ data: { claimId: claim.id, actorId: actor.id, action: "file.accessed", metadata: safeMetadata({ file_id: file.id, file_name: file.fileName.slice(0, 120), outcome: "success" }) } });
  }
  return { file, bytes };
}

/**
 * Withdraws a file from the dossier. The record stays (status REMOVED) for traceability; the bytes
 * are deleted only when no analysis run used them, so historical results remain inspectable.
 */
export async function removeFile(actor: Actor, reference: string, fileId: string) {
  if (!can(actor.role, "claims:update")) throw forbidden();
  const claim = await accessibleClaim(actor, reference);
  const used = await referencedIds(claim.id);
  const removed = await db().$transaction(async (tx: Tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"files:" + claim.id}, 0))`;
    const current = await tx.claim.findUniqueOrThrow({ where: { id: claim.id }, select: { status: true, archivedAt: true } });
    if (!canStartAnalysis(current)) throw lifecycleError(current);
    const file = /^[0-9a-f-]{36}$/.test(fileId) ? await tx.claimFile.findFirst({ where: { id: fileId, claimId: claim.id } }) : null;
    if (!file) throw new ClaimError(404, "file_not_found", "File not found.");
    if (file.status !== "STORED") throw new ClaimError(409, "invalid_state", "This file is not part of the current dossier.");
    const retained = used.has(file.id);
    await tx.claimFile.update({ where: { id: file.id }, data: { status: "REMOVED", removedAt: new Date(), removedById: actor.id } });
    await tx.auditLog.create({
      data: { claimId: claim.id, actorId: actor.id, action: "file.removed", metadata: safeMetadata({ file_id: file.id, file_name: file.fileName.slice(0, 120), bytes_retained: retained, outcome: "success" }) },
    });
    return { file, retained };
  });
  if (!removed.retained) await getStorage().remove(removed.file.storageKey);
  return { id: removed.file.id, retained: removed.retained };
}

/** Current dossier files in stable upload order, with verified bytes, for an analysis submission. */
export async function filesForAnalysis(claimId: string) {
  const records = await db().claimFile.findMany({ where: { claimId, status: "STORED" }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  if (records.length > MAX_FILES) throw new ClaimError(422, "too_many_files", `A dossier holds at most ${MAX_FILES} files.`, "files");
  const storage = getStorage();
  return Promise.all(
    records.map(async (r) => {
      const bytes = await storage.get(r.storageKey);
      if (sha256(bytes) !== r.sha256?.trim()) throw new ClaimError(500, "integrity_error", "A stored file failed its integrity check.");
      return { record: r, file: new File([bytes as Uint8Array<ArrayBuffer>], r.fileName, { type: r.contentType }) };
    }),
  );
}

/** The official sample dossiers and the attachment names each one declares (the only loadable names). */
const SAMPLE_FILES = new Map(samples.map((s) => [s.claim_id, new Set(s.attachments.map((a) => a.split("/").at(-1)!))]));
const SAMPLE_DIR = path.join(/* turbopackIgnore: true */ process.cwd(), "public", "sample");

/**
 * Copies the declared files of an official sample dossier from the bundled, read-only sample folder
 * into private storage, through the same validation as uploads. Names come from the allowlist above,
 * never from the request; names the analyst removed are simply not copied (missing evidence stays visible).
 */
/**
 * Bytes of one bundled synthetic sample file, for evaluation datasets. Only allow-listed names are
 * read, from the bundled sample directory; dataset entries never carry paths.
 */
export async function bundledSampleFile(name: string) {
  if (!(BUNDLED_ATTACHMENTS as readonly string[]).includes(name)) throw new ClaimError(422, "invalid_input", "Unknown bundled sample file.");
  return new Uint8Array(await readFile(path.join(/* turbopackIgnore: true */ SAMPLE_DIR, path.basename(name))));
}

export async function attachSampleFiles(actor: Actor, reference: string, sampleId: string, declared: string[]) {
  const allowed = SAMPLE_FILES.get(sampleId);
  if (!allowed) throw new ClaimError(422, "invalid_input", "Unknown sample dossier.", "intake.source_id");
  const names = [...allowed].filter((n) => declared.includes(n));
  if (!names.length) return { files: [], created: 0, replayed: 0 };
  const incoming = await Promise.all(names.map(async (name) => ({ name, bytes: new Uint8Array(await readFile(path.join(/* turbopackIgnore: true */ SAMPLE_DIR, name))) })));
  return uploadFiles(actor, reference, incoming, "SAMPLE");
}
