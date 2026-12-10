"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ArrowDown, ArrowUp, ChevronsUpDown, Eye, FileSearch, Network, Workflow } from "lucide-react";
import { State, NewLink } from "./shared";
import { money, label } from "./model";
import { useClaimDetail, useClaimList } from "./claims-api";
import type { ClaimSummary } from "@/lib/claims/types";
import type { Scope } from "@/lib/claims/schema";
import { PageHeader, KeyValues } from "./kit/page";
import { StatusBadge, Confidence } from "./kit/status";
import { Toolbar, SearchField, FilterSelect, Tabs, Pager } from "./kit/controls";
import { Drawer } from "./kit/overlay";
import { EmptyState, Notice } from "./kit/states";
import { RowMenu } from "./kit/primitives";
import "./pages.css";

const scopes: { value: Scope; label: string }[] = [
  { value: "all", label: "All claims" },
  { value: "processing", label: "Processing" },
  { value: "covered", label: "Covered" },
  { value: "human_review", label: "Human review" },
  { value: "fraud_review", label: "Fraud review" },
  { value: "not_covered", label: "Not covered" },
];
const ranges = [["all", "Any date"], ["7", "Last 7 days"], ["30", "Last 30 days"], ["90", "Last 90 days"]] as const;
const decisions = [["all", "Any"], ["covered", "Covered"], ["not_covered", "Not covered"], ["undetermined", "Undetermined"], ["none", "No result"]] as const;
const routes = [["all", "Any"], ["automatic", "Automatic"], ["human_review", "Human review"], ["fraud_review", "Fraud review"]] as const;
const risks = [["all", "Any"], ["low", "Low"], ["medium", "Medium"], ["high", "High"], ["unknown", "Unknown"]] as const;
const statuses = [
  ["all", "Any"],
  ["received", "Not analysed"],
  ["queued", "Queued"],
  ["analyzing", "Analysing"],
  ["awaiting_review", "Awaiting review"],
  ["completed", "Completed"],
  ["failed", "Failed"],
] as const;
const archives = [["exclude", "Active"], ["only", "Archived"], ["include", "Active and archived"]] as const;

type SortKey = "updated" | "reference" | "incident_date" | "estimated" | "eligible";
const PAGE = 10;
const claimHref = (id: string) => "/claims/" + encodeURIComponent(id);
const isoDaysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

function SortHead({
  k,
  sort,
  onSort,
  children,
  num,
}: {
  k: SortKey;
  sort: { key: SortKey; dir: "asc" | "desc" };
  onSort: (k: SortKey) => void;
  children: React.ReactNode;
  num?: boolean;
}) {
  const on = sort.key === k;
  const Icon = !on ? ChevronsUpDown : sort.dir === "asc" ? ArrowUp : ArrowDown;
  return (
    <th scope="col" className={num ? "is-num" : undefined} aria-sort={on ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
      <button type="button" onClick={() => onSort(k)}>
        {children}
        <Icon size={13} aria-hidden />
      </button>
    </th>
  );
}

/** Quick preview of a claim without leaving the list. Loads the persisted analysis on open. */
export function ClaimPreview({ claim, onClose }: { claim: ClaimSummary | null; onClose: () => void }) {
  const detail = useClaimDetail(claim?.id ?? "");
  const r = claim && detail.data?.claim.id === claim.id ? detail.data.row.result : null;
  return (
    <Drawer
      open={!!claim}
      onClose={onClose}
      eyebrow="Claim preview"
      title={claim?.id}
      footer={
        claim && (
          <>
            <Link className="vc-btn vc-btn-primary vc-btn-sm" href={claimHref(claim.id)}>
              <FileSearch size={15} aria-hidden /> Open claim
            </Link>
            {claim.decision && (
              <Link className="vc-btn vc-btn-outline vc-btn-sm" href={claimHref(claim.id) + "/evidence"}>
                <Network size={15} aria-hidden /> Evidence graph
              </Link>
            )}
            {claim.jobId && (
              <Link className="vc-btn vc-btn-outline vc-btn-sm" href={claimHref(claim.id) + "/analysis?job=" + encodeURIComponent(claim.jobId)}>
                <Workflow size={15} aria-hidden /> Analysis run
              </Link>
            )}
          </>
        )
      }
    >
      {claim && (
        <>
          <div className="vc-chiprow">
            <StatusBadge kind="processing" value={claim.status} />
            {claim.decision && <StatusBadge kind="decision" value={claim.decision} />}
            {claim.route && <StatusBadge kind="route" value={claim.route} />}
            {claim.archived && <span className="vc-badge is-neutral">Archived</span>}
          </div>
          {r && <blockquote className="vc-statement">{r.explanation}</blockquote>}
          <KeyValues
            items={[
              ["Policy", <code key="p">{claim.policyId}</code>],
              ["Incident", label(claim.incident.type) + " · " + claim.incident.date],
              ["Description", claim.incident.description ?? "—"],
              ["Estimated", money(claim.estimatedAmountEur == null ? null : Number(claim.estimatedAmountEur))],
              [
                "Eligible",
                claim.decision ? (claim.eligibleAmountEur == null ? "No payable amount" : money(Number(claim.eligibleAmountEur))) : "No analysis result yet",
              ],
              ["Created by", claim.createdBy ?? "Synthetic dataset"],
              ...(r
                ? ([
                    ["Confidence", <Confidence key="c" value={r.confidence} />],
                    ["Fraud risk", <StatusBadge key="f" kind="risk" value={r.fraud_risk} plain />],
                    ["Evidence", `${r.evidence_store.evidences.length} items · ${r.assertions.length} assertions`],
                  ] as [string, React.ReactNode][])
                : []),
            ]}
          />
          {claim.status === "failed" && (
            <Notice tone="risk">
              <b>Analysis failed.</b> Open the claim to see the run and start a new analysis.
            </Notice>
          )}
        </>
      )}
    </Drawer>
  );
}

export function Claims() {
  const params = useSearchParams();
  const [query, setQuery] = useState(params.get("q") ?? ""),
    [debounced, setDebounced] = useState(query),
    [scope, setScope] = useState<Scope>("all"),
    [range, setRange] = useState("all"),
    [decision, setDecision] = useState("all"),
    [route, setRoute] = useState("all"),
    [risk, setRisk] = useState("all"),
    [status, setStatus] = useState("all"),
    [archived, setArchived] = useState("exclude"),
    [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" }>({ key: "updated", dir: "desc" }),
    [page, setPage] = useState(0),
    [preview, setPreview] = useState<ClaimSummary | null>(null);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), 300);
    return () => clearTimeout(t);
  }, [query]);
  const search = new URLSearchParams({ scope, sort: sort.key, dir: sort.dir, page: String(page + 1), pageSize: String(PAGE), archived });
  if (debounced) search.set("q", debounced);
  if (range !== "all") search.set("from", isoDaysAgo(Number(range)));
  for (const [k, v] of [["decision", decision], ["route", route], ["risk", risk], ["status", status]] as const) if (v !== "all") search.set(k, v);
  const q = useClaimList(search);
  const reset = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setPage(0);
  };
  const filtered = query || range !== "all" || decision !== "all" || route !== "all" || risk !== "all" || status !== "all" || archived !== "exclude";
  const onSort = (key: SortKey) => {
    setSort((s) => ({ key, dir: s.key === key ? (s.dir === "asc" ? "desc" : "asc") : key === "updated" ? "desc" : "asc" }));
    setPage(0);
  };
  if (!q.data) return <State error={q.error} />;
  const { items, total, counts } = q.data;
  return (
    <div className="vc-page">
      <PageHeader
        crumbs={[{ label: "Workspace", href: "/dashboard" }, { label: "Claims" }]}
        title="Claims"
        sub="Every claim you can access, with its processing state, coverage decision and review route."
        actions={<NewLink />}
      />
      {q.error && (
        <Notice tone="risk">
          {(q.error as Error).message} The list below may be out of date.
        </Notice>
      )}
      <section className="vc-card vc-claims" aria-label="Claims list" aria-busy={q.isFetching}>
        <div className="vc-claims-head">
          <Tabs
            label="Claim scope"
            items={scopes.map((s) => ({ value: s.value, label: s.label, count: counts[s.value] }))}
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
            <FilterSelect label="Records" value={archived} onChange={reset(setArchived)} options={archives} />
            {filtered && (
              <button
                type="button"
                className="vc-btn vc-btn-ghost"
                onClick={() => {
                  setQuery("");
                  [setRange, setDecision, setRoute, setRisk, setStatus].forEach((f) => f("all"));
                  setArchived("exclude");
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
                <SortHead k="reference" sort={sort} onSort={onSort}>Claim</SortHead>
                <th scope="col">Incident</th>
                <SortHead k="incident_date" sort={sort} onSort={onSort}>Incident date</SortHead>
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
              {items.map((c) => (
                <tr key={c.id} aria-selected={preview?.id === c.id}>
                  <td className="vc-idcell">
                    <Link href={claimHref(c.id)}>{c.id}</Link>
                    <small>
                      {c.policyId}
                      {c.archived && " · archived"}
                    </small>
                  </td>
                  <td className="vc-incident">
                    {label(c.incident.type)}
                    <small title={c.incident.description ?? undefined}>{c.incident.description ?? "—"}</small>
                  </td>
                  <td className="vc-mono-num">{c.incident.date}</td>
                  <td className="is-num">{c.estimatedAmountEur == null ? <span className="vc-null">—</span> : money(Number(c.estimatedAmountEur))}</td>
                  <td className="is-num">
                    {c.decision ? (c.eligibleAmountEur == null ? <span className="vc-null">—</span> : money(Number(c.eligibleAmountEur))) : <span className="vc-null">Pending</span>}
                  </td>
                  <td><StatusBadge kind="processing" value={c.status} plain /></td>
                  <td>{c.decision ? <StatusBadge kind="decision" value={c.decision} /> : <span className="vc-null">—</span>}</td>
                  <td>{c.route ? <StatusBadge kind="route" value={c.route} plain short /> : <span className="vc-null">—</span>}</td>
                  <td>{c.risk ? <StatusBadge kind="risk" value={c.risk} plain short /> : <span className="vc-null">—</span>}</td>
                  <td>
                    <div className="vc-rowactions">
                      <button type="button" className="vc-iconbtn" aria-label={"Preview " + c.id} onClick={() => setPreview(c)}>
                        <Eye size={17} aria-hidden />
                      </button>
                      <RowMenu
                        label={"More actions for " + c.id}
                        items={[
                          { href: claimHref(c.id), name: "Open claim" },
                          ...(c.decision ? [{ href: claimHref(c.id) + "/evidence", name: "Evidence graph" }] : []),
                          ...(c.jobId ? [{ href: claimHref(c.id) + "/analysis?job=" + encodeURIComponent(c.jobId), name: "Analysis run" }] : []),
                        ]}
                      />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!items.length && (
            <EmptyState icon={FileSearch} title={counts.all || filtered ? "No claims match this view" : "No claims yet"} compact>
              {counts.all || filtered ? "Adjust the scope or clear the filters to see more claims." : "Create a claim to start an analysis."}
            </EmptyState>
          )}
        </div>
        <Pager page={page} size={PAGE} total={total} onPage={setPage} noun="claims" />
      </section>
      <ClaimPreview claim={preview} onClose={() => setPreview(null)} />
    </div>
  );
}
