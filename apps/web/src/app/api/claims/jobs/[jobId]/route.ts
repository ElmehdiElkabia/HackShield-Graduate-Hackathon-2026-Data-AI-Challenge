import { routeError } from "@/lib/ai/http";
import { retrieve } from "@/lib/ai/persistence";
import { findAccessibleRun, requireApi } from "@/lib/auth/server";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ jobId: string }> },
) {
  const guard = await requireApi("analysis:read", req);
  if (guard.response) return guard.response;
  const { jobId } = await params;
  try {
    // Authorize on the persisted run and its claim, never on the external job id alone.
    // Inaccessible and unknown jobs get the same 404 so existence is not revealed.
    if (!(await findAccessibleRun(guard.user, jobId)))
      return Response.json(
        { status: "error", error: { code: "job_not_found", message: "Unknown job." } },
        { status: 404, headers: { "Cache-Control": "no-store" } },
      );
    return Response.json(await retrieve(jobId), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return routeError(error);
  }
}
