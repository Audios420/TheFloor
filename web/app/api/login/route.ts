import { NextRequest, NextResponse } from "next/server";
import { COOKIE, cookieMaxAge, makeSession } from "@/lib/auth";
import { verifyLogin } from "@/lib/password";
import { clientIp, throttle } from "@/lib/throttle";
import { findUser } from "@/lib/users";

const limit = throttle("login");

export async function POST(req: NextRequest) {
  const ip = clientIp(req);
  if (limit.blocked(ip)) {
    return NextResponse.json({ error: "Too many attempts. Try again in a few minutes." }, { status: 429 });
  }
  const body = await req.json().catch(() => ({}));
  const user = await verifyLogin(String(body.username || "").trim(), String(body.password || ""));
  if (!user) {
    limit.fail(ip);
    return NextResponse.json({ error: "Wrong username or password." }, { status: 401 });
  }
  limit.ok(ip);
  const gen = (await findUser(user))?.session_gen ?? 0;
  const res = NextResponse.json({ ok: true });
  const https = req.headers.get("x-forwarded-proto") === "https" || req.nextUrl.protocol === "https:";
  res.cookies.set(COOKIE, await makeSession(user, gen), {
    httpOnly: true, sameSite: "lax", secure: https, path: "/", maxAge: cookieMaxAge,
  });
  return res;
}
