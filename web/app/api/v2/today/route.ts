import { NextResponse } from "next/server";
import { q } from "@/lib/db";
import { CHG_SQL, TRADE_COLS } from "@/lib/sql";
import { clusters } from "@/lib/signals";
import { seats } from "@/lib/v2/chamber";
import { scoreAll, scoreContext } from "@/lib/v2/score";
import { attachFlags } from "@/lib/v2/flags";

export const dynamic = "force-dynamic";

/** Everything the Today screen shows, in one request. */
export async function GET() {
  const [chamber, recent, tape, cl, ctx] = await Promise.all([
    seats(7),
    q(`SELECT ${TRADE_COLS}, ${CHG_SQL}, t.member_id FROM trades t JOIN members m ON m.id = t.member_id
       LEFT JOIN securities s ON s.ticker = t.ticker
       WHERE t.disclosure_date >= current_date - 21 AND t.type = 'buy'
       ORDER BY t.disclosure_date DESC, t.id DESC LIMIT 1500`),
    q(`SELECT t.id, t.ticker, t.type, t.amount_low, t.amount_high, t.option_kind FROM trades t
       WHERE t.ticker IS NOT NULL AND t.disclosure_date IS NOT NULL ORDER BY t.disclosure_date DESC, t.id DESC LIMIT 16`),
    clusters(20),
    scoreContext(),
  ]);
  const worth = scoreAll(recent as any[], ctx)
    .filter((r) => r.floor_score !== null)
    .sort((a, b) => (b.floor_score! - a.floor_score!) || String(b.disclosure_date).localeCompare(String(a.disclosure_date)))
    .slice(0, 3);
  const weekAgo = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
  const lit = chamber.filter((s) => s.trades7 > 0);
  return NextResponse.json({
    chamber,
    stats: {
      trades: lit.reduce((n, s) => n + s.trades7, 0),
      members: lit.length,
      new_clusters: cl.filter((c: any) => String(c.latest_disclosure) >= weekAgo).length,
    },
    worth: await attachFlags(worth),
    clusters: cl.slice(0, 3),
    tape,
  });
}
