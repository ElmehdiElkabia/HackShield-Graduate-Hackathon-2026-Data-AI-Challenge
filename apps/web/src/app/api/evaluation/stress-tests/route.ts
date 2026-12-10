import { requireApi, sameOrigin } from "@/lib/auth/server";
import { errorResponse, ok, readJson } from "@/lib/claims/errors";
import { listStressTests, startStressTest } from "@/lib/evaluation/stress";
import { PERTURBATIONS } from "@/lib/evaluation/perturb";

/** GET: stress test history and the available perturbations. */
export async function GET(req: Request) {
  const guard = await requireApi("evaluation:read", req);
  if (guard.response) return guard.response;
  try {
    return ok({ tests: await listStressTests(guard.user), perturbations: PERTURBATIONS });
  } catch (e) {
    return errorResponse(e);
  }
}

/** POST { dataset_id, case_id, perturbation }: runs a baseline and a perturbed copy in the background (202). */
export async function POST(req: Request) {
  const forged = sameOrigin(req);
  if (forged) return forged;
  const guard = await requireApi("evaluation:run", req);
  if (guard.response) return guard.response;
  try {
    return ok(await startStressTest(guard.user, await readJson(req)), 202);
  } catch (e) {
    return errorResponse(e);
  }
}
