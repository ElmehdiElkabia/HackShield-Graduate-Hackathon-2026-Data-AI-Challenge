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
  UserRound,
  UserCog,
  LogOut,
  type LucideIcon,
} from "lucide-react";
import { useHealth, useWorkspace } from "@/features/workspace/shared";
import { attention } from "@/features/workspace/intelligence";
import { useDisclosure, initials } from "@/features/workspace/kit/primitives";
import { UserProvider, useUser, type ClientUser } from "@/features/auth/user-context";
import { can, roleLabel, type Permission } from "@/lib/auth/permissions";
import { logout } from "@/app/login/actions";

type NavLink = {
  name: string;
  href: string;
  icon: LucideIcon;
  badge?: "review" | "fraud";
  permission?: Permission;
};
/** Navigation is filtered by permission. This is a UX aid; pages and APIs enforce access themselves. */
const links: NavLink[] = [
  { name: "Overview", href: "/dashboard", icon: LayoutGrid, permission: "claims:read" },
  { name: "All claims", href: "/claims", icon: Files, permission: "claims:read" },
  { name: "New claim", href: "/claims/new", icon: FilePlus2, permission: "claims:create" },
  { name: "Human review", href: "/review", icon: UsersRound, badge: "review", permission: "review:human" },
  { name: "Fraud review", href: "/fraud", icon: ScanLine, badge: "fraud", permission: "review:fraud" },
  { name: "Evidence library", href: "/evidence", icon: Network, permission: "evidence:read" },
  { name: "Evaluation", href: "/evaluation", icon: ChartNoAxesColumn, permission: "evaluation:read" },
  { name: "Audit trail", href: "/audit", icon: ScrollText, permission: "audit:read" },
  { name: "User management", href: "/settings?section=users", icon: UserCog, permission: "users:manage" },
];

function navFor(user: ClientUser | null): NavLink[] {
  if (!user) return [];
  return links
    .filter((l) => !l.permission || can(user.role, l.permission))
    .map((l) => (l.href === "/claims" && !can(user.role, "claims:create") ? { ...l, name: "Authorized claims" } : l));
}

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

function ProfileMenu({ user, status }: { user: ClientUser; status: string }) {
  const { open, setOpen, ref } = useDisclosure();
  const router = useRouter();
  const [leaving, setLeaving] = useState(false);
  return (
    <div className="profile" ref={ref}>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={"Account menu for " + user.name}
        onClick={() => setOpen(!open)}
      >
        <i aria-hidden>{initials(user.name)}</i>
        <span>
          <b>{user.name}</b>
          <small>{roleLabel[user.role]}</small>
        </span>
        <ChevronRight size={18} aria-hidden />
      </button>
      {open && (
        <div role="menu" className="profile-menu">
          <div className="profile-id">
            <b>{user.name}</b>
            <small>{user.email}</small>
            <small>
              {roleLabel[user.role]} · {status}
            </small>
          </div>
          <Link role="menuitem" href="/profile" onClick={() => setOpen(false)}>
            <UserRound size={15} aria-hidden /> Profile
          </Link>
          <Link role="menuitem" href="/settings" onClick={() => setOpen(false)}>
            <UserCog size={15} aria-hidden /> {can(user.role, "settings:manage") ? "Settings" : "Personal settings"}
          </Link>
          <button
            type="button"
            role="menuitem"
            disabled={leaving}
            onClick={async () => {
              setLeaving(true);
              await logout();
              router.replace("/login?signedOut=1");
              router.refresh();
            }}
          >
            <LogOut size={15} aria-hidden /> {leaving ? "Signing out…" : "Sign out"}
          </button>
        </div>
      )}
    </div>
  );
}

function Frame({ children }: { children: React.ReactNode }) {
  const path = usePathname(),
    router = useRouter(),
    user = useUser(),
    signedIn = path !== "/login" && !!user,
    health = useHealth(signedIn),
    counts = useQueueCounts(signedIn);
  const [open, setOpen] = useState(false),
    [query, setQuery] = useState("");
  const db = useSearchParams().get("source") === "database";
  if (path === "/login" || !user) return children;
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
          {navFor(user).map((l) => (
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
              link={{ name: can(user.role, "settings:manage") ? "Settings" : "Personal settings", href: "/settings", icon: Settings }}
              path={path}
              suffix=""
              onNavigate={close}
            />
          </nav>
          <ProfileMenu user={user} status={status} />
        </div>
      </aside>
      <main id="main">{children}</main>
    </div>
  );
}
export function Shell({ user, children }: { user: Promise<ClientUser | null>; children: React.ReactNode }) {
  const [client] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={client}>
      <UserProvider user={user}>
        <Suspense fallback={<p>Loading workspace…</p>}>
          <Frame>{children}</Frame>
        </Suspense>
      </UserProvider>
    </QueryClientProvider>
  );
}
