import "server-only";
import NextAuth, { CredentialsSignin } from "next-auth";
import Credentials from "next-auth/providers/credentials";
import { getPrisma } from "@/lib/prisma";
import { authenticate, SESSION_IDLE_SECONDS } from "@/lib/auth/credentials";
import { verifyPassword } from "@/lib/auth/password";
import { AttemptLimiter } from "@/lib/auth/rate-limit";
import { recordAudit } from "@/lib/auth/server-audit";

declare module "next-auth" {
  interface User {
    sessionVersion?: number;
  }
  interface Session {
    sv?: number;
    at?: number;
  }
}
declare module "@auth/core/jwt" {
  interface JWT {
    sv?: number;
    at?: number;
  }
}

/** Login failure codes surfaced to the form. "invalid" deliberately covers unknown email too. */
export class LoginError extends CredentialsSignin {
  constructor(code: "invalid" | "disabled" | "throttled") {
    super();
    this.code = code;
  }
}

// Survive dev-server module reloads; see AttemptLimiter for the single-instance limitation.
const g = globalThis as typeof globalThis & { vcLimiters?: { account: AttemptLimiter; client: AttemptLimiter } };
const limiters = (g.vcLimiters ??= {
  account: new AttemptLimiter(5, 15 * 60_000),
  client: new AttemptLimiter(30, 15 * 60_000),
});

/** The right-most X-Forwarded-For entry is the one written by the nearest proxy (the Next server). */
const clientKey = (req: Request | undefined) => req?.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() || "unknown";

export const { handlers, auth, signIn, signOut } = NextAuth({
  trustHost: process.env.AUTH_TRUST_HOST === "true" || process.env.NODE_ENV !== "production",
  session: { strategy: "jwt", maxAge: SESSION_IDLE_SECONDS, updateAge: 15 * 60 },
  pages: { signIn: "/login", error: "/login" },
  logger: {
    // Expected sign-in failures are audited already; keep server logs free of them.
    error(error) {
      // Class names only: messages may contain user input or connection details.
      const cause = (error as { cause?: { err?: unknown } }).cause?.err ?? (error as { cause?: unknown }).cause;
      if (!(error instanceof CredentialsSignin)) console.error(`[auth] ${error.name}${cause instanceof Error ? ` (cause: ${cause.name})` : ""}`);
    },
  },
  providers: [
    Credentials({
      credentials: { email: {}, password: {} },
      async authorize(credentials, request) {
        const db = getPrisma();
        const result = await authenticate(credentials, clientKey(request), {
          findUser: (email) =>
            db.user.findUnique({
              where: { email },
              select: { id: true, email: true, name: true, role: true, active: true, passwordHash: true, sessionVersion: true },
            }),
          verify: verifyPassword,
          audit: (e) => recordAudit(e.action, { actorId: e.actorId, metadata: e.metadata }),
          accountLimiter: limiters.account,
          clientLimiter: limiters.client,
        });
        if (!result.ok) throw new LoginError(result.reason);
        await db.user.update({ where: { id: result.user.id }, data: { lastLoginAt: new Date() } });
        return { id: result.user.id, email: result.user.email, name: result.user.name, sessionVersion: result.user.sessionVersion };
      },
    }),
  ],
  callbacks: {
    jwt({ token, user }) {
      if (user) {
        token.sub = user.id;
        token.sv = user.sessionVersion ?? 0;
        token.at = Math.floor(Date.now() / 1000);
        // Role and status are always read from the database; nothing else goes in the token.
        delete token.picture;
      }
      return token;
    },
    session({ session, token }) {
      // Only identifiers are exposed; role, status and permissions come from the database per request.
      return { expires: session.expires, user: { id: token.sub!, name: token.name, email: token.email }, sv: token.sv, at: token.at } as typeof session;
    },
  },
  events: {
    async signOut(message) {
      const sub = "token" in message ? message.token?.sub : undefined;
      if (!sub) return;
      // JWTs cannot be deleted server-side, so sign-out revokes every session of this user:
      // a copied cookie stops working immediately instead of at expiry.
      await getPrisma()
        .user.update({ where: { id: sub }, data: { sessionVersion: { increment: 1 } } })
        .catch(() => undefined);
      await recordAudit("auth.logout", { actorId: sub, metadata: { outcome: "success" } });
    },
  },
});
