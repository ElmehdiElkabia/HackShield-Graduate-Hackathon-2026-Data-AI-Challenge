"use client";
import { useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  CalendarDays,
  Database,
  ShieldCheck,
  Zap,
  FileSearch,
  UserRound,
} from "lucide-react";
import { useWorkspace, useHealth, Heading, State } from "./shared";
import { attention, measurements, percentage } from "./intelligence";
import Orchestration from "./orchestration";
import { SelectControl } from "./kit/primitives";
import { PerformanceHero } from "./dashboard/hero";
import { KpiCard, type Kpi } from "./dashboard/kpi";
import { AttentionTable } from "./dashboard/attention";
import { DecisionCoverage } from "./dashboard/coverage";
import { ActivityPanel, activityFrom } from "./dashboard/activity";
import "./overview.css";

const ranges = [
  ["all", "All dates"],
  ["7", "Last 7 days"],
  ["30", "Last 30 days"],
  ["90", "Last 90 days"],
] as const;
const sources = [
  ["auto", "Synthetic fixtures"],
  ["database", "Claims database"],
] as const;

export default function Overview() {
  const q = useWorkspace(),
    health = useHealth(),
    router = useRouter(),
    path = usePathname(),
    params = useSearchParams(),
    [days, setDays] = useState("all");
  const sourceParam = params.get("source") === "database" ? "database" : "auto";
  const header = (
    <Heading
      title="Claims intelligence"
      sub="Transparent decisions. Verifiable evidence."
      action={
        <div className="vc-controls">
          <SelectControl
            icon={Database}
            label="Data source"
            value={q.data?.source === "database" ? "database" : sourceParam}
            options={sources}
            onChange={(v) => router.replace(v === "database" ? path + "?source=database" : path)}
          />
          <SelectControl
            icon={CalendarDays}
            label="Date range"
            value={days}
            options={ranges}
            onChange={setDays}
          />
        </div>
      }
    />
  );
  if (!q.data)
    return (
      <div className="dash">
        {header}
        <State error={q.error} />
      </div>
    );
  const { source, rows: all } = q.data,
    fixture = source === "fixtures",
    suffix = fixture ? "" : "?source=database";
  const cutoff =
    days === "all" ? -Infinity : q.dataUpdatedAt - Number(days) * 86400000;
  const rows = all
    .filter((r) => Date.parse(r.updated) >= cutoff)
    .sort((a, b) => a.updated.localeCompare(b.updated));
  const queue = rows
    .flatMap((row) => {
      const issue = attention(row);
      return issue ? [{ row, ...issue }] : [];
    })
    .sort(
      (a, b) => a.rank - b.rank || a.row.updated.localeCompare(b.row.updated),
    );
  const m = measurements(rows),
    total = m.results.length,
    automated = m.results.filter((r) => r.route === "automatic").length;
  const trend = rows.flatMap((r) =>
    r.result
      ? [{ claim: r.claim.claim_id, seconds: r.result.timings_ms.total / 1000 }]
      : [],
  );
  const activity = activityFrom(all)
    .filter((e) => Date.parse(e.date) >= cutoff)
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 3);
  const awaiting = rows.filter(
    (r) =>
      !["APPROVE", "DECLINE"].includes(r.review?.decision ?? "") &&
      (r.result?.needs_human_review ||
        r.review?.decision === "ESCALATE" ||
        r.review?.decision === "REQUEST_INFORMATION"),
  );
  const fraudAwaiting = awaiting.filter(
    (r) => r.result?.route === "fraud_review" || r.review?.decision === "ESCALATE",
  ).length;
  const invalid = m.references - m.valid;
  const kpis: Kpi[] = [
    {
      title: "Automatic resolution",
      value: m.automatic,
      aside: total ? { text: `${automated} of ${total}`, tone: "success" } : undefined,
      caption: "Resolved without manual review",
      hint: "Share of analyzed claims routed automatically, with no human or fraud review.",
      icon: Zap,
      tone: "success",
    },
    {
      title: "Valid citations",
      value: m.citations,
      aside: m.references
        ? invalid
          ? { text: `${invalid} invalid`, tone: "risk" }
          : { text: "All verified", tone: "success" }
        : undefined,
      caption: `${m.references} assertion references checked`,
      hint: "Assertion evidence references that resolve to an entry in the claim's EvidenceStore.",
      icon: ShieldCheck,
      tone: "accent",
    },
    {
      title: "Claims analyzed",
      value: total,
      aside: rows.length ? { text: `of ${rows.length} claims`, tone: "neutral" } : undefined,
      caption: "Latest completed claim results",
      hint: "Claims in the selected range with a completed AI analysis result.",
      icon: FileSearch,
      tone: "primary",
    },
    {
      title: "Awaiting review",
      value: awaiting.length,
      aside: fraudAwaiting ? { text: `${fraudAwaiting} fraud`, tone: "risk" } : undefined,
      caption: "Human and fraud review queues",
      hint: "Claims routed to human or fraud review that have no final reviewer decision yet.",
      icon: UserRound,
      tone: "warning",
    },
  ];
  return (
    <div className="dash">
      {header}
      <PerformanceHero
        latency={m.latency}
        analyses={total}
        health={health.data}
        trend={trend}
        fixture={fixture}
        href={"/evaluation" + suffix}
      />
      <div className="vc-kpis">
        {kpis.map((k) => (
          <KpiCard key={k.title} kpi={k} />
        ))}
      </div>
      <div className="vc-row vc-row-a">
        <AttentionTable
          queue={queue}
          now={q.dataUpdatedAt}
          fixture={fixture}
          suffix={suffix}
        />
        <DecisionCoverage
          results={m.results}
          automatic={percentage(automated, total)}
          suffix={suffix}
        />
      </div>
      <div className="vc-row vc-row-b">
        <Orchestration rows={rows} suffix={suffix} />
        <ActivityPanel events={activity} fixture={fixture} suffix={suffix} />
      </div>
    </div>
  );
}
