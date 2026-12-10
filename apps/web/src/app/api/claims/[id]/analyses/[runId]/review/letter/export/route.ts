import { requireApi } from "@/lib/auth/server";
import { errorResponse } from "@/lib/claims/errors";
import { letterExport } from "@/lib/claims/review";

/** GET ?type=HUMAN|FRAUD&format=html|txt: printable reviewed decision letter (audited as letter.exported). Never sent anywhere. */
export async function GET(req: Request, { params }: RouteContext<"/api/claims/[id]/analyses/[runId]/review/letter/export">) {
  const guard = await requireApi(undefined, req);
  if (guard.response) return guard.response;
  try {
    const p = await params,
      q = new URL(req.url).searchParams;
    const format = q.get("format") === "txt" ? "txt" : "html";
    const file = await letterExport(guard.user, p.id, p.runId, q.get("type") === "FRAUD" ? "FRAUD" : "HUMAN", format);
    return new Response(file.body, {
      headers: {
        "Content-Type": file.type,
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
        ...(format === "txt" ? { "Content-Disposition": `attachment; filename="${file.name}"` } : {}),
      },
    });
  } catch (e) {
    return errorResponse(e);
  }
}
