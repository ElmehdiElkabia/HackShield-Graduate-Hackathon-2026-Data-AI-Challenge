import { requireApi } from "@/lib/auth/server";
import { errorResponse, ok } from "@/lib/claims/errors";
import { getBenchmark } from "@/lib/evaluation/runner";

/** One benchmark run with per-case expected vs actual results, progress and the previous run for comparison. */
export async function GET(req: Request, { params }: RouteContext<"/api/evaluation/benchmarks/[benchmarkId]">) {
  const guard = await requireApi("evaluation:read", req);
  if (guard.response) return guard.response;
  try {
    return ok(await getBenchmark(guard.user, (await params).benchmarkId));
  } catch (e) {
    return errorResponse(e);
  }
}
