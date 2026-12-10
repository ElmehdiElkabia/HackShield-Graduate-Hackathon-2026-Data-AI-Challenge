"use client";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { ClaimDetail, ClaimList, DashboardStats, HistoryEntry, PolicyInfo } from "@/lib/claims/types";

/** Error carrying the API's stable code, so views can react to 401/403/404/409 precisely. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly field?: string,
  ) {
    super(message);
  }
}

const generic: Record<number, string> = {
  401: "Your session has ended. Sign in again.",
  403: "Your role cannot perform this action.",
  404: "This claim does not exist or is not available to you.",
  409: "The claim changed or is in a state that does not allow this action.",
  422: "Some details are invalid.",
};

export async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...init });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const e = body?.error ?? {};
    throw new ApiError(res.status, e.code ?? "error", e.message ?? generic[res.status] ?? "The service is unavailable. Try again.", e.field);
  }
  return body as T;
}

export const sendJson = <T>(url: string, method: "POST" | "PATCH", body: unknown, headers: Record<string, string> = {}) =>
  api<T>(url, { method, headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

const claimUrl = (id: string) => "/api/claims/" + encodeURIComponent(id);

export function usePolicies() {
  return useQuery({
    queryKey: ["policies"],
    queryFn: () => api<{ policies: PolicyInfo[] }>("/api/policies"),
    staleTime: 60_000,
  });
}

export function useClaimList(params: URLSearchParams) {
  const qs = params.toString();
  return useQuery({
    queryKey: ["claims", qs],
    queryFn: () => api<ClaimList>("/api/claims?" + qs),
    placeholderData: keepPreviousData,
    retry: false,
  });
}

export function useClaimDetail(id: string) {
  return useQuery({ queryKey: ["claim", id], queryFn: () => api<ClaimDetail>(claimUrl(id)), enabled: !!id, retry: false });
}

export function useClaimHistory(id: string) {
  return useQuery({
    queryKey: ["claim", id, "history"],
    queryFn: () => api<{ events: HistoryEntry[] }>(claimUrl(id) + "/history"),
    retry: false,
  });
}

export function useDashboardStats(days: string) {
  return useQuery({
    queryKey: ["dashboard", days],
    queryFn: () => api<DashboardStats>("/api/dashboard/stats" + (days === "all" ? "" : "?days=" + days)),
    retry: false,
    refetchInterval: 30000,
  });
}

export { claimUrl };

export function useClaimFiles(id: string) {
  return useQuery({
    queryKey: ["claim", id, "files"],
    queryFn: () => api<import("@/lib/files/types").ClaimFiles>(claimUrl(id) + "/files"),
    enabled: !!id,
    retry: false,
  });
}

/** One analysis run, self-contained (snapshot, file mapping, validated result, review). */
export function useRunView(id: string, runId: string | null) {
  return useQuery({
    queryKey: ["claim", id, "run", runId],
    queryFn: () => api<import("@/lib/claims/types").RunView>(claimUrl(id) + "/analyses/" + encodeURIComponent(runId!)),
    enabled: !!id && !!runId,
    retry: false,
  });
}
