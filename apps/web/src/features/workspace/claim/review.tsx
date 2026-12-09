"use client";
import { useMemo, useState, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useCan } from "@/features/auth/user-context";
import { reviewPermission } from "@/lib/auth/permissions";
import Link from "next/link";
import Image from "next/image";
import {
  ArrowUpRight,
  Check,
  FileQuestion,
  FileText,
  FlagTriangleRight,
  Inbox,
  Network,
  ShieldCheck,
  X,
} from "lucide-react";
import type { ClaimResult } from "@/lib/ai/types";
import { State, useSuffix, useWorkspace } from "../shared";
import { label, link, money, type Row } from "../model";
import { attention } from "../intelligence";
import { PageHeader, SectionHeader, KeyValues } from "../kit/page";
import { StatusBadge, Confidence, statusLabel } from "../kit/status";
import { FilterSelect, SearchField } from "../kit/controls";
import { ConfirmDialog, Drawer } from "../kit/overlay";
import { EmptyState, Notice } from "../kit/states";
import { EvidenceDetail, EvidenceId } from "../kit/evidence";
import { bytes, clauseOf, clausesOf, comparisons, isImage, previewUrl } from "../evidence-model";
import "../pages.css";

type Mode = "human" | "fraud";
type ActionKey = "APPROVE" | "DECLINE" | "REQUEST_INFORMATION" | "ESCALATE";
type SessionDecision = { action: ActionKey; note: string; at: string };

/* Session-only reviewer decisions. Kept in memory so the human and fraud consoles agree during a
   visit; nothing is sent to the server and a reload clears them. The AI result is never modified. */
let decisions: Record<string, SessionDecision> = {};
const listeners = new Set<() => void>();
const store = {
  subscribe: (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn)),
  get: () => decisions,
  set: (id: string, d: SessionDecision) => {
    decisions = { ...decisions, [id]: d };
    listeners.forEach((fn) => fn());
  },
};
const useDecisions = () => useSyncExternalStore(store.subscribe, store.get, store.get);

const actions: Record<Mode, { key: ActionKey; label: string; icon: typeof Check; tone: "primary" | "risk"; body: string }[]> = {
  human: [
    { key: "APPROVE", label: "Approve coverage", icon: Check, tone: "primary", body: "Record that a reviewer approves coverage for this claim." },
    { key: "DECLINE", label: "Deny coverage", icon: X, tone: "risk", body: "Record that a reviewer denies coverage for this claim." },
    { key: "REQUEST_INFORMATION", label: "Request additional evidence", icon: FileQuestion, tone: "primary", body: "Record that more evidence is needed from the policyholder before a decision." },
    { key: "ESCALATE", label: "Escalate to fraud review", icon: FlagTriangleRight, tone: "risk", body: "Send this claim to the fraud review queue for a closer look at its risk signals." },
  ],
  fraud: [
    { key: "APPROVE", label: "Clear and approve coverage", icon: ShieldCheck, tone: "primary", body: "Record that the risk signals were reviewed and coverage is approved." },
    { key: "REQUEST_INFORMATION", label: "Request additional evidence", icon: FileQuestion, tone: "primary", body: "Record that documents are needed to resolve the contradictions." },
    { key: "DECLINE", label: "Deny coverage", icon: X, tone: "risk", body: "Record that a reviewer denies coverage for this claim." },
    { key: "ESCALATE", label: "Refer for investigation", icon: FlagTriangleRight, tone: "risk", body: "Record that this claim needs a formal investigation outside this workspace." },
  ],
};

const inQueue = (mode: Mode, row: Row, d?: SessionDecision) => {
  const route = row.result?.route;
  if (mode === "fraud") return route === "fraud_review" || row.review?.decision === "ESCALATE" || d?.action === "ESCALATE";
  return route === "human_review" || row.review?.decision === "REQUEST_INFORMATION";
};

function waited(since: string, now: number) {
  const days = Math.floor((now - Date.parse(since)) / 86400000);
  if (!Number.isFinite(days)) return "—";
  return days < 1 ? "Today" : days === 1 ? "1 day" : days + " days";
}

function Comparisons({ row }: { row: Row }) {
  const list = comparisons(row);
  if (!list.length)
    return (
      <p className="vc-muted">
        No extracted evidence carries a structured amount or date, so declared and extracted values cannot be compared field by field. See the
        contradictions recorded by the consistency check.
      </p>
    );
  return (
    <table className="vc-grid vc-compare">
      <thead>
        <tr>
          <th scope="col">Field</th>
          <th scope="col">Declared</th>
          <th scope="col">Extracted</th>
          <th scope="col">Source</th>
        </tr>
      </thead>
      <tbody>
        {list.map((c, i) => (
          <tr key={i} className={c.differs ? "is-diff" : ""}>
            <td>{c.field}</td>
            <td className="is-num">{c.field === "Amount" ? money(Number(c.declared)) : c.declared}</td>
            <td className="is-num">
              {c.field === "Amount" ? money(Number(c.extracted)) : c.extracted}
              {c.differs && <span className="vc-badge is-warning">Differs</span>}
            </td>
            <td>
              <code>{c.evidence.evidence_id}</code>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Case({ mode, row, r, decision }: { mode: Mode; row: Row; r: ClaimResult; decision?: SessionDecision }) {
  // Database claims are saved through the review API; synthetic fixtures stay session-only.
  const persisted = !row.originals,
    allowed = useCan(),
    qc = useQueryClient(),
    [saving, setSaving] = useState(false),
    [saveError, setSaveError] = useState<string | null>(null),
    available = actions[mode].filter((a) => allowed(reviewPermission(a.key, mode)));
  const suffix = useSuffix(),
    id = row.claim.claim_id;
  const [note, setNote] = useState(""),
    [confirm, setConfirm] = useState<(typeof actions)[Mode][number] | null>(null),
    [inspect, setInspect] = useState<string | null>(null);
  const evidence = r.evidence_store.evidences.find((e) => e.evidence_id === inspect);
  const problems = r.inputs.filter((f) => f.status !== "used");
  const issues = r.evidence_store.consistency.issues;
  return (
    <div className="vc-case">
      <header className="vc-card vc-casehead">
        <div>
          <div className="vc-casehead-title">
            <h2 className="vc-mono">{id}</h2>
            <StatusBadge kind="route" value={r.route} />
            {mode === "fraud" && <StatusBadge kind="risk" value={r.fraud_risk} />}
          </div>
          <p>
            {label(row.claim.incident.type)} · {row.claim.incident.date} · <code>{row.claim.policy_id}</code> · declared {money(row.claim.estimated_amount_eur)}
          </p>
        </div>
        <div className="vc-pagehead-actions">
          <Link className="vc-btn vc-btn-outline vc-btn-sm" href={link(row) + "/evidence" + suffix}>
            <Network size={14} aria-hidden /> Evidence graph
          </Link>
          <Link className="vc-btn vc-btn-outline vc-btn-sm" href={link(row) + suffix}>
            Claim details <ArrowUpRight size={14} aria-hidden />
          </Link>
        </div>
      </header>

      <div className="vc-split">
        <div className="vc-stack">
          {mode === "fraud" && (
            <section className="vc-card vc-card-pad">
              <SectionHeader title="Risk assessment" aside={<small>Fraud score from the engine</small>} />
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
              <h3 className="vc-subhead">Risk signals · {r.fraud_signals.length}</h3>
              {r.fraud_signals.length ? (
                <ul className="vc-signals">
                  {r.fraud_signals.map((s, i) => (
                    <li key={i} className="is-risk">
                      <b>Risk signal</b>
                      {s}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="vc-muted">The engine recorded no risk signals.</p>
              )}
              <h3 className="vc-subhead">Declared vs extracted</h3>
              <Comparisons row={row} />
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
              ]}
            />
          </section>

          {(issues.length > 0 || problems.length > 0 || r.errors.length > 0) && (
            <section className="vc-card vc-card-pad">
              <SectionHeader title="Why it needs a reviewer" />
              <ul className="vc-signals">
                {issues.map((s, i) => (
                  <li key={"i" + i} className="is-warning">
                    <b>Contradiction identified</b>
                    {s}
                  </li>
                ))}
                {r.errors.map((e, i) => (
                  <li key={"e" + i} className="is-neutral">
                    <b>{label(e.code)}</b>
                    {e.message}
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
            <SectionHeader title="Assertions" count={r.assertions.length} />
            <ol className="vc-reasoning">
              {r.assertions.map((a, i) => (
                <li key={i}>
                  <span className="vc-step">A{i + 1}</span>
                  <div>
                    <p>{a.statement}</p>
                    <div className="vc-chiprow">
                      {a.evidence_ids.map((e) => (
                        <EvidenceId key={e} id={e} onClick={() => setInspect(e)} />
                      ))}
                    </div>
                  </div>
                </li>
              ))}
            </ol>
          </section>
        </div>

        <div className="vc-stack">
          <section className="vc-card vc-card-pad vc-decide">
            <SectionHeader
              title="Reviewer decision"
              aside={persisted ? <span className="vc-badge is-success">Saved to database</span> : <span className="vc-badge is-warning">Session only</span>}
            />
            {row.review && (
              <KeyValues
                items={[
                  ["Saved decision", <StatusBadge key="d" kind="review" value={row.review.decision} />],
                  ["Reviewer", row.review.reviewer],
                  ["Date", row.review.date.slice(0, 10)],
                ]}
              />
            )}
            {decision && (
              <Notice tone="accent" icon={Check}>
                <span role="status">
                  <b>{statusLabel("review", decision.action)}</b> recorded for this session at {decision.at.slice(11, 16)}. Not saved to the claims
                  database.
                </span>
              </Notice>
            )}
            <label className="vc-field">
              <span>Reviewer notes</span>
              <textarea rows={4} value={note} onChange={(e) => setNote(e.target.value)} placeholder="What did you check, and why this decision?" />
              <small>{persisted ? "Saved with your decision as the review rationale (at least 3 characters)." : "Kept in this browser tab only."}</small>
            </label>
            <div className="vc-actiongrid">
              {available.map((a) => (
                <button key={a.key} type="button" className={"vc-btn " + (a.tone === "risk" ? "vc-btn-outline is-risk" : "vc-btn-outline")} onClick={() => setConfirm(a)}>
                  <a.icon size={15} aria-hidden /> {a.label}
                </button>
              ))}
            </div>
            {!available.length && <p className="vc-muted vc-small">Your role cannot record decisions in this queue.</p>}
            {saveError && (
              <div className="vc-notice is-risk" role="alert">
                {saveError}
              </div>
            )}
            <p className="vc-muted vc-small">
              {persisted
                ? "Each decision is saved as a separate review with your name and is audited. The AI recommendation is never changed."
                : "Synthetic fixture: decisions are a practice record kept for this visit only. The AI recommendation is never changed."}
            </p>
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
          </section>
        </div>
      </div>

      <ConfirmDialog
        open={!!confirm}
        title={confirm?.label ?? ""}
        confirmLabel={persisted ? (saving ? "Saving…" : "Save decision") : "Record for this session"}
        tone={confirm?.tone}
        onCancel={() => setConfirm(null)}
        onConfirm={async () => {
          if (!confirm) return;
          if (!persisted) {
            store.set(id, { action: confirm.key, note, at: new Date().toISOString() });
            setConfirm(null);
            return;
          }
          setSaving(true);
          setSaveError(null);
          const res = await fetch("/api/claims/" + encodeURIComponent(id) + "/reviews", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ decision: confirm.key, queue: mode, rationale: note }),
          }).catch(() => null);
          setSaving(false);
          setConfirm(null);
          if (res?.ok) {
            setNote("");
            void qc.invalidateQueries({ queryKey: ["workspace"] });
          } else {
            const code = (await res?.json().catch(() => null))?.error?.code;
            setSaveError(
              code === "invalid_input"
                ? "Add a short rationale in the reviewer notes before saving."
                : code === "forbidden"
                  ? "Your role cannot record this decision."
                  : code === "not_in_queue"
                    ? "This claim is no longer in this review queue."
                    : code === "claim_not_found"
                      ? "This claim is not available to you."
                      : "The decision could not be saved. Try again.",
            );
          }
        }}
      >
        <p>{confirm?.body}</p>
        <p>
          Claim <code>{id}</code>. The AI recommendation ({statusLabel("decision", r.decision)}, {statusLabel("route", r.route).toLowerCase()}) stays unchanged.
        </p>
        {persisted ? (
          <Notice tone="accent">This decision is saved to the claims database with your name and recorded in the audit trail.</Notice>
        ) : (
          <Notice tone="warning">This is a mock action on a synthetic fixture: it is kept only until you reload and is not saved to the database.</Notice>
        )}
      </ConfirmDialog>
      <Drawer open={!!evidence} onClose={() => setInspect(null)} eyebrow="Evidence inspector" title={evidence?.evidence_id}>
        {evidence && <EvidenceDetail evidence={evidence} result={r} row={row} suffix={suffix} onSelect={setInspect} />}
      </Drawer>
    </div>
  );
}

export function ReviewConsole({ mode }: { mode: Mode }) {
  const q = useWorkspace(),
    made = useDecisions(),
    [now] = useState(() => Date.now());
  const [query, setQuery] = useState(""),
    [status, setStatus] = useState("open"),
    [risk, setRisk] = useState("all"),
    [picked, setPicked] = useState<string | null>(null);
  const rows = useMemo(() => (q.data?.rows ?? []).filter((r) => r.result && inQueue(mode, r, made[r.claim.claim_id])), [q.data, mode, made]);
  if (!q.data) return <State error={q.error} />;
  const term = query.trim().toLowerCase();
  const list = rows
    .filter((r) => {
      const d = made[r.claim.claim_id];
      const decided = d && !(mode === "fraud" && d.action === "ESCALATE");
      if (status === "open" && decided) return false;
      if (status === "decided" && !decided) return false;
      if (risk !== "all" && r.result!.fraud_risk !== risk) return false;
      return !term || [r.claim.claim_id, r.claim.policy_id, r.result!.explanation].some((s) => s.toLowerCase().includes(term));
    })
    .sort((a, b) => (mode === "fraud" ? b.result!.fraud_score - a.result!.fraud_score : a.updated.localeCompare(b.updated)));
  // Keep a just-decided claim on screen even when the status filter now hides it from the list.
  const current = rows.find((r) => r.claim.claim_id === picked) ?? list[0];
  const title = mode === "fraud" ? "Fraud review" : "Human review";
  return (
    <div className="vc-page">
      <PageHeader
        crumbs={[{ label: "Workspace" }, { label: title }]}
        title={title}
        badges={
          q.data.source === "fixtures" ? <span className="vc-badge is-warning">Fixture actions · not persisted</span> : <span className="vc-badge is-success">Decisions are saved</span>
        }
        sub={
          mode === "fraud"
            ? "Claims the engine routed for a closer look at risk signals and contradictions. A signal is not proof of fraud."
            : "Claims the engine could not settle automatically. Check the evidence and record a reviewer decision."
        }
      />
      <div className="vc-inbox">
        <aside className="vc-card vc-queue" aria-label="Review queue">
          <div className="vc-queue-tools">
            <SearchField label="Search queue" placeholder="Claim or policy ID" value={query} onChange={setQuery} />
            <div className="vc-queue-filters">
              <FilterSelect
                label="Status"
                value={status}
                onChange={setStatus}
                options={[
                  ["open", "Open"],
                  ["decided", "Decided"],
                  ["all", "All"],
                ]}
              />
              <FilterSelect
                label="Risk"
                value={risk}
                onChange={setRisk}
                options={[
                  ["all", "Any"],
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
                  d = made[row.claim.claim_id];
                return (
                  <li key={row.claim.claim_id}>
                    <button type="button" aria-current={row === current} onClick={() => setPicked(row.claim.claim_id)}>
                      <span className="vc-queue-top">
                        <code>{row.claim.claim_id}</code>
                        <span className={"vc-prio is-" + (a?.priority === "High" ? "risk" : "warning")}>{a?.priority ?? "Review"}</span>
                      </span>
                      <span className="vc-queue-reason">{a?.reason ?? r.explanation}</span>
                      <span className="vc-queue-meta">
                        {mode === "fraud" ? (
                          <span className="vc-scorepill">Score {r.fraud_score.toFixed(2)}</span>
                        ) : (
                          <Confidence value={r.confidence} />
                        )}
                        <span>{row.originals ? "Fixture" : "Waiting " + waited(row.updated, now)}</span>
                        {d && <StatusBadge kind="review" value={d.action} plain />}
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
          <Case key={current.claim.claim_id} mode={mode} row={current} r={current.result!} decision={made[current.claim.claim_id]} />
        ) : (
          <section className="vc-card">
            <EmptyState icon={Inbox} title="Nothing selected">Pick a claim from the queue to review it.</EmptyState>
          </section>
        )}
      </div>
    </div>
  );
}
