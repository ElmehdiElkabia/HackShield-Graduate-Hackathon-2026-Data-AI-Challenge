import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { getPrisma } from "../prisma";
import { AiError } from "./errors.ts";
import { getAiClient } from "./index.ts";
import { ackSchema, names, parseJob } from "./validation.ts";
import type { AiClient, ClaimInput, Job } from "./types.ts";
import type { Prisma } from "../../generated/prisma/client";
import { z } from "zod";
import { canAnalyseClaim, queueAfterRoute, type Actor } from "../auth/access.ts";
import { canStartAnalysis, statusAfterRun } from "../claims/state.ts";
import { claimSchema } from "./validation.ts";
import { filesForAnalysis } from "../files/service";

const json = (value: unknown): Prisma.InputJsonValue =>
  JSON.parse(JSON.stringify(value));
const manifestSchema = z.array(
  z.object({
    file_id: z.string(),
    filename: z.string(),
    size_bytes: z.number(),
    claim_file_id: z.string(),
    sha256: z.string().optional(),
    content_type: z.string().optional(),
  }),
);
/**
 * Starts a new analysis run for an existing, accessible claim. The claim sent to the engine is
 * rebuilt from the persisted record (API_README claim shape), never taken from the browser, and the
 * files are the dossier's stored files in upload order (f1, f2, … map to ClaimFile IDs in the run's
 * fileManifest, with their SHA-256). Earlier runs and their results are kept; a run in flight blocks
 * a new one. Re-analysis needs no new upload.
 */
export async function submit(reference: string, attempt: string, actor: Actor, opts: { client?: AiClient } = {}) {
  const db = getPrisma(),
    // `client` is for the evaluation laboratory's simulated outage only; requests always use the configured engine.
    client = opts.client ?? getAiClient(),
    mode = process.env.AI_ENGINE_MODE!;
  const record = await db.claim.findUnique({ where: { reference } });
  // A claim the user cannot access is reported as missing, never appended to.
  if (!record || !canAnalyseClaim(actor, record))
    throw new AiError("claim_not_found", "Claim not found.", false, 404);
  const claim: ClaimInput = claimSchema.parse({
    claim_id: record.reference,
    policy_id: record.policyReference,
    incident: {
      date: record.incidentDate.toISOString().slice(0, 10),
      type: record.incidentType,
      ...(record.description ? { description: record.description } : {}),
    },
    ...(record.estimatedAmountEur
      ? { estimated_amount_eur: Number(record.estimatedAmountEur.toFixed(2)) }
      : {}),
    ...(record.reportedBy ? { reported_by: record.reportedBy } : {}),
  });
  const stored = await filesForAnalysis(record.id);
  const files = stored.map((s) => s.file);
  const hashes = stored.map((s) => s.record.sha256!.trim());
  const key = createHash("sha256")
    .update(
      JSON.stringify([
        mode,
        actor.id,
        attempt,
        claim,
        files.map((f, i) => [f.name, f.type, hashes[i]]),
      ]),
    )
    .digest("hex");
  const runId = randomUUID();
  const run = await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${claim.claim_id}, 0))`;
    const prior = await tx.analysisRun.findUnique({ where: { submissionKey: key } });
    if (prior) return prior;
    // Hold the dossier's file lock too, so the evidence cannot change between reading and reserving.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"files:" + record.id}, 0))`;
    const live = await tx.claimFile.findMany({ where: { claimId: record.id, status: "STORED" }, select: { id: true } });
    if (live.length !== stored.length || live.some((f) => !stored.some((s) => s.record.id === f.id)))
      throw new AiError("invalid_state", "The claim's evidence changed. Try again.", false, 409);
    const current = await tx.claim.findUniqueOrThrow({ where: { id: record.id } });
    if (!canStartAnalysis(current))
      throw new AiError(
        "invalid_state",
        current.archivedAt
          ? "Archived claims cannot be analysed."
          : "An analysis is already running for this claim.",
        false,
        409,
      );
    const reserved = await tx.analysisRun.upsert({
      where: { submissionKey: key },
      update: {},
      create: {
        id: runId,
        claimId: record.id,
        submissionKey: key,
        engineMode: mode,
        originalClaim: json(claim),
      },
    });
    if (reserved.id !== runId) return reserved;
    const manifest = stored.map(({ record: f }, i) => ({
      file_id: "f" + (i + 1),
      claim_file_id: f.id,
      filename: f.fileName,
      size_bytes: f.sizeBytes!,
      sha256: f.sha256!.trim(),
      content_type: f.contentType,
    }));
    await tx.claim.update({
      where: { id: record.id },
      data: { status: "QUEUED" },
    });
    await tx.auditLog.create({
      data: {
        claimId: record.id,
        actorId: actor.id,
        action: "analysis.submitting",
        metadata: { run_id: runId, from_status: current.status, to_status: "QUEUED", files: manifest.length },
      },
    });
    return tx.analysisRun.update({
      where: { id: runId },
      data: { fileManifest: manifest },
    });
  });
  if (run.id !== runId) {
    if (run.acknowledgement) return ackSchema.parse(run.acknowledgement);
    throw new AiError(
      "submission_pending",
      "Previous submission requires reconciliation.",
      false,
      409,
    );
  }
  try {
    const ack = await client.submitClaim(claim, files);
    await db.analysisRun.update({
      where: { id: runId },
      data: { externalJobId: ack.job_id, acknowledgement: json(ack) },
    });
    return ack;
  } catch (error) {
    // Definite answers end the run: a rejected claim (422), a full engine queue (engine_busy) or an
    // engine that could not be reached at all (engine_unreachable). In the last two no job exists,
    // so the claim returns to its previous status and can be sent again. Anything else leaves the
    // outcome unknown, and the run is never resubmitted automatically.
    const rejected = error instanceof AiError && error.status === 422;
    const notSent = error instanceof AiError && (error.code === "engine_busy" || error.code === "engine_unreachable") ? error.code : null;
    const busy = notSent !== null;
    await db.$transaction([
      ...(rejected || busy
        ? [
            db.claim.update({
              where: { id: run.claimId },
              data: { status: rejected ? ("FAILED" as const) : record.status },
            }),
          ]
        : []),
      db.analysisRun.update({
        where: { id: runId },
        data: {
          errorCode: rejected ? "invalid_input" : notSent ?? "submission_unknown",
          ...(rejected || busy
            ? { submissionKey: null, status: "FAILED", finishedAt: new Date() }
            : {}),
        },
      }),
      db.auditLog.create({
        data: {
          claimId: run.claimId,
          actorId: actor.id,
          action: rejected
            ? "analysis.rejected"
            : notSent
              ? "analysis." + notSent
              : "analysis.submission_unknown",
          metadata: { run_id: runId },
        },
      }),
    ]);
    throw error;
  }
}

/** Records the engine's "job not found" for an open run as a failed job; earlier runs are untouched. */
async function lostJob(run: { id: string; claimId: string; createdAt: Date; jobSnapshot: unknown; acknowledgement: unknown; claim: { reference: string } }, id: string): Promise<Job> {
  const db = getPrisma();
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "AnalysisRun" WHERE id=${run.id}::uuid FOR UPDATE`;
    const current = await tx.analysisRun.findUniqueOrThrow({ where: { id: run.id } });
    if (current.jobSnapshot && (current.status === "SUCCEEDED" || current.status === "FAILED")) return parseJob(current.jobSnapshot, id);
    const prior = current.jobSnapshot ? parseJob(current.jobSnapshot, id) : null;
    const ack = current.acknowledgement as { created_at?: string } | null;
    const job: Job = {
      job_id: id,
      claim_id: run.claim.reference,
      status: "failed",
      progress: { percent: prior?.progress.percent ?? 0, current_step: null, steps: (prior?.progress.steps ?? names.map((name) => ({ name, status: "pending" as const }))).map((s) => (s.status === "running" ? { ...s, status: "failed" as const } : s)) },
      created_at: prior?.created_at ?? ack?.created_at ?? run.createdAt.toISOString(),
      started_at: prior?.started_at ?? null,
      finished_at: new Date().toISOString(),
      result: null,
      error: { code: "job_not_found", message: "The engine no longer knows this job: it expired or the engine restarted. Start a new analysis." },
    };
    await tx.analysisRun.update({ where: { id: run.id }, data: { jobSnapshot: json(job), status: "FAILED", finishedAt: new Date(), errorCode: "job_lost" } });
    const latest = await tx.analysisRun.findFirst({ where: { claimId: run.claimId }, orderBy: { createdAt: "desc" }, select: { id: true } });
    if (latest?.id === run.id) await tx.claim.update({ where: { id: run.claimId }, data: { status: statusAfterRun("failed") } });
    await tx.auditLog.create({ data: { claimId: run.claimId, action: "analysis.job_lost", metadata: { run_id: run.id, job_id: id } } });
    return job;
  });
}

export async function retrieve(id: string): Promise<Job> {
  const db = getPrisma();
  const run = await db.analysisRun.findUnique({
    where: { externalJobId: id },
    include: { claim: { select: { reference: true } } },
  });
  if (!run) throw new AiError("job_not_found", "Unknown job.", false, 404);
  if (
    run.jobSnapshot &&
    (run.status === "SUCCEEDED" || run.status === "FAILED")
  )
    return parseJob(run.jobSnapshot, id);
  if (run.engineMode !== process.env.AI_ENGINE_MODE)
    throw new AiError("unavailable", "Job engine mode differs.", false, 503);
  let job: Job;
  try {
    job = await getAiClient().getJob(id);
  } catch (e) {
    // The engine keeps jobs in memory for one hour after they finish and forgets them on restart.
    // Its explicit "unknown job" answer closes the open run; other errors are retried by polling.
    if (e instanceof AiError && e.code === "job_not_found" && e.status === 404) return lostJob(run, id);
    throw e;
  }
  if (job.claim_id !== run.claim.reference)
    throw new AiError("invalid_response", "Claim mismatch.", false, 502);
  if (job.result) {
    const manifest = manifestSchema.parse(run.fileManifest);
    if (
      job.result.inputs.length !== manifest.length ||
      job.result.inputs.some(
        (f, i) =>
          f.filename !== manifest[i].filename ||
          f.size_bytes !== manifest[i].size_bytes,
      )
    )
      throw new AiError(
        "invalid_response",
        "Result file mapping differs from submission.",
        false,
        502,
      );
  }
  return db.$transaction(async (tx) => {
    // Serialize competing polls before comparing progress or recording a terminal event.
    await tx.$queryRaw`SELECT id FROM "AnalysisRun" WHERE id=${run.id}::uuid FOR UPDATE`;
    const current = await tx.analysisRun.findUniqueOrThrow({
      where: { id: run.id },
    });
    if (current.jobSnapshot) {
      const prior = parseJob(current.jobSnapshot, id);
      if (
        prior.status === "done" ||
        prior.status === "failed" ||
        (!job.finished_at &&
          (prior.progress.percent > job.progress.percent ||
            (prior.status === "running" && job.status === "queued")))
      )
        return prior;
    }
    await tx.analysisRun.update({
      where: { id: run.id },
      data: {
        jobSnapshot: json(job),
        status: (
          {
            done: "SUCCEEDED",
            failed: "FAILED",
            running: "RUNNING",
            queued: "QUEUED",
          } as const
        )[job.status],
        startedAt: job.started_at,
        finishedAt: job.finished_at,
        errorCode: job.error?.code,
        evidenceStore: job.result ? json(job.result.evidence_store) : undefined,
        latencyMs: job.result ? Math.round(job.result.timings_ms.total) : undefined,
      },
    });
    // Only the claim's latest run drives its status and denormalized AI outcome; older runs never
    // overwrite a newer one, and their own results stay untouched in AnalysisRun.
    const latest = await tx.analysisRun.findFirst({
      where: { claimId: run.claimId },
      orderBy: { createdAt: "desc" },
      select: { id: true },
    });
    if (latest?.id === run.id) {
      const r = job.result;
      if (job.status === "running")
        await tx.claim.updateMany({
          where: { id: run.claimId, status: "QUEUED" },
          data: { status: "ANALYZING" },
        });
      if (job.status === "failed")
        await tx.claim.update({
          where: { id: run.claimId },
          data: { status: statusAfterRun("failed") },
        });
      if (job.status === "done" && r)
        await tx.claim.update({
          where: { id: run.claimId },
          data: {
            status: statusAfterRun("done", r.route),
            // Route the claim into the matching review queue; this drives who may access it.
            queue: queueAfterRoute(r.route),
            decisionStatus: "PENDING",
            coverageDecision: r.decision.toUpperCase() as "COVERED",
            reviewRoute: r.route.toUpperCase() as "AUTOMATIC",
            fraudRisk: r.fraud_risk.toUpperCase() as "LOW",
            eligibleAmountEur:
              r.eligible_amount_eur == null
                ? null
                : r.eligible_amount_eur.toFixed(2),
          },
        });
    }
    if (job.status === "done" || job.status === "failed") {
      await tx.auditLog.create({
        data: {
          claimId: run.claimId,
          action: "analysis." + job.status,
          metadata: { run_id: run.id, job_id: id },
        },
      });
    }
    return job;
  });
}
