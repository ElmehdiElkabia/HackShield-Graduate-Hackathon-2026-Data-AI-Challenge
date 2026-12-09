"use client";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { UserPlus } from "lucide-react";
import { roleLabel, roles, type Role } from "@/lib/auth/permissions";
import { useUser } from "@/features/auth/user-context";
import { initials } from "../kit/primitives";
import { EmptyState, ErrorState, Notice } from "../kit/states";

type AdminUser = { id: string; name: string; email: string; role: Role; active: boolean; createdAt: string; lastLoginAt: string | null };

const errorText: Record<string, string> = {
  self_change: "You cannot change your own role or status.",
  last_admin: "At least one active administrator must remain.",
  email_taken: "An account with this email already exists.",
  invalid_input: "Check the fields: name, a valid email, a role and a password of at least 12 characters.",
  forbidden: "You no longer have permission to manage users.",
};

async function call(url: string, init?: RequestInit) {
  const r = await fetch(url, { ...init, headers: { "Content-Type": "application/json", ...init?.headers } });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(errorText[body?.error?.code] ?? "The request failed. Try again.");
  return body;
}

/** Administrator-only account management. Each change is authorized and audited on the server. */
export function UserManagement() {
  const me = useUser();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ["admin-users"], queryFn: () => call("/api/admin/users") as Promise<{ users: AdminUser[] }> });
  const [message, setMessage] = useState<{ tone: "risk" | "accent"; text: string } | null>(null);
  const [form, setForm] = useState({ name: "", email: "", role: "CLAIM_HANDLER" as Role, password: "" });
  const done = (text: string) => {
    setMessage({ tone: "accent", text });
    void qc.invalidateQueries({ queryKey: ["admin-users"] });
  };
  const fail = (e: Error) => setMessage({ tone: "risk", text: e.message });
  const update = useMutation({
    mutationFn: ({ id, ...change }: { id: string; role?: Role; active?: boolean }) => call("/api/admin/users/" + id, { method: "PATCH", body: JSON.stringify(change) }),
    onSuccess: () => done("Account updated. The user's existing sessions were signed out."),
    onError: fail,
  });
  const create = useMutation({
    mutationFn: () => call("/api/admin/users", { method: "POST", body: JSON.stringify(form) }),
    onSuccess: () => {
      setForm({ name: "", email: "", role: "CLAIM_HANDLER", password: "" });
      done("Account created.");
    },
    onError: fail,
  });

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
      ) : list.data.users.length ? (
        <ul className="vc-userlist">
          {list.data.users.map((u) => {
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
                <label className="vc-filter">
                  <span>Role</span>
                  <select
                    aria-label={"Role for " + u.name}
                    value={u.role}
                    disabled={self || update.isPending}
                    onChange={(e) => update.mutate({ id: u.id, role: e.target.value as Role })}
                  >
                    {roles.map((r) => (
                      <option key={r} value={r}>
                        {roleLabel[r]}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  className={"vc-btn vc-btn-sm " + (u.active ? "vc-btn-outline is-risk" : "vc-btn-outline")}
                  disabled={self || update.isPending}
                  onClick={() => update.mutate({ id: u.id, active: !u.active })}
                >
                  {u.active ? "Deactivate" : "Reactivate"}
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <EmptyState title="No accounts">Create the first account below.</EmptyState>
      )}

      <form
        className="vc-usercreate"
        onSubmit={(e) => {
          e.preventDefault();
          setMessage(null);
          create.mutate();
        }}
      >
        <h3 className="vc-subhead">
          <UserPlus size={14} aria-hidden /> Create account
        </h3>
        <div className="vc-fields">
          <div className="vc-field">
            <label htmlFor="nu-name">Full name</label>
            <input id="nu-name" required minLength={2} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </div>
          <div className="vc-field">
            <label htmlFor="nu-email">Work email</label>
            <input id="nu-email" type="email" required autoComplete="off" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          </div>
          <div className="vc-field">
            <label htmlFor="nu-role">Role</label>
            <select id="nu-role" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as Role })}>
              {roles.map((r) => (
                <option key={r} value={r}>
                  {roleLabel[r]}
                </option>
              ))}
            </select>
          </div>
          <div className="vc-field">
            <label htmlFor="nu-password">Initial password</label>
            <input
              id="nu-password"
              type="password"
              required
              minLength={12}
              autoComplete="new-password"
              value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })}
            />
            <small>At least 12 characters. Share it through a secure channel.</small>
          </div>
        </div>
        <button type="submit" className="vc-btn vc-btn-primary" disabled={create.isPending}>
          {create.isPending ? "Creating…" : "Create account"}
        </button>
      </form>
      <Notice>Role changes and deactivation sign the user out everywhere. You cannot change your own account, and the last active administrator cannot be removed.</Notice>
    </div>
  );
}
