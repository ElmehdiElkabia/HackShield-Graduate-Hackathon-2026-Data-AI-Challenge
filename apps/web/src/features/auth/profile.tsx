"use client";
import Link from "next/link";
import { Check, Minus } from "lucide-react";
import { can, permissions, roleLabel, type Permission } from "@/lib/auth/permissions";
import { useUser } from "./user-context";
import { PageHeader, SectionHeader, KeyValues } from "@/features/workspace/kit/page";
import { initials } from "@/features/workspace/kit/primitives";
import "@/features/workspace/pages.css";

const describe: Record<Permission, string> = {
  "claims:read": "View claims you are authorized for",
  "claims:create": "Create claims, upload evidence and launch AI analyses",
  "analysis:read": "Inspect analysis runs and results",
  "evidence:read": "Inspect evidence and contract clauses",
  "review:human": "Approve, deny or request evidence in human review",
  "claims:escalate": "Escalate claims to fraud review",
  "review:fraud": "Record fraud review decisions and investigation notes",
  "evaluation:read": "View evaluation metrics",
  "audit:read": "View the system audit trail",
  "users:manage": "Create accounts, change roles, deactivate users",
  "settings:manage": "Manage workspace settings",
  "profile:self": "View your profile and personal settings",
};

export function Profile() {
  const user = useUser();
  if (!user) return null;
  return (
    <div className="vc-page">
      <PageHeader crumbs={[{ label: "Account" }, { label: "Profile" }]} title="Profile" sub="Your account and what your role allows." />
      <div className="vc-split">
        <section className="vc-card vc-card-pad">
          <div className="vc-profilehead">
            <i aria-hidden>{initials(user.name)}</i>
            <div>
              <b>{user.name}</b>
              <small>{user.email}</small>
            </div>
          </div>
          <KeyValues
            items={[
              ["Role", roleLabel[user.role]],
              ["Email", user.email],
              ["Account", "Active"],
            ]}
          />
          <p className="vc-muted vc-small vc-gap">Name, email and role are managed by an administrator.</p>
          <Link className="vc-btn vc-btn-outline vc-btn-sm vc-gap" href="/settings">
            Personal settings
          </Link>
        </section>
        <section className="vc-card vc-card-pad">
          <SectionHeader title="Permissions" aside={<small>{permissions.filter((p) => can(user.role, p)).length} of {permissions.length}</small>} />
          <ul className="vc-permlist">
            {permissions.map((p) => {
              const on = can(user.role, p);
              return (
                <li key={p} className={on ? "is-on" : ""}>
                  <i aria-hidden>{on ? <Check size={13} strokeWidth={2.6} /> : <Minus size={13} />}</i>
                  <span>{describe[p]}</span>
                  <span className="sr-only">{on ? "allowed" : "not allowed"}</span>
                </li>
              );
            })}
          </ul>
        </section>
      </div>
    </div>
  );
}
