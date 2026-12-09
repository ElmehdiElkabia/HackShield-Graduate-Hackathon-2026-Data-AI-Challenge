import { NextResponse, type NextRequest } from "next/server";

/**
 * Optimistic gate only. It sends visitors without a session cookie to /login (keeping a return
 * path) and tells pages which path was requested. It does not validate the session: every page
 * re-checks it with requirePage() and every API route with requireApi().
 */
const hasSessionCookie = (req: NextRequest) =>
  req.cookies.getAll().some(({ name }) => /^(__Secure-)?authjs\.session-token(\.\d+)?$/.test(name));

export function proxy(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  const headers = new Headers(req.headers);
  // Overwrite any client-supplied value; pages validate it again with safeReturnTo().
  headers.set("x-vericlaim-path", pathname + search);
  if (!pathname.startsWith("/api/") && pathname !== "/login" && !hasSessionCookie(req)) {
    const url = req.nextUrl.clone();
    url.pathname = "/login";
    url.search = pathname === "/" || pathname === "/dashboard" ? "" : "?returnTo=" + encodeURIComponent(pathname + search);
    return NextResponse.redirect(url);
  }
  return NextResponse.next({ request: { headers } });
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|api/auth|sample/|icon.svg|favicon.ico).*)"],
};
