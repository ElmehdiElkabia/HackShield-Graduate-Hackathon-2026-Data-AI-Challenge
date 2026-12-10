import { submit } from "@/lib/ai/persistence";
import { routeError } from "@/lib/ai/http";
import { readUploads } from "@/lib/files/http";
import { uploadFiles } from "@/lib/files/service";
import { errorResponse } from "@/lib/claims/errors";
import { pollingConfig } from "@/lib/ai/config";
import { requireApi, sameOrigin } from "@/lib/auth/server";

/**
 * POST /api/claims/[id]/analyses — analyses a saved claim with its stored evidence files. The body
 * may be empty (re-analysis) or, for compatibility, multipart `files` parts, which are first stored
 * through the same validated upload path. Returns 202 with the job to poll at GET /api/claims/jobs/[jobId].
 */
export async function POST(req: Request, { params }: RouteContext<"/api/claims/[id]/analyses">) {
  const forged = sameOrigin(req);
  if (forged) return forged;
  const guard = await requireApi("claims:create", req);
  if (guard.response) return guard.response;
  const { id } = await params;
  if (req.headers.get("content-type")?.startsWith("multipart/form-data")) {
    try {
      const incoming = await readUploads(req);
      if (incoming.length) await uploadFiles(guard.user, id, incoming);
    } catch (e) {
      return errorResponse(e);
    }
  }
  try {
    const ack = await submit(id, req.headers.get("Idempotency-Key") ?? "default", guard.user);
    return Response.json(
      { ...ack, status_url: "/api/claims/jobs/" + encodeURIComponent(ack.job_id), polling: pollingConfig() },
      { status: 202, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return routeError(error, id);
  }
}
