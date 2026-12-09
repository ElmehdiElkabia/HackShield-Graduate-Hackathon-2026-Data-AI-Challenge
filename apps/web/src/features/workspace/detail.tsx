"use client";
import { useState } from "react";
import { useParams, useSearchParams } from "next/navigation";
import Link from "next/link";
import { useAnalysisJob } from "@/hooks/use-analysis-job";
import { Badge, Heading, State, useWorkspace } from "./shared";
import { label, money, link } from "./model";
import { EvidenceGraph } from "./graph";
const tabs = [
  "Overview",
  "Evidence",
  "Decision reasoning",
  "Fraud and consistency",
  "Decision letter",
  "Performance",
];
export function Detail({ graph = false }: { graph?: boolean }) {
  const { id } = useParams<{ id: string }>(),
    q = useWorkspace(),
    params = useSearchParams();
  const [tab, T] = useState(tabs[0]),
    [selected, S] = useState(""),
    [copied, C] = useState(false);
  if (!q.data) return <State error={q.error} />;
  const row = q.data.rows.find((r) => r.claim.claim_id === id);
  if (!row)
    return <State error={Error("Claim unavailable in this workspace.")} />;
  const { claim, result: r } = row;
  const suffix = params.get("source") === "database" ? "?source=database" : "";
  function focus(id: string) {
    T("Evidence");
    S(id);
    requestAnimationFrame(() => document.getElementById(id)?.focus());
  }
  return (
    <>
      <Heading
        title={claim.claim_id}
        sub={
          label(claim.incident.type) +
          " · " +
          claim.policy_id +
          " · " +
          claim.incident.date
        }
        action={
          <Link
            className="primary"
            href={link(row) + (graph ? "" : "/evidence") + suffix}
          >
            {graph ? "Claim details" : "Explore evidence"}
          </Link>
        }
      />
      <div className="line">
        <Badge value={row.status} />
        <Badge value={r?.decision ?? "pending"} />
        <Badge value={r?.route ?? "unrouted"} />
        <small>{r?.produced_by ?? "Awaiting result"}</small>
      </div>
      {!r ? (
        <section className="panel">
          Analysis result unavailable.{" "}
          {row.jobId && (
            <Link
              href={
                link(row) + "/analysis?job=" + encodeURIComponent(row.jobId)
              }
            >
              Check processing
            </Link>
          )}
        </section>
      ) : graph ? (
        <EvidenceGraph result={r} />
      ) : (
        <>
          <div className="stats detailstats">
            {[
              ["Eligible compensation", money(r.eligible_amount_eur)],
              ["Estimated amount", money(claim.estimated_amount_eur)],
              ["Fraud score", r.fraud_score],
              ["Confidence", Math.round(r.confidence * 100) + "%"],
              ["Processing time", r.timings_ms.total + " ms"],
            ].map(([k, v]) => (
              <article key={k}>
                <span>{k}</span>
                <strong>{v}</strong>
              </article>
            ))}
          </div>
          <div className="tabs">
            {tabs.map((t) => (
              <button key={t} aria-pressed={t === tab} onClick={() => T(t)}>
                {t}
              </button>
            ))}
          </div>
          <section className="panel">
            <h2>{tab}</h2>
            {tab === "Overview" && (
              <>
                <p>{claim.incident.description}</p>
                <h3>Decision explanation</h3>
                <p>{r.explanation}</p>
                <h3>Relevant clauses</h3>
                {r.evidence_store.evidences
                  .filter((e) => e.source_type === "contract")
                  .map((e) => (
                    <button
                      className="fact"
                      key={e.evidence_id}
                      onClick={() => focus(e.evidence_id)}
                    >
                      {e.source_ref} · {e.claim}
                    </button>
                  ))}
              </>
            )}
            {tab === "Evidence" && (
              <>
                <h3>Submitted files</h3>
                {!r.inputs.length && <p>No uploaded files.</p>}
                {r.inputs.map((f) => (
                  <div key={f.file_id} className="fact">
                    {row.originals?.includes(f.filename) ? (
                      <a
                        href={"/sample/" + encodeURIComponent(f.filename)}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {f.filename}
                      </a>
                    ) : (
                      f.filename
                    )}{" "}
                    · {f.file_id} · {label(f.status)}
                    <small>
                      {f.evidence_ids.join(", ") ||
                        "No extracted evidence linked"}
                    </small>
                  </div>
                ))}
                {!row.originals && (
                  <p>Original upload bytes are unavailable after submission.</p>
                )}
                {r.evidence_store.evidences.map((e) => (
                  <article
                    tabIndex={-1}
                    id={e.evidence_id}
                    className={
                      "fact " + (selected === e.evidence_id ? "selected" : "")
                    }
                    key={e.evidence_id}
                  >
                    <b>{e.evidence_id}</b>
                    <p>{e.claim}</p>
                    <small>
                      {e.source_ref} · {e.confidence * 100}% confidence
                    </small>
                    {e.attributes && (
                      <pre>{JSON.stringify(e.attributes, null, 2)}</pre>
                    )}
                  </article>
                ))}
              </>
            )}
            {tab === "Decision reasoning" && (
              <>
                <p>{r.citations.length} evidence references validated.</p>
                {r.assertions.map((a, i) => (
                  <article className="fact" key={i}>
                    <p>{a.statement}</p>
                    {a.evidence_ids.map((id) => (
                      <button key={id} onClick={() => focus(id)}>
                        {id}
                      </button>
                    ))}
                    {a.clause_ids.map((id) => (
                      <button
                        key={id}
                        onClick={() =>
                          focus(
                            r.evidence_store.evidences.find((e) =>
                              e.source_ref?.endsWith("#" + id),
                            )?.evidence_id ?? "",
                          )
                        }
                      >
                        {id}
                      </button>
                    ))}
                  </article>
                ))}
              </>
            )}
            {tab === "Fraud and consistency" && (
              <>
                <Badge value={r.fraud_risk} />
                <h3>Consistency · {r.evidence_store.consistency.status}</h3>
                {[
                  ...r.fraud_signals,
                  ...r.evidence_store.consistency.issues,
                  ...r.errors.map((e) => e.message),
                ].map((s, i) => (
                  <p key={i}>{s}</p>
                ))}
                <p>{r.explanation}</p>
              </>
            )}
            {tab === "Decision letter" && (
              <>
                <p>Draft · Human verification required</p>
                <blockquote>{r.letter.text}</blockquote>
                <button
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(r.letter.text);
                      C(true);
                    } catch {
                      C(false);
                    }
                  }}
                >
                  {copied ? "Copied" : "Copy letter"}
                </button>{" "}
                <a
                  className="more"
                  download={id + "-draft.txt"}
                  href={
                    "data:text/plain;charset=utf-8," +
                    encodeURIComponent(r.letter.text)
                  }
                >
                  Download draft
                </a>
              </>
            )}
            {tab === "Performance" && (
              <>
                <h3>Latency</h3>
                {Object.entries(r.timings_ms).map(([k, v]) => (
                  <div className="line" key={k}>
                    {label(k)}{" "}
                    <meter value={v} max={Math.max(1, r.timings_ms.total)} />{" "}
                    {v} ms
                  </div>
                ))}
                <h3>Analysis history</h3>
                {row.history.length ? (
                  row.history.map((h, i) => (
                    <p key={i}>
                      {h.date} · {h.status}
                    </p>
                  ))
                ) : (
                  <p>No persisted runs for this fixture.</p>
                )}
                {r.errors.map((e, i) => (
                  <p key={i}>{e.message}</p>
                ))}
              </>
            )}
          </section>
        </>
      )}
    </>
  );
}
export function Analysis() {
  const p = useSearchParams(),
    { id } = useParams<{ id: string }>();
  const jobId = p.get("job");
  const { job, progress, error, resume } = useAnalysisJob(jobId, {
    interval: Number(p.get("interval")) || 500,
    deadline: Number(p.get("deadline")) || 20000,
  });
  const elapsed = job?.started_at
    ? (Date.parse(job.finished_at ?? new Date().toISOString()) -
        Date.parse(job.started_at)) /
      1000
    : null;
  return (
    <>
      <Heading title="Analysis workspace" sub={id} />
      <section className="panel">
        <h2>{job ? label(job.status) : "Awaiting job status"}</h2>
        <p>{jobId ?? "Open an existing job or submit a claim."}</p>
        {progress && (
          <>
            <progress max={100} value={progress.percent} /> {progress.percent}%
            <p>
              {label(progress.current_step)} · {elapsed?.toFixed(1) ?? "—"} s
              elapsed
            </p>
            {progress.steps.map((s) => (
              <div className="fact line" key={s.name}>
                <b>{label(s.name)}</b>
                <Badge value={s.status} />
                {s.ms != null && s.ms + " ms"}
              </div>
            ))}
          </>
        )}
        {error && (
          <p role="alert">
            {error} <button onClick={resume}>Resume checking</button>
          </p>
        )}
        {job?.error && <p role="alert">{job.error.message}</p>}
        {job?.status === "done" && (
          <Link
            className="primary"
            href={"/claims/" + encodeURIComponent(id) + "?source=database"}
          >
            View decision
          </Link>
        )}
      </section>
    </>
  );
}
