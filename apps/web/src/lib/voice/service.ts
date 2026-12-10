import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { getPrisma } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma/client";
import { can } from "@/lib/auth/permissions";
import { claimWhere, type Actor } from "@/lib/auth/access";
import { safeMetadata } from "@/lib/auth/audit";
import { ClaimError, forbidden, notFound } from "@/lib/claims/errors";
import { getStorage, storageKey } from "@/lib/files/storage";
import { VOICE_FIELDS, detectAudio, type VoiceDeclarationView, type VoiceField, type VoiceFields, type VoiceResult } from "./contract";
import type { Audio, Extraction } from "./engine";

/**
 * Voice declarations. The server records what the engine (or the labelled mock fixture) returned, so
 * the transcript attached to a claim is the one the engine produced, never text sent by the browser.
 * A declaration is linked only to a claim its author confirmed, at most once, within a day.
 */
const db = () => getPrisma();
type Tx = Prisma.TransactionClient;
const LINK_WINDOW_MS = 24 * 3600_000;
const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

export async function recordDeclaration(actor: Actor, audio: Audio, result: Extraction): Promise<VoiceResult> {
  const row = await db().voiceDeclaration.create({
    data: {
      createdById: actor.id,
      transcript: result.transcript,
      language: result.language,
      producedBy: result.produced_by,
      fixture: result.source === "test_fixture",
      extraction: { fields: result.fields, missing_fields: result.missing_fields, warnings: result.warnings, timings_ms: result.timings_ms },
      audioMime: audio.mime,
      audioBytes: audio.bytes.byteLength,
      audioSha256: sha256(audio.bytes),
    },
    select: { id: true },
  });
  // Metadata only: transcripts and audio never enter the audit trail.
  await db().auditLog.create({
    data: {
      actorId: actor.id,
      action: "voice.extracted",
      metadata: safeMetadata({ declaration_id: row.id, source: result.source, mime: audio.mime, size_bytes: audio.bytes.byteLength, missing: result.missing_fields.length, outcome: "success" }),
    },
  });
  return { ...result, declaration_id: row.id };
}

/** Inside the claim transaction: attach the actor's own, unused, recent declaration. */
export async function linkDeclaration(tx: Tx, actor: Actor, declarationId: string, claimId: string) {
  const linked = await tx.voiceDeclaration.updateMany({
    where: { id: declarationId, createdById: actor.id, claimId: null, createdAt: { gt: new Date(Date.now() - LINK_WINDOW_MS) } },
    data: { claimId },
  });
  if (linked.count !== 1)
    throw new ClaimError(422, "voice_declaration_unavailable", "This voice declaration is no longer available. Record or upload it again.", "intake");
}

async function claimDeclaration(actor: Actor, reference: string) {
  const claim = await db().claim.findFirst({
    where: { AND: [{ reference }, claimWhere(actor) as Prisma.ClaimWhereInput] },
    select: { id: true, reference: true, voiceDeclaration: true },
  });
  if (!claim) throw notFound();
  return claim;
}

const recordingUrl = (reference: string) => `/api/claims/${encodeURIComponent(reference)}/voice/recording`;

export async function getDeclaration(actor: Actor, reference: string): Promise<VoiceDeclarationView | null> {
  if (!can(actor.role, "claims:read")) throw forbidden();
  const { reference: ref, voiceDeclaration: v } = await claimDeclaration(actor, reference);
  if (!v) return null;
  const x = v.extraction as { fields?: VoiceFields; missing_fields?: string[]; warnings?: string[] };
  return {
    transcript: v.transcript,
    language: v.language,
    source: v.fixture ? "test_fixture" : "engine",
    produced_by: v.producedBy,
    fields: x.fields ?? { incident: {} },
    missing_fields: (x.missing_fields ?? []).filter((f): f is VoiceField => (VOICE_FIELDS as readonly string[]).includes(f)),
    warnings: x.warnings ?? [],
    created_at: v.createdAt.toISOString(),
    recording: { stored: !!v.audioKey, mime: v.audioMime, size_bytes: v.audioBytes, url: v.audioKey && can(actor.role, "evidence:read") ? recordingUrl(ref) : null },
  };
}

/**
 * Keeps the original recording privately with the confirmed claim. Only the exact bytes that were
 * transcribed are accepted (same SHA-256), once. The recording is never sent to the analysis engine.
 */
export async function storeRecording(actor: Actor, reference: string, bytes: Uint8Array) {
  if (!can(actor.role, "claims:update")) throw forbidden();
  const claim = await claimDeclaration(actor, reference);
  const v = claim.voiceDeclaration;
  if (!v) throw new ClaimError(404, "voice_declaration_not_found", "This claim has no voice declaration.");
  if (v.audioKey) return { stored: true, replayed: true };
  if (sha256(bytes) !== v.audioSha256.trim() || detectAudio(bytes) !== v.audioMime)
    throw new ClaimError(422, "recording_mismatch", "This is not the recording that was transcribed for this claim.", "audio");
  const key = storageKey(claim.id, randomUUID());
  await getStorage().put(key, bytes);
  const saved = await db().voiceDeclaration.updateMany({ where: { id: v.id, audioKey: null }, data: { audioKey: key } });
  if (saved.count !== 1) {
    await getStorage().remove(key).catch(() => {});
    return { stored: true, replayed: true };
  }
  await db().auditLog.create({
    data: { claimId: claim.id, actorId: actor.id, action: "voice.recording_stored", metadata: safeMetadata({ declaration_id: v.id, mime: v.audioMime, size_bytes: bytes.byteLength, outcome: "success" }) },
  });
  return { stored: true, replayed: false };
}

export async function readRecording(actor: Actor, reference: string) {
  if (!can(actor.role, "evidence:read")) throw forbidden();
  const claim = await claimDeclaration(actor, reference);
  const v = claim.voiceDeclaration;
  if (!v?.audioKey) throw new ClaimError(404, "recording_not_stored", "No recording is stored for this claim.");
  let bytes: Uint8Array;
  try {
    bytes = await getStorage().get(v.audioKey);
  } catch {
    throw new ClaimError(404, "recording_not_stored", "The recording is no longer available.");
  }
  if (sha256(bytes) !== v.audioSha256.trim()) throw new ClaimError(500, "integrity_error", "The stored recording failed its integrity check.");
  return { bytes, mime: v.audioMime, sha256: v.audioSha256.trim() };
}
