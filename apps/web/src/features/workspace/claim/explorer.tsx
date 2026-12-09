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
  FileText,
  FolderOpen,
  Gavel,
  GitBranch,
  List,
  Quote,
  RotateCcw,
  Scale,
  ShieldAlert,
  TriangleAlert,
  Waypoints,
  type LucideIcon,
} from "lucide-react";
import type { ClaimResult } from "@/lib/ai/types";
import { State, useSuffix } from "../shared";
import { label, link, money, type Row } from "../model";
import { useClaim } from "./use-claim";
import { PageHeader, KeyValues } from "../kit/page";
import { StatusBadge, Confidence } from "../kit/status";
import { SearchField, Chip, Tabs } from "../kit/controls";
import { EmptyState, ErrorState, Notice } from "../kit/states";
import { EvidenceDetail, EvidenceId, SourceIcon, sourceMeta } from "../kit/evidence";
import { bytes, isImage, previewUrl, sourceTypes } from "../evidence-model";
import { buildGraph, layout, lineage, NODE_W, type Dir, type GNode, type Kind } from "./graph-model";
import "../pages.css";

const kindMeta: Record<Kind, { label: string; icon: LucideIcon }> = {
  claim: { label: "Insurance claim", icon: ShieldAlert },
  file: { label: "Source file", icon: FileText },
  source: { label: "Source document", icon: FolderOpen },
  evidence: { label: "Extracted evidence", icon: Quote },
  assertion: { label: "Decision assertion", icon: Scale },
  contradiction: { label: "Contradiction", icon: TriangleAlert },
  decision: { label: "Final decision", icon: Gavel },
};

type Data = GNode & { dim: boolean; hit: boolean; decision?: string; dir: Dir };

const GraphNode = memo(function GraphNode({ data, selected }: NodeProps<Node<Data>>) {
  const m = kindMeta[data.kind];
  const Icon = data.kind === "evidence" && data.evidence ? sourceMeta[data.evidence.source_type].icon : m.icon;
  return (
    <div
      className={
        "vc-gnode is-" + data.kind + (selected ? " is-selected" : "") + (data.dim ? " is-dim" : "") + (data.hit ? " is-hit" : "") + (data.decision ? " d-" + data.decision : "")
      }
    >
      {data.kind !== "claim" && <Handle type="target" position={data.dir === "LR" ? Position.Left : Position.Top} isConnectable={false} />}
      <i aria-hidden>
        <Icon size={15} strokeWidth={1.9} />
      </i>
      <div>
        <small>{data.kind === "evidence" && data.evidence ? sourceMeta[data.evidence.source_type].label : m.label}</small>
        <b>{data.title}</b>
        <span>{data.subtitle}</span>
      </div>
      {data.kind !== "decision" && <Handle type="source" position={data.dir === "LR" ? Position.Right : Position.Bottom} isConnectable={false} />}
    </div>
  );
});
const nodeTypes = { vc: GraphNode };

function Inspector({ node, row, r, suffix, select }: { node: GNode | null; row: Row; r: ClaimResult; suffix: string; select: (id: string) => void }) {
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
  if (node.kind === "evidence" && node.evidence)
    return <EvidenceDetail evidence={node.evidence} result={r} row={row} suffix={suffix} onSelect={(id) => select("ev:" + id)} />;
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
            ["Decided by", r.produced_by],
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
  if (node.kind === "file" && node.file) {
    const url = previewUrl(row, node.file.filename);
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
          ]}
        />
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
      <blockquote className={"vc-statement" + (node.kind === "contradiction" ? " is-risk" : "")}>{node.subtitle}</blockquote>
      {node.kind === "contradiction" && <Notice>Recorded by the consistency check. A contradiction routes the claim to review; it is not proof of fraud.</Notice>}
    </>
  );
}

function Canvas({ row, r }: { row: Row; r: ClaimResult }) {
  const suffix = useSuffix(),
    flow = useReactFlow();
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
  const [selected, setSelected] = useState<string | null>(null),
    [types, setTypes] = useState<Set<string>>(new Set()),
    [query, setQuery] = useState(""),
    [view, setView] = useState<"graph" | "list">("graph");
  const visible = graph.nodes.filter((n) => n.kind !== "evidence" || !types.size || types.has(n.evidence!.source_type));
  const ids = new Set(visible.map((n) => n.id));
  const edges = graph.edges.filter((e) => ids.has(e.source) && ids.has(e.target));
  const lit = selected && ids.has(selected) ? lineage(selected, edges) : null;
  const q = query.trim().toLowerCase();
  const hit = (n: GNode) => !!q && (n.title + " " + n.subtitle).toLowerCase().includes(q);
  const select = (id: string) => {
    setSelected(id);
    const p = pos.get(id);
    if (p && view === "graph") void flow.setCenter(p.x + NODE_W / 2, p.y + 34, { zoom: Math.max(flow.getZoom(), 0.9), duration: 300 });
  };
  const nodes: Node<Data>[] = visible.map((n) => ({
    id: n.id,
    type: "vc",
    position: pos.get(n.id)!,
    selected: n.id === selected,
    data: { ...n, dim: !!lit && !lit.has(n.id), hit: hit(n), decision: n.kind === "decision" ? r.decision : undefined, dir },
    ariaLabel: `${kindMeta[n.kind].label}: ${n.title}`,
  }));
  const titles = new Map(graph.nodes.map((n) => [n.id, n.title]));
  const flowEdges: Edge[] = edges.map((e) => {
    const on = !!lit && lit.has(e.source) && lit.has(e.target);
    const color = on ? "#2563eb" : e.dashed ? "#f59e0b" : "#a5b1c2";
    return {
      id: e.id,
      source: e.source,
      target: e.target,
      type: "default",
      animated: on && !e.dashed,
      style: { stroke: color, strokeWidth: on ? 2 : 1.4, strokeDasharray: e.dashed ? "5 4" : undefined, opacity: lit && !on ? 0.22 : 1 },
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
        <SearchField label="Search evidence" placeholder="Search nodes" value={query} onChange={setQuery} />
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
          {group("Source files", navFilter(visible.filter((n) => n.kind === "file" || n.kind === "source")), (n) => <i className="vc-navicon">{n.kind === "file" ? <FileText size={14} /> : <FolderOpen size={14} />}</i>)}
          {group("Extracted observations", navFilter(evNodes.filter((n) => n.evidence!.source_type !== "contract")), (n) => <SourceIcon type={n.evidence!.source_type} size={26} />)}
          {group("Contract clauses", navFilter(evNodes.filter((n) => n.evidence!.source_type === "contract")), () => <SourceIcon type="contract" size={26} />)}
          {group("Assertions", navFilter(visible.filter((n) => n.kind === "assertion")), () => <i className="vc-navicon"><Scale size={14} /></i>)}
          {group("Outcome", navFilter(visible.filter((n) => n.kind === "decision" || n.kind === "contradiction")), (n) => <i className={"vc-navicon" + (n.kind === "contradiction" ? " is-risk" : "")}>{n.kind === "decision" ? <Gavel size={14} /> : <TriangleAlert size={14} />}</i>)}
        </div>
      </aside>
      <section className="vc-card vc-canvas" aria-label="Evidence graph">
        <div className="vc-canvas-bar">
          <Tabs
            variant="segment"
            label="View"
            value={view}
            onChange={setView}
            items={[
              { value: "graph", label: "Graph" },
              { value: "list", label: "List" },
            ]}
          />
          <div className="vc-legend" aria-hidden>
            {(["file", "evidence", "assertion", "decision"] as Kind[]).map((k) => (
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
        {view === "graph" ? (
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
                nodeColor={(n) => ({ claim: "#00008f", file: "#64748b", source: "#64748b", evidence: "#2563eb", assertion: "#4f46e5", contradiction: "#d97706", decision: "#16a34a" })[(n.data as Data).kind]}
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
        <Inspector node={node} row={row} r={r} suffix={suffix} select={select} />
      </aside>
    </div>
  );
}

export function Explorer() {
  const { id, q, row } = useClaim(),
    suffix = useSuffix();
  if (!q.data) return <State error={q.error} />;
  const crumbs = [
    { label: "Claims", href: "/claims" + suffix },
    { label: id, href: "/claims/" + encodeURIComponent(id) + suffix },
    { label: "Evidence explorer" },
  ];
  const r = row?.result;
  return (
    <div className="vc-page vc-page-fill">
      <PageHeader
        crumbs={crumbs}
        title="Evidence explorer"
        badges={r && <><StatusBadge kind="decision" value={r.decision} /><StatusBadge kind="route" value={r.route} /></>}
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
          row && (
            <Link className="vc-btn vc-btn-outline" href={link(row) + suffix}>
              <List size={16} aria-hidden /> Claim details
            </Link>
          )
        }
      />
      {!row ? (
        <ErrorState message="This claim is not available in the selected workspace." />
      ) : !r ? (
        <section className="vc-card">
          <EmptyState icon={Waypoints} title="No evidence yet">The engine has not produced an EvidenceStore for this claim.</EmptyState>
        </section>
      ) : (
        <ReactFlowProvider>
          <Canvas row={row} r={r} />
        </ReactFlowProvider>
      )}
    </div>
  );
}
