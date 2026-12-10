"use client";
import Link from "next/link";
import { useUser } from "@/features/auth/user-context";
import { useHealth } from "../shared";
import { label } from "../model";
import { PageHeader, KeyValues, SectionHeader } from "../kit/page";
import "../pages.css";

export function Settings() {
  const user = useUser();
  const health = useHealth();
  if (!user) return null;
  const engine = health.data;
  return (
    <div className="vc-page">
      <PageHeader title="Settings" sub="Account and application information." />
      <div className="vc-split">
        <section className="vc-card vc-card-pad">
          <SectionHeader title="Account" />
          <KeyValues
            items={[
              ["Signed in as", user.name],
              ["Email", user.email],
            ]}
          />
          <Link className="vc-btn vc-btn-outline vc-btn-sm vc-gap" href="/profile">
            View profile
          </Link>
        </section>
        <section className="vc-card vc-card-pad">
          <SectionHeader title="Application" />
          <KeyValues
            items={[
              ["Workflow", "Insurance Analyst"],
              ["Engine mode", engine?.mode ? label(engine.mode) : "Unavailable"],
              ["Engine status", health.isPending ? "Checking…" : engine?.available ? "Available" : "Unavailable"],
              ["Supporting files", "JPEG, PNG, WebP, SVG, PDF and TXT"],
              ["Upload limit", "6 files per analysis · 10 MiB per file"],
            ]}
          />
        </section>
      </div>
    </div>
  );
}
