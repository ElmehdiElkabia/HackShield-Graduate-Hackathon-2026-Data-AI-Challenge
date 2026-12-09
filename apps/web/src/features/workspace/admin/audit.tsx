"use client";
import { useState } from "react";
import Link from "next/link";
import { ScrollText, Lock } from "lucide-react";
import { State, useWorkspace } from "../shared";
import type { Workspace } from "../model";
import { PageHeader, KeyValues } from "../kit/page";
import { FilterSelect, SearchField, Toolbar, Pager } from "../kit/controls";
import { Drawer } from "../kit/overlay";
import { EmptyState, Notice } from "../kit/states";
import "../pages.css";

type Event = Workspace["audit"][number];

const SENSITIVE = /pass(word)?|secret|token|key|auth|cookie|credential|session|signature|private/i;

/** Parses audit metadata and masks any field whose name suggests a secret. Never shows raw JSON. */
function metadata(details: string): [string, string][] {
  let v: unknown;
  try {
    v = JSON.parse(details);
  } catch {
    return details && details !== "null" ? [["details", "Unstructured value hidden"]] : [];
  }
  if (!v || typeof v !== "object") return [];
  return Object.entries(v as Record<string, unknown>).map(([k, x]) => [
    k,
    SENSITIVE.test(k) ? "•••••• redacted" : typeof x === "object" ? "Structured value" : String(x),
  ]);
}

function resource(action: string) {
  const head = action.split(".")[0];
  return head === "analysis" ? "Analysis run" : head ? head[0].toUpperCase() + head.slice(1) : "—";
}

/** Outcome as recorded by the action name the server writes (analysis.done, analysis.failed, …). */
function outcome(action: string): [string, string] {
  const tail = action.split(".").at(-1) ?? "";
  if (["done", "completed", "approved", "created"].includes(tail)) return ["Succeeded", "success"];
  if (["failed", "rejected", "error"].includes(tail)) return ["Failed", "risk"];
  if (["submitting", "queued", "running"].includes(tail)) return ["In progress", "accent"];
  if (tail.includes("unknown")) return ["Unknown", "warning"];
  return ["Recorded", "neutral"];
}

const actionLabel = (a: string) => a.replaceAll(".", " · ").replaceAll("_", " ");
const day = (iso: string) => iso.slice(0, 10);

export function Audit() {
  const q = useWorkspace();
  const [query, setQuery] = useState(""),
    [actor, setActor] = useState("all"),
    [action, setAction] = useState("all"),
    [res, setRes] = useState("all"),
    [range, setRange] = useState("all"),
    [page, setPage] = useState(1),
    [open, setOpen] = useState<Event | null>(null),
    [now] = useState(() => Date.now());
  if (!q.data) return <State error={q.error} />;
  const events = q.data.audit;
  const uniq = (xs: string[]) => [...new Set(xs)].sort();
  const term = query.trim().toLowerCase();
  const list = events.filter((e) => {
    if (actor !== "all" && e.actor !== actor) return false;
    if (action !== "all" && e.action !== action) return false;
    if (res !== "all" && resource(e.action) !== res) return false;
    if (range !== "all" && now - Date.parse(e.date) > Number(range) * 86400000) return false;
    return !term || [e.claim, e.action, e.actor].some((s) => s.toLowerCase().includes(term));
  });
  const size = 20,
    shown = list.slice((page - 1) * size, page * size);
  const set = (fn: (v: string) => void) => (v: string) => {
    fn(v);
    setPage(1);
  };
  return (
    <div className="vc-page">
      <PageHeader
        crumbs={[{ label: "Workspace" }, { label: "Audit trail" }]}
        title="Audit trail"
        sub="Persisted workspace events: claim submissions and analysis outcomes."
      />
      {q.data.source === "fixtures" && (
        <Notice icon={Lock}>
          Synthetic fixtures create no audit events. Audit records live in the claims database, which requires developer access.{" "}
          <Link className="vc-link" href="/audit?source=database">
            Open database audit trail
          </Link>
        </Notice>
      )}
      <section className="vc-card">
        <Toolbar>
          <SearchField label="Search audit events" placeholder="Claim, action or actor" value={query} onChange={set(setQuery)} />
          <FilterSelect label="Date" value={range} onChange={set(setRange)} options={[["all", "Any time"], ["1", "Last 24 hours"], ["7", "Last 7 days"], ["30", "Last 30 days"]]} />
          <FilterSelect label="Actor" value={actor} onChange={set(setActor)} options={[["all", "Any"], ...uniq(events.map((e) => e.actor)).map((a) => [a, a] as [string, string])]} />
          <FilterSelect label="Action" value={action} onChange={set(setAction)} options={[["all", "Any"], ...uniq(events.map((e) => e.action)).map((a) => [a, actionLabel(a)] as [string, string])]} />
          <FilterSelect label="Resource" value={res} onChange={set(setRes)} options={[["all", "Any"], ...uniq(events.map((e) => resource(e.action))).map((a) => [a, a] as [string, string])]} />
        </Toolbar>
        {list.length ? (
          <>
            <div className="vc-tablescroll">
              <table className="vc-grid">
                <thead>
                  <tr>
                    <th scope="col">Timestamp</th>
                    <th scope="col">Actor</th>
                    <th scope="col">Action</th>
                    <th scope="col">Resource</th>
                    <th scope="col">Claim</th>
                    <th scope="col">Outcome</th>
                    <th scope="col">
                      <span className="sr-only">Details</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((e, i) => {
                    const [o, tone] = outcome(e.action);
                    return (
                      <tr key={i}>
                        <td className="vc-mono-num">{e.date.replace("T", " ").slice(0, 19)}</td>
                        <td>{e.actor}</td>
                        <td>
                          <code className="vc-actioncode">{e.action}</code>
                        </td>
                        <td>{resource(e.action)}</td>
                        <td className="vc-mono">{e.claim}</td>
                        <td>
                          <span className={"vc-dot is-" + tone}>
                            <i aria-hidden />
                            {o}
                          </span>
                        </td>
                        <td>
                          <button type="button" className="vc-linkbtn" onClick={() => setOpen(e)}>
                            Details
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="vc-libfoot">
              <Pager page={page} size={size} total={list.length} onPage={setPage} noun="events" />
            </div>
          </>
        ) : (
          <EmptyState icon={ScrollText} title={events.length ? "No events match" : "No audit events"}>
            {events.length ? "Change the search or filters." : "Nothing has been recorded in this source yet."}
          </EmptyState>
        )}
      </section>
      <Drawer open={!!open} onClose={() => setOpen(null)} eyebrow="Audit event" title={open ? actionLabel(open.action) : ""}>
        {open && (
          <>
            <KeyValues
              items={[
                ["Timestamp", open.date.replace("T", " ").slice(0, 23) + " UTC"],
                ["Day", day(open.date)],
                ["Actor", open.actor],
                ["Action", <code key="a">{open.action}</code>],
                ["Resource", resource(open.action)],
                ["Claim", open.claim],
                ["Outcome", outcome(open.action)[0]],
              ]}
            />
            <h3 className="vc-subhead">Recorded metadata</h3>
            {metadata(open.details).length ? <KeyValues items={metadata(open.details).map(([k, v]) => [k, <code key={k}>{v}</code>])} /> : <p className="vc-muted">No metadata recorded.</p>}
            <Notice icon={Lock}>Fields that may hold secrets (passwords, tokens, keys, sessions) are always masked.</Notice>
          </>
        )}
      </Drawer>
    </div>
  );
}
