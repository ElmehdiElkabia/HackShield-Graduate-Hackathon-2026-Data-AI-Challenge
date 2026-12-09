"use client";
import Link from "next/link";
import {
  AudioLines,
  ClipboardList,
  FileText,
  Image as ImageIcon,
  ScrollText,
  type LucideIcon,
} from "lucide-react";
import type { ClaimResult, Evidence } from "@/lib/ai/types";
import { assertionsFor, clauseOf, fileOf, sourceKey, sourcePart } from "../evidence-model";
import { link, type Row } from "../model";
import { Confidence } from "./status";
import { KeyValues } from "./page";

export const sourceMeta: Record<Evidence["source_type"], { label: string; icon: LucideIcon; tone: string }> = {
  form: { label: "Claim form", icon: ClipboardList, tone: "accent" },
  image: { label: "Photograph", icon: ImageIcon, tone: "primary" },
  pdf: { label: "Document", icon: FileText, tone: "warning" },
  audio: { label: "Audio", icon: AudioLines, tone: "neutral" },
  contract: { label: "Contract", icon: ScrollText, tone: "success" },
};

export function SourceIcon({ type, size = 32 }: { type: Evidence["source_type"]; size?: number }) {
  const m = sourceMeta[type];
  return (
    <i className={"vc-srcicon tone-" + m.tone} style={{ width: size, height: size }} aria-hidden>
      <m.icon size={Math.round(size * 0.5)} strokeWidth={1.8} />
    </i>
  );
}

export function EvidenceId({ id, onClick }: { id: string; onClick?: () => void }) {
  return onClick ? (
    <button type="button" className="vc-evid" onClick={onClick}>
      {id}
    </button>
  ) : (
    <code className="vc-evid">{id}</code>
  );
}

/** Attribute values rendered as a compact table; never raw JSON blobs. */
export function Attributes({ value }: { value?: Record<string, unknown> }) {
  if (!value || !Object.keys(value).length) return <p className="vc-muted">No structured attributes.</p>;
  return (
    <KeyValues
      items={Object.entries(value).map(([k, v]) => [
        k.replaceAll("_", " "),
        <code key={k}>{typeof v === "object" ? JSON.stringify(v) : String(v)}</code>,
      ])}
    />
  );
}

/** Full evidence detail, shared by the claim page, the evidence library and the graph inspector. */
export function EvidenceDetail({
  evidence: e,
  result: r,
  row,
  suffix,
  onSelect,
}: {
  evidence: Evidence;
  result: ClaimResult;
  row: Row;
  suffix: string;
  onSelect?: (id: string) => void;
}) {
  const file = fileOf(r, e),
    clause = clauseOf(e),
    supports = assertionsFor(r, e.evidence_id);
  return (
    <div className="vc-evdetail">
      <div className="vc-evdetail-head">
        <SourceIcon type={e.source_type} size={40} />
        <div>
          <code>{e.evidence_id}</code>
          <small>
            {sourceMeta[e.source_type].label}
            {clause && " · Clause " + clause}
          </small>
        </div>
      </div>
      <blockquote className="vc-statement">{e.claim}</blockquote>
      <KeyValues
        items={[
          ["Confidence", <Confidence key="c" value={e.confidence} />],
          ["Source reference", <code key="s">{e.source_ref ?? "—"}</code>],
          ["Source", file ? `${file.filename} (${file.file_id})` : sourceKey(e) === "claim" ? "Claim form" : (sourceKey(e) ?? "—")],
          ["Location", sourcePart(e) ?? "—"],
          ["Claim", <Link key="l" href={link(row) + suffix}>{row.claim.claim_id}</Link>],
        ]}
      />
      <h3 className="vc-subhead">Attributes</h3>
      <Attributes value={e.attributes} />
      <h3 className="vc-subhead">Supporting assertions · {supports.length}</h3>
      {supports.length ? (
        <ol className="vc-assertlist">
          {supports.map((a) => (
            <li key={a.index}>
              <span>A{a.index + 1}</span>
              <div>
                <p>{a.statement}</p>
                {!!a.clause_ids.length && <small>Clauses {a.clause_ids.join(", ")}</small>}
              </div>
            </li>
          ))}
        </ol>
      ) : (
        <p className="vc-muted">Not cited by any assertion.</p>
      )}
      {onSelect && supports.some((a) => a.evidence_ids.length > 1) && (
        <>
          <h3 className="vc-subhead">Cited alongside</h3>
          <div className="vc-chiprow">
            {[...new Set(supports.flatMap((a) => a.evidence_ids))]
              .filter((id) => id !== e.evidence_id)
              .map((id) => (
                <EvidenceId key={id} id={id} onClick={() => onSelect(id)} />
              ))}
          </div>
        </>
      )}
    </div>
  );
}
