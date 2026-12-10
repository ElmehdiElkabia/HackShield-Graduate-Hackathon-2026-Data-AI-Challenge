import { requireApi, sameOrigin } from "@/lib/auth/server";
import { errorResponse, ok, readJson } from "@/lib/claims/errors";
import { listBenchmarks, startBenchmark } from "@/lib/evaluation/runner";

/** GET: benchmark history, newest first (runs are never overwritten). */
export async function GET(req: Request) {
  const guard = await requireApi("evaluation:read", req);
  if (guard.response) return guard.response;
  try {
    return ok({ runs: await listBenchmarks(guard.user) });
  } catch (e) {
    return errorResponse(e);
  }
}

/** POST { dataset_id, case_ids? }: queues a benchmark and returns 202 at once; poll GET /api/evaluation/benchmarks/[id]. */
export async function POST(req: Request) {
  const forged = sameOrigin(req);
  if (forged) return forged;
  const guard = await requireApi("evaluation:run", req);
  if (guard.response) return guard.response;
  try {
    return ok(await startBenchmark(guard.user, await readJson(req)), 202);
  } catch (e) {
    return errorResponse(e);
  }
}
