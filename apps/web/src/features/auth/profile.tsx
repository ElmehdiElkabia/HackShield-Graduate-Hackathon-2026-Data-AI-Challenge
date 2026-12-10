"use client";
import Link from "next/link";
import { useUser } from "./user-context";
import { PageHeader, KeyValues } from "@/features/workspace/kit/page";
import { initials } from "@/features/workspace/kit/primitives";
import "@/features/workspace/pages.css";

export function Profile() {
  const user = useUser();
  if (!user) return null;
  return (
    <div className="vc-page">
      <PageHeader crumbs={[{ label: "Account" }, { label: "Profile" }]} title="Profile" />
      <section className="vc-card vc-card-pad">
        <div className="vc-profilehead">
          <i aria-hidden>{initials(user.name)}</i>
          <b>{user.name}</b>
        </div>
        <KeyValues
          items={[
            ["Email", user.email],
            ["Workflow", "Insurance Analyst"],
          ]}
        />
        <Link className="vc-btn vc-btn-outline vc-btn-sm vc-gap" href="/settings">
          Settings
        </Link>
      </section>
    </div>
  );
}
