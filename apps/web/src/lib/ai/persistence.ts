import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { getPrisma } from "../prisma";
import { AiError } from "./errors.ts";
import { getAiClient } from "./index.ts";
import { ackSchema, parseJob } from "./validation.ts";
import type { ClaimInput, Job } from "./types.ts";
import type { Prisma } from "../../generated/prisma/client";
import { z } from "zod";
import { canAnalyseClaim, queueAfterRoute, type Actor } from "../auth/access.ts";
import { canStartAnalysis, statusAfterRun } from "../claims/state.ts";
import { claimSchema } from "./validation.ts";

const json = (value: unknown): Prisma.InputJsonValue =>
  JSON.parse(JSON.stringify(value));
const manifestSchema = z.array(
  z.object({
    file_id: z.string(),
    filename: z.string(),
    size_bytes: z.number(),
    claim_file_id: z.string(),
  }),
);
/**
 * Starts a new analysis run for an existing, accessible claim. The claim sent to the engine is
 * rebuilt from the persisted record (API_README claim shape), never taken from the browser.
 * Earlier runs and their results are kept; a run already in flight blocks a new one.
 */
export async function submit(
  reference: string,
  files: File[],
  attempt: string,
  actor: Actor,
) {
  const db = getPrisma(),
    client = getAiClient(),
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
  const hashes = await Promise.all(
    files.map(async (f) =>
      createHash("sha256")
        .update(new Uint8Array(await f.arrayBuffer()))
        .digest("hex"),
    ),
  );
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
    const manifest = [];
    for (const [i, file] of files.entries()) {
      const fileId = "f" + (i + 1);
      const stored = await tx.claimFile.create({
        data: {
          claimId: record.id,
          type: /\.(pdf|txt)$/i.test(file.name) ? "PDF" : "IMAGE",
          fileName: file.name,
          storageKey: runId + "/" + fileId,
          contentType: file.type,
        },
      });
      manifest.push({
        file_id: fileId,
        claim_file_id: stored.id,
        filename: file.name,
        size_bytes: file.size,
      });
    }
    await tx.claim.update({
      where: { id: record.id },
      data: { status: "QUEUED" },
    });
    await tx.auditLog.create({
      data: {
        claimId: record.id,
        actorId: actor.id,
        action: "analysis.submitting",
        metadata: { run_id: runId, from_status: current.status, to_status: "QUEUED" },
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
    const rejected = error instanceof AiError && error.status === 422;
    await db.$transaction([
      ...(rejected
        ? [
            db.claim.update({
              where: { id: run.claimId },
              data: { status: "FAILED" as const },
            }),
          ]
        : []),
      db.analysisRun.update({
        where: { id: runId },
        data: {
          errorCode: rejected ? "invalid_input" : "submission_unknown",
          ...(rejected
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
            : "analysis.submission_unknown",
          metadata: { run_id: runId },
        },
      }),
    ]);
    throw error;
  }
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
  const job = await getAiClient().getJob(id);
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
