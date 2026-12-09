import { accessError, routeError } from "@/lib/ai/http";
import { retrieve } from "@/lib/ai/persistence";
export async function GET(
  req: Request,
  { params }: { params: Promise<{ jobId: string }> },
) {
  const denied = accessError(req);
  if (denied) return denied;
  try {
    return Response.json(await retrieve((await params).jobId), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return routeError(error);
  }
}
