"use client";
import Link from "next/link";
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
const stages = [
  ["Intake", ScanLine, ["validation"]],
  [
    "Multimodal extraction",
    Layers,
    ["form_agent", "document_agent", "image_agent"],
  ],
  ["Contract retrieval", BookOpen, ["contract"]],
  ["Risk & consistency", ShieldAlert, ["consistency", "fraud"]],
  ["Arbitration", Scale, ["arbiter"]],
  ["Citations & letter", FileCheck2, ["citation_check", "letter"]],
] as const;
export default function Orchestration({ rows }: { rows: Row[] }) {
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
  return (
    <section className="panel orchestration">
      <div className="sectionline">
        <h2>Live AI orchestration</h2>
        <small>
          {active ? "Active job" : row ? "Last recorded run" : "No active job"}
        </small>
      </div>
      <ol>
        {stages.map(([name, Icon, keys]) => {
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
          return (
            <li key={name}>
              <i className={state.toLowerCase()}>
                <Icon size={19} />
              </i>
              <b>{name}</b>
              <small>{state}</small>
            </li>
          );
        })}
      </ol>
      {row?.jobId && (
        <Link
          href={link(row) + "/analysis?job=" + encodeURIComponent(row.jobId)}
        >
          Inspect ten steps · {row.claim.claim_id} ·{" "}
          {label(poll.job?.status ?? row.status)}
        </Link>
      )}
      {poll.error && (
        <p role="status">
          {poll.error} <button onClick={poll.resume}>Resume</button>
        </p>
      )}
    </section>
  );
}
