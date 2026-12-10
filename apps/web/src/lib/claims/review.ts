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
import { provenanceOf } from "./runs";
import type { AnnotationView, AssessmentView, ReviewRevisionView, ReviewState, ReviewTaskView, ReviewTypeName } from "./types";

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

const taskInclude = {
  startedBy: { select: { name: true } },
  completedBy: { select: { name: true } },
  letterReviewedBy: { select: { name: true } },
  revisions: { orderBy: { revision: "asc" }, include: { reopenedBy: { select: { name: true } } } },
} as const;
type TaskRecord = Prisma.ReviewTaskGetPayload<{ include: typeof taskInclude }>;
function taskView(t: TaskRecord, names: Map<string, string> = new Map()): ReviewTaskView {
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
    revision: t.revision,
    revisions: t.revisions.map(
      (r): ReviewRevisionView => ({
        revision: r.revision,
        status: r.status,
        humanDecision: r.humanDecision,
        justification: r.justification,
        evidenceIds: r.evidenceIds,
        clauseIds: r.clauseIds,
        completedBy: r.completedById ? (names.get(r.completedById) ?? null) : null,
        completedAt: r.completedAt?.toISOString() ?? null,
        letterStatus: r.letterStatus,
        reviewedLetter: r.reviewedLetter,
        letterReviewedAt: r.letterReviewedAt?.toISOString() ?? null,
        reopenedBy: r.reopenedBy.name,
        reopenReason: r.reopenReason,
        reopenedAt: r.createdAt.toISOString(),
      }),
    ),
  };
}

/** Names of the users who completed earlier revisions (revisions store IDs only). */
async function revisionNames(tasks: TaskRecord[]) {
  const ids = [...new Set(tasks.flatMap((t) => t.revisions.flatMap((r) => (r.completedById ? [r.completedById] : []))))];
  if (!ids.length) return new Map<string, string>();
  const users = await db().user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
  return new Map(users.map((u) => [u.id, u.name]));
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
  const names = await revisionNames(tasks);
  const views = tasks.map((t) => taskView(t, names));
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

/* ------------------------------------------------------------------ reopening */

const reopenSchema = z.object({ type: z.enum(["HUMAN", "FRAUD"]), justification: z.string().max(4000), version: z.number().int().min(0) });

/**
 * Reopens a completed review. The closed state (decision, justification, references, reviewed letter,
 * reviewer and timestamps) is first copied into an append-only revision; the task then returns to
 * IN_PROGRESS without a decision, so it no longer counts as a finalized decision until completed
 * again. A letter that had been verified must be verified again. The AI analysis, assertion
 * assessments and annotations are never modified.
 */
export async function reopenReview(actor: Actor, reference: string, runId: string, input: unknown) {
  const body = reopenSchema.parse(input);
  if (!can(actor.role, typePermission(body.type))) throw forbidden();
  const reason = body.justification.trim();
  if (reason.length < 10) throw invalid(["Explain why the review is reopened (at least 10 characters)."], "justification");
  return db().$transaction(async (tx) => {
    const c = await context(actor, reference, runId, tx);
    writable(c);
    await lock(tx, c.run.id);
    const task = await tx.reviewTask.findUnique({ where: { analysisRunId_type: { analysisRunId: c.run.id, type: body.type } } });
    if (!task) throw state("There is no review to reopen.");
    if (task.status !== "COMPLETED") throw state("Only a completed review can be reopened.");
    if (task.version !== body.version) throw conflict();
    const revision = task.revision + 1;
    await tx.reviewTaskRevision.create({
      data: {
        reviewTaskId: task.id,
        revision,
        status: task.status,
        humanDecision: task.humanDecision,
        justification: task.justification,
        evidenceIds: task.evidenceIds,
        clauseIds: task.clauseIds,
        completedById: task.completedById,
        completedAt: task.completedAt,
        letterStatus: task.letterStatus,
        reviewedLetter: task.reviewedLetter,
        letterReviewedById: task.letterReviewedById,
        letterReviewedAt: task.letterReviewedAt,
        reopenedById: actor.id,
        reopenReason: reason,
      },
    });
    await tx.reviewTask.update({
      where: { id: task.id },
      data: {
        status: "IN_PROGRESS",
        humanDecision: null,
        justification: null,
        evidenceIds: [],
        clauseIds: [],
        completedAt: null,
        completedById: null,
        revision,
        version: { increment: 1 },
        // The reviewed letter text stays as a working copy but is no longer verified.
        ...(task.letterStatus === "REVIEWED" ? { letterStatus: "REQUIRES_REVISION" as const } : {}),
      },
    });
    await tx.claim.update({
      where: { id: c.claim.id },
      data: { status: "AWAITING_REVIEW", queue: queueOf(body.type), decisionStatus: "PENDING", version: { increment: 1 } },
    });
    await audit(tx, actor, c.claim.id, "review.reopened", {
      analysis_run_id: c.run.id,
      review_task_id: task.id,
      review_type: body.type,
      revision,
      previous_decision: task.humanDecision,
      letter_needs_reverification: task.letterStatus === "REVIEWED",
      reason: reason.slice(0, 500),
    });
    return { taskId: task.id, revision, version: task.version + 1 };
  });
}

/* --------------------------------------------------------------------- exports */

const PROTOTYPE_NOTICE = "Synthetic hackathon prototype output (VeriClaim, AXA HackShield). Not a real insurance decision and never sent to a customer.";

async function exportContext(actor: Actor, reference: string, runId: string, type: ReviewTypeName) {
  const c = await context(actor, reference, runId);
  if (!c.result) throw state("This analysis run has no valid result.");
  const claim = await db().claim.findUniqueOrThrow({ where: { id: c.claim.id }, select: { policyReference: true, purpose: true } });
  const state_ = await getReviewState(actor, reference, runId);
  const task = state_.tasks.find((t) => t.type === type);
  if (!task) throw new ClaimError(404, "review_not_found", "This run has no review of that type.");
  return { c, r: c.result, claim, state: state_, task, provenance: provenanceOf(c.run.engineMode) };
}

/** Machine-readable review record: AI result summary, human decision, assessments, annotations and history. No storage keys or paths. */
export async function reviewRecord(actor: Actor, reference: string, runId: string, type: ReviewTypeName, format: "json" | "html" = "json") {
  if (!can(actor.role, "evaluation:run") && !can(actor.role, typePermission(type))) throw forbidden();
  const x = await exportContext(actor, reference, runId, type);
  const annotationIds = x.state.annotations.map((a) => a.id);
  const [revisions, auditTrail] = await Promise.all([
    db().evidenceAnnotationRevision.findMany({ where: { annotationId: { in: annotationIds } }, orderBy: [{ annotationId: "asc" }, { version: "asc" }] }),
    db().auditLog.findMany({
      where: { claimId: x.c.claim.id, action: { startsWith: "review." } },
      orderBy: { createdAt: "asc" },
      select: { action: true, createdAt: true, actor: { select: { name: true } }, metadata: true },
    }),
  ]);
  await db().auditLog.create({ data: { claimId: x.c.claim.id, actorId: actor.id, action: "review.exported", metadata: { analysis_run_id: runId, review_task_id: x.task.id, format, outcome: "success" } } });
  return {
    format: "vericlaim-review-record/1",
    notice: PROTOTYPE_NOTICE,
    generated_at: new Date().toISOString(),
    claim_id: x.c.claim.reference,
    claim_purpose: x.claim.purpose.toLowerCase(),
    policy_id: x.claim.policyReference,
    analysis_run_id: x.c.run.id,
    analysis_provenance: x.provenance,
    ai: {
      decision: x.r.decision,
      route: x.r.route,
      fraud_score: x.r.fraud_score,
      fraud_risk: x.r.fraud_risk,
      fraud_signals: x.r.fraud_signals,
      confidence: x.r.confidence,
      citations: x.r.citations,
      assertions: x.r.assertions,
      produced_by: x.r.produced_by,
    },
    review: {
      type: x.task.type,
      status: x.task.status,
      human_decision: x.task.humanDecision,
      overrides_ai: x.task.override,
      justification: x.task.justification,
      evidence_ids: x.task.evidenceIds,
      clause_ids: x.task.clauseIds,
      started_by: x.task.startedBy,
      completed_by: x.task.completedBy,
      started_at: x.task.createdAt,
      completed_at: x.task.completedAt,
      revision: x.task.revision,
      letter: { status: x.task.letter.status, reviewed_by: x.task.letter.reviewedBy, reviewed_at: x.task.letter.reviewedAt },
    },
    revision_history: x.task.revisions,
    assertion_assessments: { current: x.state.assessments, earlier: x.state.history, metrics: x.state.metrics },
    evidence_annotations: x.state.annotations.map((a) => ({
      ...a,
      earlier_versions: revisions.filter((r) => r.annotationId === a.id).map((r) => ({ version: r.version, category: r.category, body: r.body, saved_at: r.createdAt.toISOString() })),
    })),
    review_events: auditTrail.map((l) => ({ action: l.action, at: l.createdAt.toISOString(), by: l.actor?.name ?? "System" })),
  };
}

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
const humanLabel: Record<string, string> = { CONFIRM_COVERAGE: "Coverage confirmed", DECLINE_COVERAGE: "Coverage declined", UNDETERMINED: "Undetermined" };

/** Printable reviewed decision letter (HTML, escaped) or plain text. The original AI draft is appended, never replaced. */
export async function letterExport(actor: Actor, reference: string, runId: string, type: ReviewTypeName, format: "html" | "txt") {
  if (!can(actor.role, typePermission(type))) throw forbidden();
  const x = await exportContext(actor, reference, runId, type);
  const verified = x.task.letter.status === "REVIEWED" && x.task.status === "COMPLETED";
  const clauseText = (id: string) => x.r.evidence_store.evidences.find((e) => e.source_type === "contract" && (e.attributes as { clause_id?: string } | undefined)?.clause_id === id)?.claim ?? null;
  const clauses = [...new Set(x.task.clauseIds.length ? x.task.clauseIds : x.r.assertions.flatMap((a) => a.clause_ids))];
  const fields: [string, string][] = [
    ["Claim reference", x.c.claim.reference],
    ["Policy reference", x.claim.policyReference],
    ["Human-reviewed decision", x.task.humanDecision ? humanLabel[x.task.humanDecision] : "No final human decision yet"],
    ["AI decision", x.r.decision],
    ["Review completed", x.task.completedAt ?? "Not completed"],
    ["Letter status", verified ? "Verified by a reviewer" : "Draft: requires verification"],
    ["Analysis provenance", x.provenance],
  ];
  const letter = x.task.letter.text ?? null;
  await db().auditLog.create({ data: { claimId: x.c.claim.id, actorId: actor.id, action: "letter.exported", metadata: { analysis_run_id: runId, review_task_id: x.task.id, format, verified, outcome: "success" } } });
  if (format === "txt") {
    const lines = [
      PROTOTYPE_NOTICE,
      "",
      ...fields.map(([k, v]) => `${k}: ${v}`),
      "",
      "Applicable clauses:",
      ...clauses.map((c) => `- ${c}${clauseText(c) ? ": " + clauseText(c) : ""}`),
      "",
      verified ? "REVIEWED LETTER" : "LETTER (DRAFT, NOT VERIFIED)",
      letter ?? "(No reviewed letter has been saved.)",
      "",
      "ORIGINAL AI-GENERATED DRAFT (unchanged)",
      x.r.letter.text,
    ];
    return { body: lines.join("\n") + "\n", type: "text/plain; charset=utf-8", name: `letter-${x.c.claim.reference}.txt` };
  }
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Decision letter ${esc(x.c.claim.reference)}</title>
<style>body{font:15px/1.55 system-ui,sans-serif;color:#0f172a;max-width:760px;margin:32px auto;padding:0 24px}h1{font-size:22px;margin:0 0 4px}
.notice{border:1px solid #f59e0b;background:#fffbeb;padding:10px 14px;border-radius:8px;font-size:13px}.status{display:inline-block;padding:2px 10px;border-radius:999px;font-size:12px;font-weight:600;background:${verified ? "#dcfce7;color:#166534" : "#fef3c7;color:#92400e"}}
dl{display:grid;grid-template-columns:200px 1fr;gap:6px 16px;margin:20px 0}dt{color:#64748b}dd{margin:0}pre{white-space:pre-wrap;font:inherit;border:1px solid #e2e8f0;border-radius:8px;padding:14px}
h2{font-size:16px;margin:28px 0 8px}.draft{color:#475569}@media print{.notice{break-inside:avoid}}</style></head><body>
<p class="notice"><strong>${esc(PROTOTYPE_NOTICE)}</strong></p>
<h1>Claim decision letter</h1><span class="status">${verified ? "Verified" : "Draft: requires verification"}</span>
<dl>${fields.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
<h2>Applicable contract clauses</h2><ul>${clauses.map((c) => `<li><strong>${esc(c)}</strong>${clauseText(c) ? " — " + esc(clauseText(c)!) : ""}</li>`).join("") || "<li>None cited.</li>"}</ul>
<h2>${verified ? "Reviewed letter" : "Letter (draft, not verified)"}</h2><pre>${esc(letter ?? "No reviewed letter has been saved.")}</pre>
<h2 class="draft">Original AI-generated draft (unchanged)</h2><pre class="draft">${esc(x.r.letter.text)}</pre>
</body></html>`;
  return { body: html, type: "text/html; charset=utf-8", name: `letter-${x.c.claim.reference}.html` };
}

/** Printable version of the review record (HTML, escaped). */
export function reviewRecordHtml(rec: Awaited<ReturnType<typeof reviewRecord>>) {
  const row = (k: string, v: unknown) => `<tr><th>${esc(k)}</th><td>${esc(v == null ? "—" : Array.isArray(v) ? v.join(", ") : String(v))}</td></tr>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Review record ${esc(rec.claim_id)}</title>
<style>body{font:14px/1.5 system-ui,sans-serif;color:#0f172a;max-width:900px;margin:28px auto;padding:0 24px}table{border-collapse:collapse;width:100%;margin:8px 0 20px}th,td{border:1px solid #e2e8f0;padding:6px 10px;text-align:left;vertical-align:top}th{width:220px;background:#f8fafc;font-weight:600}.notice{border:1px solid #f59e0b;background:#fffbeb;padding:10px 14px;border-radius:8px}h2{font-size:16px;margin-top:24px}</style></head><body>
<p class="notice"><strong>${esc(rec.notice)}</strong></p><h1>Review record ${esc(rec.claim_id)}</h1>
<table>${row("Policy", rec.policy_id)}${row("Analysis run", rec.analysis_run_id)}${row("Analysis provenance", rec.analysis_provenance)}${row("AI decision", rec.ai.decision)}${row("AI route", rec.ai.route)}${row("Fraud score", rec.ai.fraud_score)}${row("Human decision", rec.review.human_decision)}${row("Overrides AI", rec.review.overrides_ai)}${row("Review status", rec.review.status)}${row("Justification", rec.review.justification)}${row("Evidence relied on", rec.review.evidence_ids)}${row("Clauses relied on", rec.review.clause_ids)}${row("Started by", rec.review.started_by)}${row("Completed by", rec.review.completed_by)}${row("Completed at", rec.review.completed_at)}${row("Revision", rec.review.revision)}</table>
<h2>Assertion assessments</h2><table>${rec.assertion_assessments.current.map((a) => row(`Assertion ${a.index + 1}`, `${a.verdict} by ${a.reviewer} (${a.date})${a.justification ? ": " + a.justification : ""}`)).join("") || row("Assessments", "None recorded")}</table>
<h2>Evidence annotations</h2><table>${rec.evidence_annotations.map((a) => row(`${a.target} (${a.category})`, `${a.body} — ${a.author}, ${a.createdAt}`)).join("") || row("Annotations", "None")}</table>
<h2>Revision history</h2><table>${rec.revision_history.map((r) => row(`Revision ${r.revision}`, `${r.humanDecision ?? "no decision"} by ${r.completedBy ?? "—"} (${r.completedAt ?? "—"}); reopened by ${r.reopenedBy} on ${r.reopenedAt}: ${r.reopenReason}`)).join("") || row("Revisions", "Never reopened")}</table>
<h2>Review events</h2><table>${rec.review_events.map((e) => row(e.action, `${e.by}, ${e.at}`)).join("")}</table></body></html>`;
}
