import { requireApi } from "@/lib/auth/server";
import { ClaimError, errorResponse, ok } from "@/lib/claims/errors";
import { exampleDecision } from "@/lib/evaluation/runner";

/** GET ?case=<id>: the RESULTS_EXPECTATIONS decision summary of an actual persisted result, with its provenance. */
export async function GET(req: Request, { params }: RouteContext<"/api/evaluation/benchmarks/[benchmarkId]/example-decision">) {
  const guard = await requireApi("evaluation:read", req);
  if (guard.response) return guard.response;
  try {
    const caseId = new URL(req.url).searchParams.get("case");
    if (!caseId) throw new ClaimError(422, "invalid_input", "Choose a case.", "case");
    return ok(await exampleDecision(guard.user, (await params).benchmarkId, caseId));
  } catch (e) {
    return errorResponse(e);
  }
}
