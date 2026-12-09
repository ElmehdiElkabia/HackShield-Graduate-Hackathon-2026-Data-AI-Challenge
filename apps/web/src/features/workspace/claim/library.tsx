"use client";
import { useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { FileText, LayoutGrid, List, Search } from "lucide-react";
import { State, useSuffix, useWorkspace } from "../shared";
import { label, link } from "../model";
import { PageHeader } from "../kit/page";
import { StatusBadge, Confidence } from "../kit/status";
import { FilterSelect, SearchField, Tabs, Toolbar, Pager } from "../kit/controls";
import { Drawer } from "../kit/overlay";
import { EmptyState, Notice } from "../kit/states";
import { EvidenceDetail, SourceIcon, sourceMeta } from "../kit/evidence";
import { allEvidence, bytes, clauseOf, isImage, previewUrl, sourceTypes } from "../evidence-model";
import "../pages.css";

type Tab = "evidence" | "files";
const bands: Record<string, [number, number]> = { high: [0.9, 1.01], medium: [0.6, 0.9], low: [0, 0.6] };

export function EvidenceLibrary() {
  const q = useWorkspace(),
    suffix = useSuffix();
  const [tab, setTab] = useState<Tab>("evidence"),
    [view, setView] = useState<"grid" | "list">("grid"),
    [query, setQuery] = useState(""),
    [type, setType] = useState("all"),
    [claim, setClaim] = useState("all"),
    [conf, setConf] = useState("all"),
    [page, setPage] = useState(1),
    [open, setOpen] = useState<string | null>(null);
  if (!q.data) return <State error={q.error} />;
  const rows = q.data.rows;
  const entries = allEvidence(rows);
  const term = query.trim().toLowerCase();
  const list = entries.filter(({ evidence: e, row, file }) => {
    if (type !== "all" && e.source_type !== type) return false;
    if (claim !== "all" && row.claim.claim_id !== claim) return false;
    if (conf !== "all" && !(e.confidence >= bands[conf][0] && e.confidence < bands[conf][1])) return false;
    return !term || [e.evidence_id, row.claim.claim_id, file?.filename ?? "", e.source_ref ?? "", e.claim].some((s) => s.toLowerCase().includes(term));
  });
  const files = rows.flatMap((row) => (row.result?.inputs ?? []).map((f) => ({ f, row }))).filter(({ f, row }) => {
    if (claim !== "all" && row.claim.claim_id !== claim) return false;
    return !term || [f.filename, f.file_id, row.claim.claim_id].some((s) => s.toLowerCase().includes(term));
  });
  const size = view === "grid" ? 12 : 15;
  const shown = list.slice((page - 1) * size, page * size);
  const sel = entries.find((x) => x.row.claim.claim_id + "/" + x.evidence.evidence_id === open);
  const reset = (fn: (v: string) => void) => (v: string) => {
    fn(v);
    setPage(1);
  };
  const filtered = query || type !== "all" || claim !== "all" || conf !== "all";
  return (
    <div className="vc-page">
      <PageHeader
        crumbs={[{ label: "Workspace" }, { label: "Evidence library" }]}
        title="Evidence library"
        sub="Every observation the engine extracted, across claims, with its source and confidence."
      />
      {q.data.source === "fixtures" && (
        <Notice>
          Showing evidence from the four <b>synthetic fixture</b> claims. Fixture results come from the mock engine, not a benchmark run.
        </Notice>
      )}
      <div className="vc-card">
        <div className="vc-libhead">
          <Tabs<Tab>
            label="Library sections"
            value={tab}
            onChange={(t) => {
              setTab(t);
              setPage(1);
            }}
            items={[
              { value: "evidence", label: "Evidence", count: entries.length },
              { value: "files", label: "Source files", count: rows.reduce((n, r) => n + (r.result?.inputs.length ?? 0), 0) },
            ]}
          />
        </div>
        <Toolbar>
          <SearchField label="Search evidence" placeholder={tab === "evidence" ? "Evidence ID, claim ID or filename" : "Filename or claim ID"} value={query} onChange={reset(setQuery)} />
          {tab === "evidence" && (
            <FilterSelect
              label="Source"
              value={type}
              onChange={reset(setType)}
              options={[["all", "Any"], ...sourceTypes.map((t) => [t, sourceMeta[t].label] as [string, string])]}
            />
          )}
          <FilterSelect label="Claim" value={claim} onChange={reset(setClaim)} options={[["all", "Any"], ...rows.map((r) => [r.claim.claim_id, r.claim.claim_id] as [string, string])]} />
          {tab === "evidence" && (
            <FilterSelect
              label="Confidence"
              value={conf}
              onChange={reset(setConf)}
              options={[
                ["all", "Any"],
                ["high", "90% and above"],
                ["medium", "60–89%"],
                ["low", "Below 60%"],
              ]}
            />
          )}
          {filtered && (
            <button
              type="button"
              className="vc-btn vc-btn-ghost vc-btn-sm"
              onClick={() => {
                setQuery("");
                setType("all");
                setClaim("all");
                setConf("all");
                setPage(1);
              }}
            >
              Clear filters
            </button>
          )}
          {tab === "evidence" && (
            <div className="vc-viewtoggle" role="group" aria-label="Layout">
              <button type="button" aria-pressed={view === "grid"} onClick={() => setView("grid")} aria-label="Grid view">
                <LayoutGrid size={15} />
              </button>
              <button type="button" aria-pressed={view === "list"} onClick={() => setView("list")} aria-label="List view">
                <List size={15} />
              </button>
            </div>
          )}
        </Toolbar>

        {tab === "evidence" ? (
          !list.length ? (
            <EmptyState icon={Search} title={entries.length ? "No evidence matches" : "No evidence yet"}>
              {type === "audio"
                ? "No audio evidence exists in this workspace. The current engine does not produce audio observations."
                : entries.length
                  ? "Change the search or filters."
                  : "Evidence appears here once claims have been analysed."}
            </EmptyState>
          ) : view === "grid" ? (
            <div className="vc-evgrid">
              {shown.map(({ evidence: e, row, file }) => {
                const url = file && previewUrl(row, file.filename);
                return (
                  <button type="button" key={row.claim.claim_id + e.evidence_id} className="vc-evcard" onClick={() => setOpen(row.claim.claim_id + "/" + e.evidence_id)}>
                    <span className="vc-evcard-top">
                      <SourceIcon type={e.source_type} size={30} />
                      <span>
                        <code>{e.evidence_id}</code>
                        <small>{sourceMeta[e.source_type].label}{clauseOf(e) ? " · " + clauseOf(e) : ""}</small>
                      </span>
                      {url && isImage(file!.filename) && <Image unoptimized src={url} alt="" width={40} height={40} className="vc-evcard-thumb" />}
                    </span>
                    <span className="vc-evcard-text">{e.claim}</span>
                    <span className="vc-evcard-foot">
                      <Confidence value={e.confidence} />
                      <span className="vc-mono">{row.claim.claim_id}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="vc-tablescroll">
              <table className="vc-grid">
                <thead>
                  <tr>
                    <th scope="col">Evidence</th>
                    <th scope="col">Statement</th>
                    <th scope="col">Source</th>
                    <th scope="col">Confidence</th>
                    <th scope="col">Claim</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map(({ evidence: e, row, file }) => (
                    <tr key={row.claim.claim_id + e.evidence_id}>
                      <td>
                        <button type="button" className="vc-evrowbtn" onClick={() => setOpen(row.claim.claim_id + "/" + e.evidence_id)}>
                          <SourceIcon type={e.source_type} size={26} />
                          <code>{e.evidence_id}</code>
                        </button>
                      </td>
                      <td className="vc-evstmt">{e.claim}</td>
                      <td>
                        <small className="vc-mono">{file?.filename ?? e.source_ref ?? "—"}</small>
                      </td>
                      <td>
                        <Confidence value={e.confidence} />
                      </td>
                      <td>
                        <Link className="vc-link" href={link(row) + suffix}>
                          {row.claim.claim_id}
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : files.length ? (
          <div className="vc-filegrid vc-filegrid-pad">
            {files.map(({ f, row }) => {
              const url = previewUrl(row, f.filename);
              return (
                <article key={row.claim.claim_id + f.file_id} className="vc-filecard vc-filecard-flat">
                  <div className="vc-filecard-media">
                    {url && isImage(f.filename) ? <Image unoptimized src={url} alt={"Preview of " + f.filename} width={320} height={180} /> : <FileText size={30} strokeWidth={1.4} aria-hidden />}
                    <span className="vc-fileid">{f.file_id}</span>
                  </div>
                  <div className="vc-filecard-body">
                    <b title={f.filename}>{f.filename}</b>
                    <small>
                      {label(f.kind)} · {bytes(f.size_bytes)} ·{" "}
                      <Link className="vc-link" href={link(row) + suffix}>
                        {row.claim.claim_id}
                      </Link>
                    </small>
                    <StatusBadge kind="file" value={f.status} />
                    {url && (
                      <a className="vc-linkbtn" href={url} target="_blank" rel="noreferrer">
                        Open original
                      </a>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <EmptyState icon={FileText} title="No source files">No uploaded files match.</EmptyState>
        )}
        {tab === "evidence" && list.length > size && (
          <div className="vc-libfoot">
            <Pager page={page} size={size} total={list.length} onPage={setPage} noun="items" />
          </div>
        )}
      </div>
      <Drawer open={!!sel} onClose={() => setOpen(null)} eyebrow="Evidence" title={sel?.evidence.evidence_id}>
        {sel && (
          <EvidenceDetail
            evidence={sel.evidence}
            result={sel.result}
            row={sel.row}
            suffix={suffix}
            onSelect={(id) => setOpen(sel.row.claim.claim_id + "/" + id)}
          />
        )}
      </Drawer>
    </div>
  );
}
