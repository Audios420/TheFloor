import { NextRequest, NextResponse } from "next/server";
import { COOKIE, ownerName, verifySession } from "@/lib/auth";
import { loginPath } from "@/lib/nextPath";
import { USER_HEADER, findUser } from "@/lib/users";

// Node runtime (stable in Next 15.5) so the middleware can check in Postgres that a non-owner user still exists.
export const config = {
  runtime: "nodejs",
  matcher: ["/((?!_next/static|_next/image|favicon.ico|icon.svg).*)"],
};

const PUBLIC = new Set(["/login", "/api/login", "/api/mcp", "/oauth/register", "/oauth/token"]);
// The owner alone manages users and approves MCP connectors (a connector acts as the owner).
const OWNER_ONLY = ["/api/users", "/api/sync", "/api/deploy", "/api/senate-file", "/oauth/authorize", "/oauth/approve"];

// Everything is private except the login page and its API.
export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  // Never trust a user header sent by the browser: only the verified session sets it.
  const headers = new Headers(req.headers);
  headers.delete(USER_HEADER);
  // /api/mcp checks its own bearer token (MCP clients have no login cookie); the OAuth metadata,
  // registration and token endpoints are public by design. /oauth/authorize and /oauth/approve stay behind the login.
  if (PUBLIC.has(pathname) || pathname.startsWith("/.well-known/")) return NextResponse.next({ request: { headers } });
  const user = await signedIn(req.cookies.get(COOKIE)?.value);
  if (user) {
    if (user !== ownerName() && OWNER_ONLY.some((p) => pathname === p || pathname.startsWith(p + "/"))) {
      if (pathname.startsWith("/api/")) return NextResponse.json({ error: "Only the owner can do that." }, { status: 403 });
      return new NextResponse("Only the owner can do that.", { status: 403 });
    }
    headers.set(USER_HEADER, user);
    return NextResponse.next({ request: { headers } });
  }
  if (pathname.startsWith("/api/")) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  // Come back to the page they opened after signing in (a shared stock or member, the consent screen). Only a page
  // view can be reopened that way, not a posted form.
  const [path, search = ""] = (req.method === "GET" ? loginPath(pathname, req.nextUrl.search) : "/login").split(/(?=\?)/);
  const url = req.nextUrl.clone();
  url.pathname = path;
  url.search = search;
  return NextResponse.redirect(url);
}

/**
 * The signed-in username as stored, or null. A removed user's cookie stops working at once, and so does any cookie
 * issued before that user's last password change or reset (session generation, users.session_gen).
 */
async function signedIn(token: string | undefined): Promise<string | null> {
  const s = await verifySession(token);
  if (!s) return null;
  let row;
  try {
    row = await findUser(s.user);
  } catch {
    // Database briefly unavailable: the owner stays signed in (as before), other users wait for it.
    return s.user === ownerName() ? s.user : null;
  }
  if (s.user === ownerName()) return (row?.session_gen ?? 0) === s.gen ? s.user : null;
  return row && row.username === s.user && row.password_hash && row.session_gen === s.gen ? row.username : null;
}
