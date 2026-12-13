import { NextRequest, NextResponse } from "next/server";
import { q } from "@/lib/db";

export const dynamic = "force-dynamic";

const ORDER: Record<string, string> = {
  ret: "s.est_return DESC NULLS LAST",
  active: "s.trades DESC, s.last_filed DESC NULLS LAST",
  latest: "s.last_filed DESC NULLS LAST, s.trades DESC",
  big: "s.biggest_low DESC NULLS LAST, s.biggest_high DESC NULLS LAST",
};
/** Best returns needs a few trades in the window, so one lucky trade doesn't top the list. */
const MIN_TRADES = 5;
const FILTER: Record<string, string> = {
  ret: `s.est_return IS NOT NULL AND s.trades >= ${MIN_TRADES}`,
  active: "s.trades > 0",
  latest: "s.last_filed IS NOT NULL",
  big: "s.biggest_low IS NOT NULL",
};

export async function GET(req: NextRequest) {
  const tab = req.nextUrl.searchParams.get("tab") || "ret";
  const p = req.nextUrl.searchParams.get("p") === "3M" ? "3M" : "1Y";
  // entry=disc ranks by what a follower could have earned (entering on disclosure dates).
  const disc = req.nextUrl.searchParams.get("entry") === "disc";
  if (!ORDER[tab]) return NextResponse.json({ error: "bad tab" }, { status: 400 });
  const rows = await q(`
    SELECT m.slug, m.full_name, m.party, m.state, m.chamber,
           ${disc ? "s.est_return_disc AS est_return, s.spy_return_disc AS spy_return" : "s.est_return, s.spy_return"},
           s.trades, s.last_filed,
           s.biggest_low, s.biggest_high, s.avg_lag
    FROM member_stats s JOIN members m ON m.id = s.member_id
    WHERE s.period = $1 AND ${disc ? FILTER[tab].replace("est_return", "est_return_disc") : FILTER[tab]}
    ORDER BY ${disc ? ORDER[tab].replace("est_return", "est_return_disc") : ORDER[tab]} LIMIT 100`, [p]);
  return NextResponse.json({ rows });
}
