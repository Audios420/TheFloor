import { NextResponse } from "next/server";
import { q } from "@/lib/db";
import { clusters } from "@/lib/signals";
import { seats } from "@/lib/v2/chamber";
import { topScores } from "@/lib/v2/topScores";
import { attachFlags } from "@/lib/v2/flags";

export const dynamic = "force-dynamic";

/** Everything the Today screen shows, in one request. */
export async function GET() {
  const [chamber, ranked, tape, cl] = await Promise.all([
    seats(7),
    topScores({ f: "all", days: 21 }),
    q(`SELECT t.id, t.ticker, t.type, t.amount_low, t.amount_high, t.option_kind FROM trades t
       WHERE t.ticker IS NOT NULL AND t.disclosure_date IS NOT NULL ORDER BY t.disclosure_date DESC, t.id DESC LIMIT 16`),
    clusters(20),
  ]);
  const worth = ranked.slice(0, 3);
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
