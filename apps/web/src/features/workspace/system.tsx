"use client";
import Link from "next/link";
import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { ShieldCheck, Eye, EyeOff } from "lucide-react";
import expected from "../../../../../data/synthetic-dataset/expected-results.json";
import { Brand } from "@/components/layout/shell";
import { useWorkspace, useHealth, State, Heading, Badge } from "./shared";
import { label, link } from "./model";
export function Queue({ fraud = false }: { fraud?: boolean }) {
  const q = useWorkspace(),
    params = useSearchParams(),
    [notes, N] = useState<Record<string, string>>({}),
    [actions, A] = useState<Record<string, string>>({});
  if (!q.data) return <State error={q.error} />;
  const rows = q.data.rows.filter(
    (r) => r.result?.route === (fraud ? "fraud_review" : "human_review"),
  );
  return (
    <>
      <Heading
        title={fraud ? "Fraud review" : "Human review"}
        sub="Review evidence and record a session-only practice decision."
      />
      <div className="sectionline">
        <h2>Review queue · {rows.length}</h2>
        <Badge value="Mock operations" />
      </div>
      {!rows.length && <section className="panel">The queue is empty.</section>}
      {rows.map((row) => {
        const r = row.result!,
          id = row.claim.claim_id;
        return (
          <section className="panel" key={id}>
            <div className="sectionline">
              <h2>
                <Link
                  href={
                    link(row) + (params.get("source") ? "?source=database" : "")
                  }
                >
                  {id}
                </Link>
              </h2>
              <Badge
                value={fraud ? "Needs fraud review" : "Needs human review"}
              />
            </div>
            <p>{r.explanation}</p>
            <p>
              Risk {r.fraud_risk} · Confidence {r.confidence * 100}% · Priority
              unassigned
            </p>
            {[
              ...r.fraud_signals,
              ...r.evidence_store.consistency.issues,
              ...r.errors.map((e) => e.message),
            ].map((s, i) => (
              <p key={i}>{s}</p>
            ))}
            <Link
              href={
                link(row) +
                "/evidence" +
                (params.get("source") ? "?source=database" : "")
              }
            >
              Inspect supporting evidence
            </Link>
            <label>
              Reviewer notes
              <textarea
                value={notes[id] ?? ""}
                onChange={(e) => N({ ...notes, [id]: e.target.value })}
              />
            </label>
            <div className="line">
              {[
                "Approve coverage",
                "Deny coverage",
                "Request evidence",
                "Escalate to fraud review",
              ].map((a) => (
                <button onClick={() => A({ ...actions, [id]: a })} key={a}>
                  {a}
                </button>
              ))}
            </div>
            {actions[id] && (
              <p role="status">Mock review recorded · {actions[id]}</p>
            )}
          </section>
        );
      })}
    </>
  );
}
export function System({ page }: { page: string }) {
  const q = useWorkspace(),
    h = useHealth(),
    [dense, D] = useState(false);
  if (!q.data) return <State error={q.error} />;
  if (page === "settings")
    return (
      <>
        <Heading title="Workspace settings" />
        <section className="panel">
          <h2>Environment</h2>
          <Link href="/dashboard?source=database">
            Open protected database workspace
          </Link>
          <dl>
            <div>
              <dt>AI engine</dt>
              <dd>{h.data?.available ? "Available" : "Unavailable"}</dd>
            </div>
            <div>
              <dt>Configured mode</dt>
              <dd>{q.data.mode}</dd>
            </div>
            <div>
              <dt>Data source</dt>
              <dd>{q.data.source}</dd>
            </div>
            <div>
              <dt>Language</dt>
              <dd>English</dd>
            </div>
            <div>
              <dt>Appearance</dt>
              <dd>Light</dd>
            </div>
          </dl>
          <label>
            <input
              type="checkbox"
              checked={dense}
              onChange={(e) => {
                D(e.target.checked);
                document.body.classList.toggle("dense", e.target.checked);
              }}
            />{" "}
            Compact tables for this session
          </label>
        </section>
      </>
    );
  if (page === "audit")
    return (
      <>
        <Heading
          title="Audit logs"
          sub="Recorded workspace events and claim history."
        />
        <section className="panel">
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  {["Timestamp", "Actor", "Action", "Claim", "Details"].map(
                    (k) => (
                      <th key={k}>{k}</th>
                    ),
                  )}
                </tr>
              </thead>
              <tbody>
                {q.data.audit.map((a, i) => (
                  <tr key={i}>
                    {Object.values(a).map((v, j) => (
                      <td key={j}>{v}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!q.data.audit.length && (
            <p>
              No persisted events in this view.{" "}
              <Link href="/audit?source=database">
                Open protected audit logs
              </Link>
            </p>
          )}
        </section>
      </>
    );
  return (
    <>
      <Heading
        title="Evaluation"
        sub="Inspect evaluator cases and the available assessment results."
      />
      <section className="panel">
        <h2>Case outcomes</h2>
        <p>
          {q.data.source === "fixtures"
            ? "Synthetic fixture comparison"
            : "Latest persisted claim results"}
        </p>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                {[
                  "Claim",
                  "Expected decision",
                  "Observed decision",
                  "Expected route",
                  "Observed route",
                  "Latency",
                ].map((k) => (
                  <th key={k}>{k}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {expected.map((e) => {
                const r = q.data.rows.find(
                  (v) => v.claim.claim_id === e.claim_id,
                )?.result;
                return (
                  <tr key={e.claim_id}>
                    <td>{e.claim_id}</td>
                    <td>{label(e.coverage_decision)}</td>
                    <td>{label(r?.decision)}</td>
                    <td>{label(e.route)}</td>
                    <td>{label(r?.route)}</td>
                    <td>{r ? r.timings_ms.total + " ms" : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
      <section className="panel">
        <h2>Benchmark history</h2>
        <p>
          No published evaluation run. Classification accuracy, routing
          performance, citation support, extraction metrics and perturbation
          tests are unavailable.
        </p>
      </section>
    </>
  );
}
export function Login() {
  const [show, S] = useState(false),
    [status, T] = useState(""),
    [busy, B] = useState(false);
  return (
    <div className="login">
      <section>
        <Brand />
        <div>
          <ShieldCheck size={66} />
          <h1>Insurance intelligence.</h1>
          <p>Transparent decisions. Verifiable evidence.</p>
        </div>
      </section>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          B(true);
          await new Promise((r) => setTimeout(r, 200));
          T("Account sign-in is unavailable during this frontend preview.");
          B(false);
        }}
      >
        <h1>Welcome back</h1>
        <p>Sign in to your claims workspace.</p>
        <label>
          Email
          <input type="email" autoComplete="username" required />
        </label>
        <label>
          Password
          <input
            type={show ? "text" : "password"}
            autoComplete="current-password"
            required
          />
        </label>
        <button type="button" onClick={() => S(!show)}>
          {show ? <EyeOff size={16} /> : <Eye size={16} />}{" "}
          {show ? "Hide" : "Show"} password
        </button>
        <button className="primary" disabled={busy}>
          {busy ? "Checking…" : "Sign in"}
        </button>
        <p role="status">{status}</p>
        <Link href="/dashboard">Open development workspace</Link>
      </form>
    </div>
  );
}
