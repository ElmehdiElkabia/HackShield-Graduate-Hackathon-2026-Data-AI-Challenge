import { statusAfterReview } from "@/lib/claims/state";
import { z } from "zod";
import { getPrisma } from "@/lib/prisma";
import { findAccessibleClaim, requireApi, sameOrigin } from "@/lib/auth/server";
import { can, reviewPermission } from "@/lib/auth/permissions";
import { queueAfterReview } from "@/lib/auth/access";
import { recordAudit } from "@/lib/auth/server-audit";

const body = z.object({
  decision: z.enum(["APPROVE", "DECLINE", "REQUEST_INFORMATION", "ESCALATE"]),
  queue: z.enum(["human", "fraud"]),
  rationale: z.string().trim().min(3).max(2000),
});

const error = (status: number, code: string) =>
  Response.json({ status: "error", error: { code } }, { status, headers: { "Cache-Control": "no-store" } });

/**
 * Records a reviewer decision on a persisted claim. The AI result is never modified: the review is
 * a separate row linked to the latest analysis run, and only the claim's queue and decision status
 * change.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const forged = sameOrigin(req);
  if (forged) return forged;
  const guard = await requireApi(undefined, req);
  if (guard.response) return guard.response;
  const { user } = guard;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return error(422, "invalid_input");
  const { decision, queue, rationale } = parsed.data;
  const permission = reviewPermission(decision, queue);
  if (!can(user.role, permission)) {
    await recordAudit("access.denied", { actorId: user.id, metadata: { permission, path: new URL(req.url).pathname, outcome: "denied" } });
    return error(403, "forbidden");
  }
  const claim = await findAccessibleClaim(user, (await params).id);
  if (!claim) return error(404, "claim_not_found");
  if (claim.archivedAt) return error(409, "invalid_state");
  if (claim.queue !== (queue === "fraud" ? "FRAUD_REVIEW" : "HUMAN_REVIEW")) return error(409, "not_in_queue");
  const db = getPrisma();
  const run = await db.analysisRun.findFirst({ where: { claimId: claim.id }, orderBy: { createdAt: "desc" }, select: { id: true } });
  const review = await db.$transaction(async (tx) => {
    const created = await tx.review.create({
      data: { claimId: claim.id, analysisRunId: run?.id ?? null, reviewerId: user.id, decision, rationale },
      select: { id: true, decision: true, createdAt: true },
    });
    await tx.claim.update({
      where: { id: claim.id },
      data: {
        queue: queueAfterReview(decision, claim.queue),
        status: statusAfterReview(decision, claim.status),
        version: { increment: 1 },
        ...(decision === "APPROVE" ? { decisionStatus: "APPROVED" } : decision === "DECLINE" ? { decisionStatus: "DECLINED" } : {}),
      },
    });
    await tx.auditLog.create({
      data: { claimId: claim.id, actorId: user.id, action: "review.recorded", metadata: { decision, queue, outcome: "success", review_id: created.id, from_status: claim.status, to_status: statusAfterReview(decision, claim.status) } },
    });
    return created;
  });
  return Response.json({ status: "ok", review: { id: review.id, decision: review.decision, date: review.createdAt.toISOString(), reviewer: user.name } }, { status: 201 });
}
