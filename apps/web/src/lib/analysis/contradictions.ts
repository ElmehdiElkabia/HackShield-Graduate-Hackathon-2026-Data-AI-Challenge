import type { ClaimInput, ClaimResult, Evidence } from "../ai/types.ts";

/**
 * Declared-versus-extracted comparisons for the analyst. They explain; they never decide: the
 * engine's consistency status, fraud score and route are shown unchanged next to them. Values are
 * compared only when the engine extracted them as structured attributes; free text is never parsed.
 */
export type Topic = "amount" | "date" | "component" | "policy_period";
export type ComparisonStatus = "match" | "differs" | "within" | "outside" | "not_extracted" | "not_comparable";
export type Comparison = {
  topic: Topic;
  label: string;
  declared: string | null;
  observed: string | null;
  difference: string | null;
  status: ComparisonStatus;
  sources: { evidence_id: string; source_ref: string | null }[];
  note: string;
};
export type PolicyPeriod = { policy_id: string; effective_from: string | null; effective_to: string | null };

const AMOUNT_KEYS = ["amount_eur", "total_eur", "total_amount_eur", "estimate_eur", "estimated_amount_eur"];
// "zone" is what the agents service extracts from the repair estimate and from photos or drawings.
const COMPONENT_KEYS = ["component", "damaged_component", "damaged_part", "damage_zone", "damage_location", "zone"];
const DAY = 86_400_000;
const isDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) && !Number.isNaN(Date.parse(v.slice(0, 10)));
const days = (a: string, b: string) => Math.round((Date.parse(b.slice(0, 10)) - Date.parse(a.slice(0, 10))) / DAY);
const eur = (n: number) => "EUR " + n.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const ref = (e: Evidence) => ({ evidence_id: e.evidence_id, source_ref: e.source_ref ?? null });
const plural = (n: number, w: string) => `${Math.abs(n)} ${w}${Math.abs(n) === 1 ? "" : "s"}`;

export function compareClaim(input: ClaimInput, r: ClaimResult, policy?: PolicyPeriod | null): Comparison[] {
  const out: Comparison[] = [];
  const extracted = r.evidence_store.evidences.filter((e) => e.source_type !== "form" && e.source_type !== "contract" && e.attributes);
  const declaredForm = r.evidence_store.evidences.filter((e) => e.source_type === "form" && e.attributes);

  // Amount: declared estimate versus amounts the engine extracted from documents or images.
  const amounts = extracted.flatMap((e) => AMOUNT_KEYS.filter((k) => typeof e.attributes![k] === "number").map((k) => ({ e, v: e.attributes![k] as number })));
  const declared = input.estimated_amount_eur ?? null;
  if (!amounts.length)
    out.push({ topic: "amount", label: "Declared amount vs repair estimate", declared: declared == null ? null : eur(declared), observed: null, difference: null, status: "not_extracted", sources: [], note: "No extracted evidence carries a structured amount." });
  for (const { e, v } of amounts) {
    const diff = declared == null ? null : v - declared;
    out.push({
      topic: "amount",
      label: "Declared amount vs repair estimate",
      declared: declared == null ? null : eur(declared),
      observed: eur(v),
      difference: diff == null ? null : `${diff >= 0 ? "+" : "−"}${eur(Math.abs(diff))}${declared ? ` (${((diff / declared) * 100).toFixed(1)}%)` : ""}`,
      status: diff == null ? "not_comparable" : Math.abs(diff) < 0.005 ? "match" : "differs",
      sources: [ref(e)],
      note: diff == null ? "No amount was declared." : "",
    });
  }

  // Dates: declared incident date versus dates extracted from documents or images.
  const dates = extracted.flatMap((e) =>
    Object.entries(e.attributes!).filter(([k, v]) => (k === "date" || k.endsWith("_date")) && isDate(v)).map(([k, v]) => ({ e, k, v: v as string })),
  );
  if (!dates.length)
    out.push({ topic: "date", label: "Declared incident date vs document dates", declared: input.incident.date, observed: null, difference: null, status: "not_extracted", sources: [], note: "No extracted evidence carries a structured date." });
  for (const { e, k, v } of dates) {
    const d = days(input.incident.date, v);
    out.push({
      topic: "date",
      label: `Declared incident date vs ${k.replaceAll("_", " ")}`,
      declared: input.incident.date,
      observed: v.slice(0, 10),
      difference: d === 0 ? "Same day" : `${plural(d, "day")} ${d < 0 ? "before" : "after"} the incident`,
      status: d === 0 ? "match" : "differs",
      sources: [ref(e)],
      note: "",
    });
  }

  // Damaged component: only structured values on both sides; the free-text description is not parsed.
  const pick = (list: Evidence[]) => list.flatMap((e) => COMPONENT_KEYS.filter((k) => typeof e.attributes![k] === "string").map((k) => ({ e, v: String(e.attributes![k]) })));
  const said = pick(declaredForm),
    seen = pick(extracted);
  if (!seen.length)
    out.push({ topic: "component", label: "Declared damaged component vs observed damage", declared: said[0]?.v ?? null, observed: null, difference: null, status: "not_extracted", sources: said.map((x) => ref(x.e)), note: "No extracted evidence names a damaged component." });
  else if (!said.length)
    // Nothing structured to compare with: list every extracted value with its own source.
    for (const x of seen)
      out.push({ topic: "component", label: "Declared damaged component vs observed damage", declared: null, observed: x.v, difference: null, status: "not_comparable", sources: [ref(x.e)], note: "The declaration has no structured damaged component to compare with." });
  else
    for (const s of seen) {
      const same = said.some((x) => x.v.trim().toLowerCase() === s.v.trim().toLowerCase());
      out.push({ topic: "component", label: "Declared damaged component vs observed damage", declared: said.map((x) => x.v).join(", "), observed: s.v, difference: null, status: same ? "match" : "differs", sources: [...said.map((x) => ref(x.e)), ref(s.e)], note: "" });
    }

  // Policy period: incident date versus the policy's effective dates (from the policy catalog). The
  // engine's own period evidence, when present, is cited as a source; its verdict is shown unchanged.
  const period = r.evidence_store.evidences.find((e) => e.source_type === "contract" && isDate(e.attributes?.effective_from) && isDate(e.attributes?.effective_to));
  const periodSources = period ? [ref(period)] : [];
  const engineSays = typeof period?.attributes?.incident_in_period === "boolean" ? ` The engine found the incident ${period.attributes.incident_in_period ? "inside" : "outside"} the period.` : "";
  if (!policy || !policy.effective_from || !policy.effective_to)
    out.push(
      period
        ? { topic: "policy_period", label: "Incident date vs policy effective period", declared: input.incident.date, observed: `${String(period.attributes!.effective_from).slice(0, 10)} – ${String(period.attributes!.effective_to).slice(0, 10)}`, difference: null, status: period.attributes!.incident_in_period === false ? "outside" : period.attributes!.incident_in_period === true ? "within" : "not_comparable", sources: periodSources, note: "From the engine's policy evidence; the policy catalog has no dates." + engineSays }
        : { topic: "policy_period", label: "Incident date vs policy effective period", declared: input.incident.date, observed: null, difference: null, status: "not_comparable", sources: [], note: "The policy's effective dates are not recorded." },
    );
  else {
    const before = days(policy.effective_from, input.incident.date),
      after = days(policy.effective_to, input.incident.date);
    out.push({
      topic: "policy_period",
      label: "Incident date vs policy effective period",
      declared: input.incident.date,
      observed: `${policy.effective_from} – ${policy.effective_to}`,
      difference: before < 0 ? `${plural(before, "day")} before cover starts` : after > 0 ? `${plural(after, "day")} after cover ends` : null,
      status: before < 0 || after > 0 ? "outside" : "within",
      sources: periodSources,
      note: `From policy ${policy.policy_id} in the policy catalog.` + engineSays,
    });
  }
  return out;
}
