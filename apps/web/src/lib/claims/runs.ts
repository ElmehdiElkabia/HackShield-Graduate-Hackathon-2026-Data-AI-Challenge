import "server-only";
import { getPrisma } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma/client";
import { can } from "@/lib/auth/permissions";
import { claimWhere, type Actor } from "@/lib/auth/access";
import { claimSchema, jobSchema } from "@/lib/ai/validation";
import type { Job } from "@/lib/ai/types";
import { ClaimError, forbidden, notFound } from "./errors";
import type { Provenance, RunView } from "./types";

const SYNTHETIC = "synthetic-fixture";
export function provenanceOf(engineMode: string | null): Provenance {
  if (engineMode === SYNTHETIC) return "synthetic_fixture";
  if (engineMode === "mock") return "mock";
  if (engineMode === "live") return "live";
  return "unknown";
}

/**
 * One analysis run of an accessible claim, isolated from every other run: the claim snapshot sent
 * with it, its own file mapping (f1…fN → ClaimFile of this claim only), the stored job re-validated
 * against the contract, and the review recorded for it. Nothing from another run is mixed in.
 */
export async function getRun(actor: Actor, reference: string, runId: string): Promise<RunView> {
  if (!can(actor.role, "analysis:read")) throw forbidden();
  const claim = await getPrisma().claim.findFirst({
    where: { AND: [{ reference }, claimWhere(actor) as Prisma.ClaimWhereInput] },
    select: { id: true, reference: true, policy: true },
  });
  if (!claim) throw notFound();
  const run = /^[0-9a-f-]{36}$/.test(runId)
    ? await getPrisma().analysisRun.findFirst({
        where: { id: runId, claimId: claim.id },
        include: { reviews: { orderBy: { createdAt: "desc" }, take: 1, include: { reviewer: { select: { name: true } } } } },
      })
    : null;
  if (!run) throw new ClaimError(404, "run_not_found", "Analysis run not found.");
  const latest = await getPrisma().analysisRun.findFirst({ where: { claimId: claim.id }, orderBy: { createdAt: "desc" }, select: { id: true } });

  let job: Job | null = null;
  const validation: RunView["validation"] = { status: "not_available", issues: [] };
  if (run.jobSnapshot) {
    const parsed = jobSchema.safeParse(run.jobSnapshot);
    if (parsed.success && parsed.data.job_id === run.externalJobId) {
      job = parsed.data as Job;
      validation.status = job.result ? "valid" : "not_available";
    } else {
      validation.status = "invalid";
      validation.issues = parsed.success
        ? ["the job ID does not match the run"]
        : parsed.error.issues.slice(0, 5).map((i) => (i.path.length ? i.path.join(".") + ": " : "") + i.message);
    }
  }
  const input = claimSchema.safeParse(run.originalClaim);

  const manifest = Array.isArray(run.fileManifest) ? (run.fileManifest as Record<string, unknown>[]) : [];
  const ids = manifest.map((m) => m.claim_file_id).filter((v): v is string => typeof v === "string" && /^[0-9a-f-]{36}$/.test(v));
  // Only files of this claim: a manifest can never point the analyst at another claim's evidence.
  const stored = ids.length ? await getPrisma().claimFile.findMany({ where: { id: { in: ids }, claimId: claim.id } }) : [];
  const files: RunView["files"] = manifest.map((m) => {
    const rec = stored.find((f) => f.id === m.claim_file_id);
    const available = !!rec && rec.status !== "METADATA_ONLY";
    return {
      file_id: String(m.file_id ?? ""),
      claim_file_id: rec?.id ?? null,
      filename: String(m.filename ?? rec?.fileName ?? ""),
      size_bytes: typeof m.size_bytes === "number" ? m.size_bytes : null,
      sha256: typeof m.sha256 === "string" ? m.sha256 : (rec?.sha256?.trim() ?? null),
      content_type: typeof m.content_type === "string" ? m.content_type : (rec?.contentType ?? null),
      available,
      url: available ? `/api/claims/${encodeURIComponent(claim.reference)}/files/${rec!.id}` : null,
      note: !rec ? "No stored file is linked to this input." : !available ? "Recorded before evidence storage existed; the content was not kept." : rec.status === "REMOVED" ? "Removed from the dossier later; kept for this analysis." : null,
    };
  });
  const review = run.reviews[0];
  return {
    run: {
      id: run.id,
      status: run.status.toLowerCase() as RunView["run"]["status"],
      jobId: run.externalJobId,
      engineMode: run.engineMode,
      provenance: provenanceOf(run.engineMode),
      producedBy: job?.result?.produced_by ?? null,
      errorCode: run.errorCode,
      latencyMs: run.latencyMs,
      createdAt: run.createdAt.toISOString(),
      finishedAt: run.finishedAt?.toISOString() ?? null,
      latest: latest?.id === run.id,
    },
    input: input.success ? input.data : null,
    files,
    job,
    validation,
    review: review ? { decision: review.decision, rationale: review.rationale, reviewer: review.reviewer.name, date: review.createdAt.toISOString() } : null,
    policy: {
      policy_id: claim.policy.id,
      source: claim.policy.source,
      product: claim.policy.product,
      coverage: claim.policy.coverage,
      effective_from: claim.policy.effectiveFrom?.toISOString().slice(0, 10) ?? null,
      effective_to: claim.policy.effectiveTo?.toISOString().slice(0, 10) ?? null,
      deductible_eur: claim.policy.deductibleEur?.toFixed(2) ?? null,
    },
  };
}
