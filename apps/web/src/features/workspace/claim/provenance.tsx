"use client";
import { History } from "lucide-react";
import type { AnalysisRunSummary, Provenance, RunView } from "@/lib/claims/types";
import { inferenceSources } from "@/lib/analysis/inference";

const text: Record<Provenance, { label: string; tone: string; note: string }> = {
  live: { label: "Live engine", tone: "is-success", note: "Returned by the configured AI service." },
  mock: { label: "Mock engine", tone: "is-warning", note: "Produced by the web mock for development. Not AI inference." },
  synthetic_fixture: { label: "Synthetic fixture", tone: "is-warning", note: "Seeded demonstration data. Not AI inference." },
  unknown: { label: "Unknown origin", tone: "is-neutral", note: "The run does not record which engine produced it." },
};
const provenance = (mode: string | null): Provenance => (mode === "synthetic-fixture" ? "synthetic_fixture" : mode === "mock" || mode === "live" ? mode : "unknown");

/** Says plainly where an analysis result came from; mock and fixture output is never presented as inference. */
export function ProvenanceBadge({ view }: { view: RunView }) {
  const t = text[view.run.provenance];
  return (
    <span className={"vc-badge " + t.tone} title={t.note + (view.run.producedBy ? " Engine reports: " + view.run.producedBy + "." : "")}>
      {t.label}
      {view.run.producedBy ? " · " + view.run.producedBy : ""}
    </span>
  );
}

export function ProvenanceNotice({ view }: { view: RunView }) {
  const p = view.run.provenance;
  if (p === "live") {
    if (view.run.producedBy && /mock/i.test(view.run.producedBy))
      return (
        <div className="vc-notice is-warning" role="note">
          The live service labels this result <code>{view.run.producedBy}</code>: it may come from the AI team&apos;s mock, not inference.
        </div>
      );
    const r = view.job?.result;
    if (!r) return null;
    return (
      <div className="vc-notice vc-inference" role="note">
        <b>How this live result was produced.</b>
        <ul>
          {inferenceSources(r).map((s) => (
            <li key={s.key}>
              <span className={"vc-badge " + s.tone}>{s.label}</span> {s.detail}
            </li>
          ))}
        </ul>
      </div>
    );
  }
  return (
    <div className="vc-notice is-warning" role="note">
      <b>{text[p].label}.</b> {text[p].note} Expected labels from the dataset are never shown as measured performance.
    </div>
  );
}

/** Switches between this claim's analysis runs; each run is shown on its own, never merged. */
export function RunSelector({ runs, selected, onSelect }: { runs: AnalysisRunSummary[]; selected: string | null; onSelect: (id: string) => void }) {
  if (runs.length < 2) return null;
  return (
    <label className="vc-runselect">
      <History size={15} aria-hidden />
      <span className="sr-only">Analysis run</span>
      <select value={selected ?? ""} onChange={(e) => onSelect(e.target.value)}>
        {runs.map((r, i) => (
          <option key={r.id} value={r.id}>
            {i === 0 ? "Latest · " : `Run ${runs.length - i} · `}
            {r.createdAt.replace("T", " ").slice(0, 16)} · {r.status} · {text[provenance(r.engineMode)].label}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Badge from a run's recorded engine mode, for lists that do not load the full run view. */
export function EngineModeBadge({ mode }: { mode: string | null | undefined }) {
  const t = text[provenance(mode ?? null)];
  return (
    <span className={"vc-badge " + t.tone} title={t.note}>
      {t.label}
    </span>
  );
}
