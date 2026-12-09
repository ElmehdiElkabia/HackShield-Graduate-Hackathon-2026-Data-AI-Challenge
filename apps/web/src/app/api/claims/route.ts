import { readSubmission, routeError } from "@/lib/ai/http";
import { submit } from "@/lib/ai/persistence";
import { pollingConfig } from "@/lib/ai/config";
import { requireApi, sameOrigin } from "@/lib/auth/server";

export async function POST(req: Request) {
  const forged = sameOrigin(req);
  if (forged) return forged;
  const guard = await requireApi("claims:create", req);
  if (guard.response) return guard.response;
  let claimId: string | undefined;
  try {
    const { claim, files } = await readSubmission(req);
    claimId = claim.claim_id;
    const polling = pollingConfig();
    const ack = await submit(
      claim,
      files,
      req.headers.get("Idempotency-Key") ?? "default",
      guard.user,
    );
    return Response.json(
      {
        ...ack,
        status_url: "/api/claims/jobs/" + encodeURIComponent(ack.job_id),
        polling,
      },
      { status: 202 },
    );
  } catch (error) {
    return routeError(error, claimId);
  }
}
