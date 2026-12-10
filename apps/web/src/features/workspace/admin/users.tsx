"use client";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { roleLabel, isRole } from "@/lib/auth/permissions";
import { useUser } from "@/features/auth/user-context";
import { initials } from "../kit/primitives";
import { EmptyState, ErrorState, Notice } from "../kit/states";

type AdminUser = { id: string; name: string; email: string; role: string | null; retiredRole: string | null; active: boolean; createdAt: string; lastLoginAt: string | null };

const errorText: Record<string, string> = {
  self_change: "You cannot change your own account status.",
  last_admin: "At least one active administrator must remain.",
  retired_account: "Retired accounts are kept for traceability and cannot be reactivated.",
  forbidden: "You no longer have permission to manage accounts.",
};
const retiredLabel: Record<string, string> = { CLAIM_HANDLER: "former claim handler", FRAUD_ANALYST: "former fraud analyst" };

async function call(url: string, init?: RequestInit) {
  const r = await fetch(url, { ...init, headers: { "Content-Type": "application/json", ...init?.headers } });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(errorText[body?.error?.code] ?? "The request failed. Try again.");
  return body;
}

/**
 * Accounts of this workspace. VeriClaim has one role (administrator), provisioned by the development
 * seed; retired accounts keep their identity on historical claims, reviews and audit records but can
 * never sign in. Each change is authorized and audited on the server.
 */
export function UserManagement() {
  const me = useUser();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ["admin-users"], queryFn: () => call("/api/admin/users") as Promise<{ users: AdminUser[] }> });
  const [message, setMessage] = useState<{ tone: "risk" | "accent"; text: string } | null>(null);
  const update = useMutation({
    mutationFn: ({ id, active }: { id: string; active: boolean }) => call("/api/admin/users/" + id, { method: "PATCH", body: JSON.stringify({ active }) }),
    onSuccess: () => {
      setMessage({ tone: "accent", text: "Account updated. Its existing sessions were signed out." });
      void qc.invalidateQueries({ queryKey: ["admin-users"] });
    },
    onError: (e: Error) => setMessage({ tone: "risk", text: e.message }),
  });
  const users = list.data?.users ?? [];
  const admins = users.filter((u) => isRole(u.role)),
    retired = users.filter((u) => !isRole(u.role));

  return (
    <div className="vc-users">
      {message && (
        <div className={"vc-notice is-" + message.tone} role={message.tone === "risk" ? "alert" : "status"}>
          {message.text}
        </div>
      )}
      {list.error ? (
        <ErrorState message={(list.error as Error).message} />
      ) : !list.data ? (
        <p className="vc-muted">Loading accounts…</p>
      ) : admins.length ? (
        <ul className="vc-userlist">
          {admins.map((u) => {
            const self = u.id === me?.id;
            return (
              <li key={u.id} className={u.active ? "" : "is-off"}>
                <i aria-hidden>{initials(u.name)}</i>
                <span>
                  <b>
                    {u.name} {self && <small className="vc-badge is-neutral">You</small>}
                  </b>
                  <small>{u.email}</small>
                  <small>{u.lastLoginAt ? "Last sign-in " + u.lastLoginAt.slice(0, 16).replace("T", " ") : "Never signed in"}</small>
                </span>
                <span className="vc-badge is-accent">{roleLabel.ADMIN}</span>
                {!self && (
                  <button
                    type="button"
                    className={"vc-btn vc-btn-sm " + (u.active ? "vc-btn-outline is-risk" : "vc-btn-outline")}
                    disabled={update.isPending}
                    onClick={() => update.mutate({ id: u.id, active: !u.active })}
                  >
                    {u.active ? "Deactivate" : "Reactivate"}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <EmptyState title="No administrator accounts">Set ADMIN_EMAIL and ADMIN_PASSWORD in the root .env, then run make seed to provision the administrator.</EmptyState>
      )}
      {retired.length > 0 && (
        <details className="vc-assess-history">
          <summary>
            {retired.length} retired account{retired.length > 1 ? "s" : ""} (no sign-in, kept for traceability)
          </summary>
          <ul className="vc-plainlist">
            {retired.map((u) => (
              <li key={u.id}>
                {u.name} · {u.email} · {u.retiredRole ? retiredLabel[u.retiredRole] ?? u.retiredRole.toLowerCase() : "no role"}
              </li>
            ))}
          </ul>
        </details>
      )}
      <Notice>
        VeriClaim has a single administrator role. The administrator is provisioned from the root <code>.env</code> by <code>make seed</code> (and on every start); there is no registration. Deactivation
        signs the account out everywhere, and the last active administrator cannot be deactivated.
      </Notice>
    </div>
  );
}
