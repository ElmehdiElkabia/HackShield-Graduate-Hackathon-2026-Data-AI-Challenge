import type { ClaimInput, ClaimResult, Evidence, EvidenceDetail, InputFile } from "../ai/types.ts";
import { clauseOf, mentionedEvidence, resolveSource } from "./refs.ts";

export type Kind =
  | "claim"
  | "image"
  | "document"
  | "source"
  | "evidence"
  | "clause"
  | "missing"
  | "assertion"
  | "contradiction"
  | "signal"
  | "decision";

export type GNode = {
  id: string;
  kind: Kind;
  title: string;
  subtitle: string;
  /** Layer for the layered layout: 0 declaration, 1 sources, 2 evidence, 3 reasoning, 4 decision. */
  col: number;
  evidence?: Evidence;
  file?: InputFile;
  assertion?: { index: number; statement: string; evidence_ids: string[]; clause_ids: string[] };
  /** Problems with this node's references, shown as warnings. */
  warnings: string[];
  /** Signals and issues with no explicit evidence reference are shown unlinked. */
  unlinked?: boolean;
};

/** `basis` names the result field that justifies the edge. */
export type GEdge = { id: string; source: string; target: string; relation: string; basis: string; broken?: boolean };

/**
 * Builds the evidence graph from one validated analysis result. An edge exists only where the
 * result states the relationship:
 * - declaration → file: `inputs[]` (the file was submitted with the claim)
 * - file / declaration / contract document → evidence: `source_ref` or `inputs[].evidence_ids`
 * - evidence or clause → assertion: `assertions[].evidence_ids` / `assertions[].clause_ids`
 * - assertion → decision: `assertions[]` justify the result's decision
 * - signal or issue → evidence: `fraud.details[]` / `consistency.details[]` evidence_ids, matched by
 *   the code that starts the text; otherwise only when the text names an evidence ID verbatim
 * References to IDs that are not in the EvidenceStore become "missing" nodes with broken edges.
 */
export function buildGraph(claim: ClaimInput, r: ClaimResult) {
  const nodes: GNode[] = [],
    edges: GEdge[] = [];
  const has = (id: string) => nodes.some((n) => n.id === id);
  const edge = (source: string, target: string, relation: string, basis: string, broken = false) => {
    const id = source + "→" + target;
    if (!edges.some((e) => e.id === id)) edges.push({ id, source, target, relation, basis, broken });
  };

  nodes.push({ id: "claim", kind: "claim", title: claim.claim_id, subtitle: `${claim.incident.type.replaceAll("_", " ")} · ${claim.incident.date}`, col: 0, warnings: [] });
  for (const f of r.inputs) {
    const id = "file:" + f.file_id;
    if (has(id)) continue;
    nodes.push({
      id,
      kind: f.kind === "image" ? "image" : "document",
      title: f.filename,
      subtitle: `${f.file_id} · ${f.status.replace("_", " ")}`,
      col: 1,
      file: f,
      warnings: [
        ...(f.status === "low_quality" ? ["The engine reported this file as low quality."] : f.status === "unreadable" ? ["The engine could not read this file."] : []),
        ...r.errors.filter((e) => e.file_id === f.file_id).map((e) => "Engine: " + e.message),
      ],
    });
    edge("claim", id, "submitted as " + f.file_id, "inputs[]");
  }

  const evidenceNode = new Map<string, string>();
  r.evidence_store.evidences.forEach((e, i) => {
    // Evidence IDs are unique in a valid store; a duplicate gets its own node and a warning.
    const duplicate = evidenceNode.has(e.evidence_id);
    const id = "ev:" + e.evidence_id + (duplicate ? "#" + i : "");
    if (!duplicate) evidenceNode.set(e.evidence_id, id);
    const clause = clauseOf(e);
    const src = resolveSource(r, e);
    const warnings = duplicate ? ["Duplicate evidence ID in the EvidenceStore."] : [];
    let from: string | null = null;
    if (src.type === "file") from = "file:" + src.file.file_id;
    else if (src.type === "declaration") from = "claim";
    else if (src.type === "contract") {
      from = "src:" + src.document;
      if (!has(from)) nodes.push({ id: from, kind: "source", title: src.document, subtitle: "Contract document", col: 1, warnings: [] });
    } else warnings.push("Unresolved source reference: " + src.reason + ".");
    nodes.push({
      id,
      kind: e.source_type === "contract" ? "clause" : "evidence",
      title: clause ?? e.evidence_id,
      subtitle: (clause ? e.evidence_id + " · " : "") + e.claim,
      col: 2,
      evidence: e,
      warnings,
    });
    if (from) edge(from, id, src.type === "contract" ? "contains clause" : "extracted from", "evidence.source_ref");
  });

  const missing = (ref: string, what: string) => {
    const id = "missing:" + ref;
    if (!has(id)) nodes.push({ id, kind: "missing", title: ref, subtitle: what + " not found in the EvidenceStore", col: 2, warnings: [what + " " + ref + " is cited but absent."] });
    return id;
  };
  r.assertions.forEach((a, i) => {
    const id = "as:" + i;
    nodes.push({ id, kind: "assertion", title: "Assertion " + (i + 1), subtitle: a.statement, col: 3, assertion: { index: i, ...a }, warnings: [] });
    for (const ref of a.evidence_ids) {
      const target = evidenceNode.get(ref);
      if (target) edge(target, id, "cited by", "assertions[].evidence_ids");
      else edge(missing(ref, "Evidence"), id, "cited (missing)", "assertions[].evidence_ids", true);
    }
    for (const c of a.clause_ids) {
      const e = r.evidence_store.evidences.find((x) => clauseOf(x) === c);
      if (e) edge(evidenceNode.get(e.evidence_id)!, id, "clause " + c, "assertions[].clause_ids");
      else edge(missing(c, "Clause"), id, "clause (missing)", "assertions[].clause_ids", true);
    }
    edge(id, "decision", "supports", "assertions[]");
  });

  const ids = [...evidenceNode.keys()];
  // The engine's structured details list the evidence each signal or issue compares. Its kit-format
  // text starts with the same code ("amount_mismatch (+0.30): …" / "amount_mismatch: …").
  const detailFor = (list: EvidenceDetail[] | undefined, text: string) => list?.find((d) => text === d.code || text.startsWith(d.code + " ") || text.startsWith(d.code + ":"));
  const attach = (prefix: string, kind: "contradiction" | "signal", text: string, i: number, basis: string, details?: EvidenceDetail[], detailBasis = "") => {
    const detail = detailFor(details, text);
    const refs = detail ? detail.evidence_ids : mentionedEvidence(text, ids);
    const id = prefix + i;
    nodes.push({
      id,
      kind,
      title: kind === "signal" ? "Fraud signal " + (i + 1) : "Consistency issue " + (i + 1),
      subtitle: text,
      col: 3,
      warnings: [],
      unlinked: !refs.length,
    });
    for (const ref of refs) {
      const target = evidenceNode.get(ref);
      if (target) edge(target, id, detail ? "compared in" : "named in", detail ? detailBasis : basis);
      else edge(missing(ref, "Evidence"), id, "compared (missing)", detailBasis, true);
    }
  };
  r.evidence_store.consistency.issues.forEach((s, i) => attach("issue:", "contradiction", s, i, "evidence_store.consistency.issues", r.evidence_store.consistency.details, "evidence_store.consistency.details[].evidence_ids"));
  r.fraud_signals.forEach((s, i) => attach("signal:", "signal", s, i, "fraud_signals", r.evidence_store.fraud.details, "evidence_store.fraud.details[].evidence_ids"));

  nodes.push({ id: "decision", kind: "decision", title: r.decision.replace("_", " "), subtitle: r.route.replace("_", " "), col: 4, warnings: [] });
  return { nodes, edges };
}

export type Dir = "LR" | "TB";
export const NODE_W = 220;

/**
 * Layered layout, left-to-right or top-to-bottom. Within a layer nodes are ordered by the mean
 * position of their upstream nodes to keep edges short; unlinked nodes go last.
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
  const main = dir === "LR" ? 290 : 150,
    cross = dir === "LR" ? 96 : 244;
  const widest = Math.max(1, ...layers.map((l) => l.length));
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
