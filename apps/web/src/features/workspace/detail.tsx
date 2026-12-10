"use client";
import { useState } from "react";
import Link from "next/link";
import Image from "next/image";
import {
  CalendarDays,
  Check,
  Copy,
  Download,
  FileText,
  Network,
  ScrollText,
  ShieldAlert,
  UserRound,
  Workflow,
} from "lucide-react";
import type { ClaimResult, Evidence } from "@/lib/ai/types";
import { State } from "./shared";
import { useSelectedRun } from "./claim/use-run";
import { ProvenanceBadge, ProvenanceNotice, RunSelector } from "./claim/provenance";
import { ContradictionExplorer } from "./claim/contradictions";
import { useReviewState } from "./claims-api";
import { AssertionReviews, LetterReview, SemanticSummary } from "./claim/human-review";
import { ClaimHistory, ClaimRecord } from "./claim/record";
import { ClaimEvidence } from "./claim/evidence-files";
import { label, money, link, type Row } from "./model";
import { PageHeader, SectionHeader, KeyValues } from "./kit/page";
import { StatusBadge, Confidence, statusLabel } from "./kit/status";
import { Tabs } from "./kit/controls";
import { Drawer } from "./kit/overlay";
import { EmptyState, Notice } from "./kit/states";
import { EvidenceDetail, EvidenceId, SourceIcon } from "./kit/evidence";
import { bytes, clauseOf, clausesOf, isImage, previewUrl } from "./evidence-model";
import "./pages.css";

export { Analysis } from "./claim/analysis";
export { Explorer } from "./claim/explorer";


type Tab = "overview" | "record" | "files" | "reasoning" | "risk" | "letter" | "history";

function amountFacts(r: ClaimResult) {
  const num = (k: string) =>
    r.evidence_store.evidences.find((e) => typeof e.attributes?.[k] === "number");
  const quote = num("amount_eur"),
    deductible = num("deductible_eur");
  return quote && deductible && r.eligible_amount_eur != null
    ? { quote, deductible, q: quote.attributes!.amount_eur as number, d: deductible.attributes!.deductible_eur as number }
    : null;
}

function DecisionStrip({ row, r }: { row: Row; r: ClaimResult }) {
  const payable = r.eligible_amount_eur;
  return (
    <section className="vc-card vc-strip" aria-label="Decision summary">
      <div className={"vc-strip-decision is-" + r.decision}>
        <small>Coverage decision</small>
        <b>{statusLabel("decision", r.decision)}</b>
        <span>
          <StatusBadge kind="route" value={r.route} />
        </span>
      </div>
      <div>
        <small>Eligible amount</small>
        <b className={payable == null ? "is-null" : ""}>{payable == null ? "No payable amount" : money(payable)}</b>
        <span>
          {payable == null
            ? r.decision === "not_covered"
              ? "Excluded by contract"
              : "Pending a reviewer decision"
            : "After deductible"}
        </span>
      </div>
      <div>
        <small>Declared amount</small>
        <b>{money(row.claim.estimated_amount_eur)}</b>
        <span>Estimated by the policyholder</span>
      </div>
      <div>
        <small>Engine confidence</small>
        <b>{Math.round(r.confidence * 100)}%</b>
        <span>
          <Confidence value={r.confidence} />
        </span>
      </div>
      <div>
        <small>Fraud score</small>
        <b>{r.fraud_score.toFixed(2)}</b>
        <span>
          <StatusBadge kind="risk" value={r.fraud_risk} plain />
        </span>
      </div>
      <div>
        <small>Processing time</small>
        <b>{(r.timings_ms.total / 1000).toFixed(2)}s</b>
        <span>{r.produced_by}</span>
      </div>
    </section>
  );
}

function ClauseList({ r, onOpen }: { r: ClaimResult; onOpen: (id: string) => void }) {
  const clauses = clausesOf(r);
  if (!clauses.length) return <p className="vc-muted">No contract clauses were cited.</p>;
  return (
    <ul className="vc-clauses">
      {clauses.map((e) => (
        <li key={e.evidence_id}>
          <button type="button" onClick={() => onOpen(e.evidence_id)}>
            <span className="vc-clause-id">{clauseOf(e)}</span>
            <span>
              {e.claim}
              <small>{e.source_ref}</small>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function Assertions({ r, onOpen, graphHref }: { r: ClaimResult; onOpen: (id: string) => void; graphHref: (focus: string) => string }) {
  const ids = new Set(r.evidence_store.evidences.map((e) => e.evidence_id));
  return (
    <ol className="vc-reasoning">
      {r.assertions.map((a, i) => (
        <li key={i}>
          <span className="vc-step">A{i + 1}</span>
          <div>
            <p>{a.statement}</p>
            <div className="vc-chiprow">
              <Link className="vc-link vc-showgraph" href={graphHref("as:" + i)}>
                Show in graph
              </Link>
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
            </div>
          </div>
        </li>
      ))}
    </ol>
  );
}

export function Detail() {
  const { id, q, row, detail, view, viewQuery, runs, selected, select } = useSelectedRun();
  const review = useReviewState(id, view?.validation.status === "valid" ? selected : null).data;
  const [tab, setTab] = useState<Tab>("overview"),
    [inspect, setInspect] = useState<string | null>(null),
    [copied, setCopied] = useState(false);
  if (!detail || !row) return <State error={q.error ?? viewQuery.error} />;
  const runQuery = selected && selected !== runs[0]?.id ? "run=" + encodeURIComponent(selected) : "";
  const graphHref = (focus?: string) => {
    const qs = [runQuery, focus ? "focus=" + encodeURIComponent(focus) : ""].filter(Boolean).join("&");
    return link(row) + "/evidence" + (qs ? "?" + qs : "");
  };
  const { claim, result: r } = row;
  const evidence: Evidence | undefined = r?.evidence_store.evidences.find((e) => e.evidence_id === inspect);
  const facts = r && amountFacts(r);
  return (
    <div className="vc-page">
      <PageHeader
        crumbs={[{ label: "Claims", href: "/claims" }, { label: claim.claim_id }]}
        title={<span className="vc-mono">{claim.claim_id}</span>}
        badges={
          <>
            <StatusBadge kind="processing" value={row.status} />
            {r && <StatusBadge kind="decision" value={r.decision} />}
            {r && <StatusBadge kind="route" value={r.route} />}
            {view && <ProvenanceBadge view={view} />}
          </>
        }
        meta={
          <>
            <span>
              <ShieldAlert size={14} aria-hidden /> {label(claim.incident.type)}
            </span>
            <span>
              <CalendarDays size={14} aria-hidden /> {claim.incident.date}
            </span>
            <span>
              <ScrollText size={14} aria-hidden /> <code>{claim.policy_id}</code>
            </span>
            {claim.reported_by && (
              <span>
                <UserRound size={14} aria-hidden /> Reported by {claim.reported_by}
              </span>
            )}
          </>
        }
        actions={
          <>
            <RunSelector runs={runs} selected={selected} onSelect={select} />
            {row.jobId && (
              <Link className="vc-btn vc-btn-outline" href={link(row) + "/analysis?job=" + encodeURIComponent(row.jobId)}>
                <Workflow size={16} aria-hidden /> Analysis run
              </Link>
            )}
            {r && (
              <Link className="vc-btn vc-btn-primary" href={graphHref()}>
                <Network size={16} aria-hidden /> Evidence explorer
              </Link>
            )}
          </>
        }
      />
      {detail.claim.purpose !== "workspace" && (
        <Notice tone="warning">
          <b>Evaluation-only claim.</b> Created by the evaluation laboratory ({detail.claim.purpose === "stress_test" ? "stress test" : "benchmark"}
          {detail.claim.sourceReference ? <> of dataset case <code>{detail.claim.sourceReference}</code></> : null}). It is excluded from the claims list,
          queues and dashboard, and is not a customer claim.
        </Notice>
      )}
      {view && <ProvenanceNotice view={view} />}
      {view && !view.run.latest && (
        <Notice tone="accent">
          You are viewing an earlier analysis run from {view.run.createdAt.replace("T", " ").slice(0, 16)}. Its input, files and result are shown exactly as recorded.
        </Notice>
      )}
      {!r ? (
        <div className="vc-split">
          <div className="vc-colstack">
            <ClaimRecord detail={detail} />
            <ClaimEvidence id={claim.claim_id} />
        <section className="vc-card">
          <EmptyState
            icon={Workflow}
            title={row.failure ? "Analysis failed" : "Analysis result not available yet"}
            action={
              row.jobId && (
                <Link className="vc-btn vc-btn-primary vc-btn-sm" href={link(row) + "/analysis?job=" + encodeURIComponent(row.jobId)}>
                  Check processing
                </Link>
              )
            }
          >
            {row.failure ??
              (row.jobId
                ? "The AI engine has not returned a decision yet."
                : "No coverage decision, confidence, eligible amount or fraud score exists until the engine analyses this claim.")}
          </EmptyState>
        </section>
          </div>
          <ClaimHistory id={claim.claim_id} />
        </div>
      ) : (
        <>
          <DecisionStrip row={row} r={r} />
          <Tabs<Tab>
            label="Claim sections"
            value={tab}
            onChange={setTab}
            items={[
              { value: "overview", label: "Overview" },
              { value: "record", label: "Claim record" },
              { value: "files", label: "Supporting files", count: r.inputs.length },
              { value: "reasoning", label: "Decision reasoning", count: r.assertions.length },
              { value: "risk", label: "Risk and consistency", count: r.fraud_signals.length + r.evidence_store.consistency.issues.length || undefined },
              { value: "letter", label: "Decision letter" },
              { value: "history", label: "Analysis history" },
            ]}
          />
          <div role="tabpanel" aria-label={tab} className="vc-tabpanel">
            {tab === "overview" && (
              <div className="vc-split">
                <div className="vc-colstack">
                  <section className="vc-card vc-card-pad">
                    <SectionHeader title="Decision explanation" />
                    <p className="vc-lede">{r.explanation}</p>
                    {claim.incident.description && (
                      <>
                        <h3 className="vc-subhead">Policyholder&apos;s account</h3>
                        <p className="vc-quote">“{claim.incident.description}”</p>
                      </>
                    )}
                  </section>
                  <section className="vc-card vc-card-pad">
                    <SectionHeader title="Evidence-backed assertions" count={r.assertions.length} aside={<button type="button" className="vc-linkbtn" onClick={() => setTab("reasoning")}>Full reasoning</button>} />
                    {review && selected ? (
                    <>
                      <SemanticSummary metrics={review.metrics} />
                      <AssertionReviews claimId={id} runId={selected} r={r} state={review} onOpen={setInspect} graphHref={graphHref} />
                    </>
                  ) : (
                    <Assertions r={r} onOpen={setInspect} graphHref={graphHref} />
                  )}
                  </section>
                </div>
                <div className="vc-colstack">
                  <section className="vc-card vc-card-pad">
                    <SectionHeader title="Contract clauses applied" />
                    <ClauseList r={r} onOpen={setInspect} />
                  </section>
                  <section className="vc-card vc-card-pad">
                    <SectionHeader title="Compensation" />
                    {facts ? (
                      <table className="vc-ledger">
                        <tbody>
                          <tr>
                            <th scope="row">Repair quote <EvidenceId id={facts.quote.evidence_id} onClick={() => setInspect(facts.quote.evidence_id)} /></th>
                            <td>{money(facts.q)}</td>
                          </tr>
                          <tr>
                            <th scope="row">Deductible <EvidenceId id={facts.deductible.evidence_id} onClick={() => setInspect(facts.deductible.evidence_id)} /></th>
                            <td>− {money(facts.d)}</td>
                          </tr>
                          <tr className="is-total">
                            <th scope="row">Eligible amount</th>
                            <td>{money(r.eligible_amount_eur)}</td>
                          </tr>
                        </tbody>
                      </table>
                    ) : (
                      <p className="vc-muted">
                        {r.eligible_amount_eur == null
                          ? "No payable amount for this decision."
                          : `Eligible amount ${money(r.eligible_amount_eur)}. The evidence does not itemise the quote and deductible, so no breakdown is shown.`}
                      </p>
                    )}
                  </section>
                  <section className="vc-card vc-card-pad">
                    <SectionHeader title="Evidence sources" />
                    <KeyValues
                      items={(["form", "image", "pdf", "audio", "contract"] as const)
                        .map((t) => [t, r.evidence_store.evidences.filter((e) => e.source_type === t).length] as const)
                        .filter(([, n]) => n)
                        .map(([t, n]) => [label(t), `${n} item${n === 1 ? "" : "s"}`])}
                    />
                  </section>
                </div>
              </div>
            )}
            {tab === "record" && (
              <div className="vc-split">
                <div className="vc-colstack">
                  <ClaimRecord detail={detail} />
                  <ClaimEvidence id={claim.claim_id} />
                </div>
                <ClaimHistory id={claim.claim_id} />
              </div>
            )}
            {tab === "files" &&
              (r.inputs.length ? (
                <div className="vc-filegrid">
                  {r.inputs.map((f) => {
                    const url = previewUrl(row, f.filename);
                    return (
                      <article key={f.file_id} className="vc-card vc-filecard">
                        <div className="vc-filecard-media">
                          {url && isImage(f.filename) ? (
                            <Image unoptimized src={url} alt={"Preview of " + f.filename} width={320} height={180} />
                          ) : (
                            <FileText size={30} strokeWidth={1.4} aria-hidden />
                          )}
                          <span className="vc-fileid">{f.file_id}</span>
                        </div>
                        <div className="vc-filecard-body">
                          <b title={f.filename}>{f.filename}</b>
                          <small>
                            {label(f.kind)} · {f.content_type || "unknown type"} · {bytes(f.size_bytes)}
                          </small>
                          <StatusBadge kind="file" value={f.status} />
                          <div className="vc-chiprow">
                            {f.evidence_ids.length ? f.evidence_ids.map((id) => <EvidenceId key={id} id={id} onClick={() => setInspect(id)} />) : <small>No evidence extracted from this file.</small>}
                          </div>
                          {url && (
                            <a className="vc-linkbtn" href={url} target="_blank" rel="noreferrer">
                              Open original
                            </a>
                          )}
                        </div>
                      </article>
                    );
                  })}
                  {!row.originals && !row.fileUrls && <Notice>This analysis ran before evidence storage existed; only engine metadata is shown.</Notice>}
                </div>
              ) : (
                <section className="vc-card">
                  <EmptyState icon={FileText} title="No supporting files">This claim was submitted without photos or documents.</EmptyState>
                </section>
              ))}
            {tab === "reasoning" && (
              <div className="vc-split">
                <section className="vc-card vc-card-pad">
                  <SectionHeader title="Assertions" count={r.assertions.length} aside={<small>{r.citations.length} citations validated</small>} />
                  <Assertions r={r} onOpen={setInspect} graphHref={graphHref} />
                </section>
                <section className="vc-card vc-card-pad">
                  <SectionHeader title="EvidenceStore" count={r.evidence_store.evidences.length} />
                  <ul className="vc-evlist">
                    {r.evidence_store.evidences.map((e) => (
                      <li key={e.evidence_id}>
                        <button type="button" onClick={() => setInspect(e.evidence_id)}>
                          <SourceIcon type={e.source_type} size={30} />
                          <span>
                            <code>{e.evidence_id}</code>
                            <small>{e.claim}</small>
                          </span>
                          <Confidence value={e.confidence} />
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              </div>
            )}
            {tab === "risk" && (
              <>
              <section className="vc-card vc-card-pad">
                <SectionHeader title="Contradiction explorer" />
                <ContradictionExplorer input={row.claim} r={r} policy={detail.policy} onOpen={setInspect} />
              </section>
              <div className="vc-split">
                <section className="vc-card vc-card-pad">
                  <SectionHeader title="Fraud risk" />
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
                    <p className="vc-muted">No risk signals recorded.</p>
                  )}
                  <Notice>A risk signal is not proof of fraud (clause C-04). It routes the claim to a reviewer.</Notice>
                </section>
                <section className="vc-card vc-card-pad">
                  <SectionHeader title="Consistency" aside={<StatusBadge kind="consistency" value={r.evidence_store.consistency.status} />} />
                  {r.evidence_store.consistency.issues.length ? (
                    <ul className="vc-signals">
                      {r.evidence_store.consistency.issues.map((s, i) => (
                        <li key={i} className="is-warning">
                          <b>Contradiction identified</b>
                          {s}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="vc-muted">No contradictions between the collected evidence.</p>
                  )}
                  <h3 className="vc-subhead">Processing notices · {r.errors.length}</h3>
                  {r.errors.length ? (
                    <ul className="vc-signals">
                      {r.errors.map((e, i) => (
                        <li key={i} className="is-neutral">
                          <b>{label(e.code)}</b>
                          {e.message}
                          {e.file_id && <small> · {e.file_id}</small>}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="vc-muted">No non-blocking errors were reported.</p>
                  )}
                </section>
              </div>
              </>
            )}
            {tab === "letter" && (
              <div className="vc-letterwrap">
                {review && selected && (
                  <section className="vc-card vc-card-pad">
                    <SectionHeader title="Letter review" />
                    <LetterReview key={review.tasks.map((t) => t.id + t.version).join()} claimId={id} runId={selected} r={r} state={review} />
                  </section>
                )}
                <Notice tone={review?.aiLetterRequiresRevision ? "risk" : "warning"}>
                  <b>{review?.aiLetterRequiresRevision ? "AI draft requires revision." : "AI draft."}</b>{" "}
                  {review?.aiLetterRequiresRevision
                    ? "The human decision differs from the AI decision, so this original draft is inconsistent and must not be used as is."
                    : "A person must check this letter before it is sent to the policyholder. It is kept unchanged."}
                </Notice>
                <article className="vc-letter" lang={r.letter.language}>
                  <header>
                    <span>VeriClaim · Claims department</span>
                    <span>
                      Ref. <code>{claim.claim_id}</code> · Policy <code>{claim.policy_id}</code>
                    </span>
                  </header>
                  <p>{r.letter.text}</p>
                </article>
                <div className="vc-pagehead-actions">
                  <button
                    type="button"
                    className="vc-btn vc-btn-outline"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(r.letter.text);
                        setCopied(true);
                      } catch {
                        setCopied(false);
                      }
                    }}
                  >
                    {copied ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />} {copied ? "Copied" : "Copy letter"}
                  </button>
                  <a className="vc-btn vc-btn-outline" download={id + "-draft.txt"} href={"data:text/plain;charset=utf-8," + encodeURIComponent(r.letter.text)}>
                    <Download size={16} aria-hidden /> Download draft
                  </a>
                </div>
              </div>
            )}
            {tab === "history" && (
              <div className="vc-split">
                <section className="vc-card vc-card-pad">
                  <SectionHeader title="Stage timings" aside={<small>Total {r.timings_ms.total} ms</small>} />
                  {Object.keys(r.timings_ms).length > 1 ? (
                    <ul className="vc-timings">
                      {Object.entries(r.timings_ms)
                        .filter(([k]) => k !== "total")
                        .map(([k, v]) => (
                          <li key={k}>
                            <span>{label(k)}</span>
                            <i aria-hidden>
                              <em style={{ width: Math.max(1, (100 * (v ?? 0)) / Math.max(1, r.timings_ms.total)) + "%" }} />
                            </i>
                            <b>{v} ms</b>
                          </li>
                        ))}
                    </ul>
                  ) : (
                    <p className="vc-muted">This result reports only the total duration; per-stage timings are unavailable.</p>
                  )}
                </section>
                <section className="vc-card vc-card-pad">
                  <SectionHeader title="Analysis runs" count={runs.length} />
                  {runs.length ? (
                    <ol className="vc-timeline">
                      {runs.map((h, i) => (
                        <li key={h.id}>
                          <StatusBadge kind="processing" value={h.status} plain />
                          <time dateTime={h.createdAt}>{h.createdAt.replace("T", " ").slice(0, 16)}</time>
                          <small>{h.engineMode ?? "unknown engine"}{h.latencyMs != null ? " · " + h.latencyMs + " ms" : ""}</small>
                          {h.id === selected ? (
                            <b className="vc-small">{i === 0 ? "Latest · shown" : "Shown"}</b>
                          ) : (
                            <button type="button" className="vc-linkbtn" onClick={() => select(h.id)}>
                              {i === 0 ? "Show latest" : "Show this run"}
                            </button>
                          )}
                        </li>
                      ))}
                    </ol>
                  ) : (
                    <p className="vc-muted">No persisted runs.</p>
                  )}
                  {row.review && (
                    <>
                      <h3 className="vc-subhead">Reviewer decision</h3>
                      <KeyValues
                        items={[
                          ["Decision", <StatusBadge key="d" kind="review" value={row.review.decision} />],
                          ["Reviewer", row.review.reviewer],
                          ["Date", row.review.date.slice(0, 10)],
                        ]}
                      />
                    </>
                  )}
                </section>
              </div>
            )}
          </div>
        </>
      )}
      <Drawer open={!!evidence} onClose={() => setInspect(null)} eyebrow="Evidence inspector" title={evidence?.evidence_id}>
        {evidence && r && <EvidenceDetail evidence={evidence} result={r} row={row} onSelect={setInspect} />}
      </Drawer>
    </div>
  );
}
