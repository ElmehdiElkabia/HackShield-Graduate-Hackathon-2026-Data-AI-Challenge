import "server-only";
import { z } from "zod";
import { configuredMode, liveConfig } from "../ai/config.ts";
import { ClaimError } from "../claims/errors.ts";
import { AUDIO_TYPES, engineExtractionSchema, normalizeExtraction, type AudioMime, type VoiceResult } from "./contract.ts";

type Env = Readonly<Record<string, string | undefined>>;
export type Extraction = Omit<VoiceResult, "declaration_id">;
export type Audio = { bytes: Uint8Array; mime: AudioMime };

/** Speech-to-text on CPU takes far longer than a claim submission: 90 s by default, at most 300 s. */
export function audioTimeout(env: Env = process.env) {
  return z
    .preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().positive().max(300000).default(90000))
    .parse(env.AI_ENGINE_AUDIO_TIMEOUT_MS);
}

/**
 * Labelled test fixture for the mock engine (AI_ENGINE_MODE=mock). It is NOT a transcription of the
 * uploaded audio: the response says so (source "test_fixture", a warning) and the UI and the stored
 * declaration carry the same label. It deliberately omits the amount so the missing-field path is
 * visible in demonstrations.
 */
export const TEST_FIXTURE = {
  transcript:
    "[Test fixture, not a transcription of your recording] Hello, I am calling about policy POL-SYN-AUTO-003. " +
    "On 28 November 2026 another car hit the rear of my car at a roundabout. The rear bumper is cracked. " +
    "I do not have the garage estimate yet. I am the policyholder.",
  language: "en",
  extracted_claim: {
    policy_id: "POL-SYN-AUTO-003",
    incident: { date: "2026-11-28", type: "collision", description: "Another car hit the rear of the vehicle at a roundabout; the rear bumper is cracked." },
    estimated_amount_eur: null,
    reported_by: "policyholder",
  },
  missing_fields: ["estimated_amount_eur"],
  warnings: ["Mock engine: this is a labelled test fixture. Your recording was validated but not transcribed."],
  timings_ms: {},
};

const engineError = z.object({ error: z.object({ code: z.string().regex(/^[a-z][a-z0-9_]{1,39}$/), message: z.string().min(1).max(300) }) });
const isTimeout = (e: unknown) => e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");

/**
 * Sends the recording to the private FastAPI endpoint POST {AI_ENGINE_URL}/claims/extract-audio and
 * validates the answer. Every failure becomes a ClaimError with a stable code; live mode never falls
 * back to the fixture.
 */
export async function extractDeclaration(audio: Audio, language: string | undefined, env: Env = process.env, fetcher: typeof fetch = fetch): Promise<Extraction> {
  const mode = configuredMode(env);
  if (mode === "mock") return { ...normalizeExtraction(engineExtractionSchema.parse(TEST_FIXTURE)), source: "test_fixture", produced_by: "web-mock-fixture" };
  if (mode !== "live") throw new ClaimError(503, "unavailable", "The AI engine is not configured. Set AI_ENGINE_MODE.");
  let config: ReturnType<typeof liveConfig>;
  try {
    config = liveConfig(env);
  } catch {
    throw new ClaimError(503, "unavailable", "The AI engine address is not configured.");
  }
  const timeout = audioTimeout(env);
  const body = new FormData();
  body.append("audio", new Blob([audio.bytes as Uint8Array<ArrayBuffer>], { type: audio.mime }), "declaration." + AUDIO_TYPES[audio.mime]);
  if (language) body.append("language", language);

  let res: Response;
  let data: unknown;
  try {
    res = await fetcher(new URL("/claims/extract-audio", config.url), {
      method: "POST",
      body,
      signal: AbortSignal.timeout(timeout),
      redirect: "error",
      cache: "no-store",
      headers: config.token ? { Authorization: "Bearer " + config.token } : {},
    });
    const raw = await res.text();
    try {
      data = raw ? JSON.parse(raw) : undefined;
    } catch {
      data = undefined;
    }
  } catch (e) {
    if (isTimeout(e)) throw new ClaimError(504, "transcription_timeout", `The transcription service did not answer within ${Math.round(timeout / 1000)} seconds. Try a shorter recording.`);
    throw new ClaimError(503, "transcription_unavailable", "The transcription service is unavailable. Try again shortly, or enter the claim manually.");
  }

  if (!res.ok) {
    const detail = engineError.safeParse(data);
    if (!detail.success && (res.status === 404 || res.status === 405 || res.status === 501))
      throw new ClaimError(501, "audio_not_supported", "The AI engine does not offer voice declarations yet. Enter the claim manually.");
    if (res.status === 413) throw new ClaimError(413, "payload_too_large", detail.success ? detail.data.error.message : "The recording is too large for the transcription service.", "audio");
    if (res.status === 503 || res.status === 429) throw new ClaimError(503, "transcription_busy", "The transcription service is busy. Try again shortly.");
    if (res.status >= 400 && res.status < 500 && detail.success)
      throw new ClaimError(422, detail.data.error.code, detail.data.error.message, "audio");
    throw new ClaimError(502, "transcription_failed", "The transcription service could not process the recording.");
  }
  const parsed = engineExtractionSchema.safeParse(data);
  if (res.status !== 200 || !parsed.success) throw new ClaimError(502, "invalid_response", "The transcription service returned an invalid answer.");
  if (!parsed.data.transcript.trim()) throw new ClaimError(422, "no_speech", "No speech was recognised in the recording. Record again closer to the microphone.", "audio");
  const producer = z.string().regex(/^[\w.:-]{1,80}$/).safeParse((data as { produced_by?: unknown }).produced_by);
  return { ...normalizeExtraction(parsed.data), source: "engine", produced_by: producer.success ? producer.data : "agents" };
}
