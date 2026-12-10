import { requireApi } from "@/lib/auth/server";
import { errorResponse } from "@/lib/claims/errors";
import { reviewRecord, reviewRecordHtml } from "@/lib/claims/review";

const SAFE_HTML = { "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'", "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store" };

/** GET ?type=HUMAN|FRAUD&format=json|html: the complete review record (audited as review.exported). */
export async function GET(req: Request, { params }: RouteContext<"/api/claims/[id]/analyses/[runId]/review/export">) {
  const guard = await requireApi(undefined, req);
  if (guard.response) return guard.response;
  try {
    const p = await params,
      q = new URL(req.url).searchParams;
    const format = q.get("format") === "html" ? "html" : "json";
    const rec = await reviewRecord(guard.user, p.id, p.runId, q.get("type") === "FRAUD" ? "FRAUD" : "HUMAN", format);
    if (format === "html") return new Response(reviewRecordHtml(rec), { headers: { ...SAFE_HTML, "Content-Type": "text/html; charset=utf-8" } });
    return new Response(JSON.stringify(rec, null, 2), {
      headers: { ...SAFE_HTML, "Content-Type": "application/json; charset=utf-8", "Content-Disposition": `attachment; filename="review-${rec.claim_id}.json"` },
    });
  } catch (e) {
    return errorResponse(e);
  }
}
