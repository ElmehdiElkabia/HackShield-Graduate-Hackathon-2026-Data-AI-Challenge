import { requireApi } from "@/lib/auth/server";
import { errorResponse, ok } from "@/lib/claims/errors";
import { listPolicies } from "@/lib/claims/service";

export async function GET(req: Request) {
  const guard = await requireApi("claims:read", req);
  if (guard.response) return guard.response;
  try {
    return ok({ policies: await listPolicies(guard.user) });
  } catch (error) {
    return errorResponse(error);
  }
}
