"use client";
import { useState, Suspense } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { QueryClientProvider, QueryClient } from "@tanstack/react-query";
import {
  ShieldCheck,
  LayoutGrid,
  Files,
  FilePlus2,
  UsersRound,
  ScanLine,
  Network,
  ChartNoAxesColumn,
  ScrollText,
  Settings,
  Menu,
  ChevronRight,
  Search,
  type LucideIcon,
} from "lucide-react";
import { useHealth, useWorkspace } from "@/features/workspace/shared";
import { attention } from "@/features/workspace/intelligence";
import { useDisclosure } from "@/features/workspace/kit/primitives";

type NavLink = {
  name: string;
  href: string;
  icon: LucideIcon;
  badge?: "review" | "fraud";
};
const links: NavLink[] = [
  { name: "Overview", href: "/dashboard", icon: LayoutGrid },
  { name: "All claims", href: "/claims", icon: Files },
  { name: "New claim", href: "/claims/new", icon: FilePlus2 },
  { name: "Human review", href: "/review", icon: UsersRound, badge: "review" },
  { name: "Fraud review", href: "/fraud", icon: ScanLine, badge: "fraud" },
  { name: "Evidence library", href: "/evidence", icon: Network },
  { name: "Evaluation", href: "/evaluation", icon: ChartNoAxesColumn },
  { name: "Audit trail", href: "/audit", icon: ScrollText },
];

export function Brand() {
  return (
    <span className="brand">
      <ShieldCheck size={32} strokeWidth={2} aria-hidden /> VeriClaim
    </span>
  );
}

/** Open review / fraud queue sizes, computed from the same workspace query the pages use. */
function useQueueCounts(enabled: boolean) {
  const q = useWorkspace(enabled);
  const counts = { review: 0, fraud: 0 };
  for (const row of q.data?.rows ?? []) {
    const issue = attention(row);
    if (!issue) continue;
    if (issue.rank === 1) counts.fraud++;
    else if (issue.rank === 2) counts.review++;
  }
  return counts;
}

function NavItem({
  link,
  path,
  suffix,
  count,
  onNavigate,
}: {
  link: NavLink;
  path: string;
  suffix: string;
  count?: number;
  onNavigate: () => void;
}) {
  const Icon = link.icon;
  return (
    <Link
      title={link.name}
      aria-current={path === link.href ? "page" : undefined}
      href={link.href + suffix}
      onClick={onNavigate}
    >
      <Icon size={21} strokeWidth={1.7} aria-hidden />
      <span>{link.name}</span>
      {!!count && (
        <em aria-label={count + " open"} className="navcount">
          {count}
        </em>
      )}
    </Link>
  );
}

function ProfileMenu({ status }: { status: string }) {
  const { open, setOpen, ref } = useDisclosure();
  return (
    <div className="profile" ref={ref}>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Workspace profile menu"
        onClick={() => setOpen(!open)}
      >
        <i aria-hidden>DV</i>
        <span>
          <b>Developer</b>
          <small>{status}</small>
        </span>
        <ChevronRight size={18} aria-hidden />
      </button>
      {open && (
        <div role="menu" className="profile-menu">
          <Link role="menuitem" href="/settings" onClick={() => setOpen(false)}>
            Workspace settings
          </Link>
          <Link role="menuitem" href="/login" onClick={() => setOpen(false)}>
            Login interface
          </Link>
        </div>
      )}
    </div>
  );
}

function Frame({ children }: { children: React.ReactNode }) {
  const path = usePathname(),
    router = useRouter(),
    health = useHealth(),
    counts = useQueueCounts(path !== "/login");
  const [open, setOpen] = useState(false),
    [query, setQuery] = useState("");
  const db = useSearchParams().get("source") === "database";
  if (path === "/login") return children;
  const suffix = db ? "?source=database" : "";
  const close = () => setOpen(false);
  const mode =
    health.data?.mode === "unconfigured"
      ? "Fixture preview"
      : health.data?.mode
        ? health.data.mode.charAt(0).toUpperCase() + health.data.mode.slice(1)
        : "Checking";
  const status = health.data
    ? `${mode} engine · ${health.data.available ? "online" : "offline"}`
    : "Checking engine…";
  return (
    <div className={"shell" + (open ? " opened" : "")}>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="mobilebar">
        <button
          type="button"
          aria-label="Open navigation"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <Menu size={20} />
        </button>
        <Link href={"/dashboard" + suffix} className="brandlink">
          <Brand />
        </Link>
      </header>
      {open && (
        <button
          className="scrim"
          aria-label="Close navigation"
          onClick={close}
        />
      )}
      <aside aria-label="Primary">
        <Link href={"/dashboard" + suffix} className="brandlink" onClick={close}>
          <Brand />
        </Link>
        <form
          className="sidesearch"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            close();
            router.push(
              "/claims?q=" + encodeURIComponent(query) + (db ? "&source=database" : ""),
            );
          }}
        >
          <Search size={16} aria-hidden />
          <input
            aria-label="Search claims"
            placeholder="Search claims"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </form>
        <nav aria-label="Workspace">
          {links.map((l) => (
            <NavItem
              key={l.href}
              link={l}
              path={path}
              suffix={suffix}
              count={l.badge ? counts[l.badge] : undefined}
              onNavigate={close}
            />
          ))}
        </nav>
        <div className="sidefoot">
          <nav aria-label="Account">
            <NavItem
              link={{ name: "Settings", href: "/settings", icon: Settings }}
              path={path}
              suffix={suffix}
              onNavigate={close}
            />
          </nav>
          <ProfileMenu status={status} />
        </div>
      </aside>
      <main id="main">{children}</main>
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
