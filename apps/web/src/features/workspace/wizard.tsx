"use client";
import Image from "next/image";
import { useState, useEffect, useRef, useId } from "react";
import { useForm, useWatch } from "react-hook-form";
import { useRouter } from "next/navigation";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  CircleAlert,
  FileText,
  ShieldCheck,
  Trash2,
  UploadCloud,
} from "lucide-react";
import { createClaimSchema } from "@/lib/claims/schema";
import type { ClaimSummary } from "@/lib/claims/types";
import { ApiError, api, claimUrl, sendJson } from "./claims-api";
import type { StoredFileInfo } from "@/lib/files/types";
import { label, money } from "./model";
import { PageHeader, KeyValues } from "./kit/page";
import { Notice } from "./kit/states";
import { bytes, isImage } from "./evidence-model";
import "./pages.css";

import { useHealth } from "./shared";
import { DossierEntry, type Intake } from "./dossier-entry";
import { ACCEPT_FILES, MAX_FILES, fileIssue } from "@/lib/claim-files";
import { usePolicies } from "./claims-api";
import { VOICE_FIELDS, VOICE_FIELD_LABELS, type VoiceField, type VoiceFields } from "@/lib/voice/contract";
import { voiceValue } from "./voice-declaration";
const steps = [
  { title: "Policy information", hint: "Claim and policy references" },
  { title: "Incident details", hint: "What happened and when" },
  { title: "Supporting evidence", hint: "Photos and documents" },
  { title: "Review and submit", hint: "Confirm and start analysis" },
] as const;
/** Form values; the claim ID is assigned by the server when the claim is saved. */
type ClaimForm = {
  policy_id: string;
  incident: { date: string; type: string; description?: string };
  estimated_amount_eur?: number;
  reported_by?: string;
};
const stepFields = [
  ["policy_id", "reported_by"],
  ["incident", "estimated_amount_eur"],
] as const;

/** Plain-language messages for the shared Zod schema's issues. */
function friendly(i: { code: string; message: string; path: PropertyKey[]; input?: unknown }) {
  if (i.code === "too_small" && typeof i.input !== "number") return "This field is required.";
  if (String(i.path.at(-1)) === "date") return "Enter a valid date.";
  if (i.code === "invalid_type") return i.input === undefined ? "This field is required." : "Enter a valid value.";
  if (i.code === "too_small") return "Must be zero or more.";
  if (i.code === "too_big") return "Amount is too large.";
  return i.message;
}

type Upload = { state: "uploading" | "stored" | "failed"; error?: string; info?: StoredFileInfo };

/** Form defaults from a voice declaration: only the fields the engine extracted; the rest stay empty. */
const voiceDefaults = (f: VoiceFields): ClaimForm => ({
  policy_id: f.policy_id ?? "",
  incident: { date: f.incident.date ?? "", type: f.incident.type ?? "", description: f.incident.description ?? "" },
  estimated_amount_eur: f.estimated_amount_eur,
  reported_by: f.reported_by,
});

/** Plays the analyst's local recording without uploading it again. */
function ClipPlayer({ file }: { file: File }) {
  const player = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const url = URL.createObjectURL(file);
    if (player.current) player.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return <audio ref={player} controls preload="metadata" aria-label="Voice declaration recording" />;
}

/** Shows only what the server confirmed: nothing is "stored" until the upload response says so. */
function UploadStatus({ upload, sample, onRetry }: { upload?: Upload; sample: boolean; onRetry?: () => void }) {
  if (!upload)
    return <small className="vc-muted">{sample ? "Official sample file · copied to private storage on save" : "Selected · uploads when you save"}</small>;
  if (upload.state === "uploading") return <small role="status">Uploading…</small>;
  if (upload.state === "stored")
    return (
      <small className="text-success" role="status">
        Stored{upload.info ? ` · verified ${upload.info.mime}` : ""}
      </small>
    );
  return (
    <small className="text-risk" role="alert">
      Not stored: {upload.error}{" "}
      {onRetry && (
        <button type="button" className="vc-link" onClick={onRetry}>
          Retry
        </button>
      )}
    </small>
  );
}

/** Image thumbnail from a data URL. SVG is rendered through <img>, which never executes embedded script. */
function Thumb({ file }: { file: File }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (!isImage(file.name)) return;
    const reader = new FileReader();
    reader.onload = () => setUrl(String(reader.result));
    reader.readAsDataURL(file);
    return () => reader.abort();
  }, [file]);
  return (
    <span className="vc-thumb" aria-hidden>
      {url ? <Image unoptimized src={url} alt="" width={56} height={44} /> : <FileText size={20} strokeWidth={1.6} />}
    </span>
  );
}

/** Read documents locally only while the analyst has the preview open. */
function DocumentPreview({ file }: { file: File }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [url, setUrl] = useState("");
  const pdf = /\.pdf$/i.test(file.name);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  useEffect(() => {
    if (!open || pdf) return;
    let active = true;
    file.slice(0, 8192).text().then(
      value => { if (active) setText(value || "Empty document."); },
      () => { if (active) setText("Could not read this file."); },
    );
    return () => { active = false; };
  }, [file, open, pdf]);
  return <details onToggle={e => {
    const expanded = e.currentTarget.open;
    setOpen(expanded);
    if (pdf) setUrl(expanded ? URL.createObjectURL(file.slice(0, file.size, "application/pdf")) : "");
  }}>
    <summary>Preview document</summary>
    {open && (pdf ? url && <>
      <iframe sandbox="" title={"Preview of " + file.name} src={url} />
      <a className="vc-link" href={url} download={file.name}>Download PDF</a>
    </> : <pre className="vc-document-excerpt">{text}{file.size > 8192 && "…"}</pre>)}
  </details>;
}

function Field({
  label: name,
  hint,
  error,
  children,
  wide,
}: {
  label: string;
  hint?: string;
  error?: string;
  wide?: boolean;
  children: (props: { id: string; "aria-invalid": boolean; "aria-describedby": string }) => React.ReactNode;
}) {
  const id = useId();
  return (
    <div className={"vc-field" + (wide ? " is-wide" : "") + (error ? " has-error" : "")}>
      <label htmlFor={id}>{name}</label>
      {children({ id, "aria-invalid": !!error, "aria-describedby": id + "-d" })}
      <small id={id + "-d"}>
        {error ? (
          <>
            <CircleAlert size={13} aria-hidden /> {error}
          </>
        ) : (
          hint
        )}
      </small>
    </div>
  );
}

export default function Wizard() {
  const [intake, setIntake] = useState<Intake>();
  return intake ? <ClaimWizard intake={intake} back={() => setIntake(undefined)} /> : <DossierEntry onOpen={setIntake} />;
}

function ClaimWizard({ intake, back }: { intake: Intake; back: () => void }) {
  const source = intake.declaration;
  const voice = intake.voice;
  const catalog = usePolicies();
  const policies = (catalog.data?.policies ?? []).filter(p =>
    p.source === "CATALOG" || (intake.method === "import" && p.policy_id === source?.claim.policy_id));
  const health = useHealth();
  const form = useForm<ClaimForm>({ defaultValues: source?.claim ?? (voice ? voiceDefaults(voice.result.fields) : undefined) }),
    [step, S] = useState(0),
    [files, F] = useState<File[]>(intake.files),
    [error, E] = useState(""),
    [fileErrors, setFileErrors] = useState<string[]>([]),
    [fieldErrors, setFieldErrors] = useState<Record<string, string>>({}),
    [busy, B] = useState(false),
    [dragging, setDragging] = useState(false),
    lock = useRef(false),
    // One key per wizard visit: a double click or retry returns the same saved claim, never a duplicate.
    idempotencyKey = useRef<string | null>(null),
    [saved, setSaved] = useState<string | null>(null),
    // Server-confirmed upload state per selected file; "stored" only after the server persisted it.
    [uploads, setUploads] = useState<Map<File, Upload>>(new Map()),
    // The original recording is kept with the claim after it is saved (same bytes as transcribed).
    [recording, setRecording] = useState<Upload>(),
    router = useRouter();
  const values = useWatch({ control: form.control }) as Partial<ClaimForm>;
  const hasEdits = form.formState.isDirty;
  function add(list: File[]) {
    const rejected: string[] = [],
      accepted: File[] = [];
    for (const f of list) {
      const issue = fileIssue(f);
      if (issue) rejected.push(f.name + ": " + issue);
      else if (files.length + accepted.length >= MAX_FILES) rejected.push(`${f.name}: limit of six files reached`);
      else accepted.push(f);
    }
    F([...files, ...accepted]);
    setFileErrors(rejected);
  }
  /** Validate with the shared schema; on intermediate steps only the current step's fields block progress. */
  function check(all: boolean) {
    const parsed = createClaimSchema.safeParse(form.getValues());
    const errs: Record<string, string> = {};
    if (!parsed.success)
      for (const i of parsed.error.issues) {
        const top = String(i.path[0]);
        if (!all && !(stepFields[step] as readonly string[] | undefined)?.includes(top)) continue;
        errs[i.path.join(".")] ??= friendly(i);
      }
    const id = form.getValues("policy_id");
    if ((all || step === 0) && !policies.some(p => p.policy_id === id))
      errs.policy_id = "Select a policy from the catalog.";
    setFieldErrors(errs);
    return { parsed, ok: !Object.keys(errs).length };
  }
  /** Sample originals are copied server-side from the allowlisted samples; everything else is uploaded. */
  const needsUpload = (f: File) => !(intake.method === "sample" && intake.files.includes(f));
  const setUpload = (f: File, u: Upload) => setUploads((m) => new Map(m).set(f, u));
  async function uploadOne(id: string, f: File) {
    setUpload(f, { state: "uploading" });
    const body = new FormData();
    body.append("files", f);
    try {
      const res = await api<{ files: StoredFileInfo[] }>(claimUrl(id) + "/files", { method: "POST", body });
      setUpload(f, { state: "stored", info: res.files[0] });
      return true;
    } catch (e) {
      setUpload(f, { state: "failed", error: (e as Error).message });
      return false;
    }
  }
  /** Uploads one file per request, in order, so each file gets its own status and retry. */
  async function uploadPending(id: string) {
    let failed = 0;
    for (const f of files) if (needsUpload(f) && uploads.get(f)?.state !== "stored" && !(await uploadOne(id, f))) failed++;
    return failed;
  }
  async function uploadRecording(id: string) {
    if (!voice || recording?.state === "stored") return true;
    setRecording({ state: "uploading" });
    const body = new FormData();
    body.append("audio", voice.audio, voice.audio.name);
    try {
      await api(claimUrl(id) + "/voice", { method: "POST", body });
      setRecording({ state: "stored" });
      return true;
    } catch (e) {
      setRecording({ state: "failed", error: (e as Error).message });
      return false;
    }
  }
  /** Provenance hint for a field pre-filled (or left empty) by the voice declaration. */
  function voiceHint(field: VoiceField, hint?: string) {
    if (!voice) return hint;
    const said = voiceValue(voice.result.fields, field);
    const current = field === "policy_id" ? values.policy_id : field === "reported_by" ? values.reported_by : field === "estimated_amount_eur" ? values.estimated_amount_eur : values.incident?.[field.slice(9) as "date" | "type" | "description"];
    const empty = current === undefined || current === "" || (typeof current === "number" && Number.isNaN(current));
    if (said === undefined) return empty ? "Not stated in the voice declaration. Complete it if known." : hint;
    if (String(current ?? "").trim().toUpperCase() === String(said).toUpperCase()) return "From the voice declaration. Check it against the transcript.";
    return `Edited. The voice declaration said: “${said}”`;
  }
  async function next(analyse = false) {
    if (lock.current) return;
    E("");
    const { parsed, ok } = check(step === 3);
    if (!ok) {
      if (step === 3) E("Some details are incomplete. Use Edit to correct them.");
      return;
    }
    if (step < 3) {
      S(step + 1);
      return;
    }
    if (!parsed.success) return;
    lock.current = true;
    B(true);
    let id = saved;
    try {
      if (!id) {
        idempotencyKey.current ??= crypto.randomUUID();
        const submission = {
          ...parsed.data,
          intake: voice ? { method: "voice", declaration_id: voice.result.declaration_id } : { method: intake.method, source_id: source?.sourceId },
          // Imports keep every declared reference so missing files stay visible; samples declare what the analyst kept.
          attachment_references: [...new Set([...(intake.method === "sample" ? [] : (source?.expected ?? [])), ...files.map(f => f.name)])],
        };
        const res = await sendJson<{ claim: ClaimSummary; sampleFiles?: { attached: number; error?: string } }>("/api/claims", "POST", submission, { "Idempotency-Key": idempotencyKey.current });
        id = res.claim.id;
        setSaved(id);
        if (res.sampleFiles?.error) throw new ApiError(500, "sample_files", "The sample files could not be stored: " + res.sampleFiles.error, undefined);
        files.filter((f) => !needsUpload(f)).forEach((f) => setUpload(f, { state: "stored" }));
      }
      const failed = await uploadPending(id);
      const recordingKept = await uploadRecording(id);
      if (failed || !recordingKept) {
        E(
          `Claim ${id} is saved, but ` +
            [failed ? `${failed} ${failed === 1 ? "file was" : "files were"} not stored` : "", recordingKept ? "" : "the voice recording was not stored"].filter(Boolean).join(" and ") +
            ". Retry, or open the claim and add evidence there.",
        );
        B(false);
        lock.current = false;
        return;
      }
      if (!analyse) {
        router.push("/claims/" + encodeURIComponent(id));
        return;
      }
      // The engine receives the claim's stored files; nothing is re-sent from the browser.
      const ack = await api<{ job_id: string; polling: { interval: number; deadline: number } }>(claimUrl(id) + "/analyses", {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey.current ?? id },
      });
      router.push(
        "/claims/" + encodeURIComponent(id) + "/analysis?job=" + encodeURIComponent(ack.job_id) + "&interval=" + ack.polling.interval + "&deadline=" + ack.polling.deadline,
      );
    } catch (e) {
      const err = e as ApiError;
      if (err.field) setFieldErrors({ [err.field]: err.message });
      E(
        id
          ? `Claim ${id} is saved, but the analysis could not start: ${err.message}`
          : err.message,
      );
      B(false);
      lock.current = false;
    }
  }
  const go = (i: number) => {
    E("");
    setFieldErrors({});
    S(i);
  };
  const fe = (k: string) => fieldErrors[k];
  const images = files.filter((f) => isImage(f.name)).length;
  const policy = policies.find(p => p.policy_id === values.policy_id);

  const missing = source?.expected.filter(name => !files.some(f => f.name === name)) ?? [];
  const voiceMissing = voice ? VOICE_FIELDS.filter((f) => voice.result.missing_fields.includes(f)) : [];
  const checklist: [string, boolean][] = [
    ["Policy reference", !!values.policy_id],
    ["Incident date and type", !!values.incident?.date && !!values.incident?.type],
    ["Incident description", !!values.incident?.description],
    ["Estimated amount", values.estimated_amount_eur != null && !Number.isNaN(values.estimated_amount_eur)],
    ["At least one supporting file", files.length > 0],
  ];
  return (
    <div className="vc-page">
      <PageHeader
        crumbs={[{ label: "Claims", href: "/claims" }, { label: "New claim" }]}
        title="New claim"
        sub={source ? `Verify the imported declaration${source.sourceId ? " · " + source.sourceId : ""} before starting analysis.` : voice ? "Verify the details proposed from the voice declaration against the transcript, and complete what is missing." : "Select the policy and enter the incident as declared."}
        actions={step === 0 && !saved ? <button type="button" className="vc-btn vc-btn-outline" onClick={() => { if ((!hasEdits && !voice) || window.confirm(voice ? "Discard this voice declaration and your edits, and choose a new submission method?" : "Discard your edits and choose a new submission method?")) back(); }}>Change submission method</button> : undefined}
      />
      <ol className="vc-stepper" aria-label="Submission steps">
        {steps.map((s, i) => (
          <li key={s.title} className={i < step ? "is-done" : i === step ? "is-current" : ""} aria-current={i === step ? "step" : undefined}>
            <button type="button" disabled={i >= step || busy || !!saved} onClick={() => go(i)}>
              <span>{i < step ? <Check size={14} strokeWidth={2.6} aria-hidden /> : i + 1}</span>
              <b>{s.title}</b>
              <small>{s.hint}</small>
            </button>
          </li>
        ))}
      </ol>
      <div className="vc-wizard">
        <form
          className="vc-card"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void next();
          }}
        >
          <header className="vc-formhead">
            <small>
              Step {step + 1} of {steps.length}
            </small>
            <h2>{steps[step].title}</h2>
          </header>
          <div className="vc-formbody">
            {step === 0 && (
              <div className="vc-fields">
                {catalog.isPending && <p role="status">Loading policies…</p>}
                {catalog.isError && <p role="alert">The policy catalog is unavailable. <button type="button" onClick={() => catalog.refetch()}>Retry</button></p>}
                <Field label="Search policies" hint={voiceHint("policy_id", "Search by policy ID or product and select a policy.")} error={fe("policy_id")}>
                  {(p) => <>
                    <input {...p} list="catalog-policies" autoComplete="off" placeholder="Search the policy catalog" {...form.register("policy_id")} />
                    <datalist id="catalog-policies">
                      {policies.map(policy => <option key={policy.policy_id} value={policy.policy_id}>{policy.product}</option>)}
                    </datalist>
                  </>}
                </Field>
                <Field label="Reported by" hint={voiceHint("reported_by", "Optional. Who declared the incident.")} error={fe("reported_by")}>
                  {(p) => (
                    <>
                      <input
                        {...p}
                        list="reporters"
                        placeholder="policyholder"
                        {...form.register("reported_by", { setValueAs: (v) => (v === "" ? undefined : v) })}
                      />
                      <datalist id="reporters">
                        <option value="policyholder" />
                        <option value="broker" />
                      </datalist>
                    </>
                  )}
                </Field>
                {voice?.result.fields.policy_id && catalog.isSuccess && !policies.some(p => p.policy_id === voice.result.fields.policy_id) && (
                  <div className="vc-field is-wide">
                    <Notice tone="warning" icon={CircleAlert}>
                      The voice declaration names policy <code>{voice.result.fields.policy_id}</code>, which is not in the policy catalog. Search for the correct policy before continuing.
                    </Notice>
                  </div>
                )}
                {policy && <section className="vc-field is-wide" aria-label="Policy details">
                  <KeyValues columns={2} items={[
                    ["Policy ID", values.policy_id], ["Product", policy?.product ?? "Not provided"],
                    ["Effective dates", policy.effective_from && policy.effective_to ? policy.effective_from + " – " + policy.effective_to : "Not provided"],
                    ["Coverage", policy.coverage.map(c => c.includes("_") ? label(c) : c).join(", ") || "Not provided"],
                    ["Deductible", policy.deductible_eur === null ? "Not provided" : money(Number(policy.deductible_eur))],
                  ]} />
                </section>}
              </div>
            )}
            {step === 1 && (
              <div className="vc-fields">
                <Field label="Incident date" error={fe("incident.date")} hint={voiceHint("incident.date", "Date the incident occurred.")}>
                  {(p) => <input {...p} type="date" {...form.register("incident.date")} />}
                </Field>
                <Field label="Incident type" error={fe("incident.type")} hint={voiceHint("incident.type", "For example collision or mechanical_failure.")}>
                  {(p) => (
                    <>
                      <input {...p} list="incident-types" placeholder="collision" {...form.register("incident.type")} />
                      <datalist id="incident-types">
                        <option value="collision" />
                        <option value="mechanical_failure" />
                      </datalist>
                    </>
                  )}
                </Field>
                <Field label="Description" wide error={fe("incident.description")} hint={voiceHint("incident.description", "Optional. The policyholder's account of the incident.")}>
                  {(p) => <textarea {...p} rows={4} placeholder="Lateral impact while parking." {...form.register("incident.description")} />}
                </Field>
                <Field label="Estimated amount (EUR)" error={fe("estimated_amount_eur")} hint={voiceHint("estimated_amount_eur", "Optional. Amount requested by the policyholder.")}>
                  {(p) => (
                    <input
                      {...p}
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step=".01"
                      placeholder="1850.00"
                      {...form.register("estimated_amount_eur", { setValueAs: (v) => (v === "" ? undefined : Number(v)) })}
                    />
                  )}
                </Field>
              </div>
            )}
            {step === 2 && (
              <>
                <label
                  hidden={!!saved}
                  className={"vc-dropzone" + (dragging ? " is-dragging" : "") + (files.length >= MAX_FILES ? " is-full" : "")}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragging(true);
                  }}
                  onDragLeave={() => setDragging(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragging(false);
                    add(Array.from(e.dataTransfer.files));
                  }}
                >
                  <UploadCloud size={28} strokeWidth={1.6} aria-hidden />
                  <b>{files.length >= MAX_FILES ? "File limit reached" : "Drop files here or browse"}</b>
                  <small>JPG, PNG, WEBP or SVG photos · PDF or TXT documents · up to 6 files, 10 MiB each</small>
                  <input
                    type="file"
                    multiple
                    disabled={files.length >= MAX_FILES}
                    accept={ACCEPT_FILES}
                    aria-label="Add supporting files"
                    onChange={(e) => {
                      add(Array.from(e.target.files ?? []));
                      e.target.value = "";
                    }}
                  />
                </label>
                {!!fileErrors.length && (
                  <Notice tone="warning" icon={CircleAlert}>
                    <b>Some files were not added.</b>
                    <ul className="vc-plainlist">
                      {fileErrors.map((m) => (
                        <li key={m}>{m}</li>
                      ))}
                    </ul>
                  </Notice>
                )}
                <div className="vc-filelist-head">
                  <span>
                    {files.length} of {MAX_FILES} files · {bytes(files.reduce((n, f) => n + f.size, 0))}
                  </span>
                  <small>{saved ? "Saved claim: add or remove evidence from the claim page." : "Files are stored in this order when you save; the first becomes f1."}</small>
                </div>
                <ul className="vc-filelist">
                  {files.map((f, i) => (
                    <li key={f.name + i}>
                      <Thumb file={f} />
                      <div>
                        <b title={f.name}>{f.name}</b>
                        <small>
                          f{i + 1} · {isImage(f.name) ? "Image" : "Document"} · {f.type || f.name.split(".").pop()?.toUpperCase()} · {bytes(f.size)}
                        </small>
                        {!isImage(f.name) && <DocumentPreview file={f} />}
                        <UploadStatus upload={uploads.get(f)} sample={!needsUpload(f)} onRetry={saved && needsUpload(f) ? () => void uploadOne(saved, f) : undefined} />
                      </div>
                      <div className="vc-rowactions" hidden={!!saved}>
                        <button type="button" className="vc-iconbtn" aria-label={"Move " + f.name + " up"} disabled={!i} onClick={() => F(files.map((x, j) => (j === i - 1 ? f : j === i ? files[i - 1] : x)))}>
                          <ArrowUp size={16} />
                        </button>
                        <button type="button" className="vc-iconbtn" aria-label={"Move " + f.name + " down"} disabled={i === files.length - 1} onClick={() => F(files.map((x, j) => (j === i + 1 ? f : j === i ? files[i + 1] : x)))}>
                          <ArrowDown size={16} />
                        </button>
                        <button type="button" className="vc-iconbtn" aria-label={"Remove " + f.name} onClick={() => F(files.filter((_, j) => i !== j))}>
                          <Trash2 size={16} />
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
                {!files.length ? <p className="vc-muted">No files attached. You can submit the declaration on its own.</p>
                  : images === files.length ? <p className="vc-muted">No supporting document attached. You can continue with photos alone.</p>
                  : images === 0 && <p className="vc-muted">No photos attached. You can continue with documents alone.</p>}
              </>
            )}
            {step === 3 && (
              <div className="vc-review">
                {[
                  {
                    title: "Policy information",
                    at: 0,
                    items: [
                      ["Claim ID", saved ? <code key="c">{saved}</code> : "Assigned when saved"],
                      ["Policy ID", <code key="p">{values.policy_id || "—"}</code>],
                      ["Reported by", values.reported_by || "—"],
                    ],
                  },
                  {
                    title: "Incident details",
                    at: 1,
                    items: [
                      ["Date", values.incident?.date || "—"],
                      ["Type", values.incident?.type ? label(values.incident.type) : "—"],
                      ["Description", values.incident?.description || "—"],
                      ["Estimated amount", money(values.estimated_amount_eur)],
                    ],
                  },
                  {
                    title: "Supporting evidence",
                    at: 2,
                    items: files.length
                      ? files.map((f, i) => [`f${i + 1}`, `${f.name} · ${bytes(f.size)}`])
                      : [["Files", "None attached"]],
                  },
                  ...(voice
                    ? [
                        {
                          title: "Voice declaration",
                          at: -1,
                          items: [
                            ["Source", voice.result.source === "test_fixture" ? "Test fixture from the mock engine, not a transcription" : "Transcribed by " + voice.result.produced_by],
                            ["Transcript", `${voice.result.transcript.split(/\s+/).filter(Boolean).length} words · kept with the claim as its declaration source`],
                            [
                              "Recording",
                              <span key="r">
                                {voice.audio.name} · {bytes(voice.audio.size)} · kept privately, not sent to the analysis{" "}
                                <UploadStatus upload={recording} sample={false} onRetry={saved ? () => void uploadRecording(saved) : undefined} />
                              </span>,
                            ],
                            ["Not stated in the recording", voiceMissing.map((f) => VOICE_FIELD_LABELS[f]).join(", ") || "—"],
                          ],
                        },
                      ]
                    : []),
                ].map((s) => (
                  <section key={s.title}>
                    <div className="vc-sectionhead">
                      <h2>{s.title}</h2>
                      {s.at >= 0 && (
                        <button type="button" className="vc-btn vc-btn-ghost vc-btn-sm" disabled={busy || (!!saved && s.at !== 2)} onClick={() => go(s.at)}>
                          Edit
                        </button>
                      )}
                    </div>
                    <KeyValues items={s.items as [string, React.ReactNode][]} />
                  </section>
                ))}
                {!!Object.keys(fieldErrors).length && (
                  <Notice tone="risk" icon={CircleAlert}>
                    {Object.entries(fieldErrors).map(([k, v]) => (
                      <div key={k}>
                        <b>{k.replace("incident.", "incident ").replaceAll("_", " ")}</b>: {v}
                      </div>
                    ))}
                  </Notice>
                )}
              </div>
            )}
            {busy && (
              <div className="vc-uploading" role="status">
                <span className="vc-indeterminate" aria-hidden />
                {saved ? `Claim ${saved} saved. ` : "Saving the claim… "}
                {files.length ? `Sending ${files.length} ${files.length === 1 ? "file" : "files"} to the analysis engine…` : ""}
              </div>
            )}
            {error && (
              <Notice tone="risk" icon={CircleAlert}>
                <span role="alert">{error}</span>
                {saved && (
                  <>
                    {" "}
                    <a className="vc-link" href={"/claims/" + encodeURIComponent(saved)}>
                      Open the saved claim
                    </a>
                  </>
                )}
              </Notice>
            )}
          </div>
          <footer className="vc-formfoot">
            <button type="button" className="vc-btn vc-btn-outline" disabled={!step || busy || !!saved} onClick={() => go(step - 1)}>
              <ArrowLeft size={16} aria-hidden /> Back
            </button>
            {step === 3 ? (
              <span className="vc-formfoot-actions">
                <button type="submit" className="vc-btn vc-btn-outline" disabled={busy}>
                  {busy ? "Saving…" : saved ? "Open saved claim" : "Save claim"}
                </button>
                <button type="button" className="vc-btn vc-btn-primary" disabled={busy} onClick={() => next(true)}>
                  {busy ? "Working…" : "Save and analyse"}
                  {!busy && <ArrowRight size={16} aria-hidden />}
                </button>
              </span>
            ) : (
              <button type="submit" className="vc-btn vc-btn-primary" disabled={busy}>
                Continue
                <ArrowRight size={16} aria-hidden />
              </button>
            )}
          </footer>
        </form>
        <aside className="vc-wizard-aside" aria-label="Claim summary">
          <section className="vc-card vc-card-pad">
            <div className="vc-sectionhead">
              <h2>Claim summary</h2>
            </div>
            <div className="vc-summary-id">
              <code>{saved ?? "CLM-…"}</code>
              <small>{values.policy_id || "No policy yet"}</small>
            </div>
            <KeyValues
              items={[
                ["Incident", values.incident?.type ? label(values.incident.type) : "—"],
                ["Date", values.incident?.date || "—"],
                ["Estimated", money(values.estimated_amount_eur)],
                ["Files", files.length ? `${images} image${images === 1 ? "" : "s"}, ${files.length - images} document${files.length - images === 1 ? "" : "s"}` : "None"],
              ]}
            />
          </section>
          {voice && (
            <section className="vc-card vc-card-pad vc-voice-panel" aria-label="Voice declaration">
              <div className="vc-sectionhead">
                <h2>Voice declaration</h2>
                {voice.result.source === "test_fixture" ? <span className="vc-badge is-warning">Test fixture</span> : <span className="vc-badge is-accent">Transcribed</span>}
              </div>
              {voice.result.source === "test_fixture" && (
                <Notice tone="warning" icon={CircleAlert}>
                  Mock engine: the transcript and proposed details are a labelled test fixture, not a transcription of your recording.
                </Notice>
              )}
              <ClipPlayer file={voice.audio} />
              <details open={step < 2}>
                <summary>Transcript{voice.result.language ? ` (${voice.result.language})` : ""}</summary>
                <blockquote className="vc-quote vc-document-excerpt">{voice.result.transcript}</blockquote>
              </details>
              {voiceMissing.length > 0 && <p className="vc-muted vc-small">Not stated in the recording: {voiceMissing.map((f) => VOICE_FIELD_LABELS[f]).join(", ")}.</p>}
              {voice.result.warnings.length > 0 && (
                <ul className="vc-plainlist vc-small">
                  {voice.result.warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              )}
            </section>
          )}
          <section className="vc-card vc-card-pad">
            <div className="vc-sectionhead">
              <h2>Submission checklist</h2>
              <span className="vc-tally">
                {checklist.filter((c) => c[1]).length}/{checklist.length}
              </span>
            </div>
            <ul className="vc-checklist">
              {checklist.map(([t, ok]) => (
                <li key={t} className={ok ? "is-ok" : ""}>
                  <i aria-hidden>{ok && <Check size={12} strokeWidth={3} />}</i>
                  {t}
                  <span className="sr-only">{ok ? " (complete)" : " (incomplete)"}</span>
                </li>
              ))}
            </ul>
            <p className="vc-muted">Only the policy reference, incident date and type are required. The engine determines whether human review is needed.</p>
          </section>
          {missing.length > 0 && <Notice tone="warning" icon={CircleAlert}>Declared files missing: {missing.join(", ")}. You can continue with the available evidence.</Notice>}
          {source && !source.claim.incident.type && !values.incident?.type && <Notice tone="warning" icon={CircleAlert}>The declaration omits the incident type. Confirm it in Incident details.</Notice>}
          <Notice icon={ShieldCheck}>
            {health.data?.mode === "mock" && <p><b>Mock engine.</b> Results follow the selected synthetic policy scenario.</p>}
            Saving stores the claim details in the database. Files are sent to the engine through the server for the analysis only; they are not stored permanently yet.
          </Notice>
        </aside>
      </div>
    </div>
  );
}
