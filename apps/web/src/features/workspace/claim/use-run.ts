"use client";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { RunView } from "@/lib/claims/types";
import type { Row } from "../model";
import { useRunView } from "../claims-api";
import { useClaim } from "./use-claim";

/**
 * Maps one run onto the shared Row shape so every view renders mock, fixture and live results the same
 * way. Everything comes from that run: its input snapshot, result, files and review. An invalid stored
 * result is not rendered as a decision.
 */
export function runRow(view: RunView, base: Row): Row {
  const valid = view.validation.status === "valid" && view.job?.result;
  return {
    claim: view.input ?? base.claim,
    result: valid ? view.job!.result : null,
    status: view.job?.status ?? view.run.status,
    updated: view.run.finishedAt ?? view.run.createdAt,
    jobId: view.run.jobId,
    progress: view.job?.progress,
    failure:
      view.validation.status === "invalid"
        ? "The stored result does not match the agreed contract (" + view.validation.issues.join("; ") + "). It is not shown as a decision."
        : (view.job?.error?.message ?? view.run.errorCode),
    synthetic: view.run.provenance === "synthetic_fixture",
    review: view.review ? { decision: view.review.decision, date: view.review.date, reviewer: view.review.reviewer } : undefined,
    history: base.history,
    fileUrls: Object.fromEntries(view.files.filter((f) => f.url).map((f) => [f.filename, f.url!])),
  };
}

/** The claim with the analysis run chosen in `?run=` (default: the latest run). */
export function useSelectedRun() {
  const claim = useClaim();
  const params = useSearchParams(),
    router = useRouter(),
    path = usePathname();
  const runs = claim.detail?.runs ?? [];
  const asked = params.get("run");
  const selected = asked && runs.some((r) => r.id === asked) ? asked : (runs[0]?.id ?? null);
  const view = useRunView(claim.id, selected);
  const row = claim.row && view.data ? runRow(view.data, claim.row) : selected ? undefined : claim.row;
  const select = (runId: string) => {
    const next = new URLSearchParams(params);
    if (runId === runs[0]?.id) next.delete("run");
    else next.set("run", runId);
    router.replace(path + (next.size ? "?" + next.toString() : ""), { scroll: false });
  };
  return { ...claim, row, view: view.data, viewQuery: view, runs, selected, select, error: claim.q.error ?? view.error };
}
