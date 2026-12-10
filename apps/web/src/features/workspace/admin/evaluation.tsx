"use client";
import Link from "next/link";
import { usePathname, useSearchParams, useRouter } from "next/navigation";
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Check, Database, FlaskConical, Gauge, Minus, ShieldQuestion, X } from "lucide-react";
import expected from "../../../../../../data/synthetic-dataset/expected-results.json";
import type { ClaimResult } from "@/lib/ai/types";
import { State, useWorkspace } from "../shared";
import { label, link, type Row } from "../model";
import { measurements } from "../intelligence";
import { PageHeader, SectionHeader } from "../kit/page";
import { SelectControl } from "../kit/primitives";
import { StatusBadge } from "../kit/status";
import { EmptyState, Notice } from "../kit/states";
import { clauseOf } from "../evidence-model";
import "../pages.css";

type Expected = (typeof expected)[number];

/** Clause ids the result actually cites: on assertions, or on evidence referenced by an assertion. */
function citedClauses(r: ClaimResult) {
  const cited = new Set(r.assertions.flatMap((a) => a.clause_ids));
  const used = new Set(r.assertions.flatMap((a) => a.evidence_ids));
  for (const e of r.evidence_store.evidences) {
    const c = clauseOf(e);
    if (c && used.has(e.evidence_id)) cited.add(c);
  }
  return cited;
}

type Case = {
  exp: Expected;
  row?: Row;
  r?: ClaimResult | null;
  decision: boolean;
  route: boolean;
  risk: boolean;
  missing: string[];
};

function compare(rows: Row[]): Case[] {
  return expected.map((exp) => {
    const row = rows.find((x) => x.claim.claim_id === exp.claim_id),
      r = row?.result;
    const cited = r ? citedClauses(r) : new Set<string>();
    return {
      exp,
      row,
      r,
      decision: r?.decision === exp.coverage_decision,
      route: r?.route === exp.route,
      risk: r?.fraud_risk === exp.fraud_risk,
      missing: exp.required_citations.filter((c) => !cited.has(c)),
    };
  });
}

const pct = (n: number, d: number) => (d ? Math.round((100 * n) / d) : null);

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

const axis = { fontSize: 12, fill: "#64748b" };

export function Evaluation() {
  const router = useRouter(),
    path = usePathname(),
    database = useSearchParams().get("source") === "database",
    q = useWorkspace(database ? "all" : "fixtures");
  if (!q.data) return <State error={q.error} />;
  const { rows, source } = q.data;
  const fixture = source === "fixtures";
  const cases = compare(rows);
  const scored = cases.filter((c) => c.r);
  const m = measurements(rows);
  const results = m.results;
  const n = scored.length;
  const acc = {
    decision: pct(scored.filter((c) => c.decision).length, n),
    route: pct(scored.filter((c) => c.route).length, n),
    risk: pct(scored.filter((c) => c.risk).length, n),
    citations: pct(scored.filter((c) => !c.missing.length).length, n),
  };
  const latency = rows
    .filter((r) => r.result)
    .map((r) => ({ id: r.claim.claim_id, ms: r.result!.timings_ms.total, route: r.result!.route }));
  const stageKeys = [...new Set(results.flatMap((r) => Object.keys(r.timings_ms).filter((k) => k !== "total")))];
  const stages = stageKeys.map((k) => {
    const v = results.map((r) => r.timings_ms[k as keyof typeof r.timings_ms]).filter((x): x is number => typeof x === "number");
    return { stage: label(k), ms: Math.round(v.reduce((a, b) => a + b, 0) / v.length) };
  });
  const failures = scored.filter((c) => !c.decision || !c.route || !c.risk || c.missing.length);
  const errorCodes = Object.entries(
    results.flatMap((r) => r.errors.map((e) => e.code)).reduce<Record<string, number>>((acc, c) => ({ ...acc, [c]: (acc[c] ?? 0) + 1 }), {}),
  );
  const runs = rows.flatMap((r) => r.history.map((h) => ({ ...h, id: r.claim.claim_id })));
  const accuracy = [
    { metric: "Decision", value: acc.decision },
    { metric: "Route", value: acc.route },
    { metric: "Fraud risk", value: acc.risk },
    { metric: "Required clauses", value: acc.citations },
  ];
  return (
    <div className="vc-page">
      <PageHeader
        crumbs={[{ label: "Workspace" }, { label: "Evaluation" }]}
        title="Evaluation"
        sub="How the engine's results compare with the expected outcomes for the synthetic dataset."
        actions={
          <SelectControl
            icon={Database}
            label="Evaluation run"
            value={fixture ? "auto" : "database"}
            onChange={(v) => router.replace(v === "database" ? path + "?source=database" : path)}
            options={[
              ["auto", "Synthetic fixtures · mock engine"],
              ["database", "Claims database · latest runs"],
            ]}
          />
        }
      />
      <Notice tone="warning" icon={FlaskConical}>
        {fixture ? (
          <>
            <b>Fixture conformance, not a benchmark.</b> These numbers compare the mock engine&apos;s fixture outputs with{" "}
            <code>expected-results.json</code> for {expected.length} synthetic claims. No benchmark run has been published.
          </>
        ) : (
          <>
            <b>Latest persisted runs.</b> Only claims whose IDs appear in <code>expected-results.json</code> are scored. This is not a published
            benchmark.
          </>
        )}
      </Notice>

      <section className="vc-card vc-metrics" aria-label="Summary">
        <Metric title="Cases scored" value={`${n} / ${expected.length}`} sub={n ? "With an engine result" : "No matching results"} />
        <Metric title="Decision match" value={acc.decision == null ? "—" : acc.decision + "%"} sub="Coverage decision" tone={acc.decision === 100 ? "success" : acc.decision == null ? "neutral" : "warning"} />
        <Metric title="Route match" value={acc.route == null ? "—" : acc.route + "%"} sub="Automatic, human or fraud" tone={acc.route === 100 ? "success" : acc.route == null ? "neutral" : "warning"} />
        <Metric title="Required clauses cited" value={acc.citations == null ? "—" : acc.citations + "%"} sub="Cases citing every expected clause" tone={acc.citations === 100 ? "success" : acc.citations == null ? "neutral" : "warning"} />
        <Metric title="Valid citations" value={m.citations} sub={`${m.valid} of ${m.references} references resolve`} tone={m.citations === "100%" ? "success" : "warning"} />
        <Metric title="Mean latency" value={m.latency ? m.latency + "s" : "—"} sub={fixture ? "Fixture timings, not measured" : "End-to-end per claim"} />
      </section>

      <section className="vc-card">
        <div className="vc-card-pad vc-pad-b0">
          <SectionHeader title="Expected vs actual" count={expected.length} />
        </div>
        <div className="vc-tablescroll">
          <table className="vc-grid vc-evaltable">
            <thead>
              <tr>
                <th scope="col">Claim</th>
                <th scope="col">Expected decision</th>
                <th scope="col">Actual decision</th>
                <th scope="col">Expected route</th>
                <th scope="col">Actual route</th>
                <th scope="col">Risk</th>
                <th scope="col">Required clauses</th>
                <th scope="col" className="is-num">Latency</th>
              </tr>
            </thead>
            <tbody>
              {cases.map((c) => (
                <tr key={c.exp.claim_id}>
                  <td className="vc-idcell">
                    {c.row ? (
                      <Link className="vc-link vc-mono" href={link(c.row)}>
                        {c.exp.claim_id}
                      </Link>
                    ) : (
                      <span className="vc-mono">{c.exp.claim_id}</span>
                    )}
                  </td>
                  <td>
                    <StatusBadge kind="decision" value={c.exp.coverage_decision} plain />
                  </td>
                  <td>
                    <span className="vc-cmp">
                      <Mark ok={c.r ? c.decision : null} />
                      {c.r ? <StatusBadge kind="decision" value={c.r.decision} plain /> : <span className="vc-null">No result</span>}
                    </span>
                  </td>
                  <td>
                    <StatusBadge kind="route" value={c.exp.route} plain short />
                  </td>
                  <td>
                    <span className="vc-cmp">
                      <Mark ok={c.r ? c.route : null} />
                      {c.r ? <StatusBadge kind="route" value={c.r.route} plain short /> : <span className="vc-null">—</span>}
                    </span>
                  </td>
                  <td>
                    <span className="vc-cmp" title={`Expected ${c.exp.fraud_risk}`}>
                      <Mark ok={c.r ? c.risk : null} />
                      {c.r ? label(c.r.fraud_risk) : "—"}
                      <small className="vc-null">exp. {c.exp.fraud_risk}</small>
                    </span>
                  </td>
                  <td>
                    <span className="vc-chiprow">
                      {c.exp.required_citations.map((cl) => (
                        <span key={cl} className={"vc-clausetag" + (c.r && c.missing.includes(cl) ? " is-missing" : "")} title={c.r && c.missing.includes(cl) ? "Not cited" : "Cited"}>
                          {cl}
                        </span>
                      ))}
                    </span>
                  </td>
                  <td className="is-num">{c.r ? c.r.timings_ms.total + " ms" : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <div className="vc-evalgrid">
        <section className="vc-card vc-card-pad">
          <SectionHeader title="Accuracy by dimension" aside={<small>{n} scored cases</small>} />
          {n ? (
            <div className="vc-chart" role="img" aria-label={accuracy.map((a) => `${a.metric} ${a.value ?? "n/a"}%`).join(", ")}>
              <ResponsiveContainer width="100%" height={220}>
                <BarChart data={accuracy} layout="vertical" margin={{ left: 8, right: 24, top: 4, bottom: 4 }}>
                  <CartesianGrid horizontal={false} stroke="#e2e8f0" />
                  <XAxis type="number" domain={[0, 100]} tick={axis} tickFormatter={(v) => v + "%"} axisLine={false} tickLine={false} />
                  <YAxis type="category" dataKey="metric" tick={axis} width={118} axisLine={false} tickLine={false} />
                  <Tooltip formatter={(v) => [v + "%", "Match"]} cursor={{ fill: "#f1f5f9" }} />
                  <Bar dataKey="value" radius={[0, 6, 6, 0]} barSize={18}>
                    {accuracy.map((a) => (
                      <Cell key={a.metric} fill={a.value === 100 ? "#16a34a" : "#d97706"} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <EmptyState icon={Gauge} title="Nothing to score" compact>
              No result matches a claim in the expected dataset.
            </EmptyState>
          )}
        </section>

        <section className="vc-card vc-card-pad">
          <SectionHeader title="Latency per claim" aside={<small>{fixture ? "Fixture values" : "Measured"}</small>} />
          {latency.length ? (
            <div className="vc-chart" role="img" aria-label={latency.map((l) => `${l.id} ${l.ms} ms`).join(", ")}>
              <ResponsiveContainer width="100%" height={220}>
                <BarChart data={latency} margin={{ left: 0, right: 8, top: 4, bottom: 4 }}>
                  <CartesianGrid vertical={false} stroke="#e2e8f0" />
                  <XAxis dataKey="id" tick={axis} axisLine={false} tickLine={false} tickFormatter={(v: string) => v.replace("CLM-", "")} />
                  <YAxis tick={axis} axisLine={false} tickLine={false} tickFormatter={(v) => v + " ms"} width={64} />
                  <Tooltip formatter={(v) => [v + " ms", "Total"]} cursor={{ fill: "#f1f5f9" }} />
                  <Bar dataKey="ms" fill="#2563eb" radius={[6, 6, 0, 0]} barSize={28} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <EmptyState icon={Gauge} title="No timings" compact>
              No analysis results in this source.
            </EmptyState>
          )}
          {fixture && <p className="vc-muted vc-small">Fixture timings are fixed values from the mock engine, not wall-clock measurements.</p>}
        </section>

        {stages.length ? (
          <section className="vc-card vc-card-pad">
            <SectionHeader title="Mean time per stage" />
            <div className="vc-chart" role="img" aria-label={stages.map((s) => `${s.stage} ${s.ms} ms`).join(", ")}>
              <ResponsiveContainer width="100%" height={Math.max(160, stages.length * 30)}>
                <BarChart data={stages} layout="vertical" margin={{ left: 8, right: 24 }}>
                  <CartesianGrid horizontal={false} stroke="#e2e8f0" />
                  <XAxis type="number" tick={axis} axisLine={false} tickLine={false} tickFormatter={(v) => v + " ms"} />
                  <YAxis type="category" dataKey="stage" tick={axis} width={118} axisLine={false} tickLine={false} />
                  <Tooltip formatter={(v) => [v + " ms", "Mean"]} cursor={{ fill: "#f1f5f9" }} />
                  <Bar dataKey="ms" fill="#00008f" radius={[0, 6, 6, 0]} barSize={14} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </section>
        ) : (
          <Unavailable title="Mean time per stage">These results report only a total duration, so per-stage latency cannot be shown.</Unavailable>
        )}

        <section className="vc-card vc-card-pad">
          <SectionHeader title="Failure analysis" count={failures.length} />
          {failures.length ? (
            <ul className="vc-signals">
              {failures.map((c) => (
                <li key={c.exp.claim_id} className="is-warning">
                  <b>{c.exp.claim_id}</b>
                  {[
                    !c.decision && `decision ${label(c.r!.decision)} (expected ${label(c.exp.coverage_decision)})`,
                    !c.route && `route ${label(c.r!.route)} (expected ${label(c.exp.route)})`,
                    !c.risk && `fraud risk ${c.r!.fraud_risk} (expected ${c.exp.fraud_risk})`,
                    c.missing.length && `missing clause ${c.missing.join(", ")}`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </li>
              ))}
            </ul>
          ) : (
            <p className="vc-muted">{n ? "Every scored case matches its expected decision, route, risk and required clauses." : "No scored cases."}</p>
          )}
          <h3 className="vc-subhead">Engine errors by code</h3>
          {errorCodes.length ? (
            <ul className="vc-signals">
              {errorCodes.map(([code, count]) => (
                <li key={code} className="is-neutral">
                  <b>{label(code)}</b>
                  {count} occurrence{count === 1 ? "" : "s"}
                </li>
              ))}
            </ul>
          ) : (
            <p className="vc-muted">No engine errors were reported.</p>
          )}
        </section>

        <Unavailable title="Robustness">
          No perturbation run (noisy images, missing documents, contradictory amounts) has been executed, so robustness cannot be reported.
        </Unavailable>

        <section className="vc-card vc-card-pad">
          <SectionHeader title="Run history" count={runs.length} />
          {runs.length ? (
            <ol className="vc-timeline">
              {runs.slice(0, 12).map((h, i) => (
                <li key={i}>
                  <span>
                    <code>{h.id}</code> · <StatusBadge kind="processing" value={h.status.toLowerCase()} plain />
                  </span>
                  <time dateTime={h.date}>{h.date.replace("T", " ").slice(0, 16)}</time>
                </li>
              ))}
            </ol>
          ) : (
            <EmptyState icon={FlaskConical} title="No recorded runs" compact>
              {fixture ? "Fixture results are computed on request and have no run history." : "No analysis runs have been persisted."}
            </EmptyState>
          )}
        </section>
      </div>
    </div>
  );
}
