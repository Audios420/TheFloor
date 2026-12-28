// Congress money flow by sector, shared by /api/v2/flow and the MCP money_flow tool.
import { q } from "../db";

/**
 * Estimated stock buying minus selling (range midpoints) by trade date over the last `days` (30 or 90), beside each
 * sector's average stock move over the same days. Options are left out. Recent weeks fill in as filings arrive.
 */
export async function moneyFlow(days: 30 | 90) {
  return q(`
    WITH flow AS (
      SELECT coalesce(s.sector, 'Other') AS sector,
             coalesce(sum((coalesce(t.amount_low, 0) + coalesce(t.amount_high, t.amount_low, 0)) / 2.0) FILTER (WHERE t.type = 'buy'), 0)::float AS buys,
             coalesce(sum((coalesce(t.amount_low, 0) + coalesce(t.amount_high, t.amount_low, 0)) / 2.0) FILTER (WHERE t.type = 'sell'), 0)::float AS sells,
             count(*)::int AS trades, count(DISTINCT t.member_id)::int AS members
      FROM trades t JOIN securities s ON s.ticker = t.ticker
      WHERE t.trade_date > current_date - $1::int AND t.trade_date <= current_date
        AND t.option_kind IS NULL AND t.type IN ('buy', 'sell')
      GROUP BY 1
    ),
    ret AS (
      SELECT s.sector, avg(p1.close / nullif(p0.close, 0) * 100 - 100)::float AS ret, count(*)::int AS stocks
      FROM securities s
      JOIN LATERAL (SELECT close FROM prices WHERE ticker = s.ticker AND d <= current_date - $1::int ORDER BY d DESC LIMIT 1) p0 ON true
      JOIN LATERAL (SELECT close FROM prices WHERE ticker = s.ticker ORDER BY d DESC LIMIT 1) p1 ON true
      WHERE s.sector IS NOT NULL
      GROUP BY 1
    )
    SELECT f.sector, f.buys, f.sells, f.buys - f.sells AS net, f.trades, f.members, r.ret, r.stocks
    FROM flow f LEFT JOIN ret r ON r.sector = f.sector
    ORDER BY abs(f.buys - f.sells) DESC
    LIMIT 10`, [days]);
}
