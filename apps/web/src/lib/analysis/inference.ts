import type { ApiError, ClaimResult } from "../ai/types.ts";

/**
 * What produced each part of a live result, read only from fields the agents service documents:
 * `produced_by`, `evidence.attributes.method` and per-file `errors`. Calling the live endpoint
 * proves the engine ran, not that a model did: the vision model is credited only when a photo
 * fact says `method: "vision-model"`. The response does not say whether that answer was computed
 * now or read from the engine's photo cache, nor which model version produced it, so neither is
 * claimed here.
 */
export type SourceKey = "rules" | "kit_drawing" | "untrusted_drawing" | "vision" | "vision_failed" | "photo_rejected" | "no_photos" | "unknown";
export type InferenceSource = { key: SourceKey; label: string; detail: string; tone: "is-success" | "is-warning" | "is-neutral" | "is-risk" };

const isPhoto = (r: ClaimResult, fileId?: string) => {
  const f = r.inputs.find((x) => x.file_id === fileId);
  return !!f && f.kind === "image" && !/svg/i.test(f.content_type) && !/\.svg$/i.test(f.filename);
};
const count = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

export function inferenceSources(r: ClaimResult): InferenceSource[] {
  const out: InferenceSource[] = [];
  out.push(
    r.produced_by === "rule-arbiter"
      ? { key: "rules", label: "Rule arbiter", detail: "The decision was taken by the engine's deterministic rules from the EvidenceStore only.", tone: "is-neutral" }
      : { key: "unknown", label: "Unknown producer", detail: `The engine reports "${r.produced_by}", which is not a documented producer.`, tone: "is-warning" },
  );
  const methods = r.evidence_store.evidences.map((e) => e.attributes?.method);
  const kit = methods.filter((m) => m === "svg-labels").length;
  const untrusted = methods.filter((m) => m === "unknown-svg-labels").length;
  const vision = methods.filter((m) => m === "vision-model").length;
  if (kit) out.push({ key: "kit_drawing", label: "Kit drawing", detail: `${count(kit, "drawing")} recognised as official kit files by checksum; their text labels were read by rules, no model involved.`, tone: "is-neutral" });
  if (untrusted) out.push({ key: "untrusted_drawing", label: "Untrusted drawing", detail: `${count(untrusted, "drawing")} not from the kit: labels read by rules but not trusted (confidence 0.60), so a person checks.`, tone: "is-warning" });
  if (vision)
    out.push({
      key: "vision",
      label: "Vision model",
      detail: `${count(vision, "photo")} described by the vision model. The response does not say whether the answer was computed now or read from the engine's photo cache, nor which model version produced it.`,
      tone: "is-success",
    });
  const photoErrors = r.errors.filter((e) => isPhoto(r, e.file_id));
  const failed = photoErrors.filter((e) => e.code === "internal_error").length;
  const rejected = photoErrors.filter((e) => e.code === "low_quality" || e.code === "extraction_failed").length;
  if (failed) out.push({ key: "vision_failed", label: "Vision model unavailable", detail: `${count(failed, "photo")} not analysed: the vision model was unavailable or too slow. A person must look at ${failed === 1 ? "it" : "them"}.`, tone: "is-risk" });
  if (rejected) out.push({ key: "photo_rejected", label: "Photo rejected", detail: `${count(rejected, "photo")} rejected during image analysis. See the per-file error for the reason.`, tone: "is-warning" });
  if (!r.inputs.some((f) => isPhoto(r, f.file_id))) out.push({ key: "no_photos", label: "No photos", detail: "No photograph was submitted, so no vision model was needed.", tone: "is-neutral" });
  return out;
}

/** A per-file engine error as a sentence an analyst can act on; the engine's own message is kept. */
export function fileWarning(e: ApiError, r: ClaimResult): string {
  const f = r.inputs.find((x) => x.file_id === e.file_id);
  const name = f ? `${f.filename} (${f.file_id})` : e.file_id ?? "The claim";
  const said = ` Engine: “${e.message}”`;
  switch (e.code) {
    case "low_quality":
      return `${name} could not be used: the engine judged it too poor to read. Ask for a better copy.${said}`;
    case "extraction_failed":
      return `${name} could not be read, so it provides no evidence.${said}`;
    case "internal_error":
      return isPhoto(r, e.file_id)
        ? `${name} was not analysed: the vision model was unavailable or too slow. A person must look at this photo.${said}`
        : `${name}: the engine had an internal problem with this file.${said}`;
    case "citation_invalid":
      return `The engine rejected a citation, so the decision was sent to a person.${said}`;
    default:
      return `${name}: ${e.code.replaceAll("_", " ")}.${said}`;
  }
}
