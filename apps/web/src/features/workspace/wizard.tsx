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
import { claimSchema } from "@/lib/claim-input";
import type { ClaimInput } from "@/lib/ai/types";
import { useSuffix } from "./shared";
import { label, money } from "./model";
import { PageHeader, KeyValues } from "./kit/page";
import { Notice } from "./kit/states";
import { bytes, isImage } from "./evidence-model";
import "./pages.css";

const MAX_FILES = 6,
  MAX_BYTES = 10485760,
  ACCEPT = /\.(png|jpe?g|webp|svg|txt|pdf)$/i;
const steps = [
  { title: "Policy information", hint: "Claim and policy references" },
  { title: "Incident details", hint: "What happened and when" },
  { title: "Supporting evidence", hint: "Photos and documents" },
  { title: "Review and submit", hint: "Confirm and start analysis" },
] as const;
const stepFields = [
  ["claim_id", "policy_id", "reported_by"],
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
  const form = useForm<ClaimInput>(),
    [step, S] = useState(0),
    [files, F] = useState<File[]>([]),
    [error, E] = useState(""),
    [fileErrors, setFileErrors] = useState<string[]>([]),
    [fieldErrors, setFieldErrors] = useState<Record<string, string>>({}),
    [busy, B] = useState(false),
    [dragging, setDragging] = useState(false),
    lock = useRef(false),
    router = useRouter(),
    suffix = useSuffix();
  const values = useWatch({ control: form.control }) as Partial<ClaimInput>;
  function add(list: File[]) {
    const rejected: string[] = [],
      accepted: File[] = [];
    for (const f of list) {
      if (!ACCEPT.test(f.name)) rejected.push(`${f.name}: unsupported type`);
      else if (f.size > MAX_BYTES) rejected.push(`${f.name}: larger than 10 MB`);
      else if (files.length + accepted.length >= MAX_FILES) rejected.push(`${f.name}: limit of six files reached`);
      else accepted.push(f);
    }
    F([...files, ...accepted]);
    setFileErrors(rejected);
  }
  /** Validate with the shared schema; on intermediate steps only the current step's fields block progress. */
  function check(all: boolean) {
    const parsed = claimSchema.safeParse(form.getValues());
    const errs: Record<string, string> = {};
    if (!parsed.success)
      for (const i of parsed.error.issues) {
        const top = String(i.path[0]);
        if (!all && !(stepFields[step] as readonly string[] | undefined)?.includes(top)) continue;
        errs[i.path.join(".")] ??= friendly(i);
      }
    setFieldErrors(errs);
    return { parsed, ok: !Object.keys(errs).length };
  }
  async function next() {
    if (lock.current) return;
    E("");
    const data = form.getValues();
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
    try {
      const body = new FormData();
      body.append("claim", JSON.stringify(parsed.data));
      files.forEach((f) => body.append("files", f));
      const r = await fetch("/api/claims", { method: "POST", body });
      if (!r.ok)
        throw Error(
          r.status === 401
            ? "Developer authorization required."
            : ((await r.json().catch(() => ({}))).error?.message ??
                "Submission unavailable. Check developer access and engine configuration."),
        );
      const ack = await r.json();
      router.push(
        "/claims/" +
          encodeURIComponent(data.claim_id) +
          "/analysis?job=" +
          encodeURIComponent(ack.job_id) +
          "&interval=" +
          ack.polling.interval +
          "&deadline=" +
          ack.polling.deadline,
      );
    } catch (e) {
      E((e as Error).message);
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
  const checklist: [string, boolean][] = [
    ["Claim and policy references", !!values.claim_id && !!values.policy_id],
    ["Incident date and type", !!values.incident?.date && !!values.incident?.type],
    ["Incident description", !!values.incident?.description],
    ["Estimated amount", values.estimated_amount_eur != null && !Number.isNaN(values.estimated_amount_eur)],
    ["At least one supporting file", files.length > 0],
  ];
  return (
    <div className="vc-page">
      <PageHeader
        crumbs={[{ label: "Claims", href: "/claims" + suffix }, { label: "New claim" }]}
        title="New claim"
        sub="Register a claim and its supporting evidence. The AI engine analyses it asynchronously."
      />
      <ol className="vc-stepper" aria-label="Submission steps">
        {steps.map((s, i) => (
          <li key={s.title} className={i < step ? "is-done" : i === step ? "is-current" : ""} aria-current={i === step ? "step" : undefined}>
            <button type="button" disabled={i >= step || busy} onClick={() => go(i)}>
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
                <Field label="Claim ID" hint="Your reference for this claim, e.g. CLM-SYN-001." error={fe("claim_id")}>
                  {(p) => <input {...p} className="vc-mono" autoComplete="off" placeholder="CLM-SYN-001" {...form.register("claim_id")} />}
                </Field>
                <Field label="Policy ID" hint="The engine retrieves the contract from this policy." error={fe("policy_id")}>
                  {(p) => <input {...p} className="vc-mono" autoComplete="off" placeholder="POL-SYN-AUTO-001" {...form.register("policy_id")} />}
                </Field>
                <Field label="Reported by" hint="Optional. Who declared the incident." error={fe("reported_by")}>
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
              </div>
            )}
            {step === 1 && (
              <div className="vc-fields">
                <Field label="Incident date" error={fe("incident.date")} hint="Date the incident occurred.">
                  {(p) => <input {...p} type="date" {...form.register("incident.date")} />}
                </Field>
                <Field label="Incident type" error={fe("incident.type")} hint="For example collision or mechanical_failure.">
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
                <Field label="Description" wide error={fe("incident.description")} hint="Optional. The policyholder's account of the incident.">
                  {(p) => <textarea {...p} rows={4} placeholder="Lateral impact while parking." {...form.register("incident.description")} />}
                </Field>
                <Field label="Estimated amount (EUR)" error={fe("estimated_amount_eur")} hint="Optional. Amount requested by the policyholder.">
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
                  <small>JPG, PNG, WEBP or SVG photos · PDF or TXT documents · up to 6 files, 10 MB each</small>
                  <input
                    type="file"
                    multiple
                    disabled={files.length >= MAX_FILES}
                    accept=".jpg,.jpeg,.png,.webp,.svg,.pdf,.txt"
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
                  <small>Order is preserved: the first file becomes f1.</small>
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
                      </div>
                      <div className="vc-rowactions">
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
                {!files.length && <p className="vc-muted">No files yet. Claims without files are accepted but usually need human review.</p>}
              </>
            )}
            {step === 3 && (
              <div className="vc-review">
                {[
                  {
                    title: "Policy information",
                    at: 0,
                    items: [
                      ["Claim ID", <code key="c">{values.claim_id || "—"}</code>],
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
                ].map((s) => (
                  <section key={s.title}>
                    <div className="vc-sectionhead">
                      <h2>{s.title}</h2>
                      <button type="button" className="vc-btn vc-btn-ghost vc-btn-sm" disabled={busy} onClick={() => go(s.at)}>
                        Edit
                      </button>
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
                Uploading {files.length} {files.length === 1 ? "file" : "files"} and creating the analysis job…
              </div>
            )}
            {error && (
              <Notice tone="risk" icon={CircleAlert}>
                <span role="alert">{error}</span>
              </Notice>
            )}
          </div>
          <footer className="vc-formfoot">
            <button type="button" className="vc-btn vc-btn-outline" disabled={!step || busy} onClick={() => go(step - 1)}>
              <ArrowLeft size={16} aria-hidden /> Back
            </button>
            <button type="submit" className="vc-btn vc-btn-primary" disabled={busy}>
              {busy ? "Submitting…" : step === 3 ? "Submit for analysis" : "Continue"}
              {!busy && <ArrowRight size={16} aria-hidden />}
            </button>
          </footer>
        </form>
        <aside className="vc-wizard-aside" aria-label="Claim summary">
          <section className="vc-card vc-card-pad">
            <div className="vc-sectionhead">
              <h2>Claim summary</h2>
            </div>
            <div className="vc-summary-id">
              <code>{values.claim_id || "CLM-…"}</code>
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
            <p className="vc-muted">Only the claim and policy references, incident date and type are required.</p>
          </section>
          <Notice icon={ShieldCheck}>
            Files go to the engine through the server. SVG previews render as inert images; the engine detects photo or document type itself.
          </Notice>
        </aside>
      </div>
    </div>
  );
}
