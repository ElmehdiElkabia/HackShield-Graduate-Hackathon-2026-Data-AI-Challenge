"use client";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  Handle,
  Position,
  MarkerType,
  useReactFlow,
  type Node,
  type Edge,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
  CircleOff,
  FileText,
  FolderOpen,
  Gavel,
  GitBranch,
  ImageIcon,
  List,
  Quote,
  RotateCcw,
  Scale,
  ScrollText,
  ShieldAlert,
  Siren,
  TriangleAlert,
  Waypoints,
  type LucideIcon,
} from "lucide-react";
import { useSearchParams } from "next/navigation";
import type { ReviewState, RunView } from "@/lib/claims/types";
import { useReviewState } from "../claims-api";
import { Annotations, SemanticSummary, VerdictBadge } from "./human-review";
import { resolveSource } from "@/lib/analysis/refs";
import { traceability, type CheckStatus } from "@/lib/analysis/traceability";
import type { ClaimResult } from "@/lib/ai/types";
import { State } from "../shared";
import { label, link, money, type Row } from "../model";
import { useSelectedRun } from "./use-run";
import { ProvenanceBadge, ProvenanceNotice, RunSelector } from "./provenance";
import { PageHeader, KeyValues } from "../kit/page";
import { StatusBadge, Confidence } from "../kit/status";
import { SearchField, Chip, Tabs } from "../kit/controls";
import { EmptyState, ErrorState, Notice } from "../kit/states";
import { EvidenceDetail, EvidenceId, SourceIcon, sourceMeta } from "../kit/evidence";
import { bytes, isImage, previewUrl, sourceTypes } from "../evidence-model";
import { buildGraph, layout, lineage, NODE_W, type Dir, type GNode, type Kind } from "@/lib/analysis/graph";
import "../pages.css";

const kindMeta: Record<Kind, { label: string; icon: LucideIcon; color: string }> = {
  claim: { label: "Claim declaration", icon: ShieldAlert, color: "#00008f" },
  image: { label: "Supporting image", icon: ImageIcon, color: "#64748b" },
  document: { label: "Supporting document", icon: FileText, color: "#64748b" },
  source: { label: "Contract document", icon: FolderOpen, color: "#64748b" },
  evidence: { label: "Extracted evidence", icon: Quote, color: "#2563eb" },
  clause: { label: "Contract clause", icon: ScrollText, color: "#0f766e" },
  missing: { label: "Missing reference", icon: CircleOff, color: "#dc2626" },
  assertion: { label: "Decision assertion", icon: Scale, color: "#4f46e5" },
  contradiction: { label: "Consistency issue", icon: TriangleAlert, color: "#d97706" },
  signal: { label: "Fraud signal", icon: Siren, color: "#b91c1c" },
  decision: { label: "Final decision", icon: Gavel, color: "#16a34a" },
};

type Data = GNode & { dim: boolean; hit: boolean; decision?: string; dir: Dir; notes: number; verdict?: string | null };

const GraphNode = memo(function GraphNode({ data, selected }: NodeProps<Node<Data>>) {
  const m = kindMeta[data.kind];
  const Icon = data.kind === "evidence" && data.evidence ? sourceMeta[data.evidence.source_type].icon : m.icon;
  return (
    <div
      className={
        "vc-gnode is-" + data.kind + (selected ? " is-selected" : "") + (data.dim ? " is-dim" : "") + (data.hit ? " is-hit" : "") + (data.decision ? " d-" + data.decision : "") + (data.warnings.length ? " has-warning" : "") + (data.unlinked ? " is-unlinked" : "")
      }
      title={data.warnings.join(" ") || undefined}
    >
      {data.kind !== "claim" && <Handle type="target" position={data.dir === "LR" ? Position.Left : Position.Top} isConnectable={false} />}
      <i aria-hidden>
        <Icon size={15} strokeWidth={1.9} />
      </i>
      <div>
        <small>
          {data.kind === "evidence" && data.evidence ? sourceMeta[data.evidence.source_type].label : m.label}
          {data.unlinked && " · unlinked"}
          {!!data.warnings.length && " · ⚠"}
          {data.notes > 0 && ` · ${data.notes} note${data.notes > 1 ? "s" : ""}`}
          {data.kind === "assertion" && (data.verdict ? " · " + data.verdict.replaceAll("_", " ").toLowerCase() : " · unreviewed")}
        </small>
        <b>{data.title}</b>
        <span>{data.subtitle}</span>
      </div>
      {data.kind !== "decision" && <Handle type="source" position={data.dir === "LR" ? Position.Right : Position.Bottom} isConnectable={false} />}
    </div>
  );
});
const nodeTypes = { vc: GraphNode };

const ok = (id: string) => "ev:" + id;
function Warnings({ node }: { node: GNode }) {
  return node.warnings.length ? (
    <div className="vc-notice is-risk" role="alert">
      {node.warnings.map((w) => (
        <div key={w}>{w}</div>
      ))}
    </div>
  ) : null;
}

/** Annotation target of a graph node (its evidence ID, or the issue/signal index), if it can be annotated. */
const noteTarget = (n: GNode) =>
  n.evidence ? { type: "EVIDENCE" as const, target: n.evidence.evidence_id } : n.kind === "signal" ? { type: "FRAUD_SIGNAL" as const, target: n.id } : n.kind === "contradiction" ? { type: "CONSISTENCY_ISSUE" as const, target: n.id } : null;

function NodeNotes({ node, row, review }: { node: GNode; row: Row; review?: ReviewState }) {
  const t = noteTarget(node);
  if (!t || !review) return null;
  return (
    <>
      <h3 className="vc-subhead">Reviewer annotations</h3>
      <Annotations claimId={row.claim.claim_id} runId={review.runId} state={review} targetType={t.type} target={t.target} />
    </>
  );
}

function Inspector({ node, row, r, view, review, select }: { node: GNode | null; row: Row; r: ClaimResult; view?: RunView; review?: ReviewState; select: (id: string) => void }) {
  if (!node)
    return (
      <EmptyState icon={Waypoints} title="Select a node" compact>
        Click any node, or an item in the navigator, to inspect it and highlight its full lineage.
      </EmptyState>
    );
  const head = (
    <div className="vc-insp-head">
      <small>{kindMeta[node.kind].label}</small>
      <b className={node.kind === "evidence" || node.kind === "claim" ? "vc-mono" : ""}>{node.title}</b>
    </div>
  );
  if ((node.kind === "evidence" || node.kind === "clause") && node.evidence) {
    const src = resolveSource(r, node.evidence);
    const stored = src.type === "file" ? view?.files.find((f) => f.file_id === src.file.file_id) : undefined;
    return (
      <>
        <Warnings node={node} />
        <EvidenceDetail evidence={node.evidence} result={r} row={row} onSelect={(id) => select(ok(id))} />
        <h3 className="vc-subhead">Source verification</h3>
        {src.type === "file" ? (
          stored?.url ? (
            <>
              {isImage(src.file.filename) && (
                <div className="vc-insp-media">
                  {/* Authorized file endpoint, rendered only as an image; no region is highlighted because the result carries no localization. */}
                  <Image unoptimized src={stored.url} alt={"Source of " + node.evidence.evidence_id} width={300} height={170} />
                </div>
              )}
              <p className="vc-small">
                <a className="vc-link" href={stored.url} target="_blank" rel="noreferrer noopener">
                  Open {src.file.filename}
                </a>{" "}
                · {src.file.file_id}
                {node.evidence.source_ref?.includes("#") && <> · part <code>{node.evidence.source_ref.split("#").slice(1).join("#")}</code> (named by the engine; not highlighted)</>}
              </p>
            </>
          ) : (
            <div className="vc-notice is-warning">{src.file.filename} ({src.file.file_id}) cannot be opened: {stored?.note ?? "no stored copy is linked to this analysis."}</div>
          )
        ) : src.type === "declaration" ? (
          <button type="button" className="vc-linkbtn" onClick={() => select("claim")}>
            From the claim declaration{src.part ? " · " + src.part : ""}
          </button>
        ) : src.type === "contract" ? (
          <p className="vc-small">
            Contract document <code>{src.document}</code>
            {src.part && <> · {src.part}</>}. The clause text above is the engine&apos;s extract.
          </p>
        ) : (
          <div className="vc-notice is-risk" role="alert">Broken source reference: {src.reason}.</div>
        )}
        <NodeNotes node={node} row={row} review={review} />
      </>
    );
  }
  if (node.kind === "missing")
    return (
      <>
        {head}
        <Warnings node={node} />
        <p>An assertion cites this ID, but the EvidenceStore has no such entry. The citation cannot be verified.</p>
      </>
    );
  if (node.kind === "signal" || node.kind === "contradiction")
    return (
      <>
        {head}
        <blockquote className="vc-statement is-risk">{node.subtitle}</blockquote>
        {node.unlinked ? (
          <Notice>The engine reported this without naming any evidence ID, so it is shown unlinked rather than connected by guesswork.</Notice>
        ) : (
          <p className="vc-small">Linked to the evidence IDs this text names.</p>
        )}
        <Notice>{node.kind === "signal" ? "A fraud signal is a reason to investigate, not proof of fraud." : "Reported by the engine's consistency check. It routes the claim to review; it is not proof of fraud."}</Notice>
        <NodeNotes node={node} row={row} review={review} />
      </>
    );
  if (node.kind === "decision")
    return (
      <>
        {head}
        <div className="vc-chiprow">
          <StatusBadge kind="decision" value={r.decision} />
          <StatusBadge kind="route" value={r.route} />
        </div>
        <blockquote className="vc-statement">{r.explanation}</blockquote>
        <KeyValues
          items={[
            ["Confidence", <Confidence key="c" value={r.confidence} />],
            ["Eligible amount", r.eligible_amount_eur == null ? "No payable amount" : money(r.eligible_amount_eur)],
            ["Fraud score", `${r.fraud_score.toFixed(2)} · ${label(r.fraud_risk)}`],
            ["Produced by", r.produced_by],
            ["Provenance", view ? <ProvenanceBadge key="p" view={view} /> : "—"],
            ["Assertions", String(r.assertions.length)],
          ]}
        />
        {!!r.fraud_signals.length && (
          <>
            <h3 className="vc-subhead">Risk signals</h3>
            <ul className="vc-signals">
              {r.fraud_signals.map((s, i) => (
                <li key={i} className="is-risk">
                  <b>Risk signal</b>
                  {s}
                </li>
              ))}
            </ul>
          </>
        )}
      </>
    );
  if (node.kind === "assertion" && node.assertion)
    return (
      <>
        {head}
        <blockquote className="vc-statement">{node.assertion.statement}</blockquote>
        <h3 className="vc-subhead">Human semantic review</h3>
        {(() => {
          const a = review?.assessments.find((x) => x.index === node.assertion!.index);
          return (
            <p className="vc-small">
              <VerdictBadge v={a?.verdict ?? null} /> {a ? `${a.reviewer} · ${a.date.slice(0, 10)}${a.justification ? " · " + a.justification : ""}` : "No reviewer has assessed this assertion. Structural citation checks are not proof of support."}
            </p>
          );
        })()}
        <h3 className="vc-subhead">Cited evidence · {node.assertion.evidence_ids.length}</h3>
        <div className="vc-chiprow">
          {node.assertion.evidence_ids.map((id) => (
            <EvidenceId key={id} id={id} onClick={() => select("ev:" + id)} />
          ))}
        </div>
        <h3 className="vc-subhead">Related clauses</h3>
        <div className="vc-chiprow">{node.assertion.clause_ids.length ? node.assertion.clause_ids.map((c) => <span key={c} className="vc-clausetag">{c}</span>) : <small>None</small>}</div>
      </>
    );
  if ((node.kind === "image" || node.kind === "document") && node.file) {
    const url = previewUrl(row, node.file.filename);
    const stored = view?.files.find((f) => f.file_id === node.file!.file_id);
    return (
      <>
        {head}
        {url && isImage(node.file.filename) && (
          <div className="vc-insp-media">
            <Image unoptimized src={url} alt={"Preview of " + node.file.filename} width={300} height={170} />
          </div>
        )}
        <KeyValues
          items={[
            ["File ID", <code key="f">{node.file.file_id}</code>],
            ["Kind", label(node.file.kind)],
            ["Type", node.file.content_type || "—"],
            ["Size", bytes(node.file.size_bytes)],
            ["Engine status", <StatusBadge key="s" kind="file" value={node.file.status} />],
            ["Stored copy", stored ? (stored.url ? <a key="o" className="vc-link" href={stored.url} target="_blank" rel="noreferrer noopener">Open original</a> : stored.note ?? "Not available") : "Not linked"],
            ["SHA-256", stored?.sha256 ? <code key="h" title={stored.sha256}>{stored.sha256.slice(0, 16)}…</code> : "—"],
          ]}
        />
        <Warnings node={node} />
        <h3 className="vc-subhead">Extracted evidence · {node.file.evidence_ids.length}</h3>
        <div className="vc-chiprow">
          {node.file.evidence_ids.length ? node.file.evidence_ids.map((id) => <EvidenceId key={id} id={id} onClick={() => select("ev:" + id)} />) : <small>The engine extracted no evidence from this file.</small>}
        </div>
      </>
    );
  }
  if (node.kind === "claim")
    return (
      <>
        {head}
        <KeyValues
          items={[
            ["Policy", <code key="p">{row.claim.policy_id}</code>],
            ["Incident", label(row.claim.incident.type)],
            ["Date", row.claim.incident.date],
            ["Declared amount", money(row.claim.estimated_amount_eur)],
            ["Reported by", row.claim.reported_by ?? "—"],
          ]}
        />
        {row.claim.incident.description && <blockquote className="vc-statement">{row.claim.incident.description}</blockquote>}
      </>
    );
  return (
    <>
      {head}
      <blockquote className="vc-statement">{node.subtitle}</blockquote>
      <Warnings node={node} />
    </>
  );
}

const checkTone: Record<CheckStatus, string> = { pass: "is-success", fail: "is-risk", not_verified: "is-neutral", human_reviewed: "is-accent", not_available: "is-neutral" };
const checkLabel: Record<CheckStatus, string> = { pass: "Pass", fail: "Fail", not_verified: "Not verified", human_reviewed: "Human reviewed", not_available: "Not available" };

/** Citation and source traceability of the selected run. Existence of an ID is never presented as proof. */
export function TraceabilityPanel({ r, view, review, select }: { r: ClaimResult; view?: RunView; review?: ReviewState; select?: (id: string) => void }) {
  const t = traceability(r, {
    semantic: review?.metrics,
    schemaValid: view ? view.validation.status === "valid" : true,
    schemaIssues: view?.validation.issues,
    files: view?.files.map((f) => ({ file_id: f.file_id, available: f.available })),
    review: view?.review,
  });
  const stat = (n: number | string, l: string, bad = false) => (
    <div className={"vc-tstat" + (bad ? " is-bad" : "")}>
      <b>{n}</b>
      <small>{l}</small>
    </div>
  );
  return (
    <div className="vc-trace">
      <div className="vc-tstats">
        {stat(t.assertions, "Decision assertions")}
        {stat(t.evidenceReferences, "Evidence references")}
        {stat(t.existingReferences, "References found")}
        {stat(t.missingReferences.length, "Missing references", !!t.missingReferences.length)}
        {stat(t.clauseReferences.length, "Clauses referenced", t.clauseReferences.some((c) => !c.resolved))}
        {stat(t.unresolvedSources.length + t.unavailableFiles.length, "Unresolved sources", !!(t.unresolvedSources.length + t.unavailableFiles.length))}
      </div>
      {[
        ["Structural validation", t.checks.filter((c) => c.id !== "semantic")],
        ["Human semantic validation", t.checks.filter((c) => c.id === "semantic")],
      ].map(([title, list]) => (
        <section key={title as string}>
          <h3 className="vc-subhead">{title as string}</h3>
          <ul className="vc-checks">
            {(list as typeof t.checks).map((c) => (
              <li key={c.id}>
                <span className={"vc-badge " + checkTone[c.status]}>{checkLabel[c.status]}</span>
                <div>
                  <b>{c.label}</b>
                  <small>{c.detail}</small>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {review && <SemanticSummary metrics={review.metrics} />}
      {!!t.clauseReferences.length && (
        <>
          <h3 className="vc-subhead">Referenced clauses</h3>
          <div className="vc-chiprow">
            {t.clauseReferences.map((c) => (
              <span key={c.id} className={"vc-clausetag" + (c.resolved ? "" : " is-missing")} title={c.resolved ? undefined : "No contract evidence carries this clause"}>
                {c.id}
              </span>
            ))}
          </div>
        </>
      )}
      {!!t.missingReferences.length && (
        <div className="vc-notice is-risk" role="alert">
          Cited but missing from the EvidenceStore: {t.missingReferences.map((m) => <code key={m}>{m} </code>)}
        </div>
      )}
      {!!t.unresolvedSources.length && (
        <div className="vc-notice is-warning">
          <b>Unresolved source references</b>
          <ul className="vc-plainlist">
            {t.unresolvedSources.map((u) => (
              <li key={u.evidence_id}>
                {select ? (
                  <button type="button" className="vc-linkbtn" onClick={() => select(ok(u.evidence_id))}>
                    {u.evidence_id}
                  </button>
                ) : (
                  <code>{u.evidence_id}</code>
                )}{" "}
                · <code>{u.source_ref ?? "—"}</code> · {u.reason}
              </li>
            ))}
          </ul>
        </div>
      )}
      {!!t.unavailableFiles.length && <div className="vc-notice is-warning">Input files without an inspectable stored copy: {t.unavailableFiles.join(", ")}.</div>}
      {!!(t.citations.notUsedByAssertions.length || t.citations.citedButNotListed.length) && (
        <div className="vc-notice is-warning">
          Citation list and assertions disagree: {[...t.citations.notUsedByAssertions, ...t.citations.citedButNotListed].join(", ")}.
        </div>
      )}
    </div>
  );
}

function Canvas({ row, r, view, review, focus }: { row: Row; r: ClaimResult; view?: RunView; review?: ReviewState; focus: string | null }) {
  const flow = useReactFlow();
  const graph = useMemo(() => buildGraph(row.claim, r), [row.claim, r]);
  const wrap = useRef<HTMLDivElement>(null),
    [box, setBox] = useState<{ w: number; h: number } | null>(null);
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setBox({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const layouts = useMemo(() => ({ LR: layout(graph.nodes, graph.edges, "LR"), TB: layout(graph.nodes, graph.edges, "TB") }), [graph]);
  // Pick the orientation that fits the canvas at the larger zoom.
  const fit = (d: Dir) => (box ? Math.min(box.w / layouts[d].size.w, box.h / layouts[d].size.h) : 0);
  const dir: Dir = box && fit("TB") > fit("LR") * 1.1 ? "TB" : "LR";
  const pos = layouts[dir].pos;
  useEffect(() => {
    const t = requestAnimationFrame(() => void flow.fitView({ padding: 0.1 }));
    return () => cancelAnimationFrame(t);
  }, [dir, flow, box]);
  const [selected, setSelected] = useState<string | null>(() => (focus && graph.nodes.some((n) => n.id === focus) ? focus : null)),
    [panel, setPanel] = useState<"inspector" | "trace">("inspector"),
    [types, setTypes] = useState<Set<string>>(new Set()),
    [query, setQuery] = useState(""),
    [mode, setMode] = useState<"graph" | "list">("graph");
  const visible = graph.nodes.filter((n) => !n.evidence || !types.size || types.has(n.evidence.source_type));
  const ids = new Set(visible.map((n) => n.id));
  const edges = graph.edges.filter((e) => ids.has(e.source) && ids.has(e.target));
  const lit = selected && ids.has(selected) ? lineage(selected, edges) : null;
  const q = query.trim().toLowerCase();
  const hit = (n: GNode) => !!q && (n.title + " " + n.subtitle).toLowerCase().includes(q);
  const select = (id: string) => {
    setSelected(id);
    setPanel("inspector");
    const p = pos.get(id);
    if (p && mode === "graph") void flow.setCenter(p.x + NODE_W / 2, p.y + 34, { zoom: Math.max(flow.getZoom(), 0.9), duration: 300 });
  };
  const nodes: Node<Data>[] = visible.map((n) => ({
    id: n.id,
    type: "vc",
    position: pos.get(n.id)!,
    selected: n.id === selected,
    data: {
      ...n,
      dim: !!lit && !lit.has(n.id),
      hit: hit(n),
      decision: n.kind === "decision" ? r.decision : undefined,
      dir,
      notes: review?.annotations.filter((a) => { const t = noteTarget(n); return !!t && a.targetType === t.type && a.target === t.target; }).length ?? 0,
      verdict: n.assertion ? (review?.assessments.find((a) => a.index === n.assertion!.index)?.verdict ?? null) : undefined,
    },
    ariaLabel: `${kindMeta[n.kind].label}: ${n.title}`,
  }));
  const titles = new Map(graph.nodes.map((n) => [n.id, n.title]));
  const flowEdges: Edge[] = edges.map((e) => {
    const on = !!lit && lit.has(e.source) && lit.has(e.target);
    const color = e.broken ? "#dc2626" : on ? "#2563eb" : "#a5b1c2";
    return {
      id: e.id,
      source: e.source,
      target: e.target,
      type: "default",
      animated: on && !e.broken,
      style: { stroke: color, strokeWidth: on ? 2 : 1.4, strokeDasharray: e.broken ? "5 4" : undefined, opacity: lit && !on ? 0.22 : 1 },
      markerEnd: { type: MarkerType.ArrowClosed, color, width: 16, height: 16 },
      ariaLabel: `${titles.get(e.source)} ${e.relation} ${titles.get(e.target)}`,
    };
  });
  const node = graph.nodes.find((n) => n.id === selected) ?? null;
  const group = (title: string, list: GNode[], render?: (n: GNode) => React.ReactNode) =>
    !!list.length && (
      <div className="vc-navgroup">
        <h3 className="vc-subhead">
          {title} <span>{list.length}</span>
        </h3>
        <ul>
          {list.map((n) => (
            <li key={n.id}>
              <button type="button" aria-pressed={n.id === selected} className={hit(n) ? "is-hit" : ""} onClick={() => select(n.id)}>
                {render ? render(n) : <FileText size={15} aria-hidden />}
                <span>
                  <b>{n.title}</b>
                  <small>{n.subtitle}</small>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    );
  const evNodes = visible.filter((n) => n.kind === "evidence");
  const counts = Object.fromEntries(sourceTypes.map((t) => [t, r.evidence_store.evidences.filter((e) => e.source_type === t).length]));
  const navFilter = (list: GNode[]) => (q ? list.filter(hit) : list);
  return (
    <div className="vc-explorer">
      <aside className="vc-card vc-navpanel" aria-label="Evidence navigator">
        <SearchField label="Search evidence" placeholder="Search by evidence ID or text" value={query} onChange={setQuery} />
        <div className="vc-chiprow vc-typefilter" role="group" aria-label="Source type">
          {sourceTypes.map((t) => (
            <Chip
              key={t}
              active={types.has(t)}
              disabled={!counts[t]}
              count={counts[t]}
              onClick={() => {
                const next = new Set(types);
                if (next.has(t)) next.delete(t);
                else next.add(t);
                setTypes(next);
              }}
            >
              {label(t)}
            </Chip>
          ))}
        </div>
        <div className="vc-navscroll">
          {group("Declaration and sources", navFilter(visible.filter((n) => ["claim", "image", "document", "source"].includes(n.kind))), (n) => {
            const Icon = kindMeta[n.kind].icon;
            return <i className="vc-navicon"><Icon size={14} /></i>;
          })}
          {group("Extracted evidence", navFilter(evNodes), (n) => <SourceIcon type={n.evidence!.source_type} size={26} />)}
          {group("Contract clauses", navFilter(visible.filter((n) => n.kind === "clause")), () => <SourceIcon type="contract" size={26} />)}
          {group("Missing references", navFilter(visible.filter((n) => n.kind === "missing")), () => <i className="vc-navicon is-risk"><CircleOff size={14} /></i>)}
          {group("Assertions", navFilter(visible.filter((n) => n.kind === "assertion")), () => <i className="vc-navicon"><Scale size={14} /></i>)}
          {group("Signals and issues", navFilter(visible.filter((n) => n.kind === "signal" || n.kind === "contradiction")), (n) => <i className="vc-navicon is-risk">{n.kind === "signal" ? <Siren size={14} /> : <TriangleAlert size={14} />}</i>)}
          {group("Outcome", navFilter(visible.filter((n) => n.kind === "decision")), () => <i className="vc-navicon"><Gavel size={14} /></i>)}
        </div>
      </aside>
      <section className="vc-card vc-canvas" aria-label="Evidence graph">
        <div className="vc-canvas-bar">
          <Tabs
            variant="segment"
            label="View"
            value={mode}
            onChange={setMode}
            items={[
              { value: "graph", label: "Graph" },
              { value: "list", label: "List" },
            ]}
          />
          <div className="vc-legend" aria-hidden>
            {(["image", "evidence", "clause", "assertion", "signal", "missing", "decision"] as Kind[]).map((k) => (
              <span key={k} className={"is-" + k}>
                <i />
                {kindMeta[k].label}
              </span>
            ))}
          </div>
          <button
            type="button"
            className="vc-btn vc-btn-ghost"
            onClick={() => {
              setSelected(null);
              setTypes(new Set());
              setQuery("");
              void flow.fitView({ padding: 0.1, duration: 300 });
            }}
          >
            <RotateCcw size={14} aria-hidden /> Reset view
          </button>
        </div>
        {mode === "graph" ? (
          <div className="vc-flowwrap" ref={wrap}>
            <ReactFlow
              forceColorMode="light"
              nodes={nodes}
              edges={flowEdges}
              nodeTypes={nodeTypes}
              fitView
              fitViewOptions={{ padding: 0.1 }}
              minZoom={0.25}
              maxZoom={1.8}
              nodesDraggable={false}
              nodesConnectable={false}
              elementsSelectable
              onNodeClick={(_, n) => setSelected(n.id)}
              onPaneClick={() => setSelected(null)}
              proOptions={{ hideAttribution: true }}
            >
              <Background variant={BackgroundVariant.Dots} gap={18} size={1.2} color="#cfd6e1" />
              <Controls showInteractive={false} position="bottom-left" />
              <MiniMap
                pannable
                zoomable
                position="bottom-right"
                nodeColor={(n) => kindMeta[(n.data as Data).kind].color}
                maskColor="rgb(248 250 252 / 0.75)"
              />
            </ReactFlow>
          </div>
        ) : (
          <div className="vc-relations">
            <table className="vc-grid">
              <caption className="sr-only">Evidence relationships</caption>
              <thead>
                <tr>
                  <th scope="col">From</th>
                  <th scope="col">Relation</th>
                  <th scope="col">To</th>
                </tr>
              </thead>
              <tbody>
                {edges.map((e) => {
                  const a = graph.nodes.find((n) => n.id === e.source)!,
                    b = graph.nodes.find((n) => n.id === e.target)!;
                  return (
                    <tr key={e.id} aria-selected={selected === a.id || selected === b.id}>
                      <td>
                        <button type="button" className="vc-linkbtn" onClick={() => setSelected(a.id)}>
                          {a.title}
                        </button>
                        <small>{kindMeta[a.kind].label}</small>
                      </td>
                      <td>{e.relation}</td>
                      <td>
                        <button type="button" className="vc-linkbtn" onClick={() => setSelected(b.id)}>
                          {b.title}
                        </button>
                        <small>{kindMeta[b.kind].label}</small>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <aside className="vc-card vc-inspector" aria-label="Inspector" aria-live="polite">
        <Tabs
          variant="segment"
          label="Panel"
          value={panel}
          onChange={setPanel}
          items={[
            { value: "inspector", label: "Inspector" },
            { value: "trace", label: "Traceability" },
          ]}
        />
        {panel === "inspector" ? <Inspector node={node} row={row} r={r} view={view} review={review} select={select} /> : <TraceabilityPanel r={r} view={view} review={review} select={select} />}
      </aside>
    </div>
  );
}

export function Explorer() {
  const { id, row, view, viewQuery, runs, selected, select, error, detail } = useSelectedRun();
  const review = useReviewState(id, view?.validation.status === "valid" ? selected : null).data;
  const focus = useSearchParams().get("focus");
  if (!detail || (selected && !view && !viewQuery.error)) return <State error={error} />;
  const crumbs = [
    { label: "Claims", href: "/claims" },
    { label: id, href: "/claims/" + encodeURIComponent(id) },
    { label: "Evidence explorer" },
  ];
  const r = row?.result;
  return (
    <div className="vc-page vc-page-fill">
      <PageHeader
        crumbs={crumbs}
        title="Evidence explorer"
        badges={r && <><StatusBadge kind="decision" value={r.decision} /><StatusBadge kind="route" value={r.route} />{view && <ProvenanceBadge view={view} />}</>}
        meta={
          row && (
            <>
              <span><code>{row.claim.claim_id}</code></span>
              <span>{label(row.claim.incident.type)} · {row.claim.incident.date}</span>
              {r && <span><GitBranch size={14} aria-hidden /> {r.evidence_store.evidences.length} evidence · {r.assertions.length} assertions · {r.inputs.length} files</span>}
            </>
          )
        }
        actions={
          <>
            <RunSelector runs={runs} selected={selected} onSelect={select} />
            {row && (
              <Link className="vc-btn vc-btn-outline" href={link(row) + (selected && selected !== runs[0]?.id ? "?run=" + selected : "")}>
                <List size={16} aria-hidden /> Claim details
              </Link>
            )}
          </>
        }
      />
      {view && <ProvenanceNotice view={view} />}
      {viewQuery.error ? (
        <ErrorState message={(viewQuery.error as Error).message} />
      ) : !row ? (
        <ErrorState message="This claim is not available." />
      ) : !runs.length ? (
        <section className="vc-card">
          <EmptyState icon={Waypoints} title="Not analysed yet">No analysis has run for this claim, so there is no evidence to show.</EmptyState>
        </section>
      ) : view?.validation.status === "invalid" ? (
        <section className="vc-card vc-card-pad">
          <ErrorState message="This run's stored result does not match the agreed contract, so it is not shown as evidence." />
          <ul className="vc-plainlist">{view.validation.issues.map((i) => <li key={i}><code>{i}</code></li>)}</ul>
        </section>
      ) : !r ? (
        <section className="vc-card">
          <EmptyState icon={Waypoints} title={row.failure ? "Analysis failed" : "Analysis still running"}>
            {row.failure ?? "The engine has not returned an EvidenceStore for this run yet."}
          </EmptyState>
        </section>
      ) : (
        <>
          {!r.evidence_store.evidences.length && <Notice tone="warning">The EvidenceStore of this run is empty. Nothing was extracted; the graph shows only the declaration, inputs and decision.</Notice>}
          {!!r.errors.length && (
            <Notice tone="warning">
              Partial extraction: {r.errors.map((e) => `${e.code.replace("_", " ")}${e.file_id ? " (" + e.file_id + ")" : ""}: ${e.message}`).join(" · ")}
            </Notice>
          )}
          <ReactFlowProvider key={selected ?? "none"}>
            <Canvas row={row} r={r} view={view} review={review} focus={focus} />
          </ReactFlowProvider>
        </>
      )}
    </div>
  );
}
