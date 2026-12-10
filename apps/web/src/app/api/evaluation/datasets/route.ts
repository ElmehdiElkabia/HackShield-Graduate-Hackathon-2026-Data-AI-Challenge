import { requireApi, sameOrigin } from "@/lib/auth/server";
import { ClaimError, errorResponse, ok } from "@/lib/claims/errors";
import { importDataset, listDatasets } from "@/lib/evaluation/runner";
import { DATASET_LIMITS } from "@/lib/evaluation/dataset";

/** GET: evaluation datasets (the bundled official dataset is registered on first use). */
export async function GET(req: Request) {
  const guard = await requireApi("evaluation:read", req);
  if (guard.response) return guard.response;
  try {
    return ok({ datasets: await listDatasets(guard.user), limits: DATASET_LIMITS });
  } catch (e) {
    return errorResponse(e);
  }
}

/** POST: import an authorized synthetic dataset with its labels (JSON body, bounded size). */
export async function POST(req: Request) {
  const forged = sameOrigin(req);
  if (forged) return forged;
  const guard = await requireApi("evaluation:run", req);
  if (guard.response) return guard.response;
  try {
    if (Number(req.headers.get("content-length") ?? 0) > DATASET_LIMITS.maxBytes) throw new ClaimError(413, "dataset_too_large", "The dataset is too large.");
    return ok(await importDataset(guard.user, await req.text()), 201);
  } catch (e) {
    return errorResponse(e);
  }
}
