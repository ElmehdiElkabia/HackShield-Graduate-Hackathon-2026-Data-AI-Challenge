import { submit } from "@/lib/ai/persistence";
import { readFiles, routeError } from "@/lib/ai/http";
import { pollingConfig } from "@/lib/ai/config";
import { requireApi, sameOrigin } from "@/lib/auth/server";

/**
 * POST /api/claims/[id]/analyses — submits a saved claim to the AI engine (multipart, repeated
 * `files` fields). Returns 202 with the job to poll at GET /api/claims/jobs/[jobId].
 * Files are forwarded for this analysis only; durable file storage is not part of this step.
 */
export async function POST(req: Request, { params }: RouteContext<"/api/claims/[id]/analyses">) {
  const forged = sameOrigin(req);
  if (forged) return forged;
  const guard = await requireApi("claims:create", req);
  if (guard.response) return guard.response;
  const { id } = await params;
  try {
    const files = await readFiles(req);
    const ack = await submit(id, files, req.headers.get("Idempotency-Key") ?? "default", guard.user);
    return Response.json(
      { ...ack, status_url: "/api/claims/jobs/" + encodeURIComponent(ack.job_id), polling: pollingConfig() },
      { status: 202, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return routeError(error, id);
  }
}
