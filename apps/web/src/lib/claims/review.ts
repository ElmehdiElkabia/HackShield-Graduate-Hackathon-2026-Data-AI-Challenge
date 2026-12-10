import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { getPrisma } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma/client";
import { can, type Permission } from "@/lib/auth/permissions";
import { claimWhere, type Actor } from "@/lib/auth/access";
import { jobSchema } from "@/lib/ai/validation";
import type { ClaimResult } from "@/lib/ai/types";
import { checkAnnotationBody, checkAssessment, checkLetter, checkOutcome, checkTarget, humanDecisionOf, isOverride, semanticMetrics, type Outcome } from "@/lib/analysis/semantic";
import { ClaimError, forbidden, notFound } from "./errors";
import type { AnnotationView, AssessmentView, ReviewState, ReviewTaskView, ReviewTypeName } from "./types";

const db = () => getPrisma();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const invalid = (errors: string[], field?: string) => new ClaimError(422, "invalid_input", errors.join(" "), field);
const conflict = (message = "Someone else changed this review. Reload to see the latest version.") => new ClaimError(409, "conflict", message);
const state = (message: string) => new ClaimError(409, "invalid_state", message);
const typePermission = (t: ReviewTypeName): Permission => (t === "FRAUD" ? "review:fraud" : "review:human");
const queueOf = (t: ReviewTypeName) => (t === "FRAUD" ? "FRAUD_REVIEW" : "HUMAN_REVIEW");
const canReview = (actor: Actor) => can(actor.role, "review:human") || can(actor.role, "review:fraud");

/**
 * Loads an accessible claim and one of its runs with a contract-valid result. Every review operation
 * goes through here, so a run ID from another claim, or a run without a valid result, is never used.
 */
async function context(actor: Actor, reference: string, runId: string, tx: Prisma.TransactionClient = db()) {
  if (!can(actor.role, "analysis:read")) throw forbidden();
  const claim = await tx.claim.findFirst({
    where: { AND: [{ reference }, claimWhere(actor) as Prisma.ClaimWhereInput] },
    select: { id: true, reference: true, status: true, queue: true, archivedAt: true },
  });
  if (!claim) throw notFound();
  const run = UUID.test(runId) ? await tx.analysisRun.findFirst({ where: { id: runId, claimId: claim.id } }) : null;
  if (!run) throw new ClaimError(404, "run_not_found", "Analysis run not found.");
  const latest = await tx.analysisRun.findFirst({ where: { claimId: claim.id }, orderBy: { createdAt: "desc" }, select: { id: true } });
  const parsed = run.jobSnapshot ? jobSchema.safeParse(run.jobSnapshot) : null;
  const result = parsed?.success && parsed.data.job_id === run.externalJobId ? ((parsed.data.result as ClaimResult | undefined) ?? null) : null;
  return { claim, run, result, latest: latest?.id === run.id };
}
type Ctx = Awaited<ReturnType<typeof context>>;

/** Changes are only accepted on the latest run of a non-archived claim with a valid result. */
function writable(c: Ctx): ClaimResult {
  if (!c.result) throw state("This analysis run has no valid result to review.");
  if (!c.latest) throw state("Only the latest analysis run can be reviewed; earlier runs are read-only history.");
  if (c.claim.archivedAt) throw state("Archived claims cannot be reviewed.");
  return c.result;
}

/** Serializes writes to one run's review data; combined with version checks this prevents lost updates. */
const lock = (tx: Prisma.TransactionClient, runId: string) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"review:" + runId}, 0))`;

const audit = (tx: Prisma.TransactionClient, actor: Actor, claimId: string, action: string, metadata: Record<string, unknown>) =>
  tx.auditLog.create({ data: { claimId, actorId: actor.id, action, metadata: { outcome: "success", ...metadata } as Prisma.InputJsonValue } });

const taskInclude = { startedBy: { select: { name: true } }, completedBy: { select: { name: true } }, letterReviewedBy: { select: { name: true } } } as const;
type TaskRecord = Prisma.ReviewTaskGetPayload<{ include: typeof taskInclude }>;
function taskView(t: TaskRecord): ReviewTaskView {
  return {
    id: t.id,
    type: t.type,
    status: t.status,
    aiDecision: t.aiDecision,
    humanDecision: t.humanDecision,
    override: isOverride(t.aiDecision, t.humanDecision),
    justification: t.justification,
    evidenceIds: t.evidenceIds,
    clauseIds: t.clauseIds,
    startedBy: t.startedBy.name,
    completedBy: t.completedBy?.name ?? null,
    createdAt: t.createdAt.toISOString(),
    completedAt: t.completedAt?.toISOString() ?? null,
    version: t.version,
    letter: { status: t.letterStatus, text: t.reviewedLetter, reviewedBy: t.letterReviewedBy?.name ?? null, reviewedAt: t.letterReviewedAt?.toISOString() ?? null },
  };
}

export async function getReviewState(actor: Actor, reference: string, runId: string): Promise<ReviewState> {
  const c = await context(actor, reference, runId);
  const [tasks, assessments, annotations] = await Promise.all([
    db().reviewTask.findMany({ where: { analysisRunId: c.run.id, claimId: c.claim.id }, include: taskInclude, orderBy: { createdAt: "asc" } }),
    db().assertionReview.findMany({ where: { analysisRunId: c.run.id, claimId: c.claim.id }, include: { reviewer: { select: { name: true } } }, orderBy: { createdAt: "desc" } }),
    db().evidenceAnnotation.findMany({
      where: { analysisRunId: c.run.id, claimId: c.claim.id },
      include: { author: { select: { name: true } }, updatedBy: { select: { name: true } }, _count: { select: { revisions: true } } },
      orderBy: { createdAt: "asc" },
    }),
  ]);
  const toView = (a: (typeof assessments)[number]): AssessmentView => ({
    id: a.id,
    index: a.assertionIndex,
    verdict: a.verdict,
    justification: a.justification,
    evidenceIds: a.evidenceIds,
    reviewer: a.reviewer.name,
    date: a.createdAt.toISOString(),
  });
  // A stored assessment counts only while the run's assertion still has the reviewed statement.
  const valid = assessments.filter((a) => c.result?.assertions[a.assertionIndex] && sha(c.result.assertions[a.assertionIndex].statement) === a.statementSha256);
  // Rows are newest first, so the first row per assertion is its current assessment.
  const seen = new Set<number>();
  const current = valid.filter((a) => !seen.has(a.assertionIndex) && !!seen.add(a.assertionIndex));
  const latestIds = new Set(current.map((a) => a.id));
  const views = tasks.map(taskView);
  return {
    runId: c.run.id,
    latest: c.latest,
    tasks: views,
    assessments: valid.filter((a) => latestIds.has(a.id)).map(toView),
    history: valid.filter((a) => !latestIds.has(a.id)).map(toView),
    annotations: annotations.map(
      (a): AnnotationView => ({
        id: a.id,
        targetType: a.targetType,
        target: a.target,
        category: a.category,
        body: a.body,
        author: a.author.name,
        editedBy: a.updatedBy?.name ?? null,
        createdAt: a.createdAt.toISOString(),
        updatedAt: a.updatedAt.toISOString(),
        version: a.version,
        revisions: a._count.revisions,
      }),
    ),
    metrics: semanticMetrics(c.result?.assertions.length ?? 0, current.map((a) => ({ index: a.assertionIndex, verdict: a.verdict }))),
    aiLetterRequiresRevision: views.some((t) => t.override),
  };
}

/* ---------------------------------------------------------------- operations */

const startSchema = z.object({ type: z.enum(["HUMAN", "FRAUD"]) });

/** Starts the review of the latest run for a queue. Repeating the call returns the same task. */
export async function startReview(actor: Actor, reference: string, runId: string, input: unknown) {
  const { type } = startSchema.parse(input);
  if (!can(actor.role, typePermission(type))) throw forbidden();
  return db().$transaction(async (tx) => {
    const c = await context(actor, reference, runId, tx);
    const r = writable(c);
    await lock(tx, c.run.id);
    const existing = await tx.reviewTask.findUnique({ where: { analysisRunId_type: { analysisRunId: c.run.id, type } }, include: taskInclude });
    if (existing) return { task: taskView(existing), created: false };
    if (c.claim.queue !== queueOf(type)) throw new ClaimError(409, "not_in_queue", `This claim is not in the ${type === "FRAUD" ? "fraud" : "human"} review queue.`);
    const task = await tx.reviewTask.create({
      data: { claimId: c.claim.id, analysisRunId: c.run.id, type, aiDecision: r.decision, startedById: actor.id },
      include: taskInclude,
    });
    await audit(tx, actor, c.claim.id, "review.started", { analysis_run_id: c.run.id, review_task_id: task.id, review_type: type });
    return { task: taskView(task), created: true };
  });
}

/** The caller's in-progress task on this run (any queue they may act in). */
async function activeTask(tx: Prisma.TransactionClient, actor: Actor, runId: string) {
  const tasks = await tx.reviewTask.findMany({ where: { analysisRunId: runId, status: "IN_PROGRESS" } });
  const task = tasks.find((t) => can(actor.role, typePermission(t.type)));
  if (!task) throw state("Start the review of this analysis run first.");
  return task;
}

const assessSchema = z.object({
  index: z.number().int().min(0).max(999),
  verdict: z.enum(["SUPPORTED", "UNSUPPORTED", "INSUFFICIENT_EVIDENCE"]),
  justification: z.string().trim().max(4000).optional().nullable(),
  evidence_ids: z.array(z.string().min(1).max(200)).max(200),
  /** ID of the assessment the reviewer saw as current, or null if they saw none (lost-update guard). */
  expected: z.string().regex(UUID).nullable(),
});

/** Records (or revises) the semantic assessment of one assertion. Earlier assessments are kept. */
export async function assessAssertion(actor: Actor, reference: string, runId: string, input: unknown) {
  const body = assessSchema.parse(input);
  if (!canReview(actor)) throw forbidden();
  return db().$transaction(async (tx) => {
    const c = await context(actor, reference, runId, tx);
    const r = writable(c);
    await lock(tx, c.run.id);
    await activeTask(tx, actor, c.run.id);
    const errors = checkAssessment(r, { index: body.index, verdict: body.verdict, justification: body.justification, evidenceIds: body.evidence_ids });
    if (errors.length) throw invalid(errors);
    const statement = sha(r.assertions[body.index].statement);
    const current = await tx.assertionReview.findFirst({ where: { analysisRunId: c.run.id, assertionIndex: body.index, statementSha256: statement }, orderBy: { createdAt: "desc" } });
    if ((current?.id ?? null) !== body.expected) {
      // An identical resubmission of the current assessment is a safe replay.
      if (current && current.reviewerId === actor.id && current.verdict === body.verdict && (current.justification ?? "") === (body.justification ?? "") && current.evidenceIds.join() === body.evidence_ids.join())
        return { id: current.id, replayed: true };
      throw conflict();
    }
    const created = await tx.assertionReview.create({
      data: {
        claimId: c.claim.id,
        analysisRunId: c.run.id,
        assertionIndex: body.index,
        statementSha256: statement,
        reviewerId: actor.id,
        verdict: body.verdict,
        justification: body.justification || null,
        evidenceIds: body.evidence_ids,
        revisesId: current?.id ?? null,
      },
    });
    await audit(tx, actor, c.claim.id, "assertion.reviewed", {
      analysis_run_id: c.run.id,
      assertion_index: body.index,
      assessment_id: created.id,
      verdict: body.verdict,
      previous_verdict: current?.verdict ?? null,
      evidence_ids: body.evidence_ids,
    });
    return { id: created.id, replayed: false };
  });
}

const annotationSchema = z.object({
  target_type: z.enum(["EVIDENCE", "CONSISTENCY_ISSUE", "FRAUD_SIGNAL", "COMPARISON"]),
  target: z.string().min(1).max(200),
  category: z.enum(["OBSERVATION", "CLARIFICATION", "CONCERN", "CONTRADICTION", "MISSING_INFORMATION"]),
  body: z.string().max(4000),
});

/** Adds a reviewer note to an evidence item (or issue, signal, comparison) of this run only. */
export async function createAnnotation(actor: Actor, reference: string, runId: string, input: unknown) {
  const body = annotationSchema.parse(input);
  if (!canReview(actor)) throw forbidden();
  return db().$transaction(async (tx) => {
    const c = await context(actor, reference, runId, tx);
    const r = writable(c);
    if (!checkTarget(r, body.target_type, body.target)) throw invalid(["The annotated item does not exist in this analysis run."], "target");
    const errors = checkAnnotationBody(body.body);
    if (errors.length) throw invalid(errors, "body");
    const created = await tx.evidenceAnnotation.create({
      data: { claimId: c.claim.id, analysisRunId: c.run.id, targetType: body.target_type, target: body.target, category: body.category, body: body.body.trim(), authorId: actor.id },
    });
    await audit(tx, actor, c.claim.id, "evidence.annotated", { analysis_run_id: c.run.id, annotation_id: created.id, target_type: body.target_type, target: body.target, category: body.category });
    return { id: created.id, version: created.version };
  });
}

const editSchema = z.object({ category: annotationSchema.shape.category, body: z.string().max(4000), version: z.number().int().min(0) });

/** Edits an annotation; its previous content is kept as a revision. Only the author or an administrator may edit. */
export async function updateAnnotation(actor: Actor, reference: string, runId: string, annotationId: string, input: unknown) {
  const body = editSchema.parse(input);
  if (!canReview(actor)) throw forbidden();
  return db().$transaction(async (tx) => {
    const c = await context(actor, reference, runId, tx);
    writable(c);
    const a = UUID.test(annotationId) ? await tx.evidenceAnnotation.findFirst({ where: { id: annotationId, analysisRunId: c.run.id, claimId: c.claim.id } }) : null;
    if (!a) throw new ClaimError(404, "annotation_not_found", "Annotation not found.");
    if (a.authorId !== actor.id && actor.role !== "ADMIN") throw forbidden();
    const errors = checkAnnotationBody(body.body);
    if (errors.length) throw invalid(errors, "body");
    if (a.body === body.body.trim() && a.category === body.category) return { id: a.id, version: a.version, replayed: true };
    await tx.evidenceAnnotationRevision.create({ data: { annotationId: a.id, version: a.version, category: a.category, body: a.body, editedById: a.updatedById ?? a.authorId } });
    const updated = await tx.evidenceAnnotation.updateMany({
      where: { id: a.id, version: body.version },
      data: { category: body.category, body: body.body.trim(), updatedById: actor.id, version: { increment: 1 } },
    });
    if (!updated.count) throw conflict();
    await audit(tx, actor, c.claim.id, "evidence.annotation_updated", { analysis_run_id: c.run.id, annotation_id: a.id, target: a.target, from_version: a.version, category: body.category });
    return { id: a.id, version: a.version + 1, replayed: false };
  });
}

const outcomeSchema = z.object({
  type: z.enum(["HUMAN", "FRAUD"]),
  outcome: z.enum(["CONFIRM_COVERAGE", "DECLINE_COVERAGE", "REQUEST_EVIDENCE", "ESCALATE", "KEEP_UNDETERMINED"]),
  justification: z.string().max(4000),
  evidence_ids: z.array(z.string().min(1).max(200)).max(200).default([]),
  clause_ids: z.array(z.string().min(1).max(20)).max(50).default([]),
  version: z.number().int().min(0),
});
const legacyDecision = { CONFIRM_COVERAGE: "APPROVE", DECLINE_COVERAGE: "DECLINE", REQUEST_EVIDENCE: "REQUEST_INFORMATION", ESCALATE: "ESCALATE", KEEP_UNDETERMINED: "KEEP_UNDETERMINED" } as const;
const auditAction: Record<Outcome, string> = {
  CONFIRM_COVERAGE: "review.completed",
  DECLINE_COVERAGE: "review.completed",
  KEEP_UNDETERMINED: "review.completed",
  REQUEST_EVIDENCE: "review.evidence_requested",
  ESCALATE: "review.escalated",
};

/**
 * Records the outcome of a review. The AI result, score and EvidenceStore are never touched: the
 * human decision lives on the task, an immutable Review row records the event, and only the claim's
 * queue, processing status and human decision status change.
 */
export async function recordOutcome(actor: Actor, reference: string, runId: string, input: unknown) {
  const body = outcomeSchema.parse(input);
  if (!can(actor.role, typePermission(body.type))) throw forbidden();
  if (body.type === "HUMAN" && body.outcome === "ESCALATE" && !can(actor.role, "claims:escalate")) throw forbidden();
  return db().$transaction(async (tx) => {
    const c = await context(actor, reference, runId, tx);
    const r = writable(c);
    await lock(tx, c.run.id);
    const task = await tx.reviewTask.findUnique({ where: { analysisRunId_type: { analysisRunId: c.run.id, type: body.type } } });
    if (!task) throw state("Start the review of this analysis run first.");
    const human = humanDecisionOf(body.outcome);
    const target = body.outcome === "REQUEST_EVIDENCE" ? "EVIDENCE_REQUESTED" : body.outcome === "ESCALATE" ? "ESCALATED" : "COMPLETED";
    if (task.status !== "IN_PROGRESS") {
      // Repeating the same submission is safe; anything else on a closed task is refused.
      if (task.status === target && task.humanDecision === human && task.justification === body.justification.trim()) return { taskId: task.id, version: task.version, replayed: true };
      throw state("This review is already closed.");
    }
    if (task.version !== body.version) throw conflict();
    const assessments = await tx.assertionReview.findMany({ where: { analysisRunId: c.run.id }, orderBy: { createdAt: "asc" } });
    const verdicts = assessments
      .filter((a) => r.assertions[a.assertionIndex] && sha(r.assertions[a.assertionIndex].statement) === a.statementSha256)
      .map((a) => ({ index: a.assertionIndex, verdict: a.verdict }));
    const errors = checkOutcome(r, { outcome: body.outcome, justification: body.justification, evidenceIds: body.evidence_ids, clauseIds: body.clause_ids }, verdicts);
    if (errors.length) throw invalid(errors);
    const override = isOverride(r.decision, human);
    const now = new Date();
    await tx.reviewTask.update({
      where: { id: task.id },
      data: {
        status: target,
        humanDecision: human,
        justification: body.justification.trim(),
        evidenceIds: body.evidence_ids,
        clauseIds: body.clause_ids,
        completedAt: now,
        completedById: actor.id,
        version: { increment: 1 },
        // The AI draft no longer matches a human decision that differs from it.
        ...(override ? { letterStatus: "REQUIRES_REVISION" as const } : {}),
      },
    });
    const review = await tx.review.create({
      data: { claimId: c.claim.id, analysisRunId: c.run.id, reviewTaskId: task.id, reviewerId: actor.id, decision: legacyDecision[body.outcome], rationale: body.justification.trim() },
    });
    const final = body.outcome === "CONFIRM_COVERAGE" || body.outcome === "DECLINE_COVERAGE";
    await tx.claim.update({
      where: { id: c.claim.id },
      data: {
        version: { increment: 1 },
        ...(final ? { status: "COMPLETED", queue: null, decisionStatus: body.outcome === "CONFIRM_COVERAGE" ? "APPROVED" : "DECLINED" } : {}),
        ...(body.outcome === "ESCALATE" ? { queue: "FRAUD_REVIEW" } : {}),
      },
    });
    const meta = { analysis_run_id: c.run.id, review_task_id: task.id, review_id: review.id, review_type: body.type, outcome: body.outcome, evidence_ids: body.evidence_ids, clause_ids: body.clause_ids };
    await audit(tx, actor, c.claim.id, auditAction[body.outcome], meta);
    if (override) await audit(tx, actor, c.claim.id, "decision.overridden", { analysis_run_id: c.run.id, review_task_id: task.id, ai_decision: r.decision, human_decision: human });
    return { taskId: task.id, version: task.version + 1, replayed: false };
  });
}

const letterSchema = z.object({ type: z.enum(["HUMAN", "FRAUD"]), status: z.enum(["REVIEWED", "REQUIRES_REVISION"]), text: z.string().max(20000), version: z.number().int().min(0) });

/** Saves the human-reviewed letter beside the untouched AI draft. Nothing is sent to anyone. */
export async function saveLetter(actor: Actor, reference: string, runId: string, input: unknown) {
  const body = letterSchema.parse(input);
  if (!can(actor.role, typePermission(body.type))) throw forbidden();
  return db().$transaction(async (tx) => {
    const c = await context(actor, reference, runId, tx);
    const r = writable(c);
    await lock(tx, c.run.id);
    const task = await tx.reviewTask.findUnique({ where: { analysisRunId_type: { analysisRunId: c.run.id, type: body.type } } });
    if (!task) throw state("Start the review of this analysis run first.");
    if (task.version !== body.version) throw conflict();
    const errors = checkLetter({ status: body.status, text: body.text }, { aiLetter: r.letter.text, aiDecision: r.decision, humanDecision: task.humanDecision });
    if (errors.length) throw invalid(errors, "text");
    await tx.reviewTask.update({
      where: { id: task.id },
      data: { letterStatus: body.status, reviewedLetter: body.text.trim(), letterReviewedById: actor.id, letterReviewedAt: new Date(), version: { increment: 1 } },
    });
    await audit(tx, actor, c.claim.id, "letter.reviewed", { analysis_run_id: c.run.id, review_task_id: task.id, letter_status: body.status, edited: body.text.trim() !== r.letter.text.trim() });
    return { taskId: task.id, version: task.version + 1 };
  });
}

/**
 * Compatibility for the original decision endpoint (POST /api/claims/[id]/reviews): records the
 * outcome on the latest run through the same rules, starting the review if needed.
 */
export async function recordLegacyDecision(actor: Actor, reference: string, input: unknown) {
  const body = z
    .object({ decision: z.enum(["APPROVE", "DECLINE", "REQUEST_INFORMATION", "ESCALATE"]), queue: z.enum(["human", "fraud"]), rationale: z.string().max(4000) })
    .parse(input);
  const claim = await db().claim.findFirst({ where: { AND: [{ reference }, claimWhere(actor) as Prisma.ClaimWhereInput] }, select: { id: true } });
  if (!claim) throw notFound();
  const run = await db().analysisRun.findFirst({ where: { claimId: claim.id }, orderBy: { createdAt: "desc" }, select: { id: true } });
  if (!run) throw state("This claim has no analysis to review.");
  const type = body.queue === "fraud" ? "FRAUD" : "HUMAN";
  const { task } = await startReview(actor, reference, run.id, { type });
  const outcome = ({ APPROVE: "CONFIRM_COVERAGE", DECLINE: "DECLINE_COVERAGE", REQUEST_INFORMATION: "REQUEST_EVIDENCE", ESCALATE: "ESCALATE" } as const)[body.decision];
  return recordOutcome(actor, reference, run.id, { type, outcome, justification: body.rationale, version: task.version });
}
