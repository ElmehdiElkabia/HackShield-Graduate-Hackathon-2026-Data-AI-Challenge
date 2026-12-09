"use server";
import { AuthError } from "next-auth";
import { signIn, signOut, LoginError } from "@/auth";
import { credentialsSchema } from "@/lib/auth/credentials";
import { safeReturnTo } from "@/lib/auth/redirect";

export type LoginResult = { ok: true; to: string } | { ok: false; error: "invalid" | "disabled" | "throttled" | "unavailable" };

/**
 * Server Actions only accept same-origin POSTs (Next.js compares Origin with Host), which is the
 * CSRF protection for this form. The destination is re-validated here, never trusted from the client.
 */
export async function login(input: { email: string; password: string; returnTo?: string }): Promise<LoginResult> {
  const parsed = credentialsSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" };
  try {
    await signIn("credentials", { ...parsed.data, redirect: false });
    return { ok: true, to: safeReturnTo(input.returnTo) };
  } catch (e) {
    if (e instanceof LoginError) return { ok: false, error: (e.code as "invalid" | "disabled" | "throttled") ?? "invalid" };
    if (e instanceof AuthError) return { ok: false, error: "invalid" };
    return { ok: false, error: "unavailable" };
  }
}

export async function logout() {
  await signOut({ redirect: false });
}
