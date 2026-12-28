import { NextRequest, NextResponse } from "next/server";
import { analytics, one, q, userId } from "@/lib/db";
import { memberOwn, memberTrack } from "@/lib/signals";
import { CHG_SQL, TRADE_COLS } from "@/lib/sql";
import { FLAGGED_SQL, attachFlags } from "@/lib/v2/flags";

export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const m = await one(`SELECT id, slug, bioguide, full_name, party, state, district, chamber, in_office FROM members WHERE slug = $1`, [slug]);
  if (!m) return NextResponse.json({ error: "Member not found" }, { status: 404 });
  const uid = await userId();
  const [committees, follow, track, own, counts, family, flaggedRows] = await Promise.all([
    q(`SELECT c.id, c.name, mc.role, c.sectors FROM member_committees mc JOIN committees c ON c.id = mc.committee_id
       WHERE mc.member_id = $1 ORDER BY (mc.role IS NULL), c.name`, [m.id]),
    one(`SELECT bell FROM follows WHERE user_id = $1 AND member_id = $2`, [uid, m.id]),
    memberTrack(m.id),
    memberOwn(m.id),
    one(`SELECT count(*)::int AS trades, count(*) FILTER (WHERE type = 'buy')::int AS buys,
                count(*) FILTER (WHERE type = 'buy' AND ticker IS NOT NULL AND option_kind IS NULL)::int AS stock_buys,
                count(*) FILTER (WHERE type = 'buy' AND option_kind IS NOT NULL)::int AS option_buys,
                count(*) FILTER (WHERE type = 'buy' AND ticker IS NULL AND option_kind IS NULL)::int AS other_buys
         FROM trades WHERE member_id = $1`, [m.id]),
    // Whose account each trade was in: the member's own, a spouse's, joint, or a dependent child's.
    // vs_spy: average points ahead of the S&P 500 since disclosure, over stock buys with stored prices.
    q(`SELECT owner, count(*)::int AS trades, count(*) FILTER (WHERE type = 'buy')::int AS buys,
              count(*) FILTER (WHERE type = 'buy' AND ticker IS NOT NULL AND option_kind IS NULL)::int AS stock_buys,
              sum((coalesce(amount_low, 0) + coalesce(amount_high, amount_low, 0)) / 2.0)::float AS volume,
              count(*) FILTER (WHERE type = 'buy' AND option_kind IS NULL AND chg_disc IS NOT NULL AND spy_disc IS NOT NULL)::int AS measured,
              avg(chg_disc - spy_disc) FILTER (WHERE type = 'buy' AND option_kind IS NULL AND chg_disc IS NOT NULL AND spy_disc IS NOT NULL)::float AS vs_spy,
              max(disclosure_date) AS latest
       FROM trades WHERE member_id = $1 GROUP BY owner ORDER BY count(*) DESC`, [m.id]),
    q(`SELECT ${TRADE_COLS}, ${CHG_SQL} FROM trades t JOIN members m ON m.id = t.member_id
       LEFT JOIN securities s ON s.ticker = t.ticker
       WHERE t.member_id = $1 AND ${FLAGGED_SQL} ORDER BY t.disclosure_date DESC, t.id DESC LIMIT 10`, [m.id]),
  ]);
  const flagged = await attachFlags(flaggedRows);
  let profile = null, profile_error: string | undefined;
  try {
    profile = await analytics(`/member/${m.id}`);
  } catch (e) {
    profile_error = String(e);
  }
  return NextResponse.json({ ...m, committees, following: !!follow, bell: !!follow?.bell, track, own, counts, family, flagged, profile, profile_error });
}
