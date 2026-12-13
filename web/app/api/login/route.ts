import { NextRequest, NextResponse } from "next/server";
import { COOKIE, cookieMaxAge, makeSession } from "@/lib/auth";
import { verifyLogin } from "@/lib/password";
import { sessionGen } from "@/lib/session";
import { clientIp, throttle } from "@/lib/throttle";

const limit = throttle("login");

export async function POST(req: NextRequest) {
  const ip = clientIp(req);
  if (limit.blocked(ip)) {
    return NextResponse.json({ error: "Too many attempts. Try again in a few minutes." }, { status: 429 });
  }
  const body = await req.json().catch(() => ({}));
  const ok = await verifyLogin(String(body.username || ""), String(body.password || ""));
  if (!ok) {
    limit.fail(ip);
    return NextResponse.json({ error: "Wrong username or password." }, { status: 401 });
  }
  limit.ok(ip);
  const res = NextResponse.json({ ok: true });
  const https = req.headers.get("x-forwarded-proto") === "https" || req.nextUrl.protocol === "https:";
  res.cookies.set(COOKIE, await makeSession(String(body.username), await sessionGen()), {
    httpOnly: true, sameSite: "lax", secure: https, path: "/", maxAge: cookieMaxAge,
  });
  return res;
}
