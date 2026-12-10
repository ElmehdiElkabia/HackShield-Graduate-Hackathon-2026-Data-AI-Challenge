import { z } from "zod";
import { amountEur, incidentDate, incidentType, policyId } from "../claims/schema.ts";

/**
 * Voice Declaration contract, shared by the browser (limits, accepted formats, result shape) and the
 * server (authority). The engine side is documented in docs/AI_INTEGRATION.md ("Voice declaration").
 * Speech-to-text and field extraction belong to the AI engine: nothing here infers a claim field.
 */

/** Conservative limits agreed for the first version: two minutes of speech, 10 MiB. */
export const MAX_AUDIO_SECONDS = 120;
export const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
/** Shorter files cannot hold a usable spoken declaration (a few hundred ms of compressed audio). */
export const MIN_AUDIO_BYTES = 512;

export const AUDIO_TYPES = {
  "audio/webm": "webm",
  "audio/ogg": "ogg",
  "audio/mp4": "m4a",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
} as const;
export type AudioMime = keyof typeof AUDIO_TYPES;
export const ACCEPT_AUDIO = ".webm,.ogg,.oga,.opus,.m4a,.mp4,.mp3,.wav,audio/webm,audio/ogg,audio/mp4,audio/mpeg,audio/wav,audio/x-wav";
export const AUDIO_FORMATS_LABEL = "WEBM, OGG, M4A, MP3 or WAV";

/** Optional language hint forwarded to the engine; omitted means automatic detection. */
export const LANGUAGES = [
  ["fr", "French"],
  ["en", "English"],
  ["ar", "Arabic"],
] as const;
export const languageHint = z.enum(LANGUAGES.map(([code]) => code) as ["fr", "en", "ar"]);

const ascii = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));

/** Container format from the first bytes; the browser's MIME type and the file name are not trusted. */
export function detectAudio(bytes: Uint8Array): AudioMime | null {
  if (bytes.length < 12) return null;
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return "audio/webm";
  if (ascii(bytes, 0, 4) === "OggS") return "audio/ogg";
  if (ascii(bytes, 4, 4) === "ftyp") return "audio/mp4";
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WAVE") return "audio/wav";
  if (ascii(bytes, 0, 3) === "ID3" || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)) return "audio/mpeg";
  return null;
}

/** Claim fields the engine may extract, in the order the analyst completes them. */
export const VOICE_FIELDS = [
  "policy_id",
  "incident.date",
  "incident.type",
  "incident.description",
  "estimated_amount_eur",
  "reported_by",
] as const;
export type VoiceField = (typeof VOICE_FIELDS)[number];
export const VOICE_FIELD_LABELS: Record<VoiceField, string> = {
  policy_id: "Policy ID",
  "incident.date": "Incident date",
  "incident.type": "Incident type",
  "incident.description": "Description",
  estimated_amount_eur: "Estimated amount (EUR)",
  reported_by: "Reported by",
};

// The engine's answer. Each extracted value is optional and may be null: a missing field stays missing.
const maybe = <T extends z.ZodType>(t: T) => t.nullish();
const text = (max: number) => z.string().max(max);
export const engineExtractionSchema = z.object({
  transcript: text(20000),
  language: maybe(text(16)),
  extracted_claim: z.object({
    policy_id: maybe(z.unknown()),
    incident: maybe(z.object({ date: maybe(z.unknown()), type: maybe(z.unknown()), description: maybe(z.unknown()) })),
    estimated_amount_eur: maybe(z.unknown()),
    reported_by: maybe(z.unknown()),
  }),
  missing_fields: z.array(text(64)).max(32).default([]),
  warnings: z.array(text(500)).max(20).default([]),
  timings_ms: z.record(text(40), z.number().nonnegative()).optional(),
});
export type EngineExtraction = z.infer<typeof engineExtractionSchema>;

/** Extracted values in the claim form's shape; absent keys were not stated or were not valid. */
export type VoiceFields = {
  policy_id?: string;
  incident: { date?: string; type?: string; description?: string };
  estimated_amount_eur?: number;
  reported_by?: string;
};

/** What the web API returns to the browser, and what is stored as the claim's declaration source. */
export type VoiceResult = {
  declaration_id: string;
  /** "engine": transcribed by the AI engine. "test_fixture": the mock engine's labelled fixture. */
  source: "engine" | "test_fixture";
  produced_by: string;
  transcript: string;
  language: string | null;
  fields: VoiceFields;
  missing_fields: VoiceField[];
  warnings: string[];
  timings_ms: Record<string, number>;
};

/** A claim's stored voice declaration (GET /api/claims/[id]/voice). */
export type VoiceDeclarationView = {
  transcript: string;
  language: string | null;
  source: VoiceResult["source"];
  produced_by: string;
  fields: VoiceFields;
  missing_fields: VoiceField[];
  warnings: string[];
  created_at: string;
  recording: { stored: boolean; mime: string; size_bytes: number; url: string | null };
};

const fieldSchemas = {
  policy_id: policyId,
  "incident.date": incidentDate,
  "incident.type": incidentType,
  "incident.description": z.string().trim().min(1).max(2000),
  estimated_amount_eur: amountEur,
  reported_by: z.string().trim().min(1).max(80),
} satisfies Record<VoiceField, z.ZodType>;

/**
 * Checks each extracted value against the claim form's own rules. A value that fails is reported as
 * a warning and left empty, never corrected or guessed; fields the engine listed as missing stay
 * empty even if it also returned a value for them.
 */
export function normalizeExtraction(data: EngineExtraction): Omit<VoiceResult, "declaration_id" | "source" | "produced_by"> {
  const c = data.extracted_claim;
  const raw: Record<VoiceField, unknown> = {
    policy_id: c.policy_id,
    "incident.date": c.incident?.date,
    "incident.type": c.incident?.type,
    "incident.description": c.incident?.description,
    estimated_amount_eur: c.estimated_amount_eur,
    reported_by: c.reported_by,
  };
  const declaredMissing = new Set(data.missing_fields);
  const warnings = [...data.warnings];
  const values: Partial<Record<VoiceField, string>> = {};
  for (const field of VOICE_FIELDS) {
    const value = raw[field];
    if (value == null || value === "" || declaredMissing.has(field)) continue;
    const parsed = fieldSchemas[field].safeParse(value);
    if (parsed.success) values[field] = String(parsed.data);
    else warnings.push(`${VOICE_FIELD_LABELS[field]}: the extracted value ${JSON.stringify(String(value).slice(0, 80))} is not valid and was left empty.`);
  }
  const amount = values.estimated_amount_eur;
  return {
    transcript: data.transcript.trim(),
    language: data.language?.trim() || null,
    fields: {
      policy_id: values.policy_id,
      incident: { date: values["incident.date"], type: values["incident.type"], description: values["incident.description"] },
      estimated_amount_eur: amount === undefined ? undefined : Number(amount),
      reported_by: values.reported_by,
    },
    missing_fields: VOICE_FIELDS.filter((f) => values[f] === undefined),
    warnings,
    timings_ms: data.timings_ms ?? {},
  };
}
