"use client";
import { useCan } from "@/features/auth/user-context";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { Plus, ChevronRight } from "lucide-react";
import { ErrorState, Skeleton } from "./kit/states";
import { PageHeader } from "./kit/page";
import type { Workspace } from "./model";
export type WorkspaceScope = "all" | "review" | "fraud" | "evidence" | "audit" | "fixtures";
/** Database-backed rows for one workspace (authorized claims only), or the labelled synthetic fixtures. */
export function useWorkspace(scope: WorkspaceScope = "all", enabled = true) {
  return useQuery({
    enabled,
    queryKey: ["workspace", scope],
    queryFn: async (): Promise<Workspace> => {
      const r = await fetch("/api/workspace?scope=" + scope, { cache: "no-store" });
      if (!r.ok)
        throw Error(
          r.status === 401
            ? "Your session has ended. Sign in again."
            : r.status === 403
              ? "Your account is not authorized to open this workspace."
              : r.status === 503
                ? "The claims database is unavailable. No data is shown instead; try again shortly."
                : "The workspace could not be loaded (" + r.status + "). No data is shown instead.",
        );
      return r.json();
    },
    retry: false,
  });
}
export function useHealth(enabled = true) {
  return useQuery({
    enabled,
    queryKey: ["health"],
    queryFn: async () => {
      const r = await fetch("/api/ai/health");
      return (await r.json()) as { mode: string; available: boolean };
    },
    refetchInterval: 30000,
  });
}
export function State({ error }: { error?: Error | null }) {
  return error ? <ErrorState message={error.message} /> : <Skeleton />;
}
export function Heading({
  title,
  sub,
  action,
}: {
  title: string;
  sub?: string;
  action?: React.ReactNode;
}) {
  return <PageHeader title={title} sub={sub} actions={action} />;
}
export function NewLink() {
  const allowed = useCan();
  if (!allowed("claims:create")) return null;
  return (
    <Link className="vc-btn vc-btn-primary" href={"/claims/new"}>
      <Plus size={16} aria-hidden />
      New claim
    </Link>
  );
}
export function More({
  href,
  children,
}: {
  href: string;
  children: React.ReactNode;
}) {
  return (
    <Link className="more" href={href}>
      {children}
      <ChevronRight size={14} />
    </Link>
  );
}
export function Badge({ value }: { value: string }) {
  return (
    <span className={"badge " + value.toLowerCase().replaceAll(" ", "_")}>
      {value.replaceAll("_", " ")}
    </span>
  );
}
