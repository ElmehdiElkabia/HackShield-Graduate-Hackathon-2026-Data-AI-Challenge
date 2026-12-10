"use client";
import { useState, useSyncExternalStore, Suspense } from "react";
import { usePathname, useRouter } from "next/navigation";
import Link from "next/link";
import { QueryClientProvider, QueryClient, useQuery } from "@tanstack/react-query";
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
  Search,
  LogOut,
  type LucideIcon,
} from "lucide-react";
import { api } from "@/features/workspace/claims-api";
import type { DashboardStats } from "@/lib/claims/types";
import { initials } from "@/features/workspace/kit/primitives";
import { UserProvider, useUser, type ClientUser } from "@/features/auth/user-context";
import { can, roleLabel, type Permission } from "@/lib/auth/permissions";
import { logout } from "@/app/login/actions";

type NavLink = {
  name: string;
  href: string;
  icon: LucideIcon;
  badge?: "review" | "fraud";
  permission?: Permission;
  group?: "Workspace" | "Investigation" | "Intelligence";
};
/** Navigation is filtered by permission. This is a UX aid; pages and APIs enforce access themselves. */
const links: NavLink[] = [
  { group: "Workspace", name: "Overview", href: "/dashboard", icon: LayoutGrid, permission: "claims:read" },
  { group: "Workspace", name: "All Claims", href: "/claims", icon: Files, permission: "claims:read" },
  { group: "Workspace", name: "New Claim", href: "/claims/new", icon: FilePlus2, permission: "claims:create" },
  { group: "Investigation", name: "Human Review", href: "/review", icon: UsersRound, badge: "review", permission: "review:human" },
  { group: "Investigation", name: "Fraud Investigation", href: "/fraud", icon: ScanLine, badge: "fraud", permission: "review:fraud" },
  { group: "Investigation", name: "Evidence Explorer", href: "/evidence", icon: Network, permission: "evidence:read" },
  { group: "Intelligence", name: "Evaluation", href: "/evaluation", icon: ChartNoAxesColumn, permission: "evaluation:read" },
  { group: "Intelligence", name: "Audit Trail", href: "/audit", icon: ScrollText, permission: "audit:read" },
];

function navFor(user: ClientUser | null): NavLink[] {
  if (!user) return [];
  return links.filter((l) => !l.permission || can(user.role, l.permission));
}

export function Brand() {
  return (
    <span className="brand">
      <ShieldCheck size={32} strokeWidth={2} aria-hidden /> VeriClaim
    </span>
  );
}

/** Open review / fraud queue sizes from the database statistics (authorized, active claims). */
function useQueueCounts(enabled: boolean) {
  const q = useQuery({
    enabled,
    queryKey: ["dashboard", "all"],
    queryFn: () => api<DashboardStats>("/api/dashboard/stats"),
    refetchInterval: 30000,
    retry: false,
  });
  return { review: q.data?.counts.awaitingHuman ?? 0, fraud: q.data?.counts.awaitingFraud ?? 0 };
}

function NavItem({
  link,
  path,
  count,
  onNavigate,
}: {
  link: NavLink;
  path: string;
  count?: number;
  onNavigate: () => void;
}) {
  const Icon = link.icon;
  return (
    <Link
      title={link.name}
      aria-label={link.name}
      aria-current={path === link.href ? "page" : undefined}
      href={link.href}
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

/** True while the sidebar is an off-canvas drawer (matches the 850px breakpoint in globals.css). */
const DRAWER_QUERY = "(max-width: 850px)";
function useDrawerLayout() {
  return useSyncExternalStore(
    (notify) => {
      const m = window.matchMedia(DRAWER_QUERY);
      m.addEventListener("change", notify);
      return () => m.removeEventListener("change", notify);
    },
    () => window.matchMedia(DRAWER_QUERY).matches,
    () => false,
  );
}

function Frame({ children }: { children: React.ReactNode }) {
  const path = usePathname(),
    router = useRouter(),
    user = useUser(),
    signedIn = path !== "/login" && !!user,
    counts = useQueueCounts(signedIn);
  const [open, setOpen] = useState(false),
    [query, setQuery] = useState(""),
    [leaving, setLeaving] = useState(false),
    drawer = useDrawerLayout();
  if (path === "/login" || !user) return children;
  const close = () => setOpen(false);
  const availableLinks = navFor(user);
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
        <Link href={"/dashboard"} className="brandlink">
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
      {/* A closed drawer is off-screen: keep its links out of the tab order and accessibility tree. */}
      <aside aria-label="Primary" inert={drawer && !open}>
        <Link href={"/dashboard"} className="brandlink" onClick={close}>
          <Brand />
        </Link>
        <form
          className="sidesearch"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            close();
            router.push(
              "/claims?q=" + encodeURIComponent(query),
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
        {(["Workspace", "Investigation", "Intelligence"] as const).map(group => {
          const items = availableLinks.filter(l => l.group === group);
          return items.length > 0 && <nav aria-label={group} key={group}>
            <h2 className="nav-group-title">{group}</h2>
            {items.map(link => <NavItem key={link.href} link={link} path={path} count={link.badge ? counts[link.badge] : undefined} onNavigate={close} />)}
          </nav>;
        })}
        <div className="sidefoot">
          <nav aria-label="Account">
            <NavItem
              link={{ name: "Settings", href: "/settings", icon: Settings }}
              path={path}
              onNavigate={close}
            />
          </nav>
          <div className="profile">
            <Link href="/profile" className="account-profile" title={user.email} aria-label={"Profile for " + user.name} onClick={close}>
              <i aria-hidden>{initials(user.name)}</i><span><b>{user.name}</b><small>{roleLabel[user.role]}</small></span>
            </Link>
            <button type="button" className="account-logout" aria-label="Logout" disabled={leaving} onClick={async () => {
              setLeaving(true);
              try { await logout(); close(); router.replace("/login?signedOut=1"); router.refresh(); }
              finally { setLeaving(false); }
            }}><LogOut size={18} aria-hidden /><span>{leaving ? "Signing out…" : "Logout"}</span></button>
          </div>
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
