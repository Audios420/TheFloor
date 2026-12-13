import { NextRequest, NextResponse } from "next/server";
import { COOKIE, ownerName, verifySession } from "@/lib/auth";
import { USER_HEADER, findUser } from "@/lib/users";

// Node runtime (stable in Next 15.5) so the middleware can check in Postgres that a non-owner user still exists.
export const config = {
  runtime: "nodejs",
  matcher: ["/((?!_next/static|_next/image|favicon.ico|icon.svg).*)"],
};

const PUBLIC = new Set(["/login", "/api/login", "/api/mcp", "/oauth/register", "/oauth/token"]);
// The owner alone manages users and approves MCP connectors (a connector acts as the owner).
const OWNER_ONLY = ["/api/users", "/oauth/authorize", "/oauth/approve"];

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
  const url = req.nextUrl.clone();
  // Come back to the consent screen after signing in.
  const next = pathname === "/oauth/authorize" ? pathname + req.nextUrl.search : "";
  url.pathname = "/login";
  url.search = next ? "?next=" + encodeURIComponent(next) : "";
  return NextResponse.redirect(url);
}

/** The signed-in username as stored, or null. A removed user's cookie stops working at once. */
async function signedIn(token: string | undefined): Promise<string | null> {
  const name = await verifySession(token);
  if (!name) return null;
  if (name === ownerName()) return name;
  const row = await findUser(name).catch(() => null);
  return row && row.username === name && row.password_hash ? row.username : null;
}
