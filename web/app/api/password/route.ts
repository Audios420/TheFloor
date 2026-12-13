import { NextRequest, NextResponse } from "next/server";
import { COOKIE, cookieMaxAge, makeSession } from "@/lib/auth";
import { MIN_LENGTH, setPassword, verifyCurrent } from "@/lib/password";
import { bumpSessionGen } from "@/lib/session";
import { clientIp, throttle } from "@/lib/throttle";

// Same throttle as the login.
const limit = throttle("password");

export async function POST(req: NextRequest) {
  const ip = clientIp(req);
  if (limit.blocked(ip)) {
    return NextResponse.json({ error: "Too many attempts. Try again in a few minutes." }, { status: 429 });
  }
  const body = await req.json().catch(() => ({}));
  const current = String(body.current || ""), next = String(body.next || "");
  if (next.length < MIN_LENGTH) {
    return NextResponse.json({ error: `Use at least ${MIN_LENGTH} characters.` }, { status: 400 });
  }
  if (next.length > 200) return NextResponse.json({ error: "That password is too long." }, { status: 400 });
  // 403, not 401: a 401 sends the app to the login page.
  if (!(await verifyCurrent(current))) {
    limit.fail(ip);
    return NextResponse.json({ error: "Current password is wrong." }, { status: 403 });
  }
  limit.ok(ip);
  await setPassword(next);
  // Sign out every other device; this one gets a fresh cookie and stays signed in.
  const gen = await bumpSessionGen();
  const res = NextResponse.json({ ok: true, signed_out_others: true });
  const https = req.headers.get("x-forwarded-proto") === "https" || req.nextUrl.protocol === "https:";
  res.cookies.set(COOKIE, await makeSession(process.env.APP_USERNAME || "admin", gen), {
    httpOnly: true, sameSite: "lax", secure: https, path: "/", maxAge: cookieMaxAge,
  });
  return res;
}
