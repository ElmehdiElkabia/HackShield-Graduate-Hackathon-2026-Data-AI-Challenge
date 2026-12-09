"use client";
import { useState } from "react";
import Link from "next/link";
import {
  Activity,
  ArrowUpRight,
  ArrowRight,
  Files,
  ShieldCheck,
  UsersRound,
  TrendingUp,
  CalendarDays,
  CheckCircle2,
  Clock3,
} from "lucide-react";
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
} from "recharts";
import { useWorkspace, useHealth, Heading, NewLink, State } from "./shared";
import { link, label } from "./model";
import { attention, measurements, percentage } from "./intelligence";
import Orchestration from "./orchestration";
import "./overview.css";
const distribution = [
  ["Covered", "var(--success)"],
  ["Human review", "var(--warning)"],
  ["Fraud review", "var(--risk)"],
  ["Not covered", "var(--muted-foreground)"],
] as const;
export default function Overview() {
  const q = useWorkspace(),
    health = useHealth(),
    [days, D] = useState("all");
  if (!q.data) return <State error={q.error} />;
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
    total = m.results.length;
  const trend = rows.flatMap((r) =>
    r.result
      ? [{ claim: r.claim.claim_id, seconds: r.result.timings_ms.total / 1000 }]
      : [],
  );
  const activity = all
    .flatMap((row) => {
      const events: { date: string; title: string; row: typeof row }[] = [];
      if (row.result || row.status.toLowerCase() === "failed")
        events.push({
          date: row.updated,
          title: row.result ? "Claim analysis completed" : "Analysis failed",
          row,
        });
      if (row.result?.needs_human_review)
        events.unshift({
          date: row.updated,
          title:
            row.result.route === "fraud_review"
              ? "Fraud review requested"
              : "Human review requested",
          row,
        });
      if (row.review)
        events.unshift({
          date: row.review.date,
          title: label(row.review.decision) + " · " + row.review.reviewer,
          row,
        });
      return events;
    })
    .filter((e) => Date.parse(e.date) >= cutoff)
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 5);
  const cards = [
    [
      "Automatic resolution",
      m.automatic,
      "Without manual review",
      TrendingUp,
      "green",
    ],
    [
      "Valid citations",
      m.citations,
      m.references + " assertion references",
      ShieldCheck,
      "blue",
    ],
    ["Claims analyzed", total, "Latest completed claim results", Files, "blue"],
    [
      "Awaiting review",
      rows.filter(
        (r) =>
          !["APPROVE", "DECLINE"].includes(r.review?.decision ?? "") &&
          (r.result?.needs_human_review ||
            r.review?.decision === "ESCALATE" ||
            r.review?.decision === "REQUEST_INFORMATION"),
      ).length,
      "Human and fraud queues",
      UsersRound,
      "amber",
    ],
  ] as const;
  return (
    <div className="command">
      <Heading
        title="Claims Intelligence"
        sub="One view of claims, evidence and decisions."
        action={
          <div className="command-actions">
            <label>
              <CalendarDays size={15} />
              <select
                aria-label="Date range"
                value={days}
                onChange={(e) => D(e.target.value)}
              >
                <option value="all">All dates</option>
                <option value="7">Last 7 days</option>
                <option value="30">Last 30 days</option>
                <option value="90">Last 90 days</option>
              </select>
            </label>
            <NewLink />
          </div>
        }
      />
      <section className="performance">
        <div>
          <h2>
            <Activity size={15} /> AI engine performance
          </h2>
          <div className="latency">
            <strong>
              {m.latency ?? "—"}
              {m.latency && <em>s</em>}
            </strong>
            <span>
              {health.data
                ? health.data.available
                  ? "● Online"
                  : "○ Offline"
                : "Checking"}
            </span>
          </div>
          <p>Average analysis latency</p>
        </div>
        <div className="trend">
          <small>
            {fixture
              ? "Synthetic fixture timings"
              : "Recorded analysis timings"}
          </small>
          {trend.length ? (
            <ResponsiveContainer width="100%" height={84}>
              <AreaChart
                data={trend}
                margin={{ top: 10, right: 7, bottom: 4, left: 0 }}
              >
                <CartesianGrid
                  vertical={false}
                  stroke="currentColor"
                  opacity={0.18}
                  strokeDasharray="3 4"
                />
                <XAxis dataKey="claim" hide />
                <YAxis
                  width={33}
                  tick={{ fill: "currentColor", fontSize: 10 }}
                  tickLine={false}
                  axisLine={false}
                  unit="s"
                  tickCount={3}
                />
                <Tooltip contentStyle={{ color: "var(--navy)" }} />
                <Area
                  dataKey="seconds"
                  stroke="var(--highlight)"
                  strokeWidth={2.5}
                  fill="var(--highlight)"
                  fillOpacity={0.15}
                  dot={{ r: 3 }}
                  isAnimationActive={false}
                />
              </AreaChart>
            </ResponsiveContainer>
          ) : (
            <p>No timings in this range.</p>
          )}
        </div>
        <Link href={"/evaluation" + suffix}>
          Evaluation <ArrowUpRight size={15} />
        </Link>
      </section>
      <div className="command-kpis">
        {cards.map(([name, v, caption, Icon, color]) => (
          <article key={name}>
            <i className={color}>
              <Icon size={20} />
            </i>
            <div>
              <small>{name}</small>
              <strong>{v}</strong>
            </div>
            <p>{caption}</p>
          </article>
        ))}
      </div>
      <div className="command-grid">
        <section className="panel attention">
          <div className="sectionline">
            <h2>
              Needs attention <sup>{queue.length}</sup>
            </h2>
            <Link href={"/claims" + suffix}>All claims →</Link>
          </div>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  {[
                    "Priority",
                    "Claim / investigation",
                    "Reviewer",
                    "Elapsed",
                    "Action",
                  ].map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {queue.map(({ row, reason, priority, action }) => (
                  <tr key={row.claim.claim_id}>
                    <td>
                      <span
                        className={
                          "badge " +
                          (priority === "High" ? "high" : "human_review")
                        }
                      >
                        {priority}
                      </span>
                    </td>
                    <td>
                      <b>{row.claim.claim_id}</b>
                      <small>{reason}</small>
                    </td>
                    <td>Unassigned</td>
                    <td>
                      {fixture
                        ? "—"
                        : Math.max(
                            0,
                            Math.floor(
                              (q.dataUpdatedAt - Date.parse(row.updated)) / 60000,
                            ),
                          ) + "m"}
                    </td>
                    <td>
                      <Link href={link(row) + suffix}>
                        {action} <ArrowRight size={12} />
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!queue.length && <p>No investigations in this range.</p>}
          </div>
        </section>
        <section className="panel">
          <h2>Decision distribution</h2>
          <div className="stack" aria-hidden>
            {distribution.map(([name, color], i) => (
              <i key={name} style={{ background: color, flex: m.counts[i] }} />
            ))}
          </div>
          {distribution.map(([name, color], i) => (
            <div className="distrow" key={name}>
              <i style={{ background: color }} />
              {name}
              <b>{m.counts[i]}</b>
              <small>{percentage(m.counts[i], total)}</small>
              <span>
                <em
                  style={{
                    background: color,
                    width: percentage(m.counts[i], total),
                  }}
                />
              </span>
            </div>
          ))}
        </section>
        <Orchestration rows={rows} />
        <section className="panel">
          <div className="sectionline">
            <h2>Recent analysis activity</h2>
            <Clock3 size={15} />
          </div>
          {activity.map((a, i) => (
            <Link className="event" key={i} href={link(a.row) + suffix}>
              <i>
                {a.title.includes("completed") ? (
                  <CheckCircle2 size={16} />
                ) : (
                  <Activity size={16} />
                )}
              </i>
              <span>
                <b>{a.title}</b>
                <small>
                  {a.row.claim.claim_id} ·{" "}
                  {fixture ? "Fixture" : a.date.slice(0, 10)}
                </small>
              </span>
            </Link>
          ))}
          {!activity.length && <p>No recorded activity in this range.</p>}
        </section>
      </div>
    </div>
  );
}
