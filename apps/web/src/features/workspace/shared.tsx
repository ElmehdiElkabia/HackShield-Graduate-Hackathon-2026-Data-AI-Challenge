"use client";
import { useCan } from "@/features/auth/user-context";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { Plus, ChevronRight } from "lucide-react";
import { ErrorState, Skeleton } from "./kit/states";
import { PageHeader } from "./kit/page";
import type { Workspace } from "./model";
export function useWorkspace(enabled = true) {
  const source = useSearchParams().get("source") ?? "auto";
  return useQuery({
    enabled,
    queryKey: ["workspace", source],
    queryFn: async (): Promise<Workspace> => {
      const r = await fetch(
        "/api/workspace?source=" + encodeURIComponent(source),
        { cache: "no-store" },
      );
      if (!r.ok)
        throw Error(
          r.status === 401
            ? "Developer access is required."
            : "Workspace unavailable (" + r.status + ").",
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
/** "?source=database" when the database workspace is selected, so links keep the data source. */
export function useSuffix() {
  return useSearchParams().get("source") === "database" ? "?source=database" : "";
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
  const allowed = useCan(),
    suffix = useSuffix();
  if (!allowed("claims:create")) return null;
  return (
    <Link className="vc-btn vc-btn-primary" href={"/claims/new" + suffix}>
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
