import { NextRequest, NextResponse } from "next/server";
import { one } from "@/lib/db";
import { analyze, cached, friendlyError, keyStatus } from "@/lib/ai";

export const dynamic = "force-dynamic";

// One run per member at a time, so a double tap doesn't pay twice.
const running = new Map<number, Promise<unknown>>();

async function member(slug: string) {
  return one<{ id: number; full_name: string; party: string; state: string; chamber: string; district: number | null; in_office: boolean }>(
    `SELECT id, full_name, party, state, chamber, district, in_office FROM members WHERE slug = $1`, [slug]);
}

/** The cached analysis (free), plus whether a key is set. */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const m = await member((await params).slug);
  if (!m) return NextResponse.json({ error: "Member not found" }, { status: 404 });
  const [c, key] = await Promise.all([cached(m.id), keyStatus()]);
  return NextResponse.json({ cached: c, key_configured: key.configured, running: running.has(m.id) });
}

/** Runs a new analysis with Claude (costs API credits) and caches it. */
export async function POST(_req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const m = await member((await params).slug);
  if (!m) return NextResponse.json({ error: "Member not found" }, { status: 404 });
  let p = running.get(m.id);
  if (!p) {
    p = analyze(m).finally(() => running.delete(m.id));
    running.set(m.id, p);
  }
  try {
    await p;
  } catch (e) {
    // 400, not 401: a 401 sends the app to the login page.
    return NextResponse.json({ error: friendlyError(e) }, { status: 400 });
  }
  return NextResponse.json({ cached: await cached(m.id), key_configured: true, running: false });
}
