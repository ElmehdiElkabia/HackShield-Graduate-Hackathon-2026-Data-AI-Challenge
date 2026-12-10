import { test } from "node:test";
import assert from "node:assert/strict";
import { detectAudio, engineExtractionSchema, normalizeExtraction } from "./contract.ts";
import { audioTimeout, extractDeclaration } from "./engine.ts";
import { ClaimError } from "../claims/errors.ts";

const pad = (head: number[] | string) => {
  const b = new Uint8Array(64);
  b.set(typeof head === "string" ? [...head].map((c) => c.charCodeAt(0)) : head);
  return b;
};
const live = { AI_ENGINE_MODE: "live", AI_ENGINE_URL: "http://agents.test:8000", AI_ENGINE_TOKEN: "t0ken", AI_ENGINE_AUDIO_TIMEOUT_MS: "50" };
const audio = { bytes: pad("OggS"), mime: "audio/ogg" as const };
const answer = {
  transcript: "I hit a post while parking on policy POL-SYN-AUTO-001.",
  language: "en",
  extracted_claim: {
    policy_id: "pol-syn-auto-001",
    incident: { date: "2026-11-20", type: "Collision", description: "Hit a post while parking." },
    estimated_amount_eur: 1850,
    reported_by: "policyholder",
  },
  missing_fields: [],
  warnings: [],
  timings_ms: { stt: 1200, extraction: 300 },
  produced_by: "agents-stt",
};
const reply = (status: number, body: unknown) => async () =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
async function rejects(p: Promise<unknown>, status: number, code: string) {
  await assert.rejects(p, (e: unknown) => {
    assert.ok(e instanceof ClaimError, String(e));
    assert.equal(e.status, status);
    assert.equal(e.code, code);
    return true;
  });
}

test("audio containers are recognised from their bytes, not their name", () => {
  assert.equal(detectAudio(pad([0x1a, 0x45, 0xdf, 0xa3])), "audio/webm");
  assert.equal(detectAudio(pad("OggS")), "audio/ogg");
  assert.equal(detectAudio(pad("\0\0\0\x20ftypM4A ")), "audio/mp4");
  assert.equal(detectAudio(pad("RIFF\0\0\0\0WAVE")), "audio/wav");
  assert.equal(detectAudio(pad("ID3")), "audio/mpeg");
  assert.equal(detectAudio(pad([0xff, 0xfb, 0x90])), "audio/mpeg");
  assert.equal(detectAudio(pad([0x89, 0x50, 0x4e, 0x47])), null);
  assert.equal(detectAudio(pad("%PDF-1.7")), null);
  assert.equal(detectAudio(new Uint8Array(4)), null);
});

test("valid extracted values are normalised with the claim form's own rules", () => {
  const r = normalizeExtraction(engineExtractionSchema.parse(answer));
  assert.deepEqual(r.fields, {
    policy_id: "POL-SYN-AUTO-001",
    incident: { date: "2026-11-20", type: "collision", description: "Hit a post while parking." },
    estimated_amount_eur: 1850,
    reported_by: "policyholder",
  });
  assert.deepEqual(r.missing_fields, []);
  assert.deepEqual(r.timings_ms, { stt: 1200, extraction: 300 });
});

test("missing fields stay missing and invalid values are reported, never guessed", () => {
  const r = normalizeExtraction(
    engineExtractionSchema.parse({
      transcript: "Something happened.",
      extracted_claim: {
        policy_id: "my usual policy",
        incident: { date: "2999-01-01", type: null, description: "" },
        estimated_amount_eur: "about two thousand",
        reported_by: "broker",
      },
      missing_fields: ["incident.type", "reported_by"],
    }),
  );
  assert.deepEqual(r.fields, { policy_id: undefined, incident: { date: undefined, type: undefined, description: undefined }, estimated_amount_eur: undefined, reported_by: undefined });
  assert.deepEqual(r.missing_fields, ["policy_id", "incident.date", "incident.type", "incident.description", "estimated_amount_eur", "reported_by"]);
  assert.equal(r.warnings.length, 3);
  assert.match(r.warnings.join(" "), /Policy ID.*not valid/);
  assert.match(r.warnings.join(" "), /Incident date.*not valid/);
  assert.match(r.warnings.join(" "), /Estimated amount.*not valid/);
  assert.equal(r.language, null);
});

test("the engine answer is validated at runtime", () => {
  assert.equal(engineExtractionSchema.safeParse({ transcript: 3, extracted_claim: {} }).success, false);
  assert.equal(engineExtractionSchema.safeParse({ transcript: "x" }).success, false);
  assert.equal(engineExtractionSchema.safeParse({ ...answer, timings_ms: { stt: -1 } }).success, false);
  assert.equal(engineExtractionSchema.safeParse({ ...answer, warnings: "none" }).success, false);
});

test("mock mode returns the labelled test fixture and never calls the engine", async () => {
  let called = false;
  const r = await extractDeclaration(audio, undefined, { AI_ENGINE_MODE: "mock" }, async () => {
    called = true;
    return new Response();
  });
  assert.equal(called, false);
  assert.equal(r.source, "test_fixture");
  assert.equal(r.produced_by, "web-mock-fixture");
  assert.match(r.transcript, /^\[Test fixture, not a transcription of your recording\]/);
  assert.ok(r.missing_fields.includes("estimated_amount_eur"));
  assert.match(r.warnings[0], /test fixture/);
});

test("live mode forwards multipart audio and the language to the private endpoint", async () => {
  let seen: { url: string; init: RequestInit } | undefined;
  const r = await extractDeclaration(audio, "fr", live, async (url, init) => {
    seen = { url: String(url), init: init! };
    return reply(200, answer)();
  });
  assert.equal(seen?.url, "http://agents.test:8000/claims/extract-audio");
  assert.equal(seen?.init.method, "POST");
  assert.equal(seen?.init.redirect, "error");
  assert.deepEqual(seen?.init.headers, { Authorization: "Bearer t0ken" });
  const form = seen?.init.body as FormData;
  assert.deepEqual([...form.keys()], ["audio", "language"]);
  assert.equal(form.get("language"), "fr");
  assert.equal((form.get("audio") as File).name, "declaration.ogg");
  assert.equal((form.get("audio") as File).type, "audio/ogg");
  assert.equal(r.source, "engine");
  assert.equal(r.produced_by, "agents-stt");
  assert.equal(r.fields.policy_id, "POL-SYN-AUTO-001");
});

test("live failures become structured errors and never fall back to the fixture", async () => {
  await rejects(extractDeclaration(audio, undefined, live, reply(404, { detail: "Not Found" })), 501, "audio_not_supported");
  await rejects(extractDeclaration(audio, undefined, live, reply(405, { detail: "Method Not Allowed" })), 501, "audio_not_supported");
  await rejects(extractDeclaration(audio, undefined, live, reply(422, { error: { code: "low_quality", message: "The recording is too noisy." } })), 422, "low_quality");
  await rejects(extractDeclaration(audio, undefined, live, reply(413, { detail: "too large" })), 413, "payload_too_large");
  await rejects(extractDeclaration(audio, undefined, live, reply(503, { detail: "busy" })), 503, "transcription_busy");
  await rejects(extractDeclaration(audio, undefined, live, reply(500, "Internal Server Error")), 502, "transcription_failed");
  await rejects(extractDeclaration(audio, undefined, live, reply(200, { transcript: "x" })), 502, "invalid_response");
  await rejects(extractDeclaration(audio, undefined, live, reply(200, "not json")), 502, "invalid_response");
  await rejects(extractDeclaration(audio, undefined, live, reply(202, answer)), 502, "invalid_response");
  await rejects(extractDeclaration(audio, undefined, live, reply(200, { ...answer, transcript: "   " })), 422, "no_speech");
  const refused = async () => {
    throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } });
  };
  await rejects(extractDeclaration(audio, undefined, live, refused), 503, "transcription_unavailable");
  const slow: typeof fetch = (_url, init) =>
    new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)));
  await rejects(extractDeclaration(audio, undefined, live, slow), 504, "transcription_timeout");
  await rejects(extractDeclaration(audio, undefined, { AI_ENGINE_MODE: "live", AI_ENGINE_URL: "not a url" }, reply(200, answer)), 503, "unavailable");
  await rejects(extractDeclaration(audio, undefined, {}, reply(200, answer)), 503, "unavailable");
});

test("the audio timeout defaults to 90 s and is bounded", () => {
  assert.equal(audioTimeout({}), 90000);
  assert.equal(audioTimeout({ AI_ENGINE_AUDIO_TIMEOUT_MS: "" }), 90000);
  assert.equal(audioTimeout({ AI_ENGINE_AUDIO_TIMEOUT_MS: "120000" }), 120000);
  assert.throws(() => audioTimeout({ AI_ENGINE_AUDIO_TIMEOUT_MS: "900000" }));
});
