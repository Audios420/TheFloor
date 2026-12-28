// A cheap "anything new?" for the v2 screens (components/v2/live.tsx usePulse), for any signed-in user.
// GET ?since=<cursor> answers the newest disclosed trade, how many trades sit above the cursor, whether a sync is
// running with a plain stage line, and when the last sync finished. Two index-only queries, cached in memory for 15 s
// and shared between requests, so open tabs cost the database almost nothing. No owner-only detail (progress counts,
// sources, errors) is given here; that stays in /api/sync.
import { NextRequest, NextResponse } from "next/server";
import { one } from "@/lib/db";
import { COUNT_CAP, cursorOf, parseCursor, stageLine, ttlCache } from "@/lib/v2/pulseCore";

export const dynamic = "force-dynamic";

const TTL = 15_000;

interface Base {
  newest: { id: number; disclosure_date: string; cursor: string } | null;
  sync: { running: boolean; line: string | null; last_finished: string | null };
}

const base = ttlCache<Base>(TTL, 1);
const counts = ttlCache<number>(TTL, 200);

async function loadBase(): Promise<Base> {
  const r = await one<{ id: number | null; d: string | null; running: boolean; stage: string | null; last: Date | null }>(
    `SELECT t.id, t.d,
            EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND objid = 777 AND granted) AS running,
            (SELECT stage FROM sync_runs WHERE finished_at IS NULL ORDER BY id DESC LIMIT 1) AS stage,
            (SELECT finished_at FROM sync_runs WHERE status = 'ok' ORDER BY id DESC LIMIT 1) AS last
     FROM (SELECT 1) one
     LEFT JOIN LATERAL (SELECT id, disclosure_date AS d FROM trades WHERE disclosure_date IS NOT NULL
                        ORDER BY disclosure_date DESC, id DESC LIMIT 1) t ON true`);
  const running = !!r?.running;
  return {
    newest: r?.id && r.d ? { id: Number(r.id), disclosure_date: r.d, cursor: cursorOf(r.d, Number(r.id)) } : null,
    sync: { running, line: running ? stageLine(r?.stage) : null, last_finished: r?.last ? new Date(r.last).toISOString() : null },
  };
}

async function loadCount(date: string, id: number): Promise<number> {
  const r = await one<{ n: number }>(
    `SELECT count(*)::int AS n FROM (SELECT 1 FROM trades WHERE disclosure_date IS NOT NULL
       AND (disclosure_date, id) > ($1::date, $2::bigint) LIMIT ${COUNT_CAP}) x`, [date, id]);
  return r?.n ?? 0;
}

export async function GET(req: NextRequest) {
  const now = Date.now();
  const b = await base.get("base", now, loadBase);
  const since = parseCursor(req.nextUrl.searchParams.get("since"));
  let newCount: number | null = null;
  if (since && b.newest) {
    const key = cursorOf(since.date, since.id);
    // Nearly every tab asks with the newest cursor itself: nothing above it, no query.
    newCount = key === b.newest.cursor ? 0 : await counts.get(key, now, () => loadCount(since.date, since.id));
  }
  return NextResponse.json(
    { ...b, since: since ? cursorOf(since.date, since.id) : null, new_count: newCount, checked_at: new Date(now).toISOString() },
    { headers: { "Cache-Control": "private, no-store" } });
}
