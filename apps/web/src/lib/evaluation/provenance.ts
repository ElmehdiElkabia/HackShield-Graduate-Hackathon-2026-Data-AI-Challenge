/** Provenance from configuration alone. AI_ENGINE_MODE=live is *not* proof of live inference. */
export function provenanceFor(mode: string) {
  return mode === "mock" ? ("MOCK" as const) : ("UNKNOWN" as const);
}
