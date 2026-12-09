"use client";
import Image from "next/image";
import { useState, useEffect, useRef } from "react";
import { useForm } from "react-hook-form";
import { useRouter } from "next/navigation";
import { Upload, ArrowUp, ArrowDown, Trash2 } from "lucide-react";
import { claimSchema } from "@/lib/claim-input";
import type { ClaimInput } from "@/lib/ai/types";
import { Button } from "@/components/ui/button";
import { Heading } from "./shared";
import { money } from "./model";
function Preview({ file }: { file: File }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (!/\.(png|jpe?g|webp)$/i.test(file.name)) return;
    const reader = new FileReader();
    reader.onload = () => setUrl(String(reader.result));
    reader.readAsDataURL(file);
    return () => reader.abort();
  }, [file]);
  return url ? (
    <Image unoptimized src={url} alt={file.name} width={80} height={65} />
  ) : null;
}
export default function Wizard() {
  const form = useForm<ClaimInput>(),
    [step, S] = useState(0),
    [files, F] = useState<File[]>([]),
    [error, E] = useState(""),
    [busy, B] = useState(false),
    lock = useRef(false),
    router = useRouter();
  const titles = ["Policy", "Incident", "Evidence", "Submit"];
  function add(list: File[]) {
    if (
      files.length + list.length > 6 ||
      list.some(
        (f) =>
          f.size > 10485760 || !/\.(png|jpe?g|webp|svg|txt|pdf)$/i.test(f.name),
      )
    )
      return E("Choose up to six supported files, each at most 10 MB.");
    F([...files, ...list]);
    E("");
  }
  async function next() {
    if (lock.current) return;
    E("");
    const data = form.getValues();
    const parsed = claimSchema.safeParse(data);
    if (!parsed.success) {
      const issue = parsed.error.issues.find((i) =>
        step === 0
          ? ["claim_id", "policy_id"].includes(String(i.path[0]))
          : true,
      );
      if (issue) return E(issue.path.join(".") + ": " + issue.message);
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
  return (
    <>
      <Heading
        title="New claim"
        sub="Submit a claim and its supporting evidence for analysis."
      />
      <section className="panel wizard">
        <div className="steps">
          {titles.map((t, i) => (
            <span aria-current={i === step ? "step" : undefined} key={t}>
              {i + 1}. {t}
            </span>
          ))}
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void next();
          }}
        >
          <h2>
            {
              [
                "Policy information",
                "Incident details",
                "Supporting evidence",
                "Review submission",
              ][step]
            }
          </h2>
          {step === 0 && (
            <>
              {(["claim_id", "policy_id", "reported_by"] as const).map((f) => (
                <label key={f}>
                  {f.replaceAll("_", " ")}
                  <input
                    {...form.register(f, {
                      setValueAs: (v) =>
                        v === "" && f === "reported_by" ? undefined : v,
                    })}
                    placeholder={
                      f === "claim_id"
                        ? "CLM-SYN-001"
                        : f === "policy_id"
                          ? "POL-SYN-AUTO-001"
                          : "Policyholder"
                    }
                  />
                </label>
              ))}
            </>
          )}
          {step === 1 && (
            <>
              <label>
                Incident date
                <input type="date" {...form.register("incident.date")} />
              </label>
              <label>
                Incident type
                <input
                  {...form.register("incident.type")}
                  placeholder="Collision"
                />
              </label>
              <label>
                Description
                <textarea {...form.register("incident.description")} />
              </label>
              <label>
                Estimated amount (€)
                <input
                  type="number"
                  min="0"
                  step=".01"
                  {...form.register("estimated_amount_eur", {
                    setValueAs: (v) => (v === "" ? undefined : Number(v)),
                  })}
                />
              </label>
            </>
          )}
          {step === 2 && (
            <>
              <label
                className="drop"
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  add(Array.from(e.dataTransfer.files));
                }}
              >
                <Upload />
                Drop files or choose from device
                <small>
                  JPG, PNG, WEBP, SVG, PDF or TXT · 6 files · 10 MB each
                </small>
                <input
                  type="file"
                  multiple
                  accept=".jpg,.jpeg,.png,.webp,.svg,.pdf,.txt"
                  onChange={(e) => {
                    add(Array.from(e.target.files ?? []));
                    e.target.value = "";
                  }}
                />
              </label>
              {files.map((f, i) => (
                <div className="line" key={i}>
                  <Preview file={f} />
                  {f.name} · {f.size} bytes
                  {[
                    [-1, ArrowUp],
                    [1, ArrowDown],
                  ].map(([d, I]) => {
                    const Icon = I as typeof ArrowUp,
                      dir = Number(d);
                    return (
                      <button
                        key={dir}
                        type="button"
                        aria-label={
                          "Move " + f.name + (dir < 0 ? " up" : " down")
                        }
                        disabled={!files[i + dir]}
                        onClick={() => {
                          const a = [...files];
                          [a[i], a[i + dir]] = [a[i + dir], a[i]];
                          F(a);
                        }}
                      >
                        <Icon size={14} />
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    aria-label={"Remove " + f.name}
                    onClick={() => F(files.filter((_, j) => i !== j))}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              ))}
            </>
          )}
          {step === 3 && (
            <dl>
              {Object.entries({
                ...form.getValues(),
                incident: undefined,
                ...form.getValues().incident,
                estimated_amount_eur: money(
                  form.getValues().estimated_amount_eur,
                ),
                files: files.map((f) => f.name).join(", ") || "No files",
              })
                .filter(([, v]) => v !== undefined)
                .map(([k, v]) => (
                  <div key={k}>
                    <dt>{k.replaceAll("_", " ")}</dt>
                    <dd>{String(v)}</dd>
                  </div>
                ))}
            </dl>
          )}
          {error && <p role="alert">{error}</p>}
          <div className="line">
            <button
              type="button"
              disabled={!step || busy}
              onClick={() => {
                S(step - 1);
                E("");
              }}
            >
              Back
            </button>
            <Button type="submit" disabled={busy}>
              {busy
                ? "Submitting…"
                : step === 3
                  ? "Submit for analysis"
                  : "Continue"}
            </Button>
          </div>
        </form>
      </section>
    </>
  );
}
