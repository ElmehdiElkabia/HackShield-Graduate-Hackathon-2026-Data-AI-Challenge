"use client";
import { useState } from "react";
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  type Node,
  type Edge,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import type { ClaimResult } from "@/lib/ai/types";
export function EvidenceGraph({ result: r }: { result: ClaimResult }) {
  const [sel, S] = useState(""),
    [filter, F] = useState("all"),
    [query, Q] = useState("");
  const nodes: Node[] = [],
    edges: Edge[] = [];
  function node(
    id: string,
    title: string,
    detail: string,
    col: number,
    row: number,
  ) {
    nodes.push({
      id,
      data: { label: title, detail },
      position: { x: col * 240, y: row * 100 },
      selected: id === sel,
    });
  }
  function edge(a: string, b: string) {
    edges.push({
      id: JSON.stringify([a, b]),
      source: a,
      target: b,
      animated: a === sel || b === sel,
    });
  }
  node("claim", r.claim_id, "Claim form", 0, 0);
  r.inputs.forEach((f, i) => {
    node(f.file_id, f.filename, f.status, 0, i + 1);
    edge("claim", f.file_id);
  });
  r.evidence_store.evidences.forEach((e, i) => {
    if (filter !== "all" && e.source_type !== filter) return;
    node(e.evidence_id, e.evidence_id, e.claim, 1, i);
    const src = e.source_ref?.split("#")[0];
    if (src === "claim" || r.inputs.some((f) => f.file_id === src))
      edge(src!, e.evidence_id);
  });
  r.assertions.forEach((a, i) => {
    const id = "assertion-" + i;
    node(id, "Assertion " + (i + 1), a.statement, 2, i);
    a.evidence_ids
      .filter((e) => nodes.some((n) => n.id === e))
      .forEach((e) => edge(e, id));
    edge(id, "decision");
  });
  node("decision", r.decision, r.explanation, 3, 0);
  r.evidence_store.consistency.issues.forEach((s, i) =>
    node(
      "issue-" + i,
      "Contradiction " + (i + 1),
      s,
      2,
      r.assertions.length + i,
    ),
  );
  const related = edges
    .filter((e) => e.source === sel || e.target === sel)
    .map((e) => (e.source === sel ? e.target : e.source));
  return (
    <section className="panel">
      <h2>Evidence relationships</h2>
      <div className="filters">
        <input
          aria-label="Search evidence ID"
          placeholder="Search evidence ID"
          value={query}
          onChange={(e) => Q(e.target.value)}
        />
        <select
          aria-label="Source type"
          value={filter}
          onChange={(e) => F(e.target.value)}
        >
          {["all", "form", "image", "pdf", "contract", "audio"].map((v) => (
            <option key={v}>{v}</option>
          ))}
        </select>
      </div>
      <div className="graph">
        <ReactFlow
          nodes={nodes.map((n) => ({
            ...n,
            className: related.includes(n.id) ? "related" : "",
          }))}
          edges={edges}
          fitView
          nodesDraggable={false}
          nodesConnectable={false}
          onNodeClick={(_, n) => S(n.id)}
        >
          <Background />
          <MiniMap />
          <Controls />
        </ReactFlow>
      </div>
      <h3>Node details</h3>
      {String(
        nodes.find((n) => n.id === sel)?.data.detail ??
          "Select a node or use the list below.",
      )}
      <div className="line">
        {related.map((id) => (
          <button key={id} onClick={() => S(id)}>
            {id}
          </button>
        ))}
      </div>
      <details open={!!query}>
        <summary>Accessible node list</summary>
        {nodes
          .filter((n) => n.id.includes(query))
          .map((n) => (
            <button className="fact" key={n.id} onClick={() => S(n.id)}>
              {String(n.data.label)} · {String(n.data.detail)}
            </button>
          ))}
      </details>
    </section>
  );
}
