import type { Evidence } from "../ai/types.ts";

/**
 * Boundary for future evidence localization (bounding boxes, page regions). The agreed response
 * contract (API_README, evidence-store.schema.json) defines no localization field, so this returns
 * nothing for every evidence item, including attributes that merely look like coordinates. When the
 * AI team documents a format, parse it here and the viewer will draw it; nothing else needs to change.
 */
export type Region = { kind: "box"; page?: number; x: number; y: number; width: number; height: number; unit: "ratio" };

export function regionsOf(evidence: Evidence): Region[] {
  void evidence; // no documented localization field to read yet
  return [];
}

export const LOCALIZATION_NOTE = "The analysis contract carries no location data, so the original file is shown without highlights.";
