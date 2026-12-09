"use client";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { Check, CircleDashed, CircleSlash, Loader2, RotateCw, X, Workflow, ArrowRight } from "lucide-react";
import { useAnalysisJob } from "@/hooks/use-analysis-job";
import type { StepName, StepStatus } from "@/lib/ai/types";
import { useHealth, useSuffix } from "../shared";
import { label } from "../model";
import { PageHeader, SectionHeader, KeyValues } from "../kit/page";
import { StatusBadge, statusLabel } from "../kit/status";
import { EmptyState, Notice } from "../kit/states";
import "../pages.css";

const phases: { name: string; steps: [StepName, string][] }[] = [
  { name: "Intake", steps: [["validation", "Checks the claim is complete and the files are allowed"]] },
  {
    name: "Extraction",
    steps: [
      ["form_agent", "Reads the claim form and the policy"],
      ["document_agent", "Reads repair quotes: amount, date, damaged zone"],
      ["image_agent", "Reads photos: damaged zone and severity"],
    ],
  },
  {
    name: "Reasoning",
    steps: [
      ["contract", "Finds the contract clauses that apply"],
      ["consistency", "Compares amounts, dates and zones across evidence"],
      ["fraud", "Scores risk signals from the contradictions found"],
      ["arbiter", "Decides from the EvidenceStore only"],
    ],
  },
  {
    name: "Output",
    steps: [
      ["citation_check", "Rejects statements whose evidence does not exist"],
      ["letter", "Drafts a letter for a human to check"],
    ],
  },
];

const icons: Record<StepStatus, React.ReactNode> = {
  done: <Check size={14} strokeWidth={2.6} />,
  running: <Loader2 size={14} className="vc-spin" />,
  failed: <X size={14} strokeWidth={2.6} />,
  skipped: <CircleSlash size={14} />,
  pending: <CircleDashed size={14} />,
};

function Ring({ percent }: { percent: number }) {
  const c = 2 * Math.PI * 34;
  return (
    <svg className="vc-ring" viewBox="0 0 80 80" role="img" aria-label={percent + "% complete"}>
      <circle cx="40" cy="40" r="34" />
      <circle cx="40" cy="40" r="34" strokeDasharray={c} strokeDashoffset={c * (1 - percent / 100)} />
      <text x="40" y="45" textAnchor="middle">
        {percent}%
      </text>
    </svg>
  );
}

export function Analysis() {
  const p = useSearchParams(),
    { id } = useParams<{ id: string }>(),
    health = useHealth(),
    suffix = useSuffix();
  const jobId = p.get("job");
  const { job, progress, error, resume } = useAnalysisJob(jobId, {
    interval: Number(p.get("interval")) || 500,
    deadline: Number(p.get("deadline")) || 20000,
  });
  const elapsed = job?.started_at
    ? (Date.parse(job.finished_at ?? new Date().toISOString()) - Date.parse(job.started_at)) / 1000
    : null;
  const steps = new Map(progress?.steps.map((s) => [s.name, s]));
  const maxMs = Math.max(1, ...(progress?.steps.map((s) => s.ms ?? 0) ?? [0]));
  const counts = (st: StepStatus) => progress?.steps.filter((s) => s.status === st).length ?? 0;
  const crumbs = [
    { label: "Claims", href: "/claims" + suffix },
    { label: id, href: "/claims/" + encodeURIComponent(id) + suffix },
    { label: "Analysis run" },
  ];
  if (!jobId)
    return (
      <div className="vc-page">
        <PageHeader crumbs={crumbs} title="Analysis run" />
        <section className="vc-card">
          <EmptyState
            icon={Workflow}
            title="No analysis job selected"
            action={
              <Link className="vc-btn vc-btn-primary vc-btn-sm" href={"/claims/new" + suffix}>
                Submit a claim
              </Link>
            }
          >
            Open this page from a submitted claim to follow its ten processing stages.
          </EmptyState>
        </section>
      </div>
    );
  return (
    <div className="vc-page">
      <PageHeader
        crumbs={crumbs}
        title="Analysis run"
        badges={<StatusBadge kind="processing" value={job?.status ?? "queued"} />}
        meta={
          <>
            <span>
              Job <code>{jobId}</code>
            </span>
            <span>
              Claim <code>{id}</code>
            </span>
          </>
        }
        actions={
          job?.status === "done" && (
            <Link className="vc-btn vc-btn-primary" href={"/claims/" + encodeURIComponent(id) + "?source=database"}>
              View decision <ArrowRight size={16} aria-hidden />
            </Link>
          )
        }
      />
      <section className="vc-card vc-runband" aria-label="Run summary">
        <Ring percent={progress?.percent ?? 0} />
        <div>
          <small>Current step</small>
          <b>{job?.status === "done" ? "Completed" : progress?.current_step ? label(progress.current_step) : job ? statusLabel("processing", job.status) : "Waiting for status"}</b>
        </div>
        <div>
          <small>Elapsed</small>
          <b>{elapsed != null ? elapsed.toFixed(1) + "s" : "—"}</b>
        </div>
        <div>
          <small>Stages</small>
          <b>
            {counts("done")}/{phases.reduce((n, ph) => n + ph.steps.length, 0)}
          </b>
          <span className="vc-muted">
            {counts("skipped")} skipped · {counts("failed")} failed
          </span>
        </div>
        <div>
          <small>AI engine</small>
          <b>
            <span className={"vc-dot is-" + (health.data ? (health.data.available ? "success" : "risk") : "neutral")}>
              <i aria-hidden />
              {health.data ? (health.data.available ? "Online" : "Offline") : "Checking"}
            </span>
          </b>
          <span className="vc-muted">{health.data ? `${label(health.data.mode)} mode` : "Checking…"}</span>
        </div>
      </section>
      {error && (
        <Notice tone="warning" icon={RotateCw}>
          <span role="alert">{error}</span>{" "}
          <button type="button" className="vc-btn vc-btn-outline vc-btn-sm" onClick={resume}>
            <RotateCw size={14} aria-hidden /> Resume checking
          </button>
        </Notice>
      )}
      {job?.error && (
        <Notice tone="risk" icon={X}>
          <b>{label(job.error.code)}.</b> {job.error.message}
          {job.error.file_id && ` (file ${job.error.file_id})`}
        </Notice>
      )}
      <div className="vc-split vc-split-wide">
        <section className="vc-card vc-card-pad" aria-labelledby="pipeline">
          <SectionHeader id="pipeline" title="Processing pipeline" aside={<small>Live from the engine · polled every {Number(p.get("interval")) || 500} ms</small>} />
          {phases.map((ph) => (
            <div key={ph.name} className="vc-phase">
              <h3 className="vc-subhead">{ph.name}</h3>
              <ol className="vc-pipeline">
                {ph.steps.map(([name, desc]) => {
                  const s = steps.get(name),
                    st: StepStatus = s?.status ?? "pending";
                  return (
                    <li key={name} className={"is-" + st}>
                      <i aria-hidden>{icons[st]}</i>
                      <div>
                        <b>{label(name)}</b>
                        <small>{desc}</small>
                      </div>
                      <span className="vc-pipebar" aria-hidden>
                        <em style={{ width: s?.ms ? Math.max(2, (100 * s.ms) / maxMs) + "%" : 0 }} />
                      </span>
                      <span className="vc-pipems">{s?.ms != null ? s.ms + " ms" : "—"}</span>
                      <StatusBadge kind="step" value={st} />
                    </li>
                  );
                })}
              </ol>
            </div>
          ))}
        </section>
        <section className="vc-card vc-card-pad">
          <SectionHeader title="Job details" />
          <KeyValues
            items={[
              ["Status", job ? statusLabel("processing", job.status) : "Waiting"],
              ["Created", job?.created_at.replace("T", " ").slice(0, 19) ?? "—"],
              ["Started", job?.started_at?.replace("T", " ").slice(0, 19) ?? "—"],
              ["Finished", job?.finished_at?.replace("T", " ").slice(0, 19) ?? "—"],
              ["Result", job?.result ? `${statusLabel("decision", job.result.decision)} · ${statusLabel("route", job.result.route)}` : "Pending"],
            ]}
          />
          {!job && !error && <p className="vc-muted vc-gap">Waiting for the first status response…</p>}
        </section>
      </div>
    </div>
  );
}
