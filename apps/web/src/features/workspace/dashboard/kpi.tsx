import type { LucideIcon } from "lucide-react";
import { IconTile, InfoHint, type Tone } from "../kit/primitives";

export type Kpi = {
  title: string;
  value: string | number;
  /** Secondary figure beside the value, e.g. "2 of 4". Always derived from real data. */
  aside?: { text: string; tone?: Tone };
  caption: string;
  hint: string;
  icon: LucideIcon;
  tone: Tone;
};

export function KpiCard({ kpi }: { kpi: Kpi }) {
  return (
    <article className="vc-kpi">
      <IconTile icon={kpi.icon} tone={kpi.tone} size="lg" />
      <div>
        <h3>
          {kpi.title}
          <InfoHint text={kpi.hint} />
        </h3>
        <p className="vc-kpi-value">
          <strong>{kpi.value}</strong>
          {kpi.aside && (
            <span className={"vc-kpi-aside text-" + (kpi.aside.tone ?? "neutral")}>
              {kpi.aside.text}
            </span>
          )}
        </p>
        <small>{kpi.caption}</small>
      </div>
    </article>
  );
}
