"use client";
import { comparableRuns } from "@/lib/evaluation/compare";
import { useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Scatter, ScatterChart, Tooltip, XAxis, YAxis, ZAxis } from "recharts";
import { Check, Download, FlaskConical, Gauge, Minus, Play, ShieldQuestion, Upload, X } from "lucide-react";
import type { getBenchmark, listBenchmarks, listDatasets } from "@/lib/evaluation/runner";
import type { listStressTests } from "@/lib/evaluation/stress";
import type { humanAgreement } from "@/lib/evaluation/human";
import type { Rate } from "@/lib/evaluation/metrics";
import { useCan } from "@/features/auth/user-context";
import { ApiError, api, sendJson } from "../claims-api";
import { State } from "../shared";
import { label } from "../model";
import { PageHeader, SectionHeader } from "../kit/page";
import { SelectControl } from "../kit/primitives";
import { Tabs } from "../kit/controls";
import { StatusBadge } from "../kit/status";
import { EmptyState, Notice } from "../kit/states";
import "../pages.css";

/* Evaluation laboratory: benchmark runs of labelled synthetic datasets through the normal analysis
   pipeline, stress tests, and human-vs-AI agreement. Every number shows its sample size, and mock
   runs are labelled as workflow validation, never as AI accuracy. */

type Datasets = { datasets: Awaited<ReturnType<typeof listDatasets>>; limits: { maxCases: number; maxBytes: number } };
type RunSummary = Awaited<ReturnType<typeof listBenchmarks>>[number];
type Benchmark = Awaited<ReturnType<typeof getBenchmark>>;
type StressList = { tests: Awaited<ReturnType<typeof listStressTests>>; perturbations: Record<string, { label: string; expected: string | null }> };
type Agreement = Awaited<ReturnType<typeof humanAgreement>>;
type Metrics = NonNullable<RunSummary["metrics"]>;

const TABS = [
  ["overview", "Overview"],
  ["runs", "Benchmark runs"],
  ["decision", "Decision and routing"],
  ["fraud", "Fraud evaluation"],
  ["evidence", "Evidence quality"],
  ["performance", "Performance"],
  ["stress", "Stress testing"],
  ["agreement", "Human-vs-AI agreement"],
  ["reports", "Reports"],
] as const;
type Tab = (typeof TABS)[number][0];
const ACTIVE = ["QUEUED", "RUNNING"];
const axis = { fontSize: 12, fill: "#64748b" };
const when = (iso: string | null) => (iso ? iso.replace("T", " ").slice(0, 16) : "—");
const ms = (v: number | null | undefined) => (v == null ? "—" : v >= 10_000 ? (v / 1000).toFixed(1) + " s" : v + " ms");

/** "75% (3 / 4)"; a rate with no denominator is "not measured", never 0%. */
function pct(r: Rate | undefined) {
  if (!r || r.value == null) return "Not measured";
  return `${Math.round(r.value * 1000) / 10}% (${r.n} / ${r.d})`;
}
const tone = (r: Rate | undefined, good = 1) => (!r || r.value == null ? "neutral" : r.value >= good ? "success" : "warning");

const provenanceText: Record<string, { label: string; tone: string; note: string }> = {
  MOCK: { label: "Mock engine", tone: "is-warning", note: "Workflow validation only. Results are fixtures, not AI accuracy." },
  UNKNOWN: { label: "Provenance unconfirmed", tone: "is-neutral", note: "AI_ENGINE_MODE=live is not proof of live inference." },
  LIVE_CONFIRMED: { label: "Live inference (confirmed)", tone: "is-success", note: "Confirmed by the engine provenance mechanism." },
};
const runTone: Record<string, string> = { QUEUED: "is-neutral", RUNNING: "is-accent", PENDING: "is-neutral", SUCCEEDED: "is-success", COMPLETED: "is-success", PARTIAL: "is-warning", FAILED: "is-risk" };

function Provenance({ p }: { p: string }) {
  const t = provenanceText[p] ?? provenanceText.UNKNOWN;
  return (
    <span className={"vc-badge " + t.tone} title={t.note}>
      {t.label}
    </span>
  );
}
const RunStatus = ({ s }: { s: string }) => <span className={"vc-badge " + (runTone[s] ?? "is-neutral")}>{label(s.toLowerCase())}</span>;

function Mark({ ok }: { ok: boolean | null }) {
  return ok == null ? (
    <span className="vc-mark is-na" aria-label="Not available">
      <Minus size={13} />
    </span>
  ) : ok ? (
    <span className="vc-mark is-ok" aria-label="Matches">
      <Check size={13} strokeWidth={2.6} />
    </span>
  ) : (
    <span className="vc-mark is-bad" aria-label="Differs">
      <X size={13} strokeWidth={2.6} />
    </span>
  );
}

function Metric({ title, value, sub, tone = "neutral" }: { title: string; value: string; sub: string; tone?: string }) {
  return (
    <div className={"vc-metric is-" + tone}>
      <small>{title}</small>
      <b>{value}</b>
      <span>{sub}</span>
    </div>
  );
}

function Unavailable({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="vc-card vc-card-pad">
      <SectionHeader title={title} aside={<span className="vc-badge is-neutral">Not measured</span>} />
      <EmptyState icon={ShieldQuestion} title="No data for this metric" compact>
        {children}
      </EmptyState>
    </section>
  );
}

/** Rows: expected class; columns: actual class (plus "failed"). Diagonal = correct. */
function Confusion({ title, c, caption }: { title: string; c: { rows: string[]; columns: string[]; matrix: number[][]; n: number }; caption: string }) {
  return (
    <section className="vc-card vc-card-pad">
      <SectionHeader title={title} aside={<small>{c.n} cases</small>} />
      <div className="vc-tablescroll">
        <table className="vc-grid vc-confusion">
          <caption className="vc-muted vc-small">{caption}</caption>
          <thead>
            <tr>
              <th scope="col">Expected ↓ / actual →</th>
              {c.columns.map((col) => (
                <th key={col} scope="col" className="is-num">
                  {label(col)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {c.rows.map((row, i) => (
              <tr key={row}>
                <th scope="row">{label(row)}</th>
                {c.matrix[i].map((v, j) => (
                  <td key={j} className={"is-num" + (c.columns[j] === row && v ? " is-diag" : v ? (c.columns[j] === "failed" ? " is-failed" : " is-off") : "")}>
                    {v}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function RateTable({ rows }: { rows: [string, Rate | undefined][] }) {
  return (
    <div className="vc-tablescroll">
    <table className="vc-grid">
      <thead>
        <tr>
          <th scope="col">Metric</th>
          <th scope="col" className="is-num">
            Value (n / denominator)
          </th>
          <th scope="col">Denominator</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([name, r]) => (
          <tr key={name}>
            <th scope="row">{name}</th>
            <td className="is-num">{pct(r)}</td>
            <td className="vc-muted vc-small">{r?.basis ?? "—"}</td>
          </tr>
        ))}
      </tbody>
    </table>
    </div>
  );
}

/* --------------------------------------------------------------------- data */

function useDatasets() {
  return useQuery({ queryKey: ["evaluation", "datasets"], queryFn: () => api<Datasets>("/api/evaluation/datasets"), retry: false });
}
function useRuns() {
  return useQuery({
    queryKey: ["evaluation", "runs"],
    queryFn: () => api<{ runs: RunSummary[] }>("/api/evaluation/benchmarks"),
    refetchInterval: (q) => (q.state.data?.runs.some((r) => ACTIVE.includes(r.status)) ? 1000 : false),
    retry: false,
  });
}
function useRun(id: string | null) {
  return useQuery({
    enabled: !!id,
    queryKey: ["evaluation", "run", id],
    queryFn: () => api<Benchmark>("/api/evaluation/benchmarks/" + id),
    refetchInterval: (q) => (q.state.data && ACTIVE.includes(q.state.data.run.status) ? 1000 : false),
    retry: false,
  });
}
function useStress() {
  return useQuery({
    queryKey: ["evaluation", "stress"],
    queryFn: () => api<StressList>("/api/evaluation/stress-tests"),
    refetchInterval: (q) => (q.state.data?.tests.some((t) => ACTIVE.includes(t.status)) ? 1000 : false),
    retry: false,
  });
}
function useAgreement(enabled: boolean) {
  return useQuery({ enabled, queryKey: ["evaluation", "agreement"], queryFn: () => api<Agreement>("/api/evaluation/agreement"), retry: false });
}

/* --------------------------------------------------------------------- page */

export function Evaluation() {
  const router = useRouter(),
    path = usePathname(),
    params = useSearchParams();
  const tab = (TABS.find(([t]) => t === params.get("tab"))?.[0] ?? "overview") as Tab;
  const datasets = useDatasets(),
    runs = useRuns();
  const selectedId = params.get("run") ?? runs.data?.runs[0]?.id ?? null;
  const run = useRun(selectedId);
  const agreement = useAgreement(tab === "agreement");
  const setParam = (k: string, v: string | null) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    router.replace(path + (next.size ? "?" + next : ""), { scroll: false });
  };
  if (!datasets.data || !runs.data) return <State error={datasets.error ?? runs.error} />;
  const b = run.data;
  const m = b?.run.metrics ?? null;
  return (
    <div className="vc-page">
      <PageHeader
        crumbs={[{ label: "Workspace" }, { label: "Evaluation" }]}
        title="Evaluation laboratory"
        sub="Benchmark labelled synthetic datasets through the normal analysis pipeline, stress-test it, and compare AI decisions with human reviews."
        actions={
          runs.data.runs.length ? (
            <SelectControl
              icon={FlaskConical}
              label="Benchmark run"
              value={selectedId ?? ""}
              onChange={(v) => setParam("run", v)}
              options={runs.data.runs.map((r) => [r.id, `${when(r.createdAt)} · ${r.dataset.name} · ${r.caseIds.length} case${r.caseIds.length === 1 ? "" : "s"} · ${provenanceText[r.provenance]?.label}`])}
            />
          ) : undefined
        }
      />
      {b && (
        <Notice tone={b.run.provenance === "LIVE_CONFIRMED" ? "accent" : "warning"} icon={FlaskConical}>
          <b>{provenanceText[b.run.provenance]?.label}.</b> {provenanceText[b.run.provenance]?.note} Dataset <code>{b.run.dataset.key}</code> version{" "}
          <code>{b.run.dataset.version}</code> ({label(b.run.dataset.split.toLowerCase())}).
        </Notice>
      )}
      <Tabs<Tab> label="Evaluation sections" value={tab} onChange={(t) => setParam("tab", t === "overview" ? null : t)} items={TABS.map(([value, l]) => ({ value, label: l }))} />
      <div role="tabpanel" aria-label={tab} className="vc-tabpanel vc-colstack">
        {tab === "runs" ? (
          <RunsTab datasets={datasets.data} runs={runs.data.runs} selected={selectedId} onSelect={(id) => setParam("run", id)} />
        ) : tab === "stress" ? (
          <StressTab datasets={datasets.data} />
        ) : tab === "agreement" ? (
          agreement.data ? <AgreementTab a={agreement.data} /> : <State error={agreement.error} />
        ) : tab === "reports" ? (
          <ReportsTab b={b ?? null} datasets={datasets.data} />
        ) : !selectedId ? (
          <EmptyState icon={FlaskConical} title="No benchmark has been run">
            Open <b>Benchmark runs</b> to run the official synthetic dataset. Mock runs validate the workflow; they do not measure AI accuracy.
          </EmptyState>
        ) : !b ? (
          <State error={run.error} />
        ) : !m ? (
          <Progress b={b} />
        ) : tab === "overview" ? (
          <OverviewTab b={b} m={m} />
        ) : tab === "decision" ? (
          <DecisionTab m={m} />
        ) : tab === "fraud" ? (
          <FraudTab m={m} />
        ) : tab === "evidence" ? (
          <EvidenceTab b={b} m={m} />
        ) : (
          <PerformanceTab b={b} m={m} />
        )}
      </div>
    </div>
  );
}

function Progress({ b }: { b: Benchmark }) {
  const p = b.run.progress;
  return (
    <section className="vc-card vc-card-pad">
      <SectionHeader title={ACTIVE.includes(b.run.status) ? "Benchmark in progress" : "Benchmark without metrics"} aside={<RunStatus s={b.run.status} />} />
      <progress className="vc-evalprogress" max={p?.total || 1} value={p?.done ?? 0} aria-label="Cases finished" />
      <p className="vc-muted vc-small">
        {p?.done ?? 0} of {p?.total ?? 0} cases finished. Metrics are computed when every case has finished; finished case results are already saved.
      </p>
      <CaseTable b={b} />
    </section>
  );
}

/* ----------------------------------------------------------------- overview */

function OverviewTab({ b, m }: { b: Benchmark; m: Metrics }) {
  const prev = b.previous?.metrics ?? null;
  const comparable = !!b.previous && comparableRuns(b.run, b.previous);
  const delta = (cur: Rate, old: Rate | undefined) =>
    !comparable || cur.value == null || old?.value == null ? "—" : `${cur.value >= old.value ? "+" : ""}${Math.round((cur.value - old.value) * 1000) / 10} pts`;
  const compare: [string, Rate, Rate | undefined][] = [
    ["Decision accuracy", m.decision.accuracy, prev?.decision.accuracy],
    ["Routing accuracy", m.routing.accuracy, prev?.routing.accuracy],
    ["Fraud risk level", m.fraud.riskAccuracy, prev?.fraud.riskAccuracy],
    ["Required clause retrieval", m.evidence.requiredClauseRetrieval, prev?.evidence.requiredClauseRetrieval],
    ["Success rate", m.execution.successRate, prev?.execution.successRate],
  ];
  return (
    <>
      <section className="vc-card vc-metrics" aria-label="Summary">
        <Metric title="Cases" value={`${m.counts.succeeded} / ${m.counts.total}`} sub={`${m.counts.failed} failed`} tone={m.counts.failed ? "warning" : "success"} />
        <Metric title="Decision accuracy" value={pct(m.decision.accuracy)} sub="Failed cases count as wrong" tone={tone(m.decision.accuracy)} />
        <Metric title="Routing accuracy" value={pct(m.routing.accuracy)} sub="Automatic, human or fraud" tone={tone(m.routing.accuracy)} />
        <Metric title="Required clauses" value={pct(m.evidence.requiredClauseRetrieval)} sub="Expected clauses cited" tone={tone(m.evidence.requiredClauseRetrieval)} />
        <Metric
          title="Decisions without valid citation"
          value={pct(m.evidence.decisionsWithoutValidCitation)}
          sub="Target 0%"
          tone={m.evidence.decisionsWithoutValidCitation.value == null ? "neutral" : m.evidence.decisionsWithoutValidCitation.value === 0 ? "success" : "warning"}
        />
        <Metric title="Median end-to-end" value={ms(m.performance.endToEnd.median)} sub={b.run.provenance === "MOCK" ? "Mock pipeline, not inference" : `${m.performance.endToEnd.n} cases`} />
      </section>
      <section className="vc-card">
        <div className="vc-card-pad vc-pad-b0">
          <SectionHeader title="Expected vs actual" count={b.cases.length} aside={<RunStatus s={b.run.status} />} />
        </div>
        <CaseTable b={b} />
      </section>
      <div className="vc-evalgrid">
        <section className="vc-card vc-card-pad">
          <SectionHeader title="Compared with the previous run" aside={b.previous ? <small>{when(b.previous.createdAt)}</small> : null} />
          {b.previous ? (
            <>
              {b.previous.provenance !== b.run.provenance && <Notice tone="warning">The previous run has different provenance. Changes are unavailable.</Notice>}
              <div className="vc-tablescroll">
              <table className="vc-grid">
                <thead>
                  <tr>
                    <th scope="col">Metric</th>
                    <th scope="col" className="is-num">
                      This run
                    </th>
                    <th scope="col" className="is-num">
                      Previous
                    </th>
                    <th scope="col" className="is-num">
                      Change
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {compare.map(([name, cur, old]) => (
                    <tr key={name}>
                      <th scope="row">{name}</th>
                      <td className="is-num">{pct(cur)}</td>
                      <td className="is-num">{pct(old)}</td>
                      <td className="is-num">{delta(cur, old)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
              {!comparable && b.previous.provenance === b.run.provenance && <p className="vc-muted vc-small">Changes require matching case sets and confirmed provenance.</p>}
            </>
          ) : (
            <p className="vc-muted">This is the first run of this dataset version.</p>
          )}
        </section>
        <section className="vc-card vc-card-pad">
          <SectionHeader title="Limitations" count={b.run.limitations.length} />
          <ul className="vc-signals">
            {b.run.limitations.map((l) => (
              <li key={l} className="is-neutral">
                {l}
              </li>
            ))}
          </ul>
        </section>
      </div>
    </>
  );
}

function CaseTable({ b }: { b: Benchmark }) {
  return (
    <div className="vc-tablescroll">
      <table className="vc-grid vc-evaltable">
        <thead>
          <tr>
            <th scope="col">Case</th>
            <th scope="col">Status</th>
            <th scope="col">Expected decision</th>
            <th scope="col">Actual decision</th>
            <th scope="col">Expected route</th>
            <th scope="col">Actual route</th>
            <th scope="col">Risk</th>
            <th scope="col">Required clauses</th>
            <th scope="col" className="is-num">
              End-to-end
            </th>
          </tr>
        </thead>
        <tbody>
          {b.cases.map((c) => {
            const o = c.outcome && "actual" in c.outcome ? c.outcome : null;
            return (
              <tr key={c.caseId}>
                <td className="vc-idcell">
                  <span className="vc-mono">{c.caseId}</span>
                  {c.claimReference && (
                    <>
                      <br />
                      <Link className="vc-link vc-mono vc-small" href={"/claims/" + encodeURIComponent(c.claimReference)}>
                        {c.claimReference}
                      </Link>
                    </>
                  )}
                </td>
                <td>
                  <RunStatus s={c.status} />
                  {c.errorCode && (
                    <small className="vc-null" title={c.errorMessage ?? undefined}>
                      {" "}
                      {label(c.errorCode)}
                    </small>
                  )}
                </td>
                <td>
                  <StatusBadge kind="decision" value={c.expected.coverage_decision} plain />
                </td>
                <td>
                  <span className="vc-cmp">
                    <Mark ok={o ? o.decisionCorrect : c.status === "FAILED" ? false : null} />
                    {o ? <StatusBadge kind="decision" value={o.actual.decision} plain /> : <span className="vc-null">No result</span>}
                  </span>
                </td>
                <td>
                  <StatusBadge kind="route" value={c.expected.route} plain short />
                </td>
                <td>
                  <span className="vc-cmp">
                    <Mark ok={o ? o.routeCorrect : c.status === "FAILED" ? false : null} />
                    {o ? <StatusBadge kind="route" value={o.actual.route} plain short /> : <span className="vc-null">—</span>}
                  </span>
                </td>
                <td>
                  <span className="vc-cmp">
                    <Mark ok={o ? o.riskCorrect : null} />
                    {o ? label(o.actual.fraud_risk) : "—"}
                    <small className="vc-null">exp. {c.expected.fraud_risk}</small>
                  </span>
                </td>
                <td>
                  <span className="vc-chiprow">
                    {c.expected.required_citations.map((cl) => {
                      const missing = !o || o.requiredClauses.missing.includes(cl);
                      return (
                        <span key={cl} className={"vc-clausetag" + (missing ? " is-missing" : "")} title={missing ? "Not cited" : "Cited"}>
                          {cl}
                        </span>
                      );
                    })}
                  </span>
                </td>
                <td className="is-num">{ms(c.wallMs)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/* ---------------------------------------------------------- decision/routing */

function DecisionTab({ m }: { m: Metrics }) {
  const chart = [
    { metric: "Decision", value: m.decision.accuracy.value },
    { metric: "Route", value: m.routing.accuracy.value },
    { metric: "Fraud risk", value: m.fraud.riskAccuracy.value },
  ].map((x) => ({ ...x, value: x.value == null ? null : Math.round(x.value * 100) }));
  return (
    <>
      <section className="vc-card vc-metrics">
        <Metric title="Decision: correct" value={String(m.decision.correct)} sub={`${m.decision.incorrect} incorrect · ${m.decision.unavailable} failed`} />
        <Metric title="Decision accuracy (completed)" value={pct(m.decision.accuracyCompleted)} sub="Excludes failed cases" tone={tone(m.decision.accuracyCompleted)} />
        <Metric title="Abstention rate" value={pct(m.decision.abstentionRate)} sub="Undetermined decisions" />
        <Metric title="Routing: correct" value={String(m.routing.correct)} sub={`${m.routing.incorrect} incorrect · ${m.routing.unavailable} failed`} />
        <Metric title="Review rate" value={pct(m.routing.reviewRate)} sub="Sent to a human or fraud reviewer" />
      </section>
      <div className="vc-evalgrid">
        <Confusion title="Coverage decision" c={m.decision.confusion} caption="Rows are expected decisions, columns are actual decisions. Failed cases are shown, not dropped." />
        <Confusion title="Review route" c={m.routing.confusion} caption="Rows are expected routes, columns are actual routes." />
        <section className="vc-card vc-card-pad">
          <SectionHeader title="Precision and recall per route" />
          <div className="vc-tablescroll">
          <table className="vc-grid">
            <thead>
              <tr>
                <th scope="col">Route</th>
                <th scope="col" className="is-num">
                  Precision
                </th>
                <th scope="col" className="is-num">
                  Recall
                </th>
              </tr>
            </thead>
            <tbody>
              {m.routing.perRoute.map((r) => (
                <tr key={r.route}>
                  <th scope="row">{label(r.route)}</th>
                  <td className="is-num" title={r.precision.basis}>
                    {pct(r.precision)}
                  </td>
                  <td className="is-num" title={r.recall.basis}>
                    {pct(r.recall)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
          <p className="vc-muted vc-small">Automatic-route precision is the share of automatic decisions that were expected to be automatic.</p>
        </section>
        <section className="vc-card vc-card-pad">
          <SectionHeader title="Accuracy by dimension" aside={<small>{m.counts.total} cases</small>} />
          <div className="vc-chart" role="img" aria-label={chart.map((a) => `${a.metric} ${a.value ?? "not measured"}%`).join(", ")}>
            <ResponsiveContainer width="100%" height={180}>
              <BarChart data={chart} layout="vertical" margin={{ left: 8, right: 24, top: 4, bottom: 4 }}>
                <CartesianGrid horizontal={false} stroke="#e2e8f0" />
                <XAxis type="number" domain={[0, 100]} tick={axis} tickFormatter={(v) => v + "%"} axisLine={false} tickLine={false} />
                <YAxis type="category" dataKey="metric" tick={axis} width={90} axisLine={false} tickLine={false} />
                <Tooltip formatter={(v) => [v + "%", "Accuracy over all cases"]} cursor={{ fill: "#f1f5f9" }} />
                <Bar dataKey="value" radius={[0, 6, 6, 0]} barSize={18}>
                  {chart.map((a) => (
                    <Cell key={a.metric} fill={a.value === 100 ? "#16a34a" : "#d97706"} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>
      </div>
    </>
  );
}

/* --------------------------------------------------------------------- fraud */

function FraudTab({ m }: { m: Metrics }) {
  const f = m.fraud;
  const r = f.routing;
  const points = f.scores.map((s, i) => ({ ...s, x: i + 1 }));
  return (
    <>
      <Notice tone="warning">
        <b>Routing labels are not verified fraud.</b> {r.basis} A case such as CLM-SYN-003 is expected to be investigated; it is not proven fraud.
      </Notice>
      <section className="vc-card vc-metrics">
        <Metric title="Fraud-review precision" value={pct(r.precision)} sub="Routed to fraud review, expected there" tone={tone(r.precision)} />
        <Metric title="Fraud-review recall" value={pct(r.recall)} sub="Expected fraud review, routed there" tone={tone(r.recall)} />
        <Metric title="F1" value={r.f1 == null ? "Not measured" : (Math.round(r.f1 * 1000) / 1000).toString()} sub="Harmonic mean of the two" />
        <Metric title="Fraud risk level" value={pct(f.riskAccuracy)} sub="Expected low / medium / high" tone={tone(f.riskAccuracy)} />
      </section>
      <div className="vc-evalgrid">
        <section className="vc-card vc-card-pad">
          <SectionHeader title="Fraud-review routing confusion" />
          <table className="vc-grid vc-confusion">
            <thead>
              <tr>
                <th scope="col">Expected ↓ / routed →</th>
                <th scope="col" className="is-num">
                  Fraud review
                </th>
                <th scope="col" className="is-num">
                  Other route
                </th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row">Fraud review</th>
                <td className={"is-num" + (r.tp ? " is-diag" : "")}>{r.tp} TP</td>
                <td className={"is-num" + (r.fn ? " is-off" : "")}>{r.fn} FN</td>
              </tr>
              <tr>
                <th scope="row">Other route</th>
                <td className={"is-num" + (r.fp ? " is-off" : "")}>{r.fp} FP</td>
                <td className={"is-num" + (r.tn ? " is-diag" : "")}>{r.tn} TN</td>
              </tr>
            </tbody>
          </table>
          <p className="vc-small">
            False positives: {r.falsePositives.join(", ") || "none"} · False negatives: {r.falseNegatives.join(", ") || "none"}
            {r.excludedFailed.length > 0 && <> · Failed, not counted as TN: {r.excludedFailed.join(", ")}</>}
          </p>
        </section>
        {f.verified.available ? (
          <section className="vc-card vc-card-pad">
            <SectionHeader title="Against verified fraud labels" />
            <RateTable
              rows={[
                ["Precision", f.verified.precision],
                ["Recall", f.verified.recall],
              ]}
            />
          </section>
        ) : (
          <Unavailable title="Fraud detection accuracy">{f.verified.reason}</Unavailable>
        )}
        <section className="vc-card vc-card-pad">
          <SectionHeader title="Fraud score distribution" aside={<small>{points.length} completed cases</small>} />
          {points.length ? (
            <div className="vc-chart" role="img" aria-label={points.map((p) => `${p.caseId} score ${p.score} routed ${p.route}`).join(", ")}>
              <ResponsiveContainer width="100%" height={220}>
                <ScatterChart margin={{ left: 0, right: 16, top: 8, bottom: 4 }}>
                  <CartesianGrid stroke="#e2e8f0" />
                  <XAxis
                    type="number"
                    dataKey="x"
                    tick={axis}
                    axisLine={false}
                    tickLine={false}
                    tickFormatter={(v) => points[v - 1]?.caseId.replace("CLM-", "") ?? ""}
                    domain={[0.5, points.length + 0.5]}
                    ticks={points.map((p) => p.x)}
                  />
                  <YAxis type="number" dataKey="score" domain={[0, 1]} tick={axis} axisLine={false} tickLine={false} width={36} />
                  <ZAxis range={[90, 90]} />
                  <Tooltip formatter={(v, n) => [v, n === "score" ? "Fraud score" : n]} labelFormatter={() => ""} />
                  <Scatter data={points}>
                    {points.map((p) => (
                      <Cell key={p.caseId} fill={p.route === "fraud_review" ? "#dc2626" : "#2563eb"} stroke={p.expectedRoute === "fraud_review" ? "#0f172a" : "none"} strokeWidth={2} />
                    ))}
                  </Scatter>
                </ScatterChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <EmptyState icon={Gauge} title="No scores" compact>
              No case completed.
            </EmptyState>
          )}
          <p className="vc-muted vc-small">Red: routed to fraud review. Outlined: expected to be routed there.</p>
        </section>
        <section className="vc-card vc-card-pad">
          <SectionHeader title="Threshold behaviour" />
          <div className="vc-tablescroll">
          <table className="vc-grid">
            <tbody>
              <tr>
                <th scope="row">Lowest score routed to fraud review</th>
                <td className="is-num">{f.threshold.lowestFraudRouted ?? "—"}</td>
              </tr>
              <tr>
                <th scope="row">Highest score not routed there</th>
                <td className="is-num">{f.threshold.highestNotFraudRouted ?? "—"}</td>
              </tr>
              <tr>
                <th scope="row">One threshold separates them</th>
                <td className="is-num">{f.threshold.separable == null ? "Not measurable" : f.threshold.separable ? "Yes" : "No"}</td>
              </tr>
            </tbody>
          </table>
          </div>
          <p className="vc-muted vc-small">{f.threshold.basis}</p>
        </section>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ evidence */

function EvidenceTab({ b, m }: { b: Benchmark; m: Metrics }) {
  const e = m.evidence,
    s = b.semantic;
  const semantic = [
    { k: "Supported", v: s.supported, c: "#16a34a" },
    { k: "Unsupported", v: s.unsupported, c: "#dc2626" },
    { k: "Insufficient", v: s.insufficient, c: "#d97706" },
    { k: "Unreviewed", v: s.unreviewed, c: "#94a3b8" },
  ];
  return (
    <>
      <section className="vc-card vc-metrics">
        <Metric title="Schema-valid results" value={pct(e.schemaValid)} sub="Invalid results are rejected" tone={tone(e.schemaValid)} />
        <Metric title="Evidence items" value={String(e.evidenceItems.total)} sub={e.evidenceItems.meanPerCase == null ? "No completed case" : `${e.evidenceItems.meanPerCase.toFixed(1)} per completed case`} />
        <Metric title="Rejected by citation check" value={String(e.rejectedByCitationCheck)} sub="Unresolvable references" tone={e.rejectedByCitationCheck ? "warning" : "success"} />
        <Metric title="Missing references" value={String(e.missingReferences.length)} sub="Referenced but absent" tone={e.missingReferences.length ? "warning" : "success"} />
      </section>
      <div className="vc-evalgrid">
        <section className="vc-card vc-card-pad">
          <SectionHeader title="Structural evidence checks" />
          <RateTable
            rows={[
              ["Reference existence", e.referenceExistence],
              ["Top-level citation existence", e.citationExistence],
              ["Clause validity", e.clauseValidity],
              ["Source resolution", e.sourceResolution],
              ["Required clause retrieval", e.requiredClauseRetrieval],
              ["Decisions without a valid citation", e.decisionsWithoutValidCitation],
            ]}
          />
          {e.missingReferences.length > 0 && <p className="vc-small">Missing: {e.missingReferences.map((x) => `${x.caseId} → ${x.id}`).join(", ")}</p>}
        </section>
        <section className="vc-card vc-card-pad">
          <SectionHeader title="Semantic support (human assessments)" aside={<small>{s.total} assertions</small>} />
          {s.total ? (
            <>
              <div className="vc-chart" role="img" aria-label={semantic.map((x) => `${x.k} ${x.v}`).join(", ")}>
                <ResponsiveContainer width="100%" height={170}>
                  <BarChart data={semantic} layout="vertical" margin={{ left: 8, right: 24 }}>
                    <CartesianGrid horizontal={false} stroke="#e2e8f0" />
                    <XAxis type="number" allowDecimals={false} tick={axis} axisLine={false} tickLine={false} />
                    <YAxis type="category" dataKey="k" tick={axis} width={90} axisLine={false} tickLine={false} />
                    <Tooltip formatter={(v) => [v, "Assertions"]} cursor={{ fill: "#f1f5f9" }} />
                    <Bar dataKey="v" radius={[0, 6, 6, 0]} barSize={16}>
                      {semantic.map((x) => (
                        <Cell key={x.k} fill={x.c} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <p className="vc-muted vc-small">
                {s.reviewed} of {s.total} assertions reviewed by a human. Unreviewed assertions are never counted as correct; semantic support is not computed automatically.
              </p>
            </>
          ) : (
            <EmptyState icon={ShieldQuestion} title="Not measured" compact>
              No assertions in this run&apos;s completed results.
            </EmptyState>
          )}
        </section>
        <section className="vc-card vc-card-pad">
          <SectionHeader title="Engine-reported errors" />
          {Object.keys(e.errorCodes).length ? (
            <ul className="vc-signals">
              {Object.entries(e.errorCodes).map(([code, n]) => (
                <li key={code} className="is-neutral">
                  <b>{label(code)}</b> {n} occurrence{n === 1 ? "" : "s"}
                </li>
              ))}
            </ul>
          ) : (
            <p className="vc-muted">No processing errors were reported in completed results.</p>
          )}
        </section>
      </div>
    </>
  );
}

/* --------------------------------------------------------------- performance */

function PerformanceTab({ b, m }: { b: Benchmark; m: Metrics }) {
  const p = m.performance;
  const stages = p.stages.map((s) => ({ stage: label(s.stage), mean: s.mean }));
  const row = (name: string, s: typeof p.engine) => (
    <tr key={name}>
      <th scope="row">{name}</th>
      <td className="is-num">{s.n}</td>
      <td className="is-num">{ms(s.mean)}</td>
      <td className="is-num">{ms(s.median)}</td>
      <td className="is-num">{ms(s.p95)}</td>
      <td className="vc-muted vc-small">{s.basis}</td>
    </tr>
  );
  return (
    <>
      {b.run.provenance === "MOCK" && <Notice tone="warning">Mock engine: engine timings are fixed fixture values and end-to-end times measure the local workflow, not model inference.</Notice>}
      <section className="vc-card vc-card-pad">
        <SectionHeader title="Latency" />
        <div className="vc-tablescroll">
        <table className="vc-grid">
          <thead>
            <tr>
              <th scope="col">Measure</th>
              <th scope="col" className="is-num">
                n
              </th>
              <th scope="col" className="is-num">
                Mean
              </th>
              <th scope="col" className="is-num">
                Median
              </th>
              <th scope="col" className="is-num">
                p95
              </th>
              <th scope="col">Source</th>
            </tr>
          </thead>
          <tbody>
            {row("End-to-end", p.endToEnd)}
            {row("Engine total", p.engine)}
          </tbody>
        </table>
        </div>
        <p className="vc-muted vc-small">p95 uses the nearest-rank method; with fewer than 20 cases it equals the maximum.</p>
      </section>
      <div className="vc-evalgrid">
        {stages.length ? (
          <section className="vc-card vc-card-pad">
            <SectionHeader title="Mean time per stage" />
            <div className="vc-chart" role="img" aria-label={stages.map((s) => `${s.stage} ${s.mean} ms`).join(", ")}>
              <ResponsiveContainer width="100%" height={Math.max(160, stages.length * 30)}>
                <BarChart data={stages} layout="vertical" margin={{ left: 8, right: 24 }}>
                  <CartesianGrid horizontal={false} stroke="#e2e8f0" />
                  <XAxis type="number" tick={axis} axisLine={false} tickLine={false} tickFormatter={(v) => v + " ms"} />
                  <YAxis type="category" dataKey="stage" tick={axis} width={118} axisLine={false} tickLine={false} />
                  <Tooltip formatter={(v) => [v + " ms", "Mean"]} cursor={{ fill: "#f1f5f9" }} />
                  <Bar dataKey="mean" fill="#00008f" radius={[0, 6, 6, 0]} barSize={14} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </section>
        ) : (
          <Unavailable title="Time per stage">The results report only a total duration, so per-stage latency is not available.</Unavailable>
        )}
        <section className="vc-card vc-card-pad">
          <SectionHeader title="Agent and step failures" />
          {Object.keys(p.stepFailures).length ? (
            <ul className="vc-signals">
              {Object.entries(p.stepFailures).map(([s, n]) => (
                <li key={s} className="is-warning">
                  <b>{label(s)}</b> failed in {n} case{n === 1 ? "" : "s"}
                </li>
              ))}
            </ul>
          ) : (
            <p className="vc-muted">No pipeline step reported a failure.</p>
          )}
          {Object.keys(m.execution.failureCodes).length > 0 && (
            <p className="vc-small">
              Case failures:{" "}
              {Object.entries(m.execution.failureCodes)
                .map(([c, n]) => `${label(c)} × ${n}`)
                .join(", ")}
            </p>
          )}
        </section>
        <Unavailable title="Cold vs warm runs">{p.coldWarm.reason}</Unavailable>
        <Unavailable title="Cost per claim">No documented cost method exists (token or compute usage is not part of the engine contract), so no cost is estimated.</Unavailable>
      </div>
    </>
  );
}

/* ---------------------------------------------------------------------- runs */

function RunsTab({ datasets, runs, selected, onSelect }: { datasets: Datasets; runs: RunSummary[]; selected: string | null; onSelect: (id: string) => void }) {
  const can = useCan();
  const qc = useQueryClient();
  const [dataset, setDataset] = useState(datasets.datasets[0]?.id ?? ""),
    [scope, setScope] = useState("all"),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null);
  const d = datasets.datasets.find((x) => x.id === dataset);
  const active = runs.find((r) => ACTIVE.includes(r.status));
  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const { id } = await sendJson<{ id: string }>("/api/evaluation/benchmarks", "POST", { dataset_id: dataset, ...(scope !== "all" ? { case_ids: [scope] } : {}) });
      await qc.invalidateQueries({ queryKey: ["evaluation", "runs"] });
      onSelect(id);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "The benchmark could not be started.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {can("evaluation:run") && (
        <section className="vc-card vc-card-pad">
          <SectionHeader title="Run a benchmark" />
          <div className="vc-evalform">
            <label className="vc-field">
              <span>Dataset</span>
              <select value={dataset} onChange={(e) => (setDataset(e.target.value), setScope("all"))}>
                {datasets.datasets.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name} · v{x.version} · {label(x.split.toLowerCase())} · {x.caseCount} cases
                  </option>
                ))}
              </select>
            </label>
            <label className="vc-field">
              <span>Cases</span>
              <select value={scope} onChange={(e) => setScope(e.target.value)}>
                <option value="all">All {d?.caseCount ?? 0} cases</option>
                {d?.caseIds.map((c) => (
                  <option key={c} value={c}>
                    Only {c}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className="vc-btn vc-btn-primary" disabled={busy || !!active || !dataset} onClick={() => void start()}>
              <Play size={16} aria-hidden /> {active ? "A benchmark is running" : "Run benchmark"}
            </button>
          </div>
          {error && (
            <div className="vc-notice is-risk" role="alert">
              {error}
            </div>
          )}
          <p className="vc-muted vc-small">
            Each case becomes a separate evaluation-only claim analysed by the configured engine through the normal pipeline. Expected results are kept apart and
            never sent to the engine. One benchmark runs at a time, with bounded concurrency.
          </p>
        </section>
      )}
      <section className="vc-card">
        <div className="vc-card-pad vc-pad-b0">
          <SectionHeader title="Run history" count={runs.length} />
        </div>
        {runs.length ? (
          <div className="vc-tablescroll">
            <table className="vc-grid">
              <thead>
                <tr>
                  <th scope="col">Started</th>
                  <th scope="col">Dataset</th>
                  <th scope="col">Provenance</th>
                  <th scope="col">Status</th>
                  <th scope="col" className="is-num">
                    Progress
                  </th>
                  <th scope="col" className="is-num">
                    Decision accuracy
                  </th>
                  <th scope="col" className="is-num">
                    Duration
                  </th>
                  <th scope="col">App version</th>
                  <th scope="col">
                    <span className="vc-sr">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {runs.map((r) => (
                  <tr key={r.id} aria-selected={r.id === selected}>
                    <td>
                      {when(r.createdAt)}
                      <small className="vc-null"> {r.startedBy}</small>
                    </td>
                    <td>
                      {r.dataset.name} <small className="vc-null">v{r.dataset.version}</small>
                    </td>
                    <td>
                      <Provenance p={r.provenance} />
                    </td>
                    <td>
                      <RunStatus s={r.status} />
                    </td>
                    <td className="is-num">
                      {r.progress?.done ?? 0} / {r.progress?.total ?? r.caseIds.length}
                    </td>
                    <td className="is-num">{pct(r.metrics?.decision.accuracy)}</td>
                    <td className="is-num">{ms(r.durationMs)}</td>
                    <td className="vc-mono vc-small">{r.appVersion ?? "—"}</td>
                    <td>
                      <button type="button" className="vc-btn vc-btn-ghost vc-btn-sm" onClick={() => onSelect(r.id)} disabled={r.id === selected}>
                        {r.id === selected ? "Selected" : "View"}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState icon={FlaskConical} title="No benchmark runs yet" compact>
            Runs are kept permanently and never overwritten.
          </EmptyState>
        )}
      </section>
    </>
  );
}

/* -------------------------------------------------------------------- stress */

const PARAMS: Record<string, [key: string, text: string, type: "number" | "date" | "text"] | undefined> = {
  change_amount: ["amount_eur", "New declared amount (EUR)", "number"],
  change_incident_date: ["date", "New incident date", "date"],
  change_description: ["description", "New description", "text"],
};

function StressTab({ datasets }: { datasets: Datasets }) {
  const can = useCan();
  const qc = useQueryClient();
  const q = useStress();
  const [dataset, setDataset] = useState(datasets.datasets[0]?.id ?? ""),
    [caseId, setCaseId] = useState(datasets.datasets[0]?.caseIds[0] ?? ""),
    [kind, setKind] = useState("remove_repair_estimate"),
    [value, setValue] = useState(""),
    [selected, setSelected] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null);
  if (!q.data) return <State error={q.error} />;
  const d = datasets.datasets.find((x) => x.id === dataset);
  const tests = q.data.tests;
  const shown = tests.find((t) => t.id === (selected ?? tests[0]?.id));
  const p = PARAMS[kind];
  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const perturbation = { kind, ...(p ? { [p[0]]: p[2] === "number" ? Number(value) : value } : {}) };
      const { id } = await sendJson<{ id: string }>("/api/evaluation/stress-tests", "POST", { dataset_id: dataset, case_id: caseId, perturbation });
      setSelected(id);
      await qc.invalidateQueries({ queryKey: ["evaluation", "stress"] });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "The stress test could not be started.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {can("evaluation:run") && (
        <section className="vc-card vc-card-pad">
          <SectionHeader title="Run a stress test" />
          <div className="vc-evalform">
            <label className="vc-field">
              <span>Dataset</span>
              <select value={dataset} onChange={(e) => (setDataset(e.target.value), setCaseId(datasets.datasets.find((x) => x.id === e.target.value)?.caseIds[0] ?? ""))}>
                {datasets.datasets.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name} · v{x.version}
                  </option>
                ))}
              </select>
            </label>
            <label className="vc-field">
              <span>Base case</span>
              <select value={caseId} onChange={(e) => setCaseId(e.target.value)}>
                {d?.caseIds.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </label>
            <label className="vc-field">
              <span>Perturbation</span>
              <select value={kind} onChange={(e) => (setKind(e.target.value), setValue(""))}>
                {Object.entries(q.data.perturbations).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v.label}
                  </option>
                ))}
              </select>
            </label>
            {p && (
              <label className="vc-field">
                <span>{p[1]}</span>
                <input type={p[2]} value={value} onChange={(e) => setValue(e.target.value)} min={p[2] === "number" ? 0 : undefined} maxLength={2000} />
              </label>
            )}
            <button type="button" className="vc-btn vc-btn-primary" disabled={busy || !caseId || (!!p && !value) || tests.some((t) => ACTIVE.includes(t.status))} onClick={() => void start()}>
              <Play size={16} aria-hidden /> Run stress test
            </button>
          </div>
          <p className="vc-small">
            <b>Expected behaviour:</b> {q.data.perturbations[kind]?.expected ?? "Not defined. The comparison is reported without a pass/fail judgement."}
          </p>
          {error && (
            <div className="vc-notice is-risk" role="alert">
              {error}
            </div>
          )}
          <p className="vc-muted vc-small">
            A baseline copy and a perturbed copy of the case are analysed as two new evaluation-only claims. The dataset and every existing claim stay unchanged. A
            missing or unreadable document is not a fraud signal.
          </p>
        </section>
      )}
      <section className="vc-card">
        <div className="vc-card-pad vc-pad-b0">
          <SectionHeader title="Stress test history" count={tests.length} />
        </div>
        {tests.length ? (
          <div className="vc-tablescroll">
            <table className="vc-grid">
              <thead>
                <tr>
                  <th scope="col">Started</th>
                  <th scope="col">Case</th>
                  <th scope="col">Perturbation</th>
                  <th scope="col">Status</th>
                  <th scope="col">Perturbed analysis</th>
                  <th scope="col">
                    <span className="vc-sr">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {tests.map((t) => (
                  <tr key={t.id} aria-selected={t.id === shown?.id}>
                    <td>{when(t.createdAt)}</td>
                    <td className="vc-mono">{t.baseCaseId}</td>
                    <td>{q.data.perturbations[t.perturbation]?.label ?? t.perturbation}</td>
                    <td>
                      <RunStatus s={t.status} /> <Provenance p={t.provenance} />
                    </td>
                    <td>{t.comparison ? <RunStatus s={String(t.comparison.perturbed.status)} /> : "—"}</td>
                    <td>
                      <button type="button" className="vc-btn vc-btn-ghost vc-btn-sm" onClick={() => setSelected(t.id)} disabled={t.id === shown?.id}>
                        {t.id === shown?.id ? "Shown" : "View"}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState icon={FlaskConical} title="No stress tests yet" compact>
            Results are kept with their original case, perturbation and provenance.
          </EmptyState>
        )}
      </section>
      {shown && (
        <section className="vc-card vc-card-pad">
          <SectionHeader title={`${shown.baseCaseId}: ${q.data.perturbations[shown.perturbation]?.label ?? shown.perturbation}`} aside={<RunStatus s={shown.status} />} />
          <p className="vc-small">
            Modified fields: {shown.modifiedFields.join(", ") || "none"} · Files removed: {shown.changedAttachments.removed.join(", ") || "none"} · Files added:{" "}
            {shown.changedAttachments.added.join(", ") || "none"}
          </p>
          {shown.expectedBehavior && (
            <p className="vc-small">
              <b>Expected:</b> {shown.expectedBehavior}
            </p>
          )}
          {shown.provenance === "MOCK" && shown.perturbation !== "engine_unavailable" && (
            <Notice tone="warning">
              Mock engine: its fixture is chosen by policy and ignores files, amounts and dates, so an unchanged outcome here
              verifies the stress workflow only. It says nothing about robustness; repeat this test with the live engine.
            </Notice>
          )}
          {shown.comparison?.perturbed.error_message && (
            <Notice tone="warning">
              Perturbed analysis: {shown.comparison.perturbed.error_message} The claim was left in status{" "}
              {label(String(shown.comparison.perturbed.claim_status_after ?? "unknown").toLowerCase())}.
            </Notice>
          )}
          {shown.comparison ? (
            <div className="vc-tablescroll">
              <table className="vc-grid vc-stresscmp">
                <thead>
                  <tr>
                    <th scope="col">Field</th>
                    <th scope="col">
                      Baseline{" "}
                      {shown.comparison.baseline.claim && (
                        <Link className="vc-link vc-mono vc-small" href={"/claims/" + shown.comparison.baseline.claim}>
                          {shown.comparison.baseline.claim}
                        </Link>
                      )}
                    </th>
                    <th scope="col">
                      Perturbed{" "}
                      {shown.comparison.perturbed.claim && (
                        <Link className="vc-link vc-mono vc-small" href={"/claims/" + shown.comparison.perturbed.claim}>
                          {shown.comparison.perturbed.claim}
                        </Link>
                      )}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {shown.comparison.rows.map((r) => (
                    <tr key={r.field} className={r.changed ? "is-changed" : undefined}>
                      <th scope="row">
                        {r.field} {r.changed && <span className="vc-badge is-accent">Changed</span>}
                      </th>
                      <td className="vc-small">{r.baseline ?? "—"}</td>
                      <td className="vc-small">{r.perturbed ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="vc-muted">{ACTIVE.includes(shown.status) ? "Running the baseline and perturbed analyses…" : "No comparison was recorded."}</p>
          )}
        </section>
      )}
    </>
  );
}

/* ----------------------------------------------------------------- agreement */

function AgreementTab({ a }: { a: Agreement }) {
  const can = useCan();
  if (!a.groups.length)
    return (
      <EmptyState icon={ShieldQuestion} title="No reviews recorded">
        Agreement is measured on completed human and fraud reviews. None exist yet.
      </EmptyState>
    );
  return (
    <>
      <Notice>
        <b>Human judgement, not ground truth.</b> Agreement compares the final decision of a completed review with the AI decision of the same run. Reviews in
        progress, awaiting evidence or escalated are excluded and counted separately. Groups are split by analysis provenance and never mixed.
      </Notice>
      {can("evaluation:run") && (
        <p>
          <a className="vc-btn vc-btn-outline vc-btn-sm" href="/api/evaluation/agreement?format=json">
            <Download size={14} aria-hidden /> Export agreement (JSON)
          </a>
        </p>
      )}
      {a.groups.map((g) => (
        <section key={g.provenance} className="vc-card vc-card-pad">
          <SectionHeader title={`Reviews of ${label(g.provenance)} analyses`} aside={<small>{g.reviews} reviews</small>} />
          {g.provenance === "unconfirmed" && <Notice tone="warning">The analysis service did not establish live inference provenance for these reviews.</Notice>}
          {g.provenance === "mock" && <Notice tone="warning">These reviews assessed mock fixture results. They test the review workflow, not AI quality.</Notice>}
          <div className="vc-metrics">
            <Metric title="Agreement rate" value={pct(g.agreementRate)} sub="Eligible completed reviews" tone={tone(g.agreementRate)} />
            <Metric title="Agreements / disagreements" value={`${g.agreements} / ${g.disagreements}`} sub={`${g.eligible} eligible`} />
            <Metric
              title="Excluded"
              value={String(g.excluded.inProgress + g.excluded.evidenceRequested + g.excluded.escalated)}
              sub={`${g.excluded.inProgress} in progress · ${g.excluded.evidenceRequested} evidence requested · ${g.excluded.escalated} escalated`}
            />
            <Metric title="Route changes" value={String(g.routeChanges)} sub="Human reviews escalated to fraud" />
            <Metric title="Reopened" value={String(g.reopened)} sub="Reviews with a revision" />
          </div>
          <div className="vc-evalgrid">
            <div>
              <h3 className="vc-subhead">AI decision vs final human decision</h3>
              <table className="vc-grid vc-confusion">
                <thead>
                  <tr>
                    <th scope="col">AI ↓ / human →</th>
                    {g.overrides.columns.map((c) => (
                      <th key={c} scope="col" className="is-num">
                        {label(c.toLowerCase())}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {g.overrides.rows.map((r, i) => (
                    <tr key={r}>
                      <th scope="row">{label(r)}</th>
                      {g.overrides.matrix[i].map((v, j) => (
                        <td key={j} className={"is-num" + (v ? " is-off" : "")}>
                          {v}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              {g.overrideCases.length > 0 && (
                <p className="vc-small">
                  Overrides:{" "}
                  {g.overrideCases.map((o, i) => (
                    <span key={o.runId}>
                      {i > 0 && ", "}
                      <Link className="vc-link vc-mono" href={"/claims/" + encodeURIComponent(o.claim)}>
                        {o.claim}
                      </Link>
                    </span>
                  ))}
                </p>
              )}
            </div>
            <div>
              <h3 className="vc-subhead">Semantic support of assertions</h3>
              <div className="vc-tablescroll">
              <table className="vc-grid">
                <tbody>
                  {(
                    [
                      ["Reviewed", g.semantic.reviewed],
                      ["Supported", g.semantic.supported],
                      ["Unsupported", g.semantic.unsupported],
                      ["Insufficient evidence", g.semantic.insufficient],
                      ["Unreviewed (not counted as correct)", g.semantic.unreviewed],
                    ] as const
                  ).map(([k, v]) => (
                    <tr key={k}>
                      <th scope="row">{k}</th>
                      <td className="is-num">
                        {v} / {g.semantic.total}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            </div>
          </div>
        </section>
      ))}
    </>
  );
}

/* ------------------------------------------------------------------- reports */

function ReportsTab({ b, datasets }: { b: Benchmark | null; datasets: Datasets }) {
  const can = useCan();
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null),
    [done, setDone] = useState<string | null>(null);
  const upload = async (file: File) => {
    setError(null);
    setDone(null);
    if (file.size > datasets.limits.maxBytes) return setError(`Datasets are limited to ${datasets.limits.maxBytes / 1024} KB.`);
    try {
      await api("/api/evaluation/datasets", { method: "POST", headers: { "Content-Type": "application/json" }, body: await file.text() });
      setDone(file.name);
      await qc.invalidateQueries({ queryKey: ["evaluation", "datasets"] });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "The dataset could not be imported.");
    }
  };
  const base = b ? `/api/evaluation/benchmarks/${b.run.id}` : null;
  return (
    <div className="vc-evalgrid">
      <section className="vc-card vc-card-pad">
        <SectionHeader title="Benchmark report" />
        {b && base ? (
          <>
            <p className="vc-small">
              Run of {when(b.run.createdAt)} · <Provenance p={b.run.provenance} /> · <RunStatus s={b.run.status} />
            </p>
            {can("evaluation:run") ? (
              <p className="vc-chiprow">
                <a className="vc-btn vc-btn-outline vc-btn-sm" href={base + "/export?format=json"}>
                  <Download size={14} aria-hidden /> JSON report
                </a>
                <a className="vc-btn vc-btn-outline vc-btn-sm" href={base + "/export?format=csv"}>
                  <Download size={14} aria-hidden /> CSV per case
                </a>
              </p>
            ) : (
              <p className="vc-muted">Exports require the evaluation permission.</p>
            )}
            <h3 className="vc-subhead">Decision summaries (RESULTS_EXPECTATIONS format)</h3>
            <ul className="vc-signals">
              {b.cases.map((c) => (
                <li key={c.caseId} className="is-neutral">
                  {c.status === "SUCCEEDED" ? (
                    <a className="vc-link vc-mono" href={`${base}/example-decision?case=${encodeURIComponent(c.caseId)}`} target="_blank" rel="noopener">
                      {c.caseId}
                    </a>
                  ) : (
                    <span className="vc-mono">{c.caseId}</span>
                  )}{" "}
                  {c.status === "SUCCEEDED" ? "from the persisted result" : "no valid result, nothing is generated"}
                </li>
              ))}
            </ul>
            <p className="vc-muted vc-small">Each summary is built from an actual stored analysis result and carries its provenance. A mock summary is not a competition result.</p>
          </>
        ) : (
          <p className="vc-muted">Run a benchmark to export a report.</p>
        )}
      </section>
      <section className="vc-card vc-card-pad">
        <SectionHeader title="Datasets" count={datasets.datasets.length} />
        <div className="vc-tablewrap" tabIndex={0} role="region" aria-label="Evaluation datasets">
          <table className="vc-grid">
            <thead>
              <tr>
                <th scope="col">Dataset</th>
                <th scope="col">Split</th>
                <th scope="col" className="is-num">
                  Cases
                </th>
                <th scope="col">SHA-256</th>
              </tr>
            </thead>
            <tbody>
              {datasets.datasets.map((d) => (
                <tr key={d.id}>
                  <td>
                    {d.name} <small className="vc-null">v{d.version}</small>
                  </td>
                  <td>{label(d.split.toLowerCase())}</td>
                  <td className="is-num">{d.caseCount}</td>
                  <td className="vc-mono vc-small" title={d.sha256}>
                    {d.sha256.slice(0, 12)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {can("evaluation:run") && (
          <>
            <label className="vc-btn vc-btn-outline vc-btn-sm">
              <Upload size={14} aria-hidden /> Import labelled dataset (JSON)
              <input type="file" accept="application/json,.json" hidden onChange={(e) => e.target.files?.[0] && void upload(e.target.files[0])} />
            </label>
            <p className="vc-muted vc-small">
              Authorized synthetic data only: at most {datasets.limits.maxCases} cases and {datasets.limits.maxBytes / 1024} KB, bundled sample files only, labels kept
              separate from case inputs. Imported versions are immutable. Use split <code>HELD_OUT</code> for final, unseen evaluation.
            </p>
          </>
        )}
        {error && (
          <div className="vc-notice is-risk" role="alert">
            {error}
          </div>
        )}
        {done && <Notice tone="accent">Imported {done}.</Notice>}
      </section>
      <section className="vc-card vc-card-pad">
        <SectionHeader title="Metric definitions" />
        <ul className="vc-signals vc-small">
          <li className="is-neutral">
            <b>Accuracy</b> is computed over every labelled case; a failed case counts as not correct. Accuracy over completed cases is shown separately.
          </li>
          <li className="is-neutral">
            <b>Precision / recall</b> per route use the routed and the expected counts as denominators. A rate with a zero denominator is shown as not measured.
          </li>
          <li className="is-neutral">
            <b>Fraud</b> metrics measure fraud-review routing against expected routes. Fraud detection needs verified fraud labels, which do not exist.
          </li>
          <li className="is-neutral">
            <b>Semantic support</b> comes only from human assertion assessments. Unreviewed assertions are reported and never counted as correct.
          </li>
          <li className="is-neutral">
            <b>Latency</b>: end-to-end is measured by the runner; engine time is reported by the engine. Mock timings are fixture values.
          </li>
        </ul>
      </section>
    </div>
  );
}
