import { requireApi } from "@/lib/auth/server";
import { errorResponse, ok } from "@/lib/claims/errors";
import { getPrisma } from "@/lib/prisma";
import { humanAgreement } from "@/lib/evaluation/human";

/** GET: human-vs-AI agreement over persisted reviews, grouped by analysis provenance. Human judgement, not ground truth. */
export async function GET(req: Request) {
  const download = new URL(req.url).searchParams.get("format") === "json";
  const guard = await requireApi(download ? "evaluation:run" : "evaluation:read", req);
  if (guard.response) return guard.response;
  try {
    const report = await humanAgreement(guard.user);
    if (!download) return ok(report);
    await getPrisma().auditLog.create({
      data: { actorId: guard.user.id, action: "agreement.exported", metadata: { format: "json", outcome: "success" } },
    });
    return Response.json({
      format: "vericlaim-human-agreement/1",
      basis: "Human judgement on persisted reviews. Unresolved reviews are excluded from agreement.",
      ...report,
    }, {
      headers: {
        "Cache-Control": "private, no-store",
        "Content-Disposition": 'attachment; filename="human-ai-agreement.json"',
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (e) {
    return errorResponse(e);
  }
}
