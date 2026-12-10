"use client";
import { useParams } from "next/navigation";
import { useClaimDetail } from "../claims-api";

/** The persisted claim in the route (facts, latest analysis row, runs, reviews), shared by the claim sub-pages. */
export function useClaim() {
  const { id } = useParams<{ id: string }>(),
    q = useClaimDetail(id);
  return { id, q, row: q.data?.row, detail: q.data };
}
