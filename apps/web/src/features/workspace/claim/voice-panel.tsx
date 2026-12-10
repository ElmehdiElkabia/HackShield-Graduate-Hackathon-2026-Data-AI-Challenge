"use client";
import { CircleAlert, Mic } from "lucide-react";
import { VOICE_FIELD_LABELS } from "@/lib/voice/contract";
import { useVoiceDeclaration } from "../claims-api";
import { Notice } from "../kit/states";
import { bytes } from "../evidence-model";

/**
 * The spoken declaration behind a Voice Declaration claim: the engine's transcript (a declaration
 * source, not evidence) and the original recording, played through the authorized API only.
 */
export function VoicePanel({ claimId }: { claimId: string }) {
  const q = useVoiceDeclaration(claimId, true);
  if (q.isPending) return <p className="vc-muted vc-small vc-gap" role="status">Loading the voice declaration…</p>;
  if (q.isError) return <p className="vc-muted vc-small vc-gap" role="alert">The voice declaration could not be loaded: {q.error.message}</p>;
  const v = q.data.declaration;
  if (!v) return <p className="vc-muted vc-small vc-gap">No voice declaration is linked to this claim.</p>;
  return (
    <section className="vc-voice-panel vc-gap" aria-label="Voice declaration">
      <div className="vc-sectionhead">
        <h3>
          <Mic size={14} aria-hidden /> Voice declaration
        </h3>
        {v.source === "test_fixture" ? <span className="vc-badge is-warning">Test fixture · mock engine</span> : <span className="vc-badge is-accent">Transcribed by {v.produced_by}</span>}
      </div>
      {v.source === "test_fixture" && (
        <Notice tone="warning" icon={CircleAlert}>
          This transcript is a labelled test fixture from the mock engine. It is not a transcription of the recording.
        </Notice>
      )}
      <blockquote className="vc-quote vc-document-excerpt">{v.transcript}</blockquote>
      {v.recording.url ? (
        <audio controls preload="none" src={v.recording.url} aria-label="Original recording" />
      ) : (
        <p className="vc-muted vc-small">{v.recording.stored ? "The recording is stored; your role cannot play evidence." : "The original recording was not stored with this claim."}</p>
      )}
      <p className="vc-muted vc-small">
        {v.language ? `Language ${v.language} · ` : ""}
        {v.recording.mime} · {bytes(v.recording.size_bytes)} · recorded {v.created_at.replace("T", " ").slice(0, 16)} UTC
        {v.missing_fields.length ? ` · not stated in the recording: ${v.missing_fields.map((f) => VOICE_FIELD_LABELS[f]).join(", ")}` : ""}. The claim details above are what the analyst
        confirmed. The transcript is kept as the declaration source and is not sent to the analysis as evidence.
      </p>
    </section>
  );
}
