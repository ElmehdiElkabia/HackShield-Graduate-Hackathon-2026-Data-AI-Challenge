"use client";
import { useState } from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { Check, FileQuestion, FlagTriangleRight, MessageSquarePlus, Pencil, ShieldCheck, X, type LucideIcon } from "lucide-react";
import type { ClaimResult } from "@/lib/ai/types";
import type { AnnotationView, ReviewState, ReviewTaskView, ReviewTypeName } from "@/lib/claims/types";
import { checkOutcome, isOverride, MIN_JUSTIFICATION, needsJustification, structuralProblems, type Outcome, type SemanticMetrics, type Verdict } from "@/lib/analysis/semantic";
import { clauseOf } from "@/lib/analysis/refs";
import { useCan } from "@/features/auth/user-context";
import { ApiError, reviewUrl, sendJson } from "../claims-api";
import { StatusBadge, statusLabel } from "../kit/status";
import { EvidenceId } from "../kit/evidence";
import { Notice } from "../kit/states";
import { ConfirmDialog } from "../kit/overlay";

/* Shared human-in-the-loop pieces. Everything here reads or writes review records of ONE analysis
   run; the AI result passed in is displayed and never modified. */

const verdictText: Record<Verdict, { label: string; tone: string }> = {
  SUPPORTED: { label: "Supported", tone: "is-success" },
  UNSUPPORTED: { label: "Unsupported", tone: "is-risk" },
  INSUFFICIENT_EVIDENCE: { label: "Insufficient evidence", tone: "is-warning" },
};
export const VerdictBadge = ({ v }: { v: Verdict | null }) =>
  v ? <span className={"vc-badge " + verdictText[v].tone}>{verdictText[v].label}</span> : <span className="vc-badge is-neutral">Unreviewed</span>;

export const taskStatusText: Record<ReviewTaskView["status"] | "PENDING", { label: string; tone: string }> = {
  PENDING: { label: "Pending", tone: "is-neutral" },
  IN_PROGRESS: { label: "In progress", tone: "is-accent" },
  EVIDENCE_REQUESTED: { label: "Evidence requested", tone: "is-warning" },
  ESCALATED: { label: "Escalated", tone: "is-risk" },
  COMPLETED: { label: "Completed", tone: "is-success" },
};
export const humanDecisionText: Record<string, string> = { CONFIRM_COVERAGE: "Coverage confirmed", DECLINE_COVERAGE: "Coverage declined", UNDETERMINED: "Undetermined" };

const message = (e: unknown) => (e instanceof ApiError ? e.message : "The change could not be saved. Try again.");

/** Mutation helper: sends, then refreshes this run's review state and the queues. */
function useSave(claimId: string, runId: string) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null);
  const run = async (path: string, method: "POST" | "PATCH" | "PUT", body: unknown) => {
    setBusy(true);
    setError(null);
    try {
      await sendJson(reviewUrl(claimId, runId) + path, method, body);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["claim", claimId, "review", runId] }),
        qc.invalidateQueries({ queryKey: ["workspace"] }),
        qc.invalidateQueries({ queryKey: ["claim", claimId] }),
      ]);
      return true;
    } catch (e) {
      setError(message(e));
      // A conflict means someone else saved first: reload so the reviewer sees their change.
      if (e instanceof ApiError && e.status === 409) void qc.invalidateQueries({ queryKey: ["claim", claimId, "review", runId] });
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { run, busy, error };
}

/** The caller's in-progress task on this run, if any. */
export function useActiveTask(state: ReviewState | undefined) {
  const can = useCan();
  return state?.latest ? state.tasks.find((t) => t.status === "IN_PROGRESS" && can(t.type === "FRAUD" ? "review:fraud" : "review:human")) : undefined;
}

export function StartReview({ claimId, runId, type, state }: { claimId: string; runId: string; type: ReviewTypeName; state: ReviewState }) {
  const can = useCan();
  const { run, busy, error } = useSave(claimId, runId);
  const task = state.tasks.find((t) => t.type === type);
  if (task || !state.latest || !can(type === "FRAUD" ? "review:fraud" : "review:human")) return null;
  return (
    <div className="vc-startreview">
      <p>
        This analysis run has not been reviewed yet. Starting the review records you as its reviewer; assessments, annotations and the decision stay
        attached to this run.
      </p>
      <button type="button" className="vc-btn vc-btn-primary vc-btn-sm" disabled={busy} onClick={() => void run("", "POST", { type })}>
        {busy ? "Starting…" : "Start review"}
      </button>
      {error && <div className="vc-notice is-risk" role="alert">{error}</div>}
    </div>
  );
}

/** Semantic support from human assessments only, with the count it is based on. */
export function SemanticSummary({ metrics }: { metrics: SemanticMetrics }) {
  const bar = (n: number, cls: string) => (metrics.total ? <span className={cls} style={{ width: (100 * n) / metrics.total + "%" }} /> : null);
  return (
    <div className="vc-semantic">
      <div className="vc-semantic-bar" aria-hidden>
        {bar(metrics.supported, "is-success")}
        {bar(metrics.insufficient, "is-warning")}
        {bar(metrics.unsupported, "is-risk")}
      </div>
      <p>
        <b>
          {metrics.reviewed} of {metrics.total}
        </b>{" "}
        assertions reviewed ({metrics.percent.reviewed}%) · {metrics.supported} supported ({metrics.percent.supported}%) · {metrics.insufficient} insufficient (
        {metrics.percent.insufficient}%) · {metrics.unsupported} unsupported ({metrics.percent.unsupported}%) · {metrics.unreviewed} unreviewed
      </p>
      <small>{metrics.basis}</small>
    </div>
  );
}

/** Per-assertion semantic review. Unreviewed assertions stay unreviewed until a person assesses them. */
export function AssertionReviews({
  claimId,
  runId,
  r,
  state,
  onOpen,
  graphHref,
}: {
  claimId: string;
  runId: string;
  r: ClaimResult;
  state: ReviewState;
  onOpen: (evidenceId: string) => void;
  graphHref?: (focus: string) => string;
}) {
  const task = useActiveTask(state);
  const ids = new Set(r.evidence_store.evidences.map((e) => e.evidence_id));
  return (
    <ol className="vc-reasoning vc-assessments">
      {r.assertions.map((a, i) => {
        const current = state.assessments.find((x) => x.index === i);
        const older = state.history.filter((x) => x.index === i);
        return (
          <li key={i}>
            <span className="vc-step">A{i + 1}</span>
            <div>
              <p>{a.statement}</p>
              <div className="vc-chiprow">
                {a.evidence_ids.map((id) =>
                  ids.has(id) ? (
                    <EvidenceId key={id} id={id} onClick={() => onOpen(id)} />
                  ) : (
                    <span key={id} className="vc-evid is-missing" title="Not found in the EvidenceStore">
                      {id}
                    </span>
                  ),
                )}
                {a.clause_ids.map((c) => (
                  <span key={c} className="vc-clausetag">
                    {c}
                  </span>
                ))}
                {graphHref && (
                  <Link className="vc-link vc-showgraph" href={graphHref("as:" + i)}>
                    Show in graph
                  </Link>
                )}
              </div>
              <div className="vc-assess-current">
                <VerdictBadge v={current?.verdict ?? null} />
                {current && (
                  <small>
                    {current.reviewer} · {current.date.replace("T", " ").slice(0, 16)}
                    {current.evidenceIds.length ? " · relies on " + current.evidenceIds.join(", ") : ""}
                    {older.length ? ` · ${older.length} earlier assessment${older.length > 1 ? "s" : ""}` : ""}
                  </small>
                )}
              </div>
              {current?.justification && <blockquote className="vc-assess-note">{current.justification}</blockquote>}
              {older.length > 0 && (
                <details className="vc-assess-history">
                  <summary>Assessment history</summary>
                  <ul>
                    {older.map((h) => (
                      <li key={h.id}>
                        <VerdictBadge v={h.verdict} /> {h.reviewer} · {h.date.replace("T", " ").slice(0, 16)}
                        {h.justification && <> · {h.justification}</>}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              {task && <AssessForm key={current?.id ?? "none"} claimId={claimId} runId={runId} index={i} r={r} current={current} />}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function AssessForm({ claimId, runId, index, r, current }: { claimId: string; runId: string; index: number; r: ClaimResult; current?: ReviewState["assessments"][number] }) {
  const a = r.assertions[index];
  const existing = r.evidence_store.evidences.map((e) => e.evidence_id);
  const [open, setOpen] = useState(false),
    [verdict, setVerdict] = useState<Verdict>(current?.verdict ?? "SUPPORTED"),
    [note, setNote] = useState(current?.justification ?? ""),
    [picked, setPicked] = useState<string[]>(current?.evidenceIds ?? a.evidence_ids.filter((id) => existing.includes(id)));
  const { run, busy, error } = useSave(claimId, runId);
  if (!open)
    return (
      <button type="button" className="vc-btn vc-btn-outline vc-btn-sm" onClick={() => setOpen(true)}>
        {current ? "Revise assessment" : "Assess this assertion"}
      </button>
    );
  const short = needsJustification(verdict) && note.trim().length < MIN_JUSTIFICATION;
  const noEvidence = verdict === "SUPPORTED" && !picked.length;
  return (
    <form
      className="vc-assessform"
      onSubmit={async (e) => {
        e.preventDefault();
        if (await run("/assertions", "POST", { index, verdict, justification: note.trim() || null, evidence_ids: picked, expected: current?.id ?? null })) setOpen(false);
      }}
    >
      <fieldset>
        <legend>Does the cited evidence support this assertion?</legend>
        {(Object.keys(verdictText) as Verdict[]).map((v) => (
          <label key={v} className="vc-radio">
            <input type="radio" name={"verdict-" + index} checked={verdict === v} onChange={() => setVerdict(v)} /> {verdictText[v].label}
          </label>
        ))}
      </fieldset>
      <fieldset>
        <legend>Evidence relied on</legend>
        <div className="vc-chiprow">
          {existing.map((id) => (
            <label key={id} className={"vc-checkchip" + (a.evidence_ids.includes(id) ? " is-cited" : "")}>
              <input type="checkbox" checked={picked.includes(id)} onChange={(e) => setPicked(e.target.checked ? [...picked, id] : picked.filter((x) => x !== id))} />
              <code>{id}</code>
            </label>
          ))}
        </div>
        <small>Cited by the engine are outlined. Only evidence in this run can be selected.</small>
      </fieldset>
      <label className="vc-field">
        <span>Justification{needsJustification(verdict) ? " (required)" : " (optional)"}</span>
        <textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="What in the evidence supports or contradicts this statement?" />
      </label>
      {(short || noEvidence) && (
        <small className="vc-muted">{noEvidence ? "Select the evidence that supports the assertion." : `At least ${MIN_JUSTIFICATION} characters.`}</small>
      )}
      {error && <div className="vc-notice is-risk" role="alert">{error}</div>}
      <div className="vc-pagehead-actions">
        <button type="button" className="vc-btn vc-btn-outline vc-btn-sm" onClick={() => setOpen(false)}>
          Cancel
        </button>
        <button type="submit" className="vc-btn vc-btn-primary vc-btn-sm" disabled={busy || short || noEvidence}>
          {busy ? "Saving…" : "Save assessment"}
        </button>
      </div>
    </form>
  );
}

const categories: [AnnotationView["category"], string][] = [
  ["OBSERVATION", "Observation"],
  ["CLARIFICATION", "Clarification"],
  ["CONCERN", "Concern"],
  ["CONTRADICTION", "Contradiction"],
  ["MISSING_INFORMATION", "Missing information"],
];
const categoryLabel = Object.fromEntries(categories) as Record<string, string>;

/** Reviewer notes on one evidence item, issue, signal or comparison of one run. */
export function Annotations({
  claimId,
  runId,
  state,
  targetType,
  target,
  compact = false,
}: {
  claimId: string;
  runId: string;
  state: ReviewState;
  targetType: AnnotationView["targetType"];
  target: string;
  compact?: boolean;
}) {
  const can = useCan();
  const allowed = state.latest && (can("review:human") || can("review:fraud"));
  const list = state.annotations.filter((a) => a.targetType === targetType && a.target === target);
  const [adding, setAdding] = useState(false);
  return (
    <div className={"vc-annotations" + (compact ? " is-compact" : "")}>
      {list.map((a) => (
        <AnnotationItem key={a.id + a.version} claimId={claimId} runId={runId} a={a} allowed={allowed} />
      ))}
      {!list.length && !compact && <p className="vc-muted vc-small">No reviewer annotations.</p>}
      {allowed &&
        (adding ? (
          <AnnotationForm claimId={claimId} runId={runId} onDone={() => setAdding(false)} create={{ targetType, target }} />
        ) : (
          <button type="button" className="vc-linkbtn vc-small" onClick={() => setAdding(true)}>
            <MessageSquarePlus size={13} aria-hidden /> Add annotation
          </button>
        ))}
    </div>
  );
}

function AnnotationItem({ claimId, runId, a, allowed }: { claimId: string; runId: string; a: AnnotationView; allowed: boolean }) {
  const [editing, setEditing] = useState(false);
  if (editing) return <AnnotationForm claimId={claimId} runId={runId} edit={a} onDone={() => setEditing(false)} />;
  return (
    <div className={"vc-annotation is-" + a.category.toLowerCase()}>
      <span className="vc-annotation-cat">{categoryLabel[a.category]}</span>
      <p>{a.body}</p>
      <small>
        {a.author} · {a.createdAt.replace("T", " ").slice(0, 16)}
        {a.revisions ? ` · edited${a.editedBy ? " by " + a.editedBy : ""} (${a.revisions} earlier version${a.revisions > 1 ? "s" : ""} kept)` : ""}
        {allowed && (
          <button type="button" className="vc-linkbtn" onClick={() => setEditing(true)} aria-label="Edit annotation">
            <Pencil size={12} aria-hidden /> Edit
          </button>
        )}
      </small>
    </div>
  );
}

function AnnotationForm({
  claimId,
  runId,
  create,
  edit,
  onDone,
}: {
  claimId: string;
  runId: string;
  create?: { targetType: AnnotationView["targetType"]; target: string };
  edit?: AnnotationView;
  onDone: () => void;
}) {
  const [category, setCategory] = useState<AnnotationView["category"]>(edit?.category ?? "OBSERVATION"),
    [body, setBody] = useState(edit?.body ?? "");
  const { run, busy, error } = useSave(claimId, runId);
  return (
    <form
      className="vc-annotationform"
      onSubmit={async (e) => {
        e.preventDefault();
        const done = edit
          ? await run("/annotations/" + edit.id, "PATCH", { category, body, version: edit.version })
          : await run("/annotations", "POST", { target_type: create!.targetType, target: create!.target, category, body });
        if (done) onDone();
      }}
    >
      <select aria-label="Annotation type" value={category} onChange={(e) => setCategory(e.target.value as AnnotationView["category"])}>
        {categories.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
      <textarea aria-label="Annotation" rows={2} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Reviewer note (kept separate from the AI evidence)" />
      {error && <div className="vc-notice is-risk" role="alert">{error}</div>}
      <div className="vc-pagehead-actions">
        <button type="button" className="vc-btn vc-btn-outline vc-btn-sm" onClick={onDone}>
          Cancel
        </button>
        <button type="submit" className="vc-btn vc-btn-primary vc-btn-sm" disabled={busy || body.trim().length < 3}>
          {busy ? "Saving…" : edit ? "Save changes" : "Add"}
        </button>
      </div>
    </form>
  );
}

type Action = { key: Outcome; label: string; icon: LucideIcon; tone: "primary" | "risk"; body: string };
const actionsFor: Record<ReviewTypeName, Action[]> = {
  HUMAN: [
    { key: "CONFIRM_COVERAGE", label: "Confirm coverage", icon: Check, tone: "primary", body: "Record that a reviewer confirms coverage." },
    { key: "DECLINE_COVERAGE", label: "Decline coverage", icon: X, tone: "risk", body: "Record that a reviewer declines coverage." },
    { key: "REQUEST_EVIDENCE", label: "Request additional evidence", icon: FileQuestion, tone: "primary", body: "Record what is missing. New files can then be added and the claim re-analysed; that creates a new run." },
    { key: "ESCALATE", label: "Escalate to fraud review", icon: FlagTriangleRight, tone: "risk", body: "Send the claim to the fraud review queue for further investigation." },
    { key: "KEEP_UNDETERMINED", label: "Keep undetermined", icon: FileQuestion, tone: "primary", body: "Close this review without a coverage decision." },
  ],
  FRAUD: [
    { key: "CONFIRM_COVERAGE", label: "Clear and confirm coverage", icon: ShieldCheck, tone: "primary", body: "Record that the risk signals were investigated and coverage is confirmed." },
    { key: "DECLINE_COVERAGE", label: "Decline coverage", icon: X, tone: "risk", body: "Record that a reviewer declines coverage." },
    { key: "REQUEST_EVIDENCE", label: "Request additional evidence", icon: FileQuestion, tone: "primary", body: "Record which documents are needed to resolve the suspected inconsistencies." },
    { key: "ESCALATE", label: "Further investigation required", icon: FlagTriangleRight, tone: "risk", body: "Record that this claim needs a formal investigation outside this workspace." },
    { key: "KEEP_UNDETERMINED", label: "Keep undetermined", icon: FileQuestion, tone: "primary", body: "Close this review without a coverage decision." },
  ],
};

/** Human decision controls and the AI-versus-human comparison. */
export function OutcomePanel({ claimId, runId, type, r, state, onReopen }: { claimId: string; runId: string; type: ReviewTypeName; r: ClaimResult; state: ReviewState; onReopen: () => void }) {
  const can = useCan();
  const task = state.tasks.find((t) => t.type === type);
  const [note, setNote] = useState(""),
    [evidence, setEvidence] = useState<string[]>([]),
    [clauses, setClauses] = useState<string[]>([]),
    [confirm, setConfirm] = useState<Action | null>(null);
  const { run, busy, error } = useSave(claimId, runId);
  const allowed = actionsFor[type].filter((a) => can(type === "FRAUD" ? "review:fraud" : a.key === "ESCALATE" ? "claims:escalate" : "review:human"));
  const clauseIds = [...new Set(r.evidence_store.evidences.map(clauseOf).filter((c): c is string => !!c))];
  const verdicts = state.assessments.map((a) => ({ index: a.index, verdict: a.verdict }));
  const blockers = (o: Outcome) => checkOutcome(r, { outcome: o, justification: note, evidenceIds: evidence, clauseIds: clauses }, verdicts);
  if (!task) return <p className="vc-muted vc-small">Start the review to record a decision.</p>;
  return (
    <div className="vc-outcome">
      <div className="vc-versus">
        <div>
          <small>AI decision (unchanged)</small>
          <StatusBadge kind="decision" value={task.aiDecision} />
        </div>
        <div>
          <small>Human decision</small>
          {task.humanDecision ? (
            <span className={"vc-badge " + (task.override ? "is-warning" : "is-success")}>{humanDecisionText[task.humanDecision]}</span>
          ) : (
            <span className={"vc-badge " + taskStatusText[task.status].tone}>{taskStatusText[task.status].label}</span>
          )}
        </div>
      </div>
      {task.override && <Notice tone="warning">The human decision differs from the AI decision. Both are kept; the AI draft letter must be revised.</Notice>}
      {task.status !== "IN_PROGRESS" ? (
        <div className="vc-small">
          <p>
            <b>{taskStatusText[task.status].label}</b> by {task.completedBy} · {task.completedAt?.replace("T", " ").slice(0, 16)}
          </p>
          <blockquote className="vc-assess-note">{task.justification}</blockquote>
          {(task.evidenceIds.length > 0 || task.clauseIds.length > 0) && <p>References: {[...task.clauseIds, ...task.evidenceIds].join(", ")}</p>}
          {task.status === "EVIDENCE_REQUESTED" && (
            <Notice>Add the requested files to the claim and run a new analysis. The new run gets its own review; nothing from this run is carried over.</Notice>
          )}
          <ReviewExports claimId={claimId} runId={runId} type={type} />
          {task.status === "COMPLETED" && state.latest && can(type === "FRAUD" ? "review:fraud" : "review:human") && <ReopenReview claimId={claimId} runId={runId} task={task} onOpen={onReopen} />}
          <RevisionHistory task={task} />
        </div>
      ) : !state.latest ? (
        <Notice>Earlier runs are read-only.</Notice>
      ) : (
        <>
          {task.revision > 0 && (
            <Notice tone="warning">
              Reopened review (revision {task.revision}). It does not count as a final decision until it is completed again.
            </Notice>
          )}
          <RevisionHistory task={task} />
          <label className="vc-field">
            <span>Justification (required)</span>
            <textarea rows={4} value={note} onChange={(e) => setNote(e.target.value)} placeholder="What did you check, and why this outcome?" />
          </label>
          <fieldset className="vc-refpick">
            <legend>Contract clauses relied on</legend>
            <div className="vc-chiprow">
              {clauseIds.map((c) => (
                <label key={c} className="vc-checkchip">
                  <input type="checkbox" checked={clauses.includes(c)} onChange={(e) => setClauses(e.target.checked ? [...clauses, c] : clauses.filter((x) => x !== c))} /> {c}
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset className="vc-refpick">
            <legend>Evidence relied on</legend>
            <div className="vc-chiprow">
              {r.evidence_store.evidences.map((e) => (
                <label key={e.evidence_id} className="vc-checkchip">
                  <input
                    type="checkbox"
                    checked={evidence.includes(e.evidence_id)}
                    onChange={(ev) => setEvidence(ev.target.checked ? [...evidence, e.evidence_id] : evidence.filter((x) => x !== e.evidence_id))}
                  />
                  <code>{e.evidence_id}</code>
                </label>
              ))}
            </div>
            <small>Coverage decisions need at least one clause and one evidence item.</small>
          </fieldset>
          <div className="vc-actiongrid">
            {allowed.map((a) => (
              <button key={a.key} type="button" className={"vc-btn " + (a.tone === "risk" ? "vc-btn-outline is-risk" : "vc-btn-outline")} onClick={() => setConfirm(a)}>
                <a.icon size={15} aria-hidden /> {a.label}
              </button>
            ))}
          </div>
          {!allowed.length && <p className="vc-muted vc-small">No decision can be recorded in this queue at this stage.</p>}
          {structuralProblems(r).length > 0 && <Notice tone="warning">Structural citation problems block confirming coverage: {structuralProblems(r).join(" ")}</Notice>}
        </>
      )}
      {error && <div className="vc-notice is-risk" role="alert">{error}</div>}
      <ConfirmDialog
        open={!!confirm}
        title={confirm?.label ?? ""}
        confirmLabel={busy ? "Saving…" : "Save outcome"}
        tone={confirm?.tone}
        onCancel={() => setConfirm(null)}
        onConfirm={async () => {
          if (!confirm || blockers(confirm.key).length) return;
          const done = await run("/outcome", "POST", { type, outcome: confirm.key, justification: note, evidence_ids: evidence, clause_ids: clauses, version: task.version });
          setConfirm(null);
          if (done) setNote("");
        }}
      >
        <p>{confirm?.body}</p>
        {confirm && blockers(confirm.key).length > 0 ? (
          <div className="vc-notice is-risk" role="alert">
            This outcome cannot be saved yet:
            <ul className="vc-plainlist">
              {blockers(confirm.key).map((b) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
          </div>
        ) : (
          confirm && (
            <Notice tone="accent">
              The AI decision ({statusLabel("decision", r.decision)}) stays unchanged
              {isOverride(r.decision, confirm.key === "CONFIRM_COVERAGE" ? "CONFIRM_COVERAGE" : confirm.key === "DECLINE_COVERAGE" ? "DECLINE_COVERAGE" : confirm.key === "KEEP_UNDETERMINED" ? "UNDETERMINED" : null)
                ? "; this outcome overrides it and is recorded as an override."
                : "."}{" "}
              Nothing is sent to the policyholder.
            </Notice>
          )
        )}
      </ConfirmDialog>
    </div>
  );
}

const letterText = { NOT_REVIEWED: ["Draft · not reviewed", "is-warning"], REQUIRES_REVISION: ["Requires revision", "is-risk"], REVIEWED: ["Reviewed", "is-success"] } as const;

/** AI draft (read-only) beside a separately saved human-reviewed letter. Nothing is sent. */
export function LetterReview({ claimId, runId, r, state }: { claimId: string; runId: string; r: ClaimResult; state: ReviewState }) {
  const can = useCan();
  const task = state.tasks.find((t) => t.humanDecision && t.humanDecision !== "UNDETERMINED") ?? state.tasks.at(-1);
  const [text, setText] = useState(task?.letter.text ?? r.letter.text);
  const { run, busy, error } = useSave(claimId, runId);
  const canApprove = task?.status === "COMPLETED" && !!task.humanDecision && task.humanDecision !== "UNDETERMINED";
  const status = task?.letter.status ?? "NOT_REVIEWED";
  const editable = !!task && state.latest && can(task.type === "FRAUD" ? "review:fraud" : "review:human");
  return (
    <div className="vc-letterreview">
      <div className="vc-chiprow">
        <span className={"vc-badge " + letterText[status][1]}>{letterText[status][0]}</span>
        {state.aiLetterRequiresRevision && <span className="vc-badge is-risk">AI draft inconsistent with the human decision</span>}
        {task?.letter.reviewedBy && (
          <small className="vc-muted">
            {task.letter.reviewedBy} · {task.letter.reviewedAt?.replace("T", " ").slice(0, 16)}
          </small>
        )}
      </div>
      {editable ? (
        <>
          <label className="vc-field">
            <span>Human-reviewed letter (the AI draft is kept unchanged)</span>
            <textarea rows={8} value={text} onChange={(e) => setText(e.target.value)} lang={r.letter.language} />
          </label>
          {error && <div className="vc-notice is-risk" role="alert">{error}</div>}
          <div className="vc-pagehead-actions">
            <button type="button" className="vc-btn vc-btn-outline vc-btn-sm" disabled={busy} onClick={() => void run("/letter", "PUT", { type: task!.type, status: "REQUIRES_REVISION", text, version: task!.version })}>
              Save as needing revision
            </button>
            <button type="button" className="vc-btn vc-btn-primary vc-btn-sm" disabled={busy || !canApprove} onClick={() => void run("/letter", "PUT", { type: task!.type, status: "REVIEWED", text, version: task!.version })}>
              Approve reviewed letter
            </button>
          </div>
          <small className="vc-muted">Approval requires a final human decision. Letters are never sent from this workspace.</small>
          <LetterExports claimId={claimId} runId={runId} type={task!.type} />
        </>
      ) : task?.letter.text ? (
        <article className="vc-letter">
          <p>{task.letter.text}</p>
        </article>
      ) : (
        <p className="vc-muted vc-small">No human-reviewed version yet. {task ? "" : "Start a review to edit the letter."}</p>
      )}
      {!editable && task && <LetterExports claimId={claimId} runId={runId} type={task.type} />}
    </div>
  );
}

/* ------------------------------------------------------ reopening and exports */

const exportUrl = (claimId: string, runId: string, path: string, q: Record<string, string>) => reviewUrl(claimId, runId) + path + "?" + new URLSearchParams(q);

function LetterExports({ claimId, runId, type }: { claimId: string; runId: string; type: ReviewTypeName }) {
  return (
    <p className="vc-chiprow vc-small">
      <a className="vc-link" href={exportUrl(claimId, runId, "/letter/export", { type, format: "html" })} target="_blank" rel="noopener">
        Printable letter
      </a>
      <a className="vc-link" href={exportUrl(claimId, runId, "/letter/export", { type, format: "txt" })}>
        Download as text
      </a>
      <span className="vc-muted">Synthetic prototype output. Exports are recorded in the audit log; nothing is sent.</span>
    </p>
  );
}

function ReviewExports({ claimId, runId, type }: { claimId: string; runId: string; type: ReviewTypeName }) {
  return (
    <p className="vc-chiprow">
      <a className="vc-link" href={exportUrl(claimId, runId, "/export", { type })}>
        Export review record (JSON)
      </a>
      <a className="vc-link" href={exportUrl(claimId, runId, "/export", { type, format: "html" })} target="_blank" rel="noopener">
        Printable review record
      </a>
    </p>
  );
}

/** Reopens a completed review with a justification; the closed state is kept as a revision. */
function ReopenReview({ claimId, runId, task, onOpen }: { claimId: string; runId: string; task: ReviewTaskView; onOpen: () => void }) {
  const [open, setOpen] = useState(false),
    [reason, setReason] = useState("");
  const { run, busy, error } = useSave(claimId, runId);
  if (!open)
    return (
      <button type="button" className="vc-btn vc-btn-outline vc-btn-sm" onClick={() => { onOpen(); setOpen(true); }}>
        Reopen review
      </button>
    );
  return (
    <div className="vc-colstack">
      <label className="vc-field">
        <span>Why is this review reopened? (required)</span>
        <textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={4000} />
      </label>
      <small className="vc-muted">
        The current decision, justification, references and reviewed letter are kept in the revision history. The claim returns to its review queue, and a
        verified letter must be verified again.
      </small>
      {error && (
        <div className="vc-notice is-risk" role="alert">
          {error}
        </div>
      )}
      <div className="vc-pagehead-actions">
        <button type="button" className="vc-btn vc-btn-ghost vc-btn-sm" onClick={() => setOpen(false)} disabled={busy}>
          Cancel
        </button>
        <button
          type="button"
          className="vc-btn vc-btn-primary vc-btn-sm"
          disabled={busy || reason.trim().length < 10}
          onClick={async () => {
            if (await run("/reopen", "POST", { type: task.type, justification: reason, version: task.version })) setOpen(false);
          }}
        >
          Reopen
        </button>
      </div>
    </div>
  );
}

function RevisionHistory({ task }: { task: ReviewTaskView }) {
  if (!task.revisions.length) return null;
  return (
    <details className="vc-small">
      <summary>Revision history ({task.revisions.length})</summary>
      <ol className="vc-timeline">
        {[...task.revisions].reverse().map((r) => (
          <li key={r.revision}>
            <span>
              <b>{r.humanDecision ? humanDecisionText[r.humanDecision] : taskStatusText[r.status].label}</b> by {r.completedBy ?? "—"}
              {r.completedAt && <> · {r.completedAt.replace("T", " ").slice(0, 16)}</>}
              {r.justification && <blockquote className="vc-assess-note">{r.justification}</blockquote>}
              <span className="vc-muted">
                Letter: {letterText[r.letterStatus][0]}. Reopened by {r.reopenedBy}: {r.reopenReason}
              </span>
            </span>
            <time dateTime={r.reopenedAt}>{r.reopenedAt.replace("T", " ").slice(0, 16)}</time>
          </li>
        ))}
      </ol>
    </details>
  );
}
