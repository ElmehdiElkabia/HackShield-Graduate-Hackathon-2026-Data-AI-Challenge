"use client";
import { useState } from "react";
import Link from "next/link";
import { AppWindow, Cpu, Globe, KeyRound, Palette, Settings2, UserRound, type LucideIcon } from "lucide-react";
import { useHealth, useWorkspace } from "../shared";
import { label } from "../model";
import { PageHeader } from "../kit/page";
import { Notice } from "../kit/states";
import "../pages.css";

type Section = "general" | "account" | "appearance" | "language" | "security" | "engine" | "application";
const sections: { id: Section; name: string; icon: LucideIcon }[] = [
  { id: "general", name: "General", icon: Settings2 },
  { id: "account", name: "Account", icon: UserRound },
  { id: "appearance", name: "Appearance", icon: Palette },
  { id: "language", name: "Language", icon: Globe },
  { id: "security", name: "Security", icon: KeyRound },
  { id: "engine", name: "AI engine", icon: Cpu },
  { id: "application", name: "Application", icon: AppWindow },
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
    h = useHealth();
  const [section, setSection] = useState<Section>("general"),
    [dense, setDense] = useState(() => typeof document !== "undefined" && document.body.classList.contains("dense"));
  const current = sections.find((s) => s.id === section)!;
  return (
    <div className="vc-page">
      <PageHeader crumbs={[{ label: "Workspace" }, { label: "Settings" }]} title="Settings" sub="Workspace preferences. Options the platform does not support yet are marked unavailable." />
      <div className="vc-settings">
        <nav className="vc-card vc-setnav" aria-label="Settings sections">
          {sections.map((s) => (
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
              <Row title="Data source" desc={`This view reads ${q.data?.source === "database" ? "the claims database" : "the synthetic fixtures"}. The database requires developer access.`}>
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
              <Notice>No user accounts are connected yet. The workspace runs as a developer session.</Notice>
              <Row title="Profile" desc="Name, email and role." unavailable />
              <Row title="Role and permissions" desc="Handler, reviewer or fraud analyst access." unavailable />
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
              <Row title="Database access" desc="Protected by a developer password configured on the server. The browser asks for it when you open the database workspace.">
                <span className="vc-setvalue">Server-managed</span>
              </Row>
              <Row title="Two-factor authentication" desc="Extra sign-in verification." unavailable />
              <Row title="Active sessions" desc="Review and revoke signed-in devices." unavailable />
            </>
          )}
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
