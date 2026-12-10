"use client";
import { fileWarning } from "@/lib/analysis/inference";
import { useMemo, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { ArrowUpRight, FileText, Inbox, Network } from "lucide-react";
import type { ClaimResult } from "@/lib/ai/types";
import { State, useWorkspace } from "../shared";
import { label, link, money, type Row } from "../model";
import { attention } from "../intelligence";
import { PageHeader, SectionHeader, KeyValues } from "../kit/page";
import { StatusBadge, Confidence, statusLabel } from "../kit/status";
import { FilterSelect, SearchField } from "../kit/controls";
import { Drawer } from "../kit/overlay";
import { EmptyState, Notice } from "../kit/states";
import { EvidenceDetail } from "../kit/evidence";
import { bytes, clauseOf, clausesOf, isImage, previewUrl } from "../evidence-model";
import { ContradictionExplorer } from "./contradictions";
import { useClaimDetail, useReviewState } from "../claims-api";
import { EngineModeBadge } from "./provenance";
import { Annotations, AssertionReviews, LetterReview, OutcomePanel, SemanticSummary, StartReview, taskStatusText } from "./human-review";
import { LOCALIZATION_NOTE } from "@/lib/analysis/localization";
import "../pages.css";

type Mode = "human" | "fraud";
type QueueStatus = keyof typeof taskStatusText;

const typeOf = (mode: Mode) => (mode === "fraud" ? "FRAUD" : "HUMAN") as "FRAUD" | "HUMAN";
const taskOf = (mode: Mode, row: Row) => row.reviewTasks?.find((t) => t.type === typeOf(mode));
const statusOf = (mode: Mode, row: Row): QueueStatus => taskOf(mode, row)?.status ?? "PENDING";

/** Claims routed by the engine, sent to this queue, or already reviewed in it. */
const inQueue = (mode: Mode, row: Row) => {
  const route = row.result?.route;
  if (mode === "fraud") return route === "fraud_review" || row.queue === "FRAUD_REVIEW" || !!taskOf(mode, row);
  return route === "human_review" || row.queue === "HUMAN_REVIEW" || !!taskOf(mode, row);
};

function waited(since: string, now: number) {
  const days = Math.floor((now - Date.parse(since)) / 86400000);
  if (!Number.isFinite(days)) return "—";
  return days < 1 ? "Today" : days === 1 ? "1 day" : days + " days";
}

function Case({ mode, row, r, onReopen }: { mode: Mode; row: Row; r: ClaimResult; onReopen: () => void }) {
  const id = row.claim.claim_id,
    runId = row.runId ?? null;
  const reviewQ = useReviewState(id, runId),
    detail = useClaimDetail(id).data;
  const state = reviewQ.data;
  const [inspect, setInspect] = useState<string | null>(null);
  const evidence = r.evidence_store.evidences.find((e) => e.evidence_id === inspect);
  const problems = r.inputs.filter((f) => f.status !== "used");
  const issues = r.evidence_store.consistency.issues;
  const task = state?.tasks.find((t) => t.type === typeOf(mode));
  const graphHref = (focus: string) => link(row) + "/evidence?focus=" + encodeURIComponent(focus);
  const note = (type: "CONSISTENCY_ISSUE" | "FRAUD_SIGNAL" | "COMPARISON", target: string) =>
    state && runId ? <Annotations claimId={id} runId={runId} state={state} targetType={type} target={target} compact /> : null;
  return (
    <div className="vc-case">
      <header className="vc-card vc-casehead">
        <div>
          <div className="vc-casehead-title">
            <h2 className="vc-mono">{id}</h2>
            <StatusBadge kind="route" value={r.route} />
            {mode === "fraud" && <StatusBadge kind="risk" value={r.fraud_risk} />}
            <EngineModeBadge mode={row.engineMode} />
            <span className={"vc-badge " + taskStatusText[task?.status ?? "PENDING"].tone}>{taskStatusText[task?.status ?? "PENDING"].label}</span>
          </div>
          <p>
            {label(row.claim.incident.type)} · {row.claim.incident.date} · <code>{row.claim.policy_id}</code> · declared {money(row.claim.estimated_amount_eur)}
            {runId && (
              <>
                {" "}
                · reviewing analysis run <code title={runId}>{runId.slice(0, 8)}</code> ({row.updated.replace("T", " ").slice(0, 16)})
              </>
            )}
          </p>
        </div>
        <div className="vc-pagehead-actions">
          <Link className="vc-btn vc-btn-outline vc-btn-sm" href={link(row) + "/evidence"}>
            <Network size={14} aria-hidden /> Evidence graph
          </Link>
          <Link className="vc-btn vc-btn-outline vc-btn-sm" href={link(row)}>
            Claim details <ArrowUpRight size={14} aria-hidden />
          </Link>
        </div>
      </header>
      {row.engineMode !== "live" && (
        <Notice tone="warning">
          This result comes from the {row.engineMode === "synthetic-fixture" ? "seeded synthetic fixtures" : "mock engine"}, not AI inference. Review records are
          real and saved, but they assess mock output.
        </Notice>
      )}
      {reviewQ.error && <div className="vc-notice is-risk" role="alert">{(reviewQ.error as Error).message}</div>}

      <div className="vc-split">
        <div className="vc-colstack">
          {mode === "fraud" && (
            <section className="vc-card vc-card-pad">
              <SectionHeader title="Risk assessment" aside={<small>Fraud score reported by the engine</small>} />
              <div className="vc-riskmeter">
                <b>{r.fraud_score.toFixed(2)}</b>
                <StatusBadge kind="risk" value={r.fraud_risk} />
              </div>
              <div className="vc-scale" aria-hidden>
                <span style={{ left: Math.min(100, r.fraud_score * 100) + "%" }} />
              </div>
              <div className="vc-scale-legend" aria-hidden>
                <span>Low</span>
                <span>Medium</span>
                <span>High · 0.5+</span>
              </div>
              <Notice>A risk score is a reason for further investigation, not proof that fraud occurred.</Notice>
              <h3 className="vc-subhead">Risk signals · {r.fraud_signals.length}</h3>
              {r.fraud_signals.length ? (
                <ul className="vc-signals">
                  {r.fraud_signals.map((s, i) => (
                    <li key={i} className="is-risk">
                      <b>Risk signal</b>
                      {s}
                      {note("FRAUD_SIGNAL", "signal:" + i)}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="vc-muted">The engine recorded no risk signals.</p>
              )}
              <h3 className="vc-subhead">Suspected inconsistencies · {issues.length}</h3>
              {issues.length ? (
                <ul className="vc-signals">
                  {issues.map((s, i) => (
                    <li key={i} className="is-warning">
                      <b>Suspected inconsistency</b>
                      {s}
                      {note("CONSISTENCY_ISSUE", "issue:" + i)}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="vc-muted">The consistency check reported no inconsistencies.</p>
              )}
              <h3 className="vc-subhead">Declared vs extracted</h3>
              <ContradictionExplorer
                input={row.claim}
                r={r}
                policy={detail?.policy}
                onOpen={setInspect}
                extra={state && runId ? (topic) => note("COMPARISON", "comparison:" + topic) : undefined}
              />
            </section>
          )}

          <section className="vc-card vc-card-pad vc-airec">
            <SectionHeader title="Original AI recommendation" aside={<span className="vc-readonly">Read-only</span>} />
            <div className="vc-chiprow">
              <StatusBadge kind="decision" value={r.decision} />
              <StatusBadge kind="route" value={r.route} />
            </div>
            <p className="vc-lede">{r.explanation}</p>
            <KeyValues
              items={[
                ["Confidence", <Confidence key="c" value={r.confidence} />],
                ["Eligible amount", r.eligible_amount_eur == null ? "No payable amount" : money(r.eligible_amount_eur)],
                ["Fraud score", `${r.fraud_score.toFixed(2)} · ${label(r.fraud_risk)}`],
                ["Consistency", <StatusBadge key="s" kind="consistency" value={r.evidence_store.consistency.status} plain />],
                ["Produced by", r.produced_by],
              ]}
            />
          </section>

          <section className="vc-card vc-card-pad">
            <SectionHeader title="Claim declaration" aside={<span className="vc-readonly">As submitted</span>} />
            <KeyValues
              items={[
                ["Incident", `${label(row.claim.incident.type)} · ${row.claim.incident.date}`],
                ["Description", row.claim.incident.description ?? "—"],
                ["Declared amount", money(row.claim.estimated_amount_eur)],
                ["Reported by", row.claim.reported_by ?? "—"],
                ["Policy", detail ? `${detail.policy.policy_id} · ${detail.policy.product ?? "—"} · ${detail.policy.effective_from ?? "?"} – ${detail.policy.effective_to ?? "?"}` : row.claim.policy_id],
                ["Coverage", detail?.policy.coverage.join(", ") || "—"],
              ]}
            />
          </section>

          {(issues.length > 0 || problems.length > 0 || r.errors.length > 0) && mode === "human" && (
            <section className="vc-card vc-card-pad">
              <SectionHeader title="Why it needs a reviewer" aside={<small>Reported by the engine</small>} />
              <ul className="vc-signals">
                {issues.map((s, i) => (
                  <li key={"i" + i} className="is-warning">
                    <b>Suspected inconsistency</b>
                    {s}
                    {note("CONSISTENCY_ISSUE", "issue:" + i)}
                  </li>
                ))}
                {r.errors.map((e, i) => (
                  <li key={"e" + i} className="is-neutral">
                    <b>{label(e.code)}</b>
                    {fileWarning(e, r)}
                  </li>
                ))}
                {problems.map((f) => (
                  <li key={f.file_id} className="is-neutral">
                    <b>
                      {f.file_id} · {statusLabel("file", f.status)}
                    </b>
                    {f.filename} was not used as evidence by the engine.
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="vc-card vc-card-pad">
            <SectionHeader title="Assertions · semantic review" count={r.assertions.length} />
            {state && runId ? (
              <>
                <SemanticSummary metrics={state.metrics} />
                <AssertionReviews claimId={id} runId={runId} r={r} state={state} onOpen={setInspect} graphHref={graphHref} />
              </>
            ) : (
              <p className="vc-muted">Loading review records…</p>
            )}
          </section>
        </div>

        <div className="vc-colstack">
          <section className="vc-card vc-card-pad vc-decide">
            <SectionHeader title="Reviewer decision" aside={<span className="vc-badge is-success">Saved to database</span>} />
            {state && runId && (
              <>
                <StartReview claimId={id} runId={runId} type={typeOf(mode)} state={state} />
                <OutcomePanel claimId={id} runId={runId} type={typeOf(mode)} r={r} state={state} onReopen={onReopen} />
              </>
            )}
          </section>

          <section className="vc-card vc-card-pad">
            <SectionHeader title="Decision letter" />
            {state && runId && <LetterReview key={task?.id + ":" + task?.version} claimId={id} runId={runId} r={r} state={state} />}
            <details className="vc-assess-history">
              <summary>Original AI draft (unchanged)</summary>
              <article className="vc-letter" lang={r.letter.language}>
                <p>{r.letter.text}</p>
              </article>
            </details>
          </section>

          <section className="vc-card vc-card-pad">
            <SectionHeader title="Contract clauses" />
            <ul className="vc-clauses">
              {clausesOf(r).map((e) => (
                <li key={e.evidence_id}>
                  <button type="button" onClick={() => setInspect(e.evidence_id)}>
                    <span className="vc-clause-id">{clauseOf(e)}</span>
                    <span>{e.claim}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>

          <section className="vc-card vc-card-pad">
            <SectionHeader title="Supporting documents" count={r.inputs.length} />
            {r.inputs.length ? (
              <ul className="vc-doclist">
                {r.inputs.map((f) => {
                  const url = previewUrl(row, f.filename);
                  return (
                    <li key={f.file_id}>
                      <span className="vc-docthumb">
                        {url && isImage(f.filename) ? <Image unoptimized src={url} alt="" width={44} height={44} /> : <FileText size={18} aria-hidden />}
                      </span>
                      <span>
                        <b>{f.filename}</b>
                        <small>
                          {f.file_id} · {label(f.kind)} · {bytes(f.size_bytes)}
                        </small>
                      </span>
                      {url ? (
                        <a className="vc-linkbtn" href={url} target="_blank" rel="noreferrer">
                          Open
                        </a>
                      ) : (
                        <StatusBadge kind="file" value={f.status} plain />
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="vc-muted">No files were submitted.</p>
            )}
            <small className="vc-muted">{LOCALIZATION_NOTE}</small>
          </section>
        </div>
      </div>

      <Drawer open={!!evidence} onClose={() => setInspect(null)} eyebrow="Evidence inspector" title={evidence?.evidence_id}>
        {evidence && (
          <>
            <EvidenceDetail evidence={evidence} result={r} row={row} onSelect={setInspect} />
            <h3 className="vc-subhead">Reviewer annotations</h3>
            {state && runId && <Annotations claimId={id} runId={runId} state={state} targetType="EVIDENCE" target={evidence.evidence_id} />}
          </>
        )}
      </Drawer>
    </div>
  );
}

const statusFilters: [string, string][] = [
  ["open", "Open: pending or in progress"],
  ["PENDING", "Pending"],
  ["IN_PROGRESS", "In progress"],
  ["EVIDENCE_REQUESTED", "Evidence requested"],
  ["ESCALATED", "Escalated"],
  ["COMPLETED", "Completed"],
  ["all", "All"],
];

export function ReviewConsole({ mode }: { mode: Mode }) {
  const q = useWorkspace(mode === "fraud" ? "fraud" : "review"),
    [now] = useState(() => Date.now());
  const [query, setQuery] = useState(""),
    [status, setStatus] = useState("open"),
    [risk, setRisk] = useState("all"),
    [picked, setPicked] = useState<string | null>(null);
  const rows = useMemo(() => (q.data?.rows ?? []).filter((r) => r.result && inQueue(mode, r)), [q.data, mode]);
  if (!q.data) return <State error={q.error} />;
  const term = query.trim().toLowerCase();
  const list = rows
    .filter((r) => {
      const s = statusOf(mode, r);
      if (status === "open" && s !== "PENDING" && s !== "IN_PROGRESS") return false;
      if (status !== "open" && status !== "all" && s !== status) return false;
      if (risk !== "all" && r.result!.fraud_risk !== risk) return false;
      return !term || [r.claim.claim_id, r.claim.policy_id, r.result!.explanation].some((x) => x.toLowerCase().includes(term));
    })
    .sort((a, b) => (mode === "fraud" ? b.result!.fraud_score - a.result!.fraud_score : a.updated.localeCompare(b.updated)));
  // Keep a just-reviewed claim on screen even when the status filter now hides it from the list.
  const current = rows.find((r) => r.claim.claim_id === picked) ?? list[0];
  const title = mode === "fraud" ? "Fraud Investigation" : "Human Review";
  return (
    <div className="vc-page">
      <PageHeader
        crumbs={[{ label: "Workspace" }, { label: title }]}
        title={title}
        badges={<span className="vc-badge is-success">Reviews are saved and audited</span>}
        sub={
          mode === "fraud"
            ? "Claims routed for further investigation of risk signals and suspected inconsistencies. A risk signal is not proof of fraud."
            : "Claims the engine could not settle automatically. Assess each assertion, annotate the evidence and record a justified decision."
        }
      />
      <div className="vc-inbox">
        <aside className="vc-card vc-queue" aria-label="Review queue">
          <div className="vc-queue-tools">
            <SearchField label="Search queue" placeholder="Claim or policy ID" value={query} onChange={setQuery} />
            <div className="vc-queue-filters">
              <FilterSelect stacked label="Status" value={status} onChange={setStatus} options={statusFilters} />
              <FilterSelect
                stacked
                label="Risk"
                value={risk}
                onChange={setRisk}
                options={[
                  ["all", "Any risk"],
                  ["high", "High"],
                  ["medium", "Medium"],
                  ["low", "Low"],
                ]}
              />
            </div>
          </div>
          <div className="vc-queue-head">
            <span>
              {list.length} of {rows.length} claims
            </span>
            <span>{mode === "fraud" ? "Highest score first" : "Oldest first"}</span>
          </div>
          {list.length ? (
            <ul className="vc-queue-list">
              {list.map((row) => {
                const r = row.result!,
                  a = attention(row),
                  s = statusOf(mode, row);
                return (
                  <li key={row.claim.claim_id}>
                    <button type="button" aria-current={row === current} onClick={() => setPicked(row.claim.claim_id)}>
                      <span className="vc-queue-top">
                        <code>{row.claim.claim_id}</code>
                        <span className={"vc-prio is-" + (a?.priority === "High" ? "risk" : "warning")}>{a?.priority ?? "Review"}</span>
                      </span>
                      <span className="vc-queue-reason">{a?.reason ?? r.explanation}</span>
                      <span className="vc-queue-meta">
                        {mode === "fraud" ? <span className="vc-scorepill">Score {r.fraud_score.toFixed(2)}</span> : <Confidence value={r.confidence} />}
                        <span>Waiting {waited(row.updated, now)}</span>
                        <span className={"vc-badge " + taskStatusText[s].tone}>{taskStatusText[s].label}</span>
                        {row.engineMode !== "live" && <span className="vc-badge is-warning">Mock</span>}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <EmptyState icon={Inbox} title={rows.length ? "No claims match" : "Queue is empty"} compact>
              {rows.length ? "Change the search or filters." : `No claims are routed to ${mode === "fraud" ? "fraud" : "human"} review.`}
            </EmptyState>
          )}
        </aside>
        {current ? (
          <Case key={current.claim.claim_id + (current.runId ?? "")} mode={mode} row={current} r={current.result!} onReopen={() => setPicked(current.claim.claim_id)} />
        ) : (
          <section className="vc-card">
            <EmptyState icon={Inbox} title="Nothing selected">Pick a claim from the queue to review it.</EmptyState>
          </section>
        )}
      </div>
    </div>
  );
}
