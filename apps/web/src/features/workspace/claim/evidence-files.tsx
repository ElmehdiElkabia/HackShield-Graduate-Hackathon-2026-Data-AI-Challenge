"use client";
import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CircleAlert, Download, FileText, RotateCcw, Trash2, UploadCloud } from "lucide-react";
import type { StoredFileInfo } from "@/lib/files/types";
import { ACCEPT_FILES, fileIssue } from "@/lib/claim-files";
import { api, claimUrl, useClaimFiles } from "../claims-api";
import { bytes, isImage } from "../evidence-model";
import { SectionHeader } from "../kit/page";
import { ConfirmDialog } from "../kit/overlay";
import { Notice } from "../kit/states";

type Pending = { file: File; state: "uploading" | "failed"; error?: string };
const kinds: Record<string, string> = { IMAGE: "Image", PDF: "PDF document", TEXT: "Text document", FORM: "Form", AUDIO: "Audio" };

/**
 * Supporting evidence of a saved claim, as stored on the server. A file is listed as stored only
 * after the server confirmed it; previews load from the authorized file endpoint through <img> or a
 * link, never as inline markup.
 */
export function ClaimEvidence({ id }: { id: string }) {
  const q = useClaimFiles(id);
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<Pending[]>([]),
    [dragging, setDragging] = useState(false),
    [notice, setNotice] = useState(""),
    [removing, setRemoving] = useState<StoredFileInfo | null>(null);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["claim", id] });
  };
  async function upload(file: File) {
    setPending((p) => [...p.filter((x) => x.file !== file), { file, state: "uploading" }]);
    const body = new FormData();
    body.append("files", file);
    try {
      await api(claimUrl(id) + "/files", { method: "POST", body });
      setPending((p) => p.filter((x) => x.file !== file));
      refresh();
    } catch (e) {
      setPending((p) => p.map((x) => (x.file === file ? { file, state: "failed", error: (e as Error).message } : x)));
    }
  }
  function add(list: File[]) {
    setNotice("");
    const room = (q.data?.limits.maxFiles ?? 6) - (q.data?.limits.used ?? 0) - pending.length;
    const bad = list.map((f) => [f, fileIssue(f)] as const).filter(([, i]) => i);
    if (bad.length) setNotice(bad.map(([f, i]) => `${f.name}: ${i}`).join(" · "));
    const ok = list.filter((f) => !fileIssue(f));
    if (ok.length > room) setNotice(`Only ${Math.max(room, 0)} more file${room === 1 ? "" : "s"} fit in this dossier (six at most).`);
    // Sequential, one file per request: each file gets its own status and retry.
    void ok.slice(0, Math.max(room, 0)).reduce((p, f) => p.then(() => upload(f)), Promise.resolve());
  }
  async function remove(f: StoredFileInfo) {
    setRemoving(null);
    try {
      await api(claimUrl(id) + "/files/" + f.id, { method: "DELETE" });
      refresh();
    } catch (e) {
      setNotice((e as Error).message);
    }
  }
  const data = q.data;
  const stored = data?.files.filter((f) => f.status === "STORED") ?? [];
  const earlier = data?.files.filter((f) => f.status !== "STORED") ?? [];
  const missing = data?.declared.filter((d) => d.status === "missing") ?? [];
  return (
    <section className="vc-card vc-card-pad" aria-labelledby="evidence-files-title">
      <SectionHeader id="evidence-files-title" title="Supporting evidence" count={stored.length} aside={data && <small>{bytes(data.limits.usedBytes)} of 60 MB</small>} />
      {q.error ? (
        <Notice tone="risk">{(q.error as Error).message}</Notice>
      ) : !data ? (
        <p className="vc-muted">Loading files…</p>
      ) : (
        <>
          {!!missing.length && (
            <Notice tone="warning" icon={CircleAlert}>
              <b>Declared but not provided:</b> {missing.map((m) => m.name).join(", ")}. The analysis will treat this evidence as missing.
            </Notice>
          )}
          {!stored.length && !missing.length && <Notice tone="warning">No supporting files. The engine cannot confirm the damage and will route the claim to review.</Notice>}
          <ul className="vc-filelist">
            {stored.map((f, i) => (
              <li key={f.id}>
                <span className="vc-thumb" aria-hidden>
                  {f.url && isImage(f.name) ? (
                    // Authorized endpoint; <img> never executes SVG script and the response is CSP-sandboxed.
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={f.url} alt="" width={56} height={44} loading="lazy" />
                  ) : (
                    <FileText size={20} strokeWidth={1.6} />
                  )}
                </span>
                <div>
                  <b title={f.name}>{f.name}</b>
                  <small>
                    f{i + 1} · {kinds[f.kind] ?? f.kind} · verified {f.mime} · {f.size == null ? "—" : bytes(f.size)}
                    {f.width && f.height ? ` · ${f.width}×${f.height}` : ""}
                  </small>
                  <small className="vc-muted" title={f.sha256 ?? undefined}>
                    {f.origin === "SAMPLE" ? "Official sample" : "Uploaded"} by {f.uploadedBy ?? "—"} · SHA-256 {f.sha256?.slice(0, 12)}…{f.usedInAnalysis && " · used in an analysis"}
                  </small>
                </div>
                <div className="vc-rowactions">
                  {f.url && (
                    <a className="vc-iconbtn" href={f.url + (f.kind === "PDF" ? "" : "?download=1")} aria-label={"Download " + f.name}>
                      <Download size={16} aria-hidden />
                    </a>
                  )}
                  {f.url && f.kind !== "PDF" && (
                    <a className="vc-linkbtn" href={f.url} target="_blank" rel="noreferrer noopener">
                      Preview
                    </a>
                  )}
                  {f.removable && (
                    <button type="button" className="vc-iconbtn" aria-label={"Remove " + f.name} onClick={() => setRemoving(f)}>
                      <Trash2 size={16} aria-hidden />
                    </button>
                  )}
                </div>
              </li>
            ))}
            {pending.map((p) => (
              <li key={p.file.name + p.file.size + p.file.lastModified}>
                <span className="vc-thumb" aria-hidden>
                  <UploadCloud size={20} strokeWidth={1.6} />
                </span>
                <div>
                  <b>{p.file.name}</b>
                  {p.state === "uploading" ? (
                    <small role="status">Uploading and verifying…</small>
                  ) : (
                    <small className="text-risk" role="alert">
                      Not stored: {p.error}
                    </small>
                  )}
                </div>
                {p.state === "failed" && (
                  <div className="vc-rowactions">
                    <button type="button" className="vc-iconbtn" aria-label={"Retry " + p.file.name} onClick={() => void upload(p.file)}>
                      <RotateCcw size={16} aria-hidden />
                    </button>
                    <button type="button" className="vc-iconbtn" aria-label={"Dismiss " + p.file.name} onClick={() => setPending((x) => x.filter((y) => y !== p))}>
                      <Trash2 size={16} aria-hidden />
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
          {data.allowed.upload && stored.length + pending.length < data.limits.maxFiles && (
            <label
              className={"vc-dropzone" + (dragging ? " is-dragging" : "")}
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
              <UploadCloud size={24} strokeWidth={1.6} aria-hidden />
              <b>Drop files here or browse</b>
              <small>JPG, PNG, WEBP or SVG photos · PDF or TXT documents · up to 6 files, 10 MB each</small>
              <input
                ref={input}
                type="file"
                multiple
                accept={ACCEPT_FILES}
                aria-label="Add supporting files"
                onChange={(e) => {
                  add(Array.from(e.target.files ?? []));
                  e.target.value = "";
                }}
              />
            </label>
          )}
          {!data.allowed.upload && <p className="vc-muted vc-small">Evidence is locked while an analysis runs, on archived claims, or for your role.</p>}
          {notice && (
            <Notice tone="risk">
              <span role="alert">{notice}</span>
            </Notice>
          )}
          {!!earlier.length && (
            <details className="vc-gap">
              <summary>Earlier files ({earlier.length})</summary>
              <ul className="vc-plainlist">
                {earlier.map((f) => (
                  <li key={f.id}>
                    {f.name} ·{" "}
                    {f.status === "REMOVED"
                      ? `removed ${f.removedAt?.slice(0, 10)}${f.usedInAnalysis ? " · kept for the analysis that used it" : ""}`
                      : "recorded before evidence storage; content not available"}
                    {f.url && f.status === "REMOVED" && f.usedInAnalysis && (
                      <>
                        {" "}
                        <a className="vc-link" href={f.url + "?download=1"}>
                          Download
                        </a>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
      <ConfirmDialog
        open={!!removing}
        title={"Remove " + (removing?.name ?? "")}
        confirmLabel="Remove file"
        tone="risk"
        onCancel={() => setRemoving(null)}
        onConfirm={() => removing && void remove(removing)}
      >
        <p>The file leaves the dossier and will not be sent to the next analysis. Its record stays in the claim history{removing?.usedInAnalysis ? ", and its content is kept because an earlier analysis used it" : ""}.</p>
      </ConfirmDialog>
    </section>
  );
}
