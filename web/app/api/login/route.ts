import { NextRequest, NextResponse } from "next/server";
import { COOKIE, cookieMaxAge, makeSession } from "@/lib/auth";
import { verifyLogin } from "@/lib/password";

// Simple in-memory throttle: 10 failed attempts per IP per 15 minutes.
const fails = new Map<string, { n: number; t: number }>();
const WINDOW = 15 * 60 * 1000;

export async function POST(req: NextRequest) {
  const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "local";
  const f = fails.get(ip);
  if (f && Date.now() - f.t < WINDOW && f.n >= 10) {
    return NextResponse.json({ error: "Too many attempts. Try again in a few minutes." }, { status: 429 });
  }
  const body = await req.json().catch(() => ({}));
  const ok = await verifyLogin(String(body.username || ""), String(body.password || ""));
  if (!ok) {
    const cur = f && Date.now() - f.t < WINDOW ? f : { n: 0, t: Date.now() };
    cur.n += 1;
    fails.set(ip, cur);
    return NextResponse.json({ error: "Wrong username or password." }, { status: 401 });
  }
  fails.delete(ip);
  const res = NextResponse.json({ ok: true });
  const https = req.headers.get("x-forwarded-proto") === "https" || req.nextUrl.protocol === "https:";
  res.cookies.set(COOKIE, await makeSession(String(body.username)), {
    httpOnly: true, sameSite: "lax", secure: https, path: "/", maxAge: cookieMaxAge,
  });
  return res;
}
