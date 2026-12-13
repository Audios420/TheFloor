import { NextRequest, NextResponse } from "next/server";
import { MIN_LENGTH, setPassword, verifyCurrent } from "@/lib/password";
import { currentUser } from "@/lib/users";

// Same throttle as the login: 10 wrong current passwords per IP per 15 minutes.
const fails = new Map<string, { n: number; t: number }>();
const WINDOW = 15 * 60 * 1000;

export async function POST(req: NextRequest) {
  const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "local";
  const f = fails.get(ip);
  if (f && Date.now() - f.t < WINDOW && f.n >= 10) {
    return NextResponse.json({ error: "Too many attempts. Try again in a few minutes." }, { status: 429 });
  }
  const body = await req.json().catch(() => ({}));
  const current = String(body.current || ""), next = String(body.next || "");
  if (next.length < MIN_LENGTH) {
    return NextResponse.json({ error: `Use at least ${MIN_LENGTH} characters.` }, { status: 400 });
  }
  if (next.length > 200) return NextResponse.json({ error: "That password is too long." }, { status: 400 });
  // 403, not 401: a 401 sends the app to the login page.
  const me = await currentUser();
  if (!(await verifyCurrent(me.id, me.username, current))) {
    const cur = f && Date.now() - f.t < WINDOW ? f : { n: 0, t: Date.now() };
    cur.n += 1;
    fails.set(ip, cur);
    return NextResponse.json({ error: "Current password is wrong." }, { status: 403 });
  }
  fails.delete(ip);
  await setPassword(me.id, next);
  return NextResponse.json({ ok: true });
}
