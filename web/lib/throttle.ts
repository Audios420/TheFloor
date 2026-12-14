// Failed-attempt throttle for the login and Change password forms: 10 failures per client per 15 minutes,
// and 50 in total per 15 minutes so many addresses can't share the work. In memory (resets on deploy).
import type { NextRequest } from "next/server";

const WINDOW = 15 * 60 * 1000;
const PER_CLIENT = 10;
const TOTAL = 50;

/**
 * The client address as the proxy in front of us saw it. The edge proxy appends the address it received the request from
 * to X-Forwarded-For, so the LAST entry is the one a client can't fake (the first entry is whatever the client sent).
 */
export function clientIp(req: NextRequest): string {
  const parts = (req.headers.get("x-forwarded-for") || "").split(",").map((s) => s.trim()).filter(Boolean);
  return parts[parts.length - 1] || req.headers.get("x-real-ip") || "local";
}

export function throttle(name: string) {
  const fails = new Map<string, { n: number; t: number }>();
  let total = { n: 0, t: Date.now() };
  const live = (x: { t: number }) => Date.now() - x.t < WINDOW;
  return {
    blocked(ip: string): boolean {
      const f = fails.get(ip);
      return (!!f && live(f) && f.n >= PER_CLIENT) || (live(total) && total.n >= TOTAL);
    },
    fail(ip: string) {
      const f = fails.get(ip);
      const cur = f && live(f) ? f : { n: 0, t: Date.now() };
      cur.n += 1;
      fails.set(ip, cur);
      if (!live(total)) total = { n: 0, t: Date.now() };
      total.n += 1;
      if (fails.size > 5000) fails.clear();
      if (total.n === TOTAL) console.warn(`[${name}] ${TOTAL} failed attempts in 15 minutes; pausing all attempts`);
    },
    ok(ip: string) { fails.delete(ip); },
  };
}
