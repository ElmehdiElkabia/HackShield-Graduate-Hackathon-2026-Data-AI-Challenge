import type { ClaimResult, Evidence, InputFile } from "@/lib/ai/types";
import type { ClaimInput } from "@/lib/ai/types";
import { clauseOf, sourceKey } from "../evidence-model";

export type Kind = "claim" | "file" | "source" | "evidence" | "assertion" | "contradiction" | "decision";
export type GNode = {
  id: string;
  kind: Kind;
  title: string;
  subtitle: string;
  col: number;
  evidence?: Evidence;
  file?: InputFile;
  assertion?: { index: number; statement: string; evidence_ids: string[]; clause_ids: string[] };
};
export type GEdge = { id: string; source: string; target: string; relation: string; dashed?: boolean };

/**
 * Builds the evidence graph strictly from the analysis result:
 * - claim → file: the file was submitted with the claim (`inputs`)
 * - source → evidence: the evidence `source_ref` points at that file, the claim form, or a named document
 * - evidence → assertion: the assertion cites the evidence id (or its clause id)
 * - assertion → decision: the decision is built from the assertions
 * - contradiction ⇢ decision: consistency issues recorded in the EvidenceStore inform routing
 */
export function buildGraph(claim: ClaimInput, r: ClaimResult) {
  const nodes: GNode[] = [],
    edges: GEdge[] = [];
  const edge = (source: string, target: string, relation: string, dashed = false) => {
    if (!edges.some((e) => e.source === source && e.target === target))
      edges.push({ id: source + "→" + target, source, target, relation, dashed });
  };
  nodes.push({ id: "claim", kind: "claim", title: claim.claim_id, subtitle: `${claim.incident.type.replaceAll("_", " ")} · ${claim.incident.date}`, col: 0 });
  for (const f of r.inputs) {
    nodes.push({ id: "file:" + f.file_id, kind: "file", title: f.filename, subtitle: `${f.file_id} · ${f.kind} · ${f.status.replace("_", " ")}`, col: 1, file: f });
    edge("claim", "file:" + f.file_id, "submitted with");
  }
  const evs = r.evidence_store.evidences;
  for (const e of evs) {
    const key = sourceKey(e);
    const file = r.inputs.find((f) => f.file_id === key || f.evidence_ids.includes(e.evidence_id));
    let from: string | null = null;
    if (file) from = "file:" + file.file_id;
    else if (key === "claim") from = "claim";
    else if (key) {
      from = "src:" + key;
      if (!nodes.some((n) => n.id === from))
        nodes.push({ id: from, kind: "source", title: key, subtitle: e.source_type === "contract" ? "Contract source" : "Referenced source", col: 1 });
    }
    const clause = clauseOf(e);
    nodes.push({
      id: "ev:" + e.evidence_id,
      kind: "evidence",
      title: e.evidence_id,
      subtitle: (clause ? clause + " · " : "") + e.claim,
      col: 2,
      evidence: e,
    });
    if (from) edge(from, "ev:" + e.evidence_id, "extracted from");
  }
  r.assertions.forEach((a, i) => {
    const id = "as:" + i;
    nodes.push({ id, kind: "assertion", title: "Assertion " + (i + 1), subtitle: a.statement, col: 3, assertion: { index: i, ...a } });
    for (const ev of a.evidence_ids) if (evs.some((e) => e.evidence_id === ev)) edge("ev:" + ev, id, "cited by");
    for (const c of a.clause_ids) {
      const e = evs.find((x) => clauseOf(x) === c);
      if (e) edge("ev:" + e.evidence_id, id, "clause " + c);
    }
    edge(id, "decision", "supports");
  });
  r.evidence_store.consistency.issues.forEach((s, i) => {
    nodes.push({ id: "issue:" + i, kind: "contradiction", title: "Contradiction identified", subtitle: s, col: 3 });
    edge("issue:" + i, "decision", "informs routing", true);
  });
  nodes.push({
    id: "decision",
    kind: "decision",
    title: r.decision.replace("_", " "),
    subtitle: r.route.replace("_", " "),
    col: 4,
  });
  return { nodes, edges };
}

export type Dir = "LR" | "TB";
export const NODE_W = 220;

/**
 * Layered layout, left-to-right or top-to-bottom. Within a layer nodes are ordered by the mean
 * position of their upstream nodes to keep edges short and mostly parallel.
 */
export function layout(nodes: GNode[], edges: GEdge[], dir: Dir = "LR") {
  const layers = [0, 1, 2, 3, 4].map((c) => nodes.filter((n) => n.col === c));
  const order = new Map<string, number>();
  layers.forEach((layer, c) => {
    if (c > 0) {
      const rank = (n: GNode) => {
        const ups = edges.filter((e) => e.target === n.id).map((e) => order.get(e.source) ?? 0);
        return ups.length ? ups.reduce((x, y) => x + y, 0) / ups.length : 999;
      };
      layer.sort((a, b) => rank(a) - rank(b));
    }
    layer.forEach((n, i) => order.set(n.id, i));
  });
  // Main axis = between layers; cross axis = within a layer.
  const main = dir === "LR" ? 290 : 150,
    cross = dir === "LR" ? 96 : 244;
  const widest = Math.max(...layers.map((l) => l.length));
  const pos = new Map<string, { x: number; y: number }>();
  layers.forEach((layer, c) => {
    const offset = ((widest - layer.length) * cross) / 2;
    layer.forEach((n, i) => {
      const a = c * main,
        b = offset + i * cross;
      pos.set(n.id, dir === "LR" ? { x: a, y: b } : { x: b, y: a });
    });
  });
  const size = dir === "LR" ? { w: 4 * main + NODE_W, h: widest * cross } : { w: widest * cross, h: 4 * main + 90 };
  return { pos, size };
}

/** Every node upstream and downstream of `id` (its full lineage). */
export function lineage(id: string, edges: GEdge[]) {
  const seen = new Set([id]);
  const walk = (dir: "up" | "down") => {
    const stack = [id];
    while (stack.length) {
      const cur = stack.pop()!;
      for (const e of edges) {
        const next = dir === "up" ? (e.target === cur ? e.source : null) : e.source === cur ? e.target : null;
        if (next && !seen.has(next)) {
          seen.add(next);
          stack.push(next);
        }
      }
    }
  };
  walk("up");
  walk("down");
  return seen;
}
