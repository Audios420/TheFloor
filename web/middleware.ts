import { NextRequest, NextResponse } from "next/server";
import { COOKIE, verifySession } from "@/lib/auth";

// Everything is private except the login page and its API.
export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  // /api/mcp checks its own bearer token (MCP clients have no login cookie).
  if (pathname === "/login" || pathname === "/api/login" || pathname === "/api/mcp") return NextResponse.next();
  const ok = await verifySession(req.cookies.get(COOKIE)?.value);
  if (ok) return NextResponse.next();
  if (pathname.startsWith("/api/")) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const url = req.nextUrl.clone();
  url.pathname = "/login";
  url.search = "";
  return NextResponse.redirect(url);
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico|icon.svg).*)"] };
