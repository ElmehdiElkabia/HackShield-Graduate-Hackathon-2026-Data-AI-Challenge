"use client";
import { useState, Suspense } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { QueryClientProvider, QueryClient } from "@tanstack/react-query";
import {
  ShieldCheck,
  LayoutDashboard,
  Files,
  FilePlus2,
  UsersRound,
  ScanLine,
  Network,
  ChartNoAxesCombined,
  ScrollText,
  Settings2,
  PanelLeft,
  ChevronRight,
  Search,
  UserRound,
  Activity,
} from "lucide-react";
import { useHealth } from "@/features/workspace/shared";
const groups = [
  {
    name: "Workspace",
    links: [
      ["Overview", "/dashboard", LayoutDashboard],
      ["All claims", "/claims", Files],
      ["New claim", "/claims/new", FilePlus2],
    ],
  },
  {
    name: "Investigation",
    links: [
      ["Human review", "/review", UsersRound],
      ["Fraud review", "/fraud", ScanLine],
      ["Evidence explorer", "/evidence", Network],
    ],
  },
  {
    name: "System",
    links: [
      ["Evaluation", "/evaluation", ChartNoAxesCombined],
      ["Audit Trail", "/audit", ScrollText],
      ["Settings", "/settings", Settings2],
    ],
  },
] as const;
export function Brand() {
  return (
    <span className="brand">
      <ShieldCheck size={34} strokeWidth={2.2} /> VeriClaim
    </span>
  );
}
function Frame({ children }: { children: React.ReactNode }) {
  const path = usePathname(),
    router = useRouter(),
    health = useHealth();
  const [collapsed, setCollapsed] = useState(false),
    [open, setOpen] = useState(false),
    [query, setQuery] = useState("");

  const db = useSearchParams().get("source") === "database";
  if (path === "/login") return children;
  const active = groups.flatMap((g) => [...g.links]).find((l) => l[1] === path);
  return (
    <div
      className={
        "shell " + (collapsed ? "compact " : "") + (open ? "opened" : "")
      }
    >
      <a className="skip" href="#main">
        Skip to content
      </a>
      {open && (
        <button
          className="scrim"
          aria-label="Close navigation"
          onClick={() => setOpen(false)}
        />
      )}
      <aside>
        <Link href="/dashboard" className="brandlink">
          <Brand />
        </Link>
        <nav>
          {groups.map((g) => (
            <section key={g.name}>
              <small>{g.name}</small>
              {g.links.map(([name, url, Icon]) => (
                <Link
                  title={name}
                  aria-label={name}
                  aria-current={path === url ? "page" : undefined}
                  key={url}
                  href={url + (db ? "?source=database" : "")}
                  onClick={() => setOpen(false)}
                >
                  <Icon size={18} />
                  <span>{name}</span>
                </Link>
              ))}
            </section>
          ))}
        </nav>
        <Link
          className="sidefoot profile"
          href="/settings"
          aria-label="Workspace profile and settings"
        >
          <i>VC</i>
          <span>
            <b>Workspace profile</b>
            <small>Developer workspace</small>
          </span>
        </Link>
      </aside>
      <div className="canvas">
        <header className="top">
          <button
            aria-label="Toggle navigation"
            onClick={() => {
              if (matchMedia("(max-width: 850px)").matches) setOpen(!open);
              else setCollapsed(!collapsed);
            }}
          >
            <PanelLeft size={18} />
          </button>
          <span className="crumb">
            Workspace <ChevronRight size={14} />{" "}
            <b>{active?.[0] ?? "Claim workspace"}</b>
          </span>
          <form
            className="searchbar"
            onSubmit={(e) => {
              e.preventDefault();
              router.push("/claims?q=" + encodeURIComponent(query));
            }}
          >
            <Search size={15} />
            <input
              aria-label="Search claims"
              placeholder="Search claims…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </form>
          <span className="mode">
            {health.data?.mode === "unconfigured"
              ? "Fixture preview"
              : (health.data?.mode ?? "Checking")}
          </span>
          <details className="user">
            <summary aria-label="User menu">
              <UserRound size={18} />
            </summary>
            <div>
              <Link href="/settings">Workspace settings</Link>
              <Link href="/login">Login interface</Link>
            </div>
          </details>
        </header>
        <main id="main">{children}</main>
        <footer>
          <Activity size={14} /> Engine{" "}
          {health.data?.available ? "available" : "unavailable"}{" "}
          <span>VeriClaim · Insurance intelligence</span>
        </footer>
      </div>
    </div>
  );
}
export function Shell({ children }: { children: React.ReactNode }) {
  const [client] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={client}>
      <Suspense fallback={<p>Loading workspace…</p>}>
        <Frame>{children}</Frame>
      </Suspense>
    </QueryClientProvider>
  );
}
