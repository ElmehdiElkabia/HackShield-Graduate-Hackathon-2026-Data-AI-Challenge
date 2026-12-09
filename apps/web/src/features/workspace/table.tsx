"use client";
import Link from "next/link";
import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { ArrowUpRight, Search } from "lucide-react";
import { useWorkspace, State, Heading, NewLink, Badge } from "./shared";
import { type Row, money, label, link } from "./model";
export function ClaimsTable({
  rows,
  compact = false,
  evidence = false,
}: {
  rows: Row[];
  compact?: boolean;
  evidence?: boolean;
}) {
  const src = useSearchParams().get("source");
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            {[
              "Claim ID",
              "Incident",
              ...(!compact
                ? ["Incident date", "Estimated", "Eligible", "Processing"]
                : []),
              "Decision",
              "Review route",
              ...(!compact ? ["Risk", "Last updated"] : []),
              "Open",
            ].map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const url =
              link(r) +
              (evidence ? "/evidence" : "") +
              (src ? "?source=" + encodeURIComponent(src) : "");
            return (
              <tr key={r.claim.claim_id}>
                <td>
                  <Link href={url}>{r.claim.claim_id}</Link>
                  <small>{r.claim.policy_id}</small>
                </td>
                <td>{label(r.claim.incident.type)}</td>
                {!compact && (
                  <>
                    <td>{r.claim.incident.date}</td>
                    <td>{money(r.claim.estimated_amount_eur)}</td>
                    <td>{money(r.result?.eligible_amount_eur)}</td>
                    <td>{label(r.status)}</td>
                  </>
                )}
                <td>
                  <Badge value={r.result?.decision ?? "pending"} />
                </td>
                <td>{label(r.result?.route)}</td>
                {!compact && (
                  <>
                    <td>{label(r.result?.fraud_risk)}</td>
                    <td>{r.originals ? "—" : r.updated.slice(0, 10)}</td>
                  </>
                )}
                <td>
                  <Link aria-label={"Open " + r.claim.claim_id} href={url}>
                    <ArrowUpRight size={17} />
                  </Link>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {!rows.length && <p>No claims match this view.</p>}
    </div>
  );
}
export function Claims({ evidence = false }: { evidence?: boolean }) {
  const q = useWorkspace(),
    params = useSearchParams();
  const [query, setQuery] = useState(params.get("q") ?? ""),
    [filter, setFilter] = useState("all"),
    [sort, setSort] = useState("new"),
    [page, setPage] = useState(0);
  if (!q.data) return <State error={q.error} />;
  const rows = q.data.rows
    .filter(
      (r) =>
        (
          r.claim.claim_id +
          " " +
          r.claim.policy_id +
          " " +
          r.claim.incident.type
        )
          .toLowerCase()
          .includes(query.toLowerCase()) &&
        (filter === "all" || r.result?.route === filter),
    )
    .sort((a, b) =>
      sort === "new"
        ? b.updated.localeCompare(a.updated)
        : a.claim.claim_id.localeCompare(b.claim.claim_id),
    );
  return (
    <>
      <Heading
        title={evidence ? "Evidence explorer" : "All claims"}
        sub={
          evidence
            ? "Select a claim to inspect its evidence trail."
            : "Search and investigate claims across the workspace."
        }
        action={<NewLink />}
      />
      <section className="panel">
        <div className="filters">
          <label>
            <Search size={16} />
            <input
              aria-label="Filter claims"
              placeholder="Claim or policy ID"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setPage(0);
              }}
            />
          </label>
          <select
            aria-label="Review route"
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value);
              setPage(0);
            }}
          >
            {["all", "automatic", "human_review", "fraud_review"].map((f) => (
              <option key={f} value={f}>
                {f === "all" ? "All routes" : label(f)}
              </option>
            ))}
          </select>
          <select
            aria-label="Sort claims"
            value={sort}
            onChange={(e) => setSort(e.target.value)}
          >
            <option value="new">Last updated</option>
            <option value="id">Claim ID</option>
          </select>
        </div>
        <ClaimsTable
          rows={rows.slice(page * 10, page * 10 + 10)}
          evidence={evidence}
        />
        <div className="line">
          <small>{rows.length} matching claims</small>
          <button disabled={!page} onClick={() => setPage(page - 1)}>
            Previous
          </button>
          <button
            disabled={(page + 1) * 10 >= rows.length}
            onClick={() => setPage(page + 1)}
          >
            Next
          </button>
        </div>
      </section>
    </>
  );
}
