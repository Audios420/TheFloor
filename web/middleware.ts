import { NextRequest, NextResponse } from "next/server";
import { COOKIE, verifySession } from "@/lib/auth";

const PUBLIC = new Set(["/login", "/api/login", "/api/mcp", "/oauth/register", "/oauth/token"]);

// Everything is private except the login page and its API.
export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  // /api/mcp checks its own bearer token (MCP clients have no login cookie); the OAuth metadata,
  // registration and token endpoints are public by design. /oauth/authorize and /oauth/approve stay behind the login.
  if (PUBLIC.has(pathname) || pathname.startsWith("/.well-known/")) return NextResponse.next();
  const ok = await verifySession(req.cookies.get(COOKIE)?.value);
  if (ok) return NextResponse.next();
  if (pathname.startsWith("/api/")) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const url = req.nextUrl.clone();
  // Come back to the consent screen after signing in.
  const next = pathname === "/oauth/authorize" ? pathname + req.nextUrl.search : "";
  url.pathname = "/login";
  url.search = next ? "?next=" + encodeURIComponent(next) : "";
  return NextResponse.redirect(url);
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico|icon.svg).*)"] };
