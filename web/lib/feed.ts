// The Feed query, shared by /api/feed (pages of 30) and /api/feed/export (CSV).
import { q } from "./db";
import { CHG_SQL, COMMITTEE_HIT_SQL, TRADE_COLS } from "./sql";
import { FLAGGED_SQL } from "./v2/flags";

/** Feed sort orders. Each ends in a unique key (id) so paging with OFFSET stays stable. */
export const ORDER: Record<string, string> = {
  new: "disclosure_date DESC, id DESC",
  // OCR can misread a year, so a trade date in the future never jumps to the top.
  traded: "CASE WHEN trade_date <= current_date THEN trade_date END DESC NULLS LAST, id DESC",
  size: "coalesce(amount_high, amount_low) DESC NULLS LAST, amount_low DESC NULLS LAST, disclosure_date DESC, id DESC",
  // What a follower could have earned: from the disclosure date.
  gain: "chg_disc DESC NULLS LAST, disclosure_date DESC, id DESC",
  loss: "chg_disc ASC NULLS LAST, disclosure_date DESC, id DESC",
  // What the member got: from the trade date.
  gain_trade: "chg DESC NULLS LAST, disclosure_date DESC, id DESC",
  loss_trade: "chg ASC NULLS LAST, disclosure_date DESC, id DESC",
  active: "member_trades DESC NULLS LAST, slug, disclosure_date DESC, id DESC",
  roi: "member_ret DESC NULLS LAST, slug, disclosure_date DESC, id DESC",
  late: "filing_lag_days DESC NULLS LAST, disclosure_date DESC, id DESC",
};

export const isSort = (s: string) => Object.hasOwn(ORDER, s);

export async function feedRows(opts: { f: string; sort: string; query: string; limit: number; offset: number; since?: string; buys?: boolean }) {
  const { f, sort, query, limit, offset } = opts;
  const where: string[] = ["t.disclosure_date IS NOT NULL"];
  const params: unknown[] = [];
  if (f === "buy") where.push("t.type = 'buy'");
  if (f === "sell") where.push("t.type = 'sell'");
  if (f === "senate") where.push("m.chamber = 'Senate'");
  if (f === "house") where.push("m.chamber = 'House'");
  if (f === "big") where.push("t.amount_low > 50000");
  if (f === "committee") where.push(COMMITTEE_HIT_SQL);
  // A spouse's, joint or child's account (the STOCK Act covers all three).
  if (f === "family") where.push("t.owner IN ('Spouse', 'Joint', 'Dependent')");
  if (f === "flagged") where.push(FLAGGED_SQL);
  if (sort === "gain" || sort === "loss") where.push("t.chg_disc IS NOT NULL");
  if (sort === "gain_trade" || sort === "loss_trade") where.push("t.chg_trade IS NOT NULL");
  if (opts.buys) where.push("t.type = 'buy'");
  if (opts.since) {
    params.push(opts.since);
    where.push(`t.disclosure_date >= $${params.length}::date`);
  }
  if (query) {
    params.push(query.toUpperCase(), "%" + query.toLowerCase() + "%");
    where.push(`(t.ticker = $${params.length - 1} OR lower(m.full_name) LIKE $${params.length} OR lower(coalesce(s.name, t.asset)) LIKE $${params.length})`);
  }
  params.push(limit, offset);
  // member_trades: the member's disclosed trades, all time. member_ret: their estimated 1-year return (member_stats).
  return q(`
    SELECT * FROM (
      SELECT ${TRADE_COLS}, ${CHG_SQL}, mc.n AS member_trades, ms.est_return AS member_ret
      FROM trades t JOIN members m ON m.id = t.member_id
      LEFT JOIN securities s ON s.ticker = t.ticker
      LEFT JOIN (SELECT member_id, count(*)::int AS n FROM trades WHERE disclosure_date IS NOT NULL GROUP BY member_id) mc
        ON mc.member_id = t.member_id
      LEFT JOIN member_stats ms ON ms.member_id = t.member_id AND ms.period = '1Y'
      WHERE ${where.join(" AND ")}
    ) x
    ORDER BY ${ORDER[sort]}
    LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
}
