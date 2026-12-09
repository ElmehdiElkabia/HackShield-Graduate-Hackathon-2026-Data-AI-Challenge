"use client";
import Link from "next/link";
import { useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ArrowDown, ArrowUp, ChevronsUpDown, Eye, FileSearch, Network, Workflow } from "lucide-react";
import { useWorkspace, State, NewLink, useSuffix } from "./shared";
import { type Row, money, label, link } from "./model";
import { PageHeader, KeyValues } from "./kit/page";
import { StatusBadge, Confidence } from "./kit/status";
import { Toolbar, SearchField, FilterSelect, Tabs, Pager } from "./kit/controls";
import { Drawer } from "./kit/overlay";
import { EmptyState, Notice } from "./kit/states";
import { RowMenu } from "./kit/primitives";
import "./pages.css";

type Scope = "all" | "processing" | "covered" | "human_review" | "fraud_review" | "not_covered";
const scopes: { value: Scope; label: string; test: (r: Row) => boolean }[] = [
  { value: "all", label: "All claims", test: () => true },
  { value: "processing", label: "Processing", test: (r) => ["queued", "running"].includes(r.status.toLowerCase()) },
  { value: "covered", label: "Covered", test: (r) => r.result?.decision === "covered" },
  { value: "human_review", label: "Human review", test: (r) => r.result?.route === "human_review" },
  { value: "fraud_review", label: "Fraud review", test: (r) => r.result?.route === "fraud_review" },
  { value: "not_covered", label: "Not covered", test: (r) => r.result?.decision === "not_covered" },
];
const ranges = [["all", "Any date"], ["7", "Last 7 days"], ["30", "Last 30 days"], ["90", "Last 90 days"]] as const;
const decisions = [["all", "Any"], ["covered", "Covered"], ["not_covered", "Not covered"], ["undetermined", "Undetermined"], ["none", "No result"]] as const;
const routes = [["all", "Any"], ["automatic", "Automatic"], ["human_review", "Human review"], ["fraud_review", "Fraud review"]] as const;
const risks = [["all", "Any"], ["low", "Low"], ["medium", "Medium"], ["high", "High"], ["unknown", "Unknown"]] as const;
const statuses = [["all", "Any"], ["done", "Completed"], ["running", "Processing"], ["queued", "Queued"], ["failed", "Failed"]] as const;

type SortKey = "updated" | "id" | "date" | "estimated" | "eligible";
const sorters: Record<SortKey, (a: Row, b: Row) => number> = {
  updated: (a, b) => a.updated.localeCompare(b.updated),
  id: (a, b) => a.claim.claim_id.localeCompare(b.claim.claim_id),
  date: (a, b) => a.claim.incident.date.localeCompare(b.claim.incident.date),
  estimated: (a, b) => (a.claim.estimated_amount_eur ?? -1) - (b.claim.estimated_amount_eur ?? -1),
  eligible: (a, b) => (a.result?.eligible_amount_eur ?? -1) - (b.result?.eligible_amount_eur ?? -1),
};
const PAGE = 10;

function SortHead({
  k,
  sort,
  onSort,
  children,
  num,
}: {
  k: SortKey;
  sort: { key: SortKey; dir: 1 | -1 };
  onSort: (k: SortKey) => void;
  children: React.ReactNode;
  num?: boolean;
}) {
  const on = sort.key === k;
  const Icon = !on ? ChevronsUpDown : sort.dir === 1 ? ArrowUp : ArrowDown;
  return (
    <th scope="col" className={num ? "is-num" : undefined} aria-sort={on ? (sort.dir === 1 ? "ascending" : "descending") : "none"}>
      <button type="button" onClick={() => onSort(k)}>
        {children}
        <Icon size={13} aria-hidden />
      </button>
    </th>
  );
}

/** Quick preview of a claim without leaving the list. */
export function ClaimPreview({ row, onClose, suffix }: { row: Row | null; onClose: () => void; suffix: string }) {
  const r = row?.result;
  return (
    <Drawer
      open={!!row}
      onClose={onClose}
      eyebrow="Claim preview"
      title={row?.claim.claim_id}
      footer={
        row && (
          <>
            <Link className="vc-btn vc-btn-primary vc-btn-sm" href={link(row) + suffix}>
              <FileSearch size={15} aria-hidden /> Open claim
            </Link>
            {r && (
              <Link className="vc-btn vc-btn-outline vc-btn-sm" href={link(row) + "/evidence" + suffix}>
                <Network size={15} aria-hidden /> Evidence graph
              </Link>
            )}
            {row.jobId && (
              <Link className="vc-btn vc-btn-outline vc-btn-sm" href={link(row) + "/analysis?job=" + encodeURIComponent(row.jobId)}>
                <Workflow size={15} aria-hidden /> Analysis run
              </Link>
            )}
          </>
        )
      }
    >
      {row && (
        <>
          <div className="vc-chiprow">
            <StatusBadge kind="processing" value={row.status} />
            {r && <StatusBadge kind="decision" value={r.decision} />}
            {r && <StatusBadge kind="route" value={r.route} />}
          </div>
          {r && <blockquote className="vc-statement">{r.explanation}</blockquote>}
          <KeyValues
            items={[
              ["Policy", <code key="p">{row.claim.policy_id}</code>],
              ["Incident", label(row.claim.incident.type) + " · " + row.claim.incident.date],
              ["Description", row.claim.incident.description ?? "—"],
              ["Estimated", money(row.claim.estimated_amount_eur)],
              ["Eligible", r ? (r.eligible_amount_eur == null ? "No payable amount" : money(r.eligible_amount_eur)) : "Awaiting result"],
              ...(r
                ? ([
                    ["Confidence", <Confidence key="c" value={r.confidence} />],
                    ["Fraud risk", <StatusBadge key="f" kind="risk" value={r.fraud_risk} plain />],
                    ["Evidence", `${r.evidence_store.evidences.length} items · ${r.assertions.length} assertions`],
                    ["Files", r.inputs.length ? r.inputs.map((f) => f.filename).join(", ") : "None"],
                  ] as [string, React.ReactNode][])
                : []),
            ]}
          />
          {row.failure && (
            <Notice tone="risk">
              <b>Analysis failed.</b> {row.failure}
            </Notice>
          )}
        </>
      )}
    </Drawer>
  );
}

export function Claims() {
  const q = useWorkspace(),
    params = useSearchParams(),
    suffix = useSuffix();
  const [query, setQuery] = useState(params.get("q") ?? ""),
    [scope, setScope] = useState<Scope>("all"),
    [range, setRange] = useState("all"),
    [decision, setDecision] = useState("all"),
    [route, setRoute] = useState("all"),
    [risk, setRisk] = useState("all"),
    [status, setStatus] = useState("all"),
    [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "updated", dir: -1 }),
    [page, setPage] = useState(0),
    [preview, setPreview] = useState<Row | null>(null);
  const reset = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setPage(0);
  };
  const all = useMemo(() => q.data?.rows ?? [], [q.data]);
  const base = all.filter((r) => {
    const cut = range === "all" ? -Infinity : q.dataUpdatedAt - Number(range) * 86400000;
    return (
      (r.claim.claim_id + " " + r.claim.policy_id + " " + r.claim.incident.type).toLowerCase().includes(query.trim().toLowerCase()) &&
      Date.parse(r.claim.incident.date) >= cut &&
      (decision === "all" || (decision === "none" ? !r.result : r.result?.decision === decision)) &&
      (route === "all" || r.result?.route === route) &&
      (risk === "all" || r.result?.fraud_risk === risk) &&
      (status === "all" || r.status.toLowerCase() === status)
    );
  });
  const rows = base.filter(scopes.find((s) => s.value === scope)!.test).sort((a, b) => sort.dir * sorters[sort.key](a, b));
  const filtered = query || range !== "all" || decision !== "all" || route !== "all" || risk !== "all" || status !== "all";
  const onSort = (key: SortKey) => setSort((s) => ({ key, dir: s.key === key ? (-s.dir as 1 | -1) : key === "updated" ? -1 : 1 }));
  if (!q.data) return <State error={q.error} />;
  return (
    <div className="vc-page">
      <PageHeader
        crumbs={[{ label: "Workspace", href: "/dashboard" + suffix }, { label: "Claims" }]}
        title="Claims"
        sub="Every submitted claim with its processing state, coverage decision and review route."
        actions={<NewLink />}
      />
      {q.data.source === "fixtures" && (
        <Notice tone="accent">
          Showing the four <b>synthetic fixture</b> claims. Switch the data source on the overview to view persisted claims.
        </Notice>
      )}
      <section className="vc-card vc-claims" aria-label="Claims list">
        <div className="vc-claims-head">
          <Tabs
            label="Claim scope"
            items={scopes.map((s) => ({ value: s.value, label: s.label, count: base.filter(s.test).length }))}
            value={scope}
            onChange={reset(setScope)}
          />
          <Toolbar>
            <SearchField label="Search claims" placeholder="Search claim or policy ID" value={query} onChange={reset(setQuery)} />
            <FilterSelect label="Incident" value={range} onChange={reset(setRange)} options={ranges} />
            <FilterSelect label="Decision" value={decision} onChange={reset(setDecision)} options={decisions} />
            <FilterSelect label="Route" value={route} onChange={reset(setRoute)} options={routes} />
            <FilterSelect label="Risk" value={risk} onChange={reset(setRisk)} options={risks} />
            <FilterSelect label="Status" value={status} onChange={reset(setStatus)} options={statuses} />
            {filtered && (
              <button
                type="button"
                className="vc-btn vc-btn-ghost"
                onClick={() => {
                  setQuery("");
                  [setRange, setDecision, setRoute, setRisk, setStatus].forEach((f) => f("all"));
                  setPage(0);
                }}
              >
                Clear filters
              </button>
            )}
          </Toolbar>
        </div>
        <div className="vc-tablescroll">
          <table className="vc-grid vc-claimgrid">
            <thead>
              <tr>
                <SortHead k="id" sort={sort} onSort={onSort}>Claim</SortHead>
                <th scope="col">Incident</th>
                <SortHead k="date" sort={sort} onSort={onSort}>Incident date</SortHead>
                <SortHead k="estimated" sort={sort} onSort={onSort} num>Estimated</SortHead>
                <SortHead k="eligible" sort={sort} onSort={onSort} num>Eligible</SortHead>
                <th scope="col">Processing</th>
                <th scope="col">Decision</th>
                <th scope="col">Review route</th>
                <th scope="col">Risk</th>
                <th scope="col"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(page * PAGE, page * PAGE + PAGE).map((r) => (
                <tr key={r.claim.claim_id} aria-selected={preview?.claim.claim_id === r.claim.claim_id}>
                  <td className="vc-idcell">
                    <Link href={link(r) + suffix}>{r.claim.claim_id}</Link>
                    <small>{r.claim.policy_id}</small>
                  </td>
                  <td className="vc-incident">
                    {label(r.claim.incident.type)}
                    <small title={r.claim.incident.description}>{r.claim.incident.description ?? "—"}</small>
                  </td>
                  <td className="vc-mono-num">{r.claim.incident.date}</td>
                  <td className="is-num">{money(r.claim.estimated_amount_eur)}</td>
                  <td className="is-num">
                    {r.result ? (r.result.eligible_amount_eur == null ? <span className="vc-null">—</span> : money(r.result.eligible_amount_eur)) : <span className="vc-null">Pending</span>}
                  </td>
                  <td><StatusBadge kind="processing" value={r.status} plain /></td>
                  <td>{r.result ? <StatusBadge kind="decision" value={r.result.decision} /> : <span className="vc-null">—</span>}</td>
                  <td>{r.result ? <StatusBadge kind="route" value={r.result.route} plain short /> : <span className="vc-null">—</span>}</td>
                  <td>{r.result ? <StatusBadge kind="risk" value={r.result.fraud_risk} plain short /> : <span className="vc-null">—</span>}</td>
                  <td>
                    <div className="vc-rowactions">
                      <button type="button" className="vc-iconbtn" aria-label={"Preview " + r.claim.claim_id} onClick={() => setPreview(r)}>
                        <Eye size={17} aria-hidden />
                      </button>
                      <RowMenu
                        label={"More actions for " + r.claim.claim_id}
                        items={[
                          { href: link(r) + suffix, name: "Open claim" },
                          ...(r.result ? [{ href: link(r) + "/evidence" + suffix, name: "Evidence graph" }] : []),
                          ...(r.jobId ? [{ href: link(r) + "/analysis?job=" + encodeURIComponent(r.jobId), name: "Analysis run" }] : []),
                        ]}
                      />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!rows.length && (
            <EmptyState icon={FileSearch} title="No claims match this view" compact>
              Adjust the scope or clear the filters to see more claims.
            </EmptyState>
          )}
        </div>
        <Pager page={page} size={PAGE} total={rows.length} onPage={setPage} noun="claims" />
      </section>
      <ClaimPreview row={preview} onClose={() => setPreview(null)} suffix={suffix} />
    </div>
  );
}
