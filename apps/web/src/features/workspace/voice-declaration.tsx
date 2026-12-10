"use client";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, CircleAlert, FileAudio, Mic, RotateCcw, ShieldCheck, Square, Trash2 } from "lucide-react";
import {
  ACCEPT_AUDIO,
  AUDIO_FORMATS_LABEL,
  AUDIO_TYPES,
  LANGUAGES,
  MAX_AUDIO_BYTES,
  MAX_AUDIO_SECONDS,
  MIN_AUDIO_BYTES,
  VOICE_FIELDS,
  VOICE_FIELD_LABELS,
  type VoiceField,
  type VoiceFields,
  type VoiceResult,
} from "@/lib/voice/contract";
import { ApiError, api, usePolicies } from "./claims-api";
import { KeyValues } from "./kit/page";
import { Notice } from "./kit/states";
import { bytes } from "./evidence-model";
import { label, money } from "./model";

/** What the claim form receives: the server-recorded extraction and the exact audio that produced it. */
export type VoiceIntake = { result: VoiceResult; audio: File };

type Clip = { file: File; url: string; seconds: number | null; origin: "recorded" | "uploaded" };
type Phase = "idle" | "requesting" | "recording" | "ready" | "processing" | "done";

const RECORDER_TYPES = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4", "audio/webm"];
const AUDIO_NAME = /\.(webm|ogg|oga|opus|m4a|mp4|mp3|wav)$/i;
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

export function voiceValue(f: VoiceFields, field: VoiceField): string | number | undefined {
  if (field.startsWith("incident.")) return f.incident[field.slice(9) as keyof VoiceFields["incident"]];
  return f[field as "policy_id" | "estimated_amount_eur" | "reported_by"];
}

function micError(e: unknown) {
  const name = (e as { name?: string })?.name;
  if (name === "NotAllowedError" || name === "SecurityError")
    return "Microphone access was denied. Allow the microphone for this site in the browser settings, or upload a recording instead.";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "No microphone was found. Connect one, or upload a recording instead.";
  if (name === "NotReadableError") return "The microphone is used by another application. Close it and try again, or upload a recording instead.";
  return "The microphone could not be started. Upload a recording instead.";
}

/** Duration from the browser's decoder; null when unknown (recorded WEBM often reports no duration). */
function audioDuration(url: string) {
  return new Promise<number | null>((resolve) => {
    const el = new Audio();
    const done = (v: number | null) => {
      clearTimeout(timer);
      el.removeAttribute("src");
      resolve(v);
    };
    const timer = setTimeout(() => done(null), 3000);
    el.preload = "metadata";
    el.onloadedmetadata = () => done(Number.isFinite(el.duration) ? el.duration : null);
    el.onerror = () => done(null);
    el.src = url;
  });
}

/**
 * Voice Declaration intake: record with the microphone (MediaRecorder) or upload a recording, send it
 * to the AI engine through the web server, then show the transcript and the extracted fields. Nothing
 * is saved as a claim here: the analyst continues to the claim form to verify and confirm.
 */
export function VoiceDeclaration({ onReview, onManual }: { onReview: (voice: VoiceIntake) => void; onManual: () => void }) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [clip, setClip] = useState<Clip>();
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<{ message: string; code?: string }>();
  const [info, setInfo] = useState("");
  const [language, setLanguage] = useState("");
  const [result, setResult] = useState<VoiceResult>();
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const chunks = useRef<Blob[]>([]);
  const started = useRef(0);
  const request = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const catalog = usePolicies();
  const canRecord = typeof window !== "undefined" && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined";

  const releaseMic = () => {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  };

  // Leaving the page or switching method stops the microphone and any pending request.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (recorder.current && recorder.current.state !== "inactive") recorder.current.stop();
      releaseMic();
      request.current?.abort();
    };
  }, []);
  useEffect(() => () => { if (clip) URL.revokeObjectURL(clip.url); }, [clip]);
  useEffect(() => {
    if (phase !== "recording" && phase !== "processing") return;
    const timer = setInterval(() => {
      const s = (Date.now() - started.current) / 1000;
      setElapsed(s);
      if (phase === "recording" && s >= MAX_AUDIO_SECONDS) {
        setInfo("Recording stopped at the two-minute limit.");
        stop();
      }
    }, 250);
    return () => clearInterval(timer);
    // stop() only reads refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  function reset() {
    setClip(undefined);
    setResult(undefined);
    setError(undefined);
    setInfo("");
    setPhase("idle");
  }

  async function record() {
    reset();
    if (!canRecord) {
      setError({ message: "This browser cannot record audio here. Upload a recording instead." });
      return;
    }
    setPhase("requesting");
    let media: MediaStream;
    try {
      media = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (e) {
      setPhase("idle");
      setError({ message: micError(e), code: "microphone" });
      return;
    }
    if (!mounted.current) return media.getTracks().forEach((t) => t.stop());
    stream.current = media;
    const type = RECORDER_TYPES.find((t) => MediaRecorder.isTypeSupported(t));
    let rec: MediaRecorder;
    try {
      rec = new MediaRecorder(media, { ...(type ? { mimeType: type } : {}), audioBitsPerSecond: 64000 });
    } catch {
      releaseMic();
      setPhase("idle");
      setError({ message: "This browser cannot record audio here. Upload a recording instead." });
      return;
    }
    chunks.current = [];
    rec.ondataavailable = (e) => { if (e.data.size) chunks.current.push(e.data); };
    rec.onerror = () => {
      releaseMic();
      if (!mounted.current) return;
      setPhase("idle");
      setError({ message: "The recording failed. Try again, or upload a recording instead." });
    };
    rec.onstop = () => {
      releaseMic();
      if (!mounted.current) return;
      const mime = (rec.mimeType || type || "audio/webm").split(";")[0];
      const blob = new Blob(chunks.current, { type: mime });
      chunks.current = [];
      if (blob.size < MIN_AUDIO_BYTES) {
        setPhase("idle");
        setError({ message: "The recording is empty. Check the microphone and try again." });
        return;
      }
      if (blob.size > MAX_AUDIO_BYTES) {
        setPhase("idle");
        setError({ message: "The recording exceeds 10 MiB. Record a shorter declaration." });
        return;
      }
      const ext = AUDIO_TYPES[mime as keyof typeof AUDIO_TYPES] ?? "webm";
      const file = new File([blob], "voice-declaration." + ext, { type: mime });
      setClip({ file, url: URL.createObjectURL(file), seconds: Math.min((Date.now() - started.current) / 1000, MAX_AUDIO_SECONDS), origin: "recorded" });
      setPhase("ready");
    };
    recorder.current = rec;
    started.current = Date.now();
    setElapsed(0);
    rec.start(1000);
    setPhase("recording");
  }

  function stop() {
    if (recorder.current && recorder.current.state !== "inactive") recorder.current.stop();
    else releaseMic();
  }

  async function choose(input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    reset();
    if (!AUDIO_NAME.test(file.name)) return setError({ message: `Choose a ${AUDIO_FORMATS_LABEL} recording.` });
    if (file.size > MAX_AUDIO_BYTES) return setError({ message: "The recording is larger than 10 MiB." });
    if (file.size < MIN_AUDIO_BYTES) return setError({ message: "The recording is empty or too short." });
    const url = URL.createObjectURL(file);
    const seconds = await audioDuration(url);
    if (!mounted.current) return URL.revokeObjectURL(url);
    if (seconds !== null && seconds > MAX_AUDIO_SECONDS + 0.5) {
      URL.revokeObjectURL(url);
      return setError({ message: `The recording lasts ${clock(seconds)}; the limit is ${clock(MAX_AUDIO_SECONDS)}. Trim it or record a shorter declaration.` });
    }
    setClip({ file, url, seconds, origin: "uploaded" });
    setPhase("ready");
  }

  async function transcribe() {
    if (!clip) return;
    const controller = new AbortController();
    request.current = controller;
    setError(undefined);
    setInfo("");
    started.current = Date.now();
    setElapsed(0);
    setPhase("processing");
    const body = new FormData();
    body.append("audio", clip.file, clip.file.name);
    if (language) body.append("language", language);
    try {
      const res = await api<VoiceResult>("/api/claims/extract-audio", { method: "POST", body, signal: controller.signal });
      if (!mounted.current) return;
      setResult(res);
      setPhase("done");
    } catch (e) {
      if (!mounted.current) return;
      setPhase("ready");
      if (controller.signal.aborted) setInfo("Transcription cancelled. Nothing was saved.");
      else setError(e instanceof ApiError ? { message: e.message, code: e.code } : { message: "The request failed. Check the connection and try again." });
    } finally {
      request.current = null;
    }
  }

  const policies = catalog.data?.policies ?? [];
  const policy = result?.fields.policy_id ? policies.find((p) => p.policy_id === result.fields.policy_id && p.source === "CATALOG") : undefined;
  const fallback = error && ["audio_not_supported", "transcription_unavailable", "unavailable", "transcription_busy", "transcription_timeout"].includes(error.code ?? "");

  return (
    <div className="vc-voice">
      <p>
        Record the policyholder&apos;s spoken declaration, or upload an existing recording ({AUDIO_FORMATS_LABEL}, up to {clock(MAX_AUDIO_SECONDS)} and 10 MiB).
        The AI engine transcribes it and proposes the claim details; you verify everything before saving.
      </p>

      {phase !== "done" && (
        <div className="vc-voice-controls">
          {phase === "recording" ? (
            <>
              <span className="vc-voice-live" role="status">
                <i aria-hidden /> Recording {clock(elapsed)} / {clock(MAX_AUDIO_SECONDS)}
              </span>
              <button type="button" className="vc-btn vc-btn-primary" onClick={stop}>
                <Square size={15} aria-hidden /> Stop recording
              </button>
            </>
          ) : (
            <>
              <button type="button" className="vc-btn vc-btn-primary" disabled={!canRecord || phase === "requesting" || phase === "processing"} onClick={() => void record()}>
                <Mic size={16} aria-hidden /> {phase === "requesting" ? "Waiting for microphone permission…" : clip ? "Record again" : "Start recording"}
              </button>
              <label className={"vc-btn vc-btn-outline" + (phase === "processing" || phase === "requesting" ? " is-disabled" : "")}>
                <FileAudio size={16} aria-hidden /> Upload a recording
                <input type="file" className="sr-only" accept={ACCEPT_AUDIO} disabled={phase === "processing" || phase === "requesting"} onChange={(e) => void choose(e.currentTarget)} />
              </label>
            </>
          )}
        </div>
      )}
      {!canRecord && phase === "idle" && <p className="vc-muted vc-small">Recording is not available in this browser or on this connection. Upload a recording instead.</p>}

      {clip && phase !== "recording" && (
        <section className="vc-voice-clip" aria-label="Recording">
          <audio controls src={clip.url} preload="metadata" />
          <small>
            {clip.origin === "recorded" ? "Recorded here" : clip.file.name} · {clip.seconds !== null ? clock(clip.seconds) + " · " : ""}
            {bytes(clip.file.size)}
          </small>
          {phase === "ready" && (
            <>
              <label className="vc-field">
                Spoken language
                <select value={language} onChange={(e) => setLanguage(e.target.value)}>
                  <option value="">Detect automatically</option>
                  {LANGUAGES.map(([code, name]) => (
                    <option key={code} value={code}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <div className="vc-voice-controls">
                <button type="button" className="vc-btn vc-btn-primary" onClick={() => void transcribe()}>
                  Transcribe and extract <ArrowRight size={16} aria-hidden />
                </button>
                <button type="button" className="vc-btn vc-btn-outline" onClick={reset}>
                  <Trash2 size={15} aria-hidden /> Delete recording
                </button>
              </div>
            </>
          )}
        </section>
      )}

      {phase === "processing" && (
        <div className="vc-uploading" role="status">
          <span className="vc-indeterminate" aria-hidden />
          Sending the recording ({bytes(clip?.file.size ?? 0)}) to the AI engine for transcription and extraction… {Math.floor(elapsed)} s
          <button type="button" className="vc-btn vc-btn-ghost vc-btn-sm" onClick={() => request.current?.abort()}>
            Cancel
          </button>
        </div>
      )}
      {info && <p role="status" className="vc-muted">{info}</p>}
      {error && (
        <Notice tone="risk" icon={CircleAlert}>
          <span role="alert">{error.message}</span>
          {fallback && (
            <>
              {" "}
              <button type="button" className="vc-link" onClick={onManual}>
                Enter the claim manually
              </button>
            </>
          )}
        </Notice>
      )}

      {result && phase === "done" && (
        <section className="vc-voice-result" aria-label="Voice declaration result">
          <div className="vc-sectionhead">
            <h3>Transcript</h3>
            <span className="vc-chiprow">
              {result.source === "test_fixture" ? (
                <span className="vc-badge is-warning">Test fixture · not your recording</span>
              ) : (
                <span className="vc-badge is-accent">Transcribed by {result.produced_by}</span>
              )}
              {result.language && <span className="vc-badge is-neutral">Language: {result.language}</span>}
            </span>
          </div>
          {result.source === "test_fixture" && (
            <Notice tone="warning" icon={CircleAlert}>
              <b>Mock engine.</b> The transcript and fields below are a labelled test fixture. They were not produced from your recording and must not be used for a real claim.
            </Notice>
          )}
          <blockquote className="vc-quote vc-document-excerpt">{result.transcript}</blockquote>
          <h3>Proposed claim details</h3>
          <KeyValues
            columns={2}
            items={VOICE_FIELDS.map((f) => {
              const v = voiceValue(result.fields, f);
              const shown =
                v === undefined ? (
                  <span className="vc-badge is-warning">Not stated</span>
                ) : f === "policy_id" ? (
                  <>
                    <code>{v}</code>{" "}
                    {catalog.isPending ? null : policy ? (
                      <span className="vc-badge is-success">In catalog · {policy.product}</span>
                    ) : (
                      <span className="vc-badge is-risk">Not in the policy catalog</span>
                    )}
                  </>
                ) : f === "estimated_amount_eur" ? (
                  money(Number(v))
                ) : f === "incident.type" ? (
                  label(String(v))
                ) : (
                  String(v)
                );
              return [VOICE_FIELD_LABELS[f], shown] as [string, React.ReactNode];
            })}
          />
          {!!result.warnings.length && (
            <Notice tone="warning" icon={CircleAlert}>
              <ul className="vc-plainlist">
                {result.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </Notice>
          )}
          {!!Object.keys(result.timings_ms).length && (
            <p className="vc-muted vc-small">
              Engine timings: {Object.entries(result.timings_ms).map(([k, ms]) => `${k.replaceAll("_", " ")} ${Math.round(ms)} ms`).join(" · ")}
            </p>
          )}
          <Notice icon={ShieldCheck}>
            Nothing is saved yet. In the claim form you verify and correct each field, complete what is missing, add evidence, then confirm. The recording and transcript are kept with the claim as its
            declaration source; they are not sent to the analysis as evidence.
          </Notice>
          <div className="vc-voice-controls">
            <button type="button" className="vc-btn vc-btn-primary" disabled={!clip} onClick={() => clip && onReview({ result, audio: clip.file })}>
              Review in the claim form <ArrowRight size={16} aria-hidden />
            </button>
            <button type="button" className="vc-btn vc-btn-outline" onClick={reset}>
              <RotateCcw size={15} aria-hidden /> Discard and start again
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
