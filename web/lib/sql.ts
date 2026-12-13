// Shared SQL fragments.

/** Price change (%) from the first close on/after the trade date to the latest close. */
export const CHG_SQL = `
  CASE WHEN p0.close > 0 AND p1.close IS NOT NULL THEN round(((p1.close / p0.close - 1) * 100)::numeric, 2) END AS chg`;

export const PRICE_JOINS = `
  LEFT JOIN LATERAL (SELECT close FROM prices WHERE ticker = t.ticker AND d >= t.trade_date ORDER BY d LIMIT 1) p0 ON t.ticker IS NOT NULL AND t.trade_date IS NOT NULL
  LEFT JOIN LATERAL (SELECT close FROM prices WHERE ticker = t.ticker ORDER BY d DESC LIMIT 1) p1 ON t.ticker IS NOT NULL`;

export const TRADE_COLS = `
  t.id, t.ticker, t.asset, t.type, t.owner, t.amount_low, t.amount_high, t.trade_date, t.disclosure_date,
  t.filing_lag_days, t.source_url, t.source, m.slug, m.full_name, m.party, m.state, m.chamber, s.name AS company`;
