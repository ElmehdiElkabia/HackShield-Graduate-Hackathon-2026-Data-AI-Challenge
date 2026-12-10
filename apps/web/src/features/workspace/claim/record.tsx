"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Archive, History, Pencil, Play } from "lucide-react";
import type { ClaimDetail } from "@/lib/claims/types";
import { ApiError, api, claimUrl, sendJson, useClaimFiles, useClaimHistory, usePolicies } from "../claims-api";
import { label, money } from "../model";
import { SectionHeader, KeyValues } from "../kit/page";
import { StatusBadge } from "../kit/status";
import { Drawer, ConfirmDialog } from "../kit/overlay";
import { Notice } from "../kit/states";
import { VoicePanel } from "./voice-panel";

const when = (iso: string | null) => (iso ? iso.replace("T", " ").slice(0, 16) + " UTC" : "—");
const amount = (v: string | null) => (v == null ? "—" : money(Number(v)));

/** Human wording for audit actions shown in the claim history. */
const actions: Record<string, string> = {
  "dossier.imported": "Dossier imported",
  "voice.confirmed": "Voice declaration confirmed",
  "voice.recording_stored": "Voice recording stored",
  "claim.created": "Claim saved",
  "claim.updated": "Claim details edited",
  "claim.archived": "Claim archived",
  "analysis.submitting": "Analysis submitted",
  "analysis.done": "Analysis completed",
  "analysis.failed": "Analysis failed",
  "analysis.rejected": "Engine rejected the submission",
  "analysis.submission_unknown": "Submission outcome unknown",
  "analysis.engine_busy": "AI engine busy, nothing sent",
  "analysis.engine_unreachable": "AI engine not running, nothing sent",
  "analysis.job_lost": "Engine lost the job",
  "review.recorded": "Review decision recorded",
  "file.uploaded": "Evidence file stored",
  "file.removed": "Evidence file removed",
  "file.rejected": "Evidence file rejected",
  "file.accessed": "Evidence file opened",
};

/** Claim facts as stored, with the edit, archive and analyse actions the server allows. */
export function ClaimRecord({ detail }: { detail: ClaimDetail }) {
  const c = detail.claim;
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false),
    [archiving, setArchiving] = useState(false),
    [analysing, setAnalysing] = useState(false),
    [notice, setNotice] = useState<{ tone: "risk" | "accent"; text: string } | null>(null);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["claim", c.id] });
    void qc.invalidateQueries({ queryKey: ["claims"] });
    void qc.invalidateQueries({ queryKey: ["dashboard"] });
  };
  return (
    <section className="vc-card vc-card-pad" aria-labelledby="record-title">
      <SectionHeader
        id="record-title"
        title="Claim record"
        aside={
          <div className="vc-chiprow">
            <StatusBadge kind="processing" value={c.status} />
            {c.archived && <span className="vc-badge is-neutral">Archived</span>}
          </div>
        }
      />
      {notice && (
        <div className={"vc-notice is-" + notice.tone} role={notice.tone === "risk" ? "alert" : "status"}>
          {notice.text}
        </div>
      )}
      <KeyValues
        columns={2}
        items={[
          ["Claim ID", <code key="id">{c.id}</code>],
          ["Policy", <code key="p">{c.policyId}</code>],
          ["Product", detail.policy.product ?? "Not provided"],
          ["Policy period", detail.policy.effective_from && detail.policy.effective_to ? detail.policy.effective_from + " – " + detail.policy.effective_to : "Not provided"],
          ["Coverage", detail.policy.coverage.join(", ") || "Not provided"],
          ["Deductible", amount(detail.policy.deductible_eur)],
          ["Intake method", c.intakeMethod ? label(c.intakeMethod) : "Not recorded"],
          ["Source dossier", c.intakeMethod === "VOICE" ? "Voice declaration (below)" : c.sourceReference ?? "—"],
          ["Declared attachment references", c.attachmentReferences.join(", ") || "None recorded"],
          ["Incident type", label(c.incident.type)],
          ["Incident date", c.incident.date],
          ["Estimated amount", amount(c.estimatedAmountEur)],
          ["Reported by", c.reportedBy ?? "—"],
          ["Created by", c.createdBy ?? "Not recorded"],
          ["Assigned to", c.assignee ?? "Unassigned"],
          ["Created", when(c.createdAt)],
          ["Last updated", when(c.updatedAt)],
          ...(c.archived ? ([["Archived", `${when(c.archivedAt)} by ${c.archivedBy ?? "—"}`]] as [string, string][]) : []),
        ]}
      />
      <p className="vc-quote vc-gap">{c.incident.description ? `“${c.incident.description}”` : "No description was provided."}</p>
      {c.intakeMethod === "VOICE" && <VoicePanel claimId={c.id} />}
      <div className="vc-pagehead-actions vc-gap">
        {detail.allowed.analyse && (
          <button type="button" className="vc-btn vc-btn-primary vc-btn-sm" onClick={() => setAnalysing(true)}>
            <Play size={15} aria-hidden /> {detail.runs.length ? "Run a new analysis" : "Run analysis"}
          </button>
        )}
        {detail.allowed.edit && (
          <button type="button" className="vc-btn vc-btn-outline vc-btn-sm" onClick={() => setEditing(true)}>
            <Pencil size={15} aria-hidden /> Edit details
          </button>
        )}
        {detail.allowed.archive && (
          <button type="button" className="vc-btn vc-btn-outline vc-btn-sm is-risk" onClick={() => setArchiving(true)}>
            <Archive size={15} aria-hidden /> Archive
          </button>
        )}
      </div>
      {!detail.allowed.edit && !c.archived && (
        <p className="vc-muted vc-small vc-gap">
          {c.status === "received" || c.status === "failed"
            ? "Claim details cannot be edited right now."
            : "Details are locked once an analysis has used them, so the AI decision stays traceable to its inputs."}
        </p>
      )}
      <EditClaim
        detail={detail}
        open={editing}
        onClose={() => setEditing(false)}
        onSaved={(fields) => {
          setEditing(false);
          setNotice({ tone: "accent", text: fields.length ? "Claim details saved." : "No changes to save." });
          refresh();
        }}
      />
      <ArchiveClaim
        detail={detail}
        open={archiving}
        onClose={() => setArchiving(false)}
        onDone={(error) => {
          setArchiving(false);
          setNotice(error ? { tone: "risk", text: error } : { tone: "accent", text: "Claim archived. Its analyses, reviews and history are kept." });
          refresh();
        }}
      />
      <AnalyseClaim detail={detail} open={analysing} onClose={() => setAnalysing(false)} />
    </section>
  );
}

function EditClaim({ detail, open, onClose, onSaved }: { detail: ClaimDetail; open: boolean; onClose: () => void; onSaved: (fields: string[]) => void }) {
  const c = detail.claim;
  const catalog = usePolicies();
  const initial = {
    policy_id: c.policyId,
    date: c.incident.date,
    type: c.incident.type,
    description: c.incident.description ?? "",
    amount: c.estimatedAmountEur ?? "",
    reported_by: c.reportedBy ?? "",
  };
  const [form, setForm] = useState(initial),
    [error, setError] = useState<{ text: string; field?: string } | null>(null),
    [saving, setSaving] = useState(false);
  const set = (k: keyof typeof initial) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setForm({ ...form, [k]: e.target.value });
  const field = (k: string, name: string, input: React.ReactNode, hint?: string) => (
    <div className={"vc-field" + (error?.field === k ? " has-error" : "")}>
      <label htmlFor={"edit-" + k}>{name}</label>
      {input}
      {(error?.field === k || hint) && <small>{error?.field === k ? error.text : hint}</small>}
    </div>
  );
  async function save() {
    setSaving(true);
    setError(null);
    try {
      const res = await sendJson<{ changed: string[] }>(claimUrl(c.id), "PATCH", {
        version: c.version,
        policy_id: form.policy_id,
        incident: { date: form.date, type: form.type, description: form.description.trim() ? form.description : null },
        estimated_amount_eur: form.amount === "" ? null : form.amount,
        reported_by: form.reported_by.trim() ? form.reported_by : null,
      });
      onSaved(res.changed);
    } catch (e) {
      const err = e as ApiError;
      const map: Record<string, string> = { "incident.date": "date", "incident.type": "type", "incident.description": "description", estimated_amount_eur: "amount" };
      setError({ text: err.message, field: err.field ? (map[err.field] ?? err.field) : undefined });
    } finally {
      setSaving(false);
    }
  }
  return (
    <Drawer
      open={open}
      onClose={onClose}
      eyebrow="Edit claim"
      title={c.id}
      footer={
        <>
          <button type="button" className="vc-btn vc-btn-outline vc-btn-sm" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button type="button" className="vc-btn vc-btn-primary vc-btn-sm" onClick={save} disabled={saving}>
            {saving ? "Saving…" : "Save changes"}
          </button>
        </>
      }
    >
      <div className="vc-fields vc-editform">
        {field("policy_id", "Policy ID", <select id="edit-policy_id" value={form.policy_id} onChange={set("policy_id")}>
          <option value={c.policyId}>{c.policyId}</option>
          {catalog.data?.policies.filter(p => p.source === "CATALOG" && p.policy_id !== c.policyId)
            .map(p => <option key={p.policy_id} value={p.policy_id}>{p.policy_id} · {p.product}</option>)}
        </select>)}
        {field("date", "Incident date", <input id="edit-date" type="date" value={form.date} onChange={set("date")} />)}
        {field("type", "Incident type", <input id="edit-type" value={form.type} onChange={set("type")} />, "For example collision or mechanical_failure.")}
        {field(
          "amount",
          "Estimated amount (EUR)",
          <input id="edit-amount" inputMode="decimal" value={form.amount} onChange={set("amount")} placeholder="1850.00" />,
          "Up to two decimals. Leave empty if unknown.",
        )}
        {field("reported_by", "Reported by", <input id="edit-reported_by" value={form.reported_by} onChange={set("reported_by")} />)}
        {field("description", "Description", <textarea id="edit-description" rows={4} value={form.description} onChange={set("description")} />)}
      </div>
      {error && !error.field && (
        <Notice tone="risk">
          <span role="alert">{error.text}</span>
        </Notice>
      )}
      <Notice>Every change is recorded in the claim history with your name. The claim ID, status and AI results cannot be edited.</Notice>
    </Drawer>
  );
}

function ArchiveClaim({ detail, open, onClose, onDone }: { detail: ClaimDetail; open: boolean; onClose: () => void; onDone: (error?: string) => void }) {
  const [reason, setReason] = useState("");
  return (
    <ConfirmDialog
      open={open}
      title={"Archive " + detail.claim.id}
      confirmLabel="Archive claim"
      tone="risk"
      onCancel={onClose}
      onConfirm={async () => {
        try {
          await sendJson(claimUrl(detail.claim.id) + "/archive", "POST", { version: detail.claim.version, reason });
          setReason("");
          onDone();
        } catch (e) {
          onDone((e as Error).message);
        }
      }}
    >
      <p>The claim leaves active lists and dashboards. Nothing is deleted: analyses, reviews and history stay available.</p>
      <div className="vc-field">
        <label htmlFor="archive-reason">Reason</label>
        <textarea id="archive-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Duplicate of CLM-…" />
        <small>At least 3 characters. Recorded in the claim history.</small>
      </div>
    </ConfirmDialog>
  );
}

/** Starts an analysis with the claim's stored evidence: nothing is re-uploaded. Earlier runs are kept. */
function AnalyseClaim({ detail, open, onClose }: { detail: ClaimDetail; open: boolean; onClose: () => void }) {
  const router = useRouter();
  const files = useClaimFiles(open ? detail.claim.id : "");
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const stored = files.data?.files.filter((f) => f.status === "STORED") ?? [];
  const missing = files.data?.declared.filter((d) => d.status === "missing") ?? [];
  async function start() {
    setBusy(true);
    setError("");
    try {
      const ack = await api<{ job_id: string; polling: { interval: number; deadline: number } }>(claimUrl(detail.claim.id) + "/analyses", {
        method: "POST",
        headers: { "Idempotency-Key": crypto.randomUUID() },
      });
      router.push(
        "/claims/" + encodeURIComponent(detail.claim.id) + "/analysis?job=" + encodeURIComponent(ack.job_id) + "&interval=" + ack.polling.interval + "&deadline=" + ack.polling.deadline,
      );
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <Drawer
      open={open}
      onClose={onClose}
      eyebrow="New analysis"
      title={detail.claim.id}
      footer={
        <>
          <button type="button" className="vc-btn vc-btn-outline vc-btn-sm" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="vc-btn vc-btn-primary vc-btn-sm" onClick={start} disabled={busy || !files.data}>
            {busy ? "Starting…" : "Start analysis"}
          </button>
        </>
      }
    >
      <p className="vc-muted">The engine reads the saved claim details and the stored files below, in this order. Earlier analyses are kept.</p>
      <ol className="vc-doclist">
        {stored.map((f, i) => (
          <li key={f.id}>
            <span>
              <b>
                f{i + 1} · {f.name}
              </b>
              <small>
                {f.mime} · {f.size == null ? "—" : Math.ceil(f.size / 1024) + " KB"}
              </small>
            </span>
          </li>
        ))}
      </ol>
      {files.data && !stored.length && <Notice tone="warning">No stored files. Without supporting evidence the engine cannot confirm the damage, and the claim is routed to human review.</Notice>}
      {!!missing.length && <Notice tone="warning">Declared but missing: {missing.map((m) => m.name).join(", ")}.</Notice>}
      <p className="vc-muted vc-small">Add or remove files in the Supporting evidence section of the claim record.</p>
      {error && (
        <Notice tone="risk">
          <span role="alert">{error}</span>
        </Notice>
      )}
    </Drawer>
  );
}

/** Audit history of this claim: who did what, when. */
export function ClaimHistory({ id }: { id: string }) {
  const q = useClaimHistory(id);
  return (
    <section className="vc-card vc-card-pad" aria-labelledby="history-title">
      <SectionHeader id="history-title" title="Claim history" count={q.data?.events.length} aside={<History size={15} aria-hidden />} />
      {q.error ? (
        <Notice tone="risk">{(q.error as Error).message}</Notice>
      ) : !q.data ? (
        <p className="vc-muted">Loading history…</p>
      ) : q.data.events.length ? (
        <ol className="vc-timeline vc-history">
          {q.data.events.map((e) => (
            <li key={e.id}>
              <b>{actions[e.action] ?? label(e.action.replace(".", " "))}</b>
              <small>
                {e.actor} · <time dateTime={e.date}>{when(e.date)}</time>
              </small>
              {typeof e.details.fields === "string" && <small>Changed: {e.details.fields.replaceAll("_", " ")}</small>}
              {typeof e.details.file_name === "string" && <small>File: {e.details.file_name}</small>}
              {typeof e.details.reason === "string" && <small>Reason: {e.details.reason}</small>}
              {typeof e.details.decision === "string" && <small>Decision: {label(e.details.decision)}</small>}
            </li>
          ))}
        </ol>
      ) : (
        <p className="vc-muted">No recorded events.</p>
      )}
    </section>
  );
}
