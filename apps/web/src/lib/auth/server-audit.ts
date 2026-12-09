import "server-only";
import { getPrisma } from "@/lib/prisma";
import { safeMetadata } from "./audit";

/**
 * Appends a security event to AuditLog. Metadata passes through safeMetadata, so secrets are never
 * stored. Audit failures are logged without details and never break the request.
 */
export async function recordAudit(action: string, opts: { actorId?: string | null; claimId?: string | null; metadata?: Record<string, unknown> } = {}) {
  try {
    await getPrisma().auditLog.create({
      data: { action, actorId: opts.actorId ?? null, claimId: opts.claimId ?? null, metadata: safeMetadata(opts.metadata ?? {}) },
    });
  } catch {
    console.error(`audit write failed for ${action}`);
  }
}
