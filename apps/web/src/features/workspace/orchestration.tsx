"use client";
import { useCan } from "@/features/auth/user-context";
import {
  ScanLine,
  Layers,
  BookOpen,
  ShieldAlert,
  Scale,
  FileCheck2,
} from "lucide-react";
import { useAnalysisJob } from "@/hooks/use-analysis-job";
import { link, type Row, label } from "./model";
import { Panel, TextLink } from "./kit/primitives";
const stages = [
  ["Intake", ScanLine, ["validation"], "Validation", "success"],
  ["Extraction", Layers, ["form_agent", "document_agent", "image_agent"], "Form · Docs · Images", "accent"],
  ["Contract", BookOpen, ["contract"], "Clause retrieval", "accent"],
  ["Risk check", ShieldAlert, ["consistency", "fraud"], "Consistency · Fraud", "primary"],
  ["Arbitration", Scale, ["arbiter"], "Decision arbiter", "accent"],
  ["Citations", FileCheck2, ["citation_check", "letter"], "Citations · Letter", "success"],
] as const;
const seconds = (ms: number) => (ms >= 1000 ? (ms / 1000).toFixed(1) + "s" : ms + "ms");
export default function Orchestration({ rows, suffix = "" }: { rows: Row[]; suffix?: string }) {
  const allowed = useCan();
  const latest = [...rows].sort((a, b) => b.updated.localeCompare(a.updated));
  const active = latest.find(
    (r) => r.jobId && ["queued", "running"].includes(r.status.toLowerCase()),
  );
  const row = active ?? latest.find((r) => r.progress);
  const poll = useAnalysisJob(active?.jobId ?? null);
  const progress =
    poll.job?.job_id === active?.jobId
      ? (poll.progress ?? row?.progress)
      : row?.progress;
  const summary = active ? "Active job" : row ? "Last recorded run" : "No active job";
  return (
    <Panel
      title="Live AI orchestration"
      className="vc-flow"
      status={
        <span className={"vc-live" + (active ? " is-active" : row ? " is-recorded" : "")}>
          <i aria-hidden />
          {summary}
          {row && " · " + row.claim.claim_id + " · " + label(poll.job?.status ?? row.status)}
        </span>
      }
      action={
        row?.jobId ? (
          <TextLink href={link(row) + "/analysis?job=" + encodeURIComponent(row.jobId)}>
            Inspect ten steps
          </TextLink>
        ) : allowed("claims:create") ? (
          <TextLink href={"/claims/new" + suffix}>Start analysis</TextLink>
        ) : undefined
      }
    >
      <ol>
        {stages.map(([name, Icon, keys, agents, tone]) => {
          const steps = progress?.steps.filter((s) =>
            keys.some((k) => k === s.name),
          );
          const states = steps?.map((s) => s.status) ?? [];
          const state = !states.length
            ? "Idle"
            : states.includes("failed")
              ? "Failed"
              : states.includes("running")
                ? "Running"
                : states.every((s) => s === "skipped")
                  ? "Skipped"
                  : states.every((s) => s === "done" || s === "skipped")
                    ? "Done"
                    : "Pending";
          const ms = steps?.reduce((n, s) => n + (s.ms ?? 0), 0) ?? 0;
          return (
            <li key={name} className={"is-" + state.toLowerCase()}>
              <i className={"tone-" + tone} aria-hidden>
                <Icon size={21} strokeWidth={1.8} />
              </i>
              <b>{name}</b>
              <strong>{ms ? seconds(ms) : "—"}</strong>
              <small>{agents}</small>
              <span className="vc-state">{state}</span>
            </li>
          );
        })}
      </ol>
      {poll.error && (
        <p role="status" className="vc-flow-error">
          {poll.error}{" "}
          <button type="button" className="vc-btn vc-btn-outline" onClick={poll.resume}>
            Resume
          </button>
        </p>
      )}
    </Panel>
  );
}
