import { NextRequest, NextResponse } from "next/server";
import { q } from "@/lib/db";

export const dynamic = "force-dynamic";

const ORDER: Record<string, string> = {
  ret: "s.est_return DESC NULLS LAST",
  active: "s.trades DESC, s.last_filed DESC NULLS LAST",
  latest: "s.last_filed DESC NULLS LAST, s.trades DESC",
  big: "s.biggest_low DESC NULLS LAST, s.biggest_high DESC NULLS LAST",
};
const FILTER: Record<string, string> = {
  ret: "s.est_return IS NOT NULL",
  active: "s.trades > 0",
  latest: "s.last_filed IS NOT NULL",
  big: "s.biggest_low IS NOT NULL",
};

export async function GET(req: NextRequest) {
  const tab = req.nextUrl.searchParams.get("tab") || "ret";
  const p = req.nextUrl.searchParams.get("p") === "3M" ? "3M" : "1Y";
  if (!ORDER[tab]) return NextResponse.json({ error: "bad tab" }, { status: 400 });
  const rows = await q(`
    SELECT m.slug, m.full_name, m.party, m.state, m.chamber, s.est_return, s.spy_return, s.trades, s.last_filed,
           s.biggest_low, s.biggest_high, s.avg_lag
    FROM member_stats s JOIN members m ON m.id = s.member_id
    WHERE s.period = $1 AND ${FILTER[tab]}
    ORDER BY ${ORDER[tab]} LIMIT 100`, [p]);
  return NextResponse.json({ rows });
}
