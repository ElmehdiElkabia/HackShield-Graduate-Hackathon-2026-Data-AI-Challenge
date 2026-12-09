"use client";
import { useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { AppWindow, Cpu, Globe, KeyRound, Palette, Settings2, UserRound, UsersRound, type LucideIcon } from "lucide-react";
import { useCan, useUser } from "@/features/auth/user-context";
import { roleLabel, type Permission } from "@/lib/auth/permissions";
import { UserManagement } from "./users";
import { useHealth, useWorkspace } from "../shared";
import { label } from "../model";
import { PageHeader } from "../kit/page";
import { Notice } from "../kit/states";
import "../pages.css";

type Section = "general" | "account" | "appearance" | "language" | "security" | "engine" | "application" | "users";
/** Personal sections for everyone; system sections need the matching permission. */
const sections: { id: Section; name: string; icon: LucideIcon; permission?: Permission }[] = [
  { id: "account", name: "Account", icon: UserRound },
  { id: "appearance", name: "Appearance", icon: Palette },
  { id: "language", name: "Language", icon: Globe },
  { id: "general", name: "General", icon: Settings2, permission: "settings:manage" },
  { id: "users", name: "Users", icon: UsersRound, permission: "users:manage" },
  { id: "security", name: "Security", icon: KeyRound, permission: "settings:manage" },
  { id: "engine", name: "AI engine", icon: Cpu, permission: "settings:manage" },
  { id: "application", name: "Application", icon: AppWindow, permission: "settings:manage" },
];

function Row({ title, desc, children, unavailable }: { title: string; desc: string; children?: React.ReactNode; unavailable?: boolean }) {
  return (
    <div className={"vc-setrow" + (unavailable ? " is-off" : "")}>
      <div>
        <b>{title}</b>
        <p>{desc}</p>
      </div>
      <div className="vc-setrow-ctl">{unavailable ? <span className="vc-badge is-neutral">Unavailable</span> : children}</div>
    </div>
  );
}

function Switch({ checked, onChange, label: name }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={name} className="vc-switch" onClick={() => onChange(!checked)}>
      <i aria-hidden />
    </button>
  );
}

export function Settings() {
  const q = useWorkspace(),
    h = useHealth(),
    me = useUser(),
    allowed = useCan(),
    asked = useSearchParams().get("section");
  const visible = sections.filter((s) => !s.permission || allowed(s.permission));
  const admin = allowed("settings:manage");
  const [picked, setSection] = useState<Section>(() => visible.find((s) => s.id === asked)?.id ?? "account"),
    section = visible.some((s) => s.id === picked) ? picked : "account",
    [dense, setDense] = useState(() => typeof document !== "undefined" && document.body.classList.contains("dense"));
  const current = sections.find((s) => s.id === section)!;
  return (
    <div className="vc-page">
      <PageHeader
        crumbs={[{ label: "Workspace" }, { label: admin ? "Settings" : "Personal settings" }]}
        title={admin ? "Settings" : "Personal settings"}
        sub={admin ? "Workspace and personal preferences. Options the platform does not support yet are marked unavailable." : "Your account and display preferences."}
      />
      <div className="vc-settings">
        <nav className="vc-card vc-setnav" aria-label="Settings sections">
          {visible.map((s) => (
            <button key={s.id} type="button" aria-current={s.id === section ? "page" : undefined} onClick={() => setSection(s.id)}>
              <s.icon size={16} aria-hidden /> {s.name}
            </button>
          ))}
        </nav>
        <section className="vc-card vc-setpanel" aria-labelledby="set-title">
          <header>
            <h2 id="set-title">{current.name}</h2>
          </header>
          {section === "general" && (
            <>
              <Row title="Data source" desc={`This view reads ${q.data?.source === "database" ? "the claims database" : "the synthetic fixtures"}. Database claims are filtered by each user's access.`}>
                <Link className="vc-btn vc-btn-outline vc-btn-sm" href={q.data?.source === "database" ? "/dashboard" : "/dashboard?source=database"}>
                  {q.data?.source === "database" ? "Use fixtures" : "Open database workspace"}
                </Link>
              </Row>
              <Row title="Default landing page" desc="The page shown after sign-in." unavailable />
              <Row title="Notifications" desc="Email or in-app alerts when a claim needs review." unavailable />
            </>
          )}
          {section === "account" && (
            <>
              <Row title="Name" desc="Shown on reviews and audit records. Ask an administrator to change it.">
                <span className="vc-setvalue">{me?.name}</span>
              </Row>
              <Row title="Email" desc="Your sign-in identifier.">
                <span className="vc-setvalue">{me?.email}</span>
              </Row>
              <Row title="Role" desc="Decides which pages and actions are available to you.">
                <span className="vc-setvalue">{me ? roleLabel[me.role] : "—"}</span>
              </Row>
              <Row title="Profile" desc="Your permissions in detail.">
                <Link className="vc-btn vc-btn-outline vc-btn-sm" href="/profile">
                  Open profile
                </Link>
              </Row>
              <Row title="Change password" desc="Self-service password change." unavailable />
            </>
          )}
          {section === "appearance" && (
            <>
              <Row title="Compact tables" desc="Tighter row height in data tables. Applies to this browser tab only.">
                <Switch
                  label="Compact tables"
                  checked={dense}
                  onChange={(v) => {
                    setDense(v);
                    document.body.classList.toggle("dense", v);
                  }}
                />
              </Row>
              <Row title="Theme" desc="Light theme. A dark theme is not available yet." unavailable />
            </>
          )}
          {section === "language" && (
            <>
              <Row title="Interface language" desc="The interface is in English.">
                <span className="vc-setvalue">English</span>
              </Row>
              <Row title="Decision letter language" desc="Set by the AI engine for each claim; shown on the decision letter.">
                <span className="vc-setvalue">Per claim</span>
              </Row>
              <Row title="Switch interface language" desc="Other interface languages." unavailable />
            </>
          )}
          {section === "security" && (
            <>
              <Notice icon={KeyRound}>Credentials and server secrets are never displayed in the workspace.</Notice>
              <Row title="Authentication" desc="Email and password, hashed with Argon2id. No public registration; administrators create accounts.">
                <span className="vc-setvalue">Enabled</span>
              </Row>
              <Row title="Sessions" desc="Signed, HttpOnly cookies. 8 hours idle, 12 hours maximum. Role changes and deactivation end sessions immediately.">
                <span className="vc-setvalue">8 h / 12 h</span>
              </Row>
              <Row title="Sign-in throttling" desc="5 failed attempts per account in 15 minutes, per server instance.">
                <span className="vc-setvalue">Active</span>
              </Row>
              <Row title="Two-factor authentication" desc="Extra sign-in verification." unavailable />
              <Row title="Active sessions" desc="Review and revoke signed-in devices." unavailable />
            </>
          )}
          {section === "users" && <UserManagement />}
          {section === "engine" && (
            <>
              <Row title="Status" desc="Health check of the AI engine, refreshed every 30 seconds.">
                <span className={"vc-dot is-" + (h.data ? (h.data.available ? "success" : "risk") : "neutral")}>
                  <i aria-hidden />
                  {h.data ? (h.data.available ? "Online" : "Offline") : "Checking"}
                </span>
              </Row>
              <Row title="Mode" desc="Configured on the server. The mock engine returns synthetic results.">
                <span className="vc-setvalue">{h.data ? label(h.data.mode) : "—"}</span>
              </Row>
              <Row title="Engine endpoint and keys" desc="Configured on the server and not shown here.">
                <span className="vc-setvalue">Hidden</span>
              </Row>
              <Row title="Change engine mode" desc="Switching between mock and live engines from the interface." unavailable />
            </>
          )}
          {section === "application" && (
            <>
              <Row title="Application" desc="VeriClaim claims workspace.">
                <span className="vc-setvalue">Web workspace</span>
              </Row>
              <Row title="Upload limits" desc="Per claim, enforced on submission.">
                <span className="vc-setvalue">6 files · 10 MB each</span>
              </Row>
              <Row title="Accepted files" desc="Photos and documents the engine can read.">
                <span className="vc-setvalue">JPG, PNG, WEBP, SVG, PDF, TXT</span>
              </Row>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
