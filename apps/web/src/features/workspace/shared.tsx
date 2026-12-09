"use client";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { Plus, AlertCircle, ChevronRight } from "lucide-react";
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
export function useHealth() {
  return useQuery({
    queryKey: ["health"],
    queryFn: async () => {
      const r = await fetch("/api/ai/health");
      return (await r.json()) as { mode: string; available: boolean };
    },
    refetchInterval: 30000,
  });
}
export function State({ error }: { error?: Error | null }) {
  return (
    <section className="panel" role="status">
      {error ? (
        <>
          <AlertCircle /> {error.message}
        </>
      ) : (
        "Loading workspace…"
      )}
    </section>
  );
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
  return (
    <header className="heading">
      <div>
        <h1>{title}</h1>
        {sub && <p>{sub}</p>}
      </div>
      {action}
    </header>
  );
}
export function NewLink() {
  return (
    <Link className="primary" href="/claims/new">
      <Plus size={16} />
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
