"use client";
import { createContext, use } from "react";
import { can, type Permission, type Role } from "@/lib/auth/permissions";

/** The narrow user shape the browser receives. No hash, status or session data. */
export type ClientUser = { id: string; name: string; email: string; role: Role };

const UserContext = createContext<Promise<ClientUser | null> | null>(null);

export function UserProvider({ user, children }: { user: Promise<ClientUser | null>; children: React.ReactNode }) {
  return <UserContext value={user}>{children}</UserContext>;
}

/** Suspends until the session resolves; call only behind a Suspense boundary. */
export function useUser(): ClientUser | null {
  const p = use(UserContext);
  return p ? use(p) : null;
}

/** UI hint only. Every server route enforces the same permission independently. */
export function useCan() {
  const user = useUser();
  return (permission: Permission) => can(user?.role, permission);
}
