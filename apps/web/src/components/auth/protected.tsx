import { Suspense } from "react";
import Link from "next/link";
import { ShieldX } from "lucide-react";
import { requirePage } from "@/lib/auth/server";
import { roleLabel, type Permission } from "@/lib/auth/permissions";
import { Skeleton } from "@/features/workspace/kit/states";

/**
 * Server-side page guard. Anonymous visitors are redirected to /login; signed-in users without the
 * permission see the access-denied screen. The session read streams behind Suspense, as Cache
 * Components requires.
 */
export function Protected({ permission, children }: { permission: Permission; children: React.ReactNode }) {
  return (
    <Suspense fallback={<Skeleton />}>
      <Gate permission={permission}>{children}</Gate>
    </Suspense>
  );
}

async function Gate({ permission, children }: { permission: Permission; children: React.ReactNode }) {
  const { user, allowed } = await requirePage(permission);
  return allowed ? children : <AccessDenied role={roleLabel[user.role]} />;
}

export function AccessDenied({ role }: { role: string }) {
  return (
    <div className="vc-page">
      <section className="vc-card vc-denied" role="alert" aria-labelledby="denied-title">
        <i aria-hidden>
          <ShieldX size={26} strokeWidth={1.7} />
        </i>
        <h1 id="denied-title">You don&apos;t have access to this page</h1>
        <p>
          Your role, <b>{role}</b>, does not include this part of the workspace. If you need it for your work, ask an administrator to
          review your access.
        </p>
        <div className="vc-pagehead-actions">
          <Link className="vc-btn vc-btn-primary" href="/dashboard">
            Go to overview
          </Link>
          <Link className="vc-btn vc-btn-outline" href="/profile">
            View my profile
          </Link>
        </div>
      </section>
    </div>
  );
}
