import { accessError, readSubmission, routeError } from "@/lib/ai/http";
import { submit } from "@/lib/ai/persistence";
import { pollingConfig } from "@/lib/ai/config";
export async function POST(req: Request) {
  const denied = accessError(req);
  if (denied) return denied;
  let claimId: string | undefined;
  try {
    const { claim, files } = await readSubmission(req);
    claimId = claim.claim_id;
    const polling = pollingConfig();
    const ack = await submit(
      claim,
      files,
      req.headers.get("Idempotency-Key") ?? "default",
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
