"use client";
import { useParams } from "next/navigation";
import { useWorkspace } from "../shared";

/** The workspace row for the claim in the route, shared by the claim sub-pages. */
export function useClaim() {
  const { id } = useParams<{ id: string }>(),
    q = useWorkspace();
  const row = q.data?.rows.find((r) => r.claim.claim_id === id);
  return { id, q, row };
}
