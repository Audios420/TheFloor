// Shared SQL fragments.

/** The trade's sector (securities, alias `s`) is one a committee the member sits on oversees. */
export const COMMITTEE_HIT_SQL = `EXISTS (SELECT 1 FROM member_committees mc JOIN committees cm ON cm.id = mc.committee_id
  WHERE mc.member_id = t.member_id AND s.sector IS NOT NULL AND s.sector = ANY(cm.sectors))`;

/**
 * Stored price moves (worker floor/returns.py, refreshed after each price update):
 * chg = % since the trade date, chg_disc = % since the disclosure date, spy_disc = SPY over the chg_disc span.
 */
export const CHG_SQL = `t.chg_trade AS chg, t.chg_disc, t.spy_disc, ${COMMITTEE_HIT_SQL} AS committee_hit`;


export const TRADE_COLS = `
  t.id, t.filing_id, t.ticker, t.asset, t.type, t.owner, t.amount_low, t.amount_high, t.trade_date, t.disclosure_date,
  t.filing_lag_days, t.source_url, t.source, t.option_kind, t.option_strike, t.option_expiry, t.unusual, m.slug, m.full_name, m.party, m.state, m.chamber, s.name AS company`;

/** A buy that bets on the stock going up: shares or calls, never a bought put. Use with the trades alias `t`. */
export const bullishBuy = (a = "t") => `${a}.type = 'buy' AND ${a}.option_kind IS DISTINCT FROM 'put'`;
