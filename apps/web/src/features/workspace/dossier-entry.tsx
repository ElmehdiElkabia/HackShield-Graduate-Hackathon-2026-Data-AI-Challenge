"use client";
import { useState } from "react";
import { ArrowRight, FileInput, FolderOpen, Mic, SquarePen } from "lucide-react";
import samples from "../../../../../data/synthetic-dataset/claims.json";
import { readDeclaration, type Declaration } from "@/lib/claims/dossier";
import { ACCEPT_FILES, MAX_FILES, fileIssue } from "@/lib/claim-files";
import { PageHeader } from "./kit/page";
import { VoiceDeclaration, type VoiceIntake } from "./voice-declaration";

export type Intake = { method: "import" | "manual" | "sample" | "voice"; declaration?: Declaration; voice?: VoiceIntake; files: File[] };
const methods = [
  { name: "Manual Claim", icon: SquarePen, detail: "Select a policy and enter the incident details." },
  { name: "Import Dossier", icon: FileInput, detail: "Open a JSON declaration and attach the supporting files." },
  { name: "Voice Declaration", icon: Mic, detail: "Record or upload a spoken declaration; the AI engine transcribes it and proposes the details." },
  { name: "Load Sample Dossier", icon: FolderOpen, detail: "Inspect a dossier from the official synthetic dataset." },
] as const;
type Method = (typeof methods)[number]["name"];

export function DossierEntry({ onOpen }: { onOpen: (intake: Intake) => void }) {
  const [method, setMethod] = useState<Method>();
  const [declarations, setDeclarations] = useState<Declaration[]>([]);
  const [index, setIndex] = useState(0);
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function importJson(file?: File) {
    setDeclarations([]);
    setIndex(0);
    setError("");
    if (!file) return;
    setBusy(true);
    try {
      if (file.size > 1024 * 1024) throw Error("Choose a JSON declaration smaller than 1 MiB.");
      const raw: unknown = JSON.parse(await file.text());
      const items = Array.isArray(raw) ? raw : [raw];
      if (!items.length) throw Error("This file contains no declarations.");
      setDeclarations(items.map(readDeclaration));
    } catch (e) {
      setError(e instanceof SyntaxError ? "The selected file contains invalid JSON." : (e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function openSample() {
    setBusy(true);
    setError("");
    try {
      // Only version-controlled sample references may be fetched. User imports supply local files.
      const declaration = readDeclaration(samples[index]);
      const files = await Promise.all(
        declaration.expected.map(async (name) => {
          const response = await fetch("/sample/" + encodeURIComponent(name));
          if (!response.ok || response.headers.get("content-type")?.includes("text/html"))
            throw Error("Could not load " + name + ". Try loading the dossier again.");
          const blob = await response.blob();
          const file = new File([blob], name, { type: blob.type });
          if (fileIssue(file)) throw Error("Invalid sample attachment: " + name);
          return file;
        }),
      );
      onOpen({ method: "sample", declaration, files });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="vc-page">
      <PageHeader
        crumbs={[{ label: "Claims", href: "/claims" }, { label: "New claim" }]}
        title="New claim"
        sub="Choose how to prepare the declaration and supporting evidence."
      />
      <div className="vc-intake-methods">
        {methods.map(({ name, detail, icon: Icon }) => (
          <button
            key={name}
            type="button"
            className="vc-card vc-card-pad vc-intake-option"
            disabled={busy}
            aria-pressed={method === name}
            onClick={() => {
              if (name === "Manual Claim") return onOpen({ method: "manual", files: [] });
              if (name === method) return;
              setFiles([]);
              setDeclarations([]);
              setMethod(name);
              setIndex(0);
              setError("");
            }}
          >
            <Icon size={22} aria-hidden />
            <strong>{name}</strong>
            <span>{detail}</span>
          </button>
        ))}
      </div>
      {method && (
        <section className="vc-card vc-card-pad vc-intake-inputs" aria-label={method}>
          <h2>{method}</h2>
          {method === "Voice Declaration" ? (
            <VoiceDeclaration onReview={(voice) => onOpen({ method: "voice", voice, files: [] })} onManual={() => onOpen({ method: "manual", files: [] })} />
          ) : method === "Import Dossier" ? (
            <>
              <label className="vc-field">
                Claim declaration (.json)
                <input
                  type="file"
                  accept=".json,application/json"
                  disabled={busy}
                  onChange={(e) => void importJson(e.target.files?.[0])}
                />
              </label>
              {declarations.length > 1 && (
                <label className="vc-field">
                  Dossier to import
                  <select value={index} onChange={(e) => setIndex(Number(e.target.value))}>
                    {declarations.map((d, i) => (
                      <option key={i} value={i}>
                        {d.sourceId ?? "Declaration " + (i + 1)} · {d.claim.policy_id}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label className="vc-field">
                Supporting files (optional)
                <input
                  type="file"
                  multiple
                  accept={ACCEPT_FILES}
                  onChange={(e) => {
                    const selected = Array.from(e.target.files ?? []);
                    const invalid = selected.find((f) => fileIssue(f));
                    if (invalid || selected.length > MAX_FILES) {
                      setFiles([]);
                      e.target.value = "";
                      setError(
                        invalid ? invalid.name + ": " + fileIssue(invalid) : "Select up to six supporting files.",
                      );
                      return;
                    }
                    setFiles(selected);
                    setError("");
                  }}
                />
              </label>
              <button
                className="vc-btn vc-btn-primary"
                disabled={busy || !declarations[index]}
                onClick={() => onOpen({ method: "import", declaration: declarations[index], files })}
              >
                Review declaration <ArrowRight size={16} />
              </button>
            </>
          ) : (
            <>
              <label className="vc-field">
                Synthetic dossier
                <select disabled={busy} value={index} onChange={(e) => setIndex(Number(e.target.value))}>
                  {samples.map((s, i) => (
                    <option key={s.claim_id} value={i}>
                      {s.claim_id} · {s.incident.type.replaceAll("_", " ")} · {s.policy_id}
                    </option>
                  ))}
                </select>
              </label>
              <p>{samples[index].incident.description}</p>
              <button className="vc-btn vc-btn-primary" disabled={busy} onClick={() => void openSample()}>
                {busy ? "Loading files…" : "Open sample"} <ArrowRight size={16} />
              </button>
            </>
          )}
          {error && <p role="alert">{error}</p>}
        </section>
      )}
    </div>
  );
}
