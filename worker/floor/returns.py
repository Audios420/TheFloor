"""Per-trade price moves, stored on each trade so pages and sorts don't recompute them.

* chg_trade: % from the first close on/after the TRADE date to the latest close (what the member got).
* chg_disc:  % from the first close on/after the DISCLOSURE date to the latest close (what a follower could get).
* spy_disc:  SPY over the same span as chg_disc, so chg_disc - spy_disc is the follower's excess return.

The first close has to be within a week of the date (analytics.MAX_ENTRY_GAP_DAYS). A trade from before the stored
price history gets no figure, rather than the move from the first stored close (which gave every old trade in a stock
the same number).

Options get none (the underlying's move isn't the option's). Refreshed after every price update and at container start.
"""
from __future__ import annotations

from .analytics import MAX_ENTRY_GAP_DAYS
from .prices import BENCHMARK

REFRESH_SQL = """
WITH last AS (
  SELECT DISTINCT ON (ticker) ticker, close FROM prices ORDER BY ticker, d DESC
), x AS (
  SELECT t.id,
         CASE WHEN p0.close > 0 THEN round(((l.close / p0.close - 1) * 100)::numeric, 2) END AS chg_trade,
         CASE WHEN pd.close > 0 THEN round(((l.close / pd.close - 1) * 100)::numeric, 2) END AS chg_disc,
         CASE WHEN sd.close > 0 AND pd.close > 0 THEN round(((s1.close / sd.close - 1) * 100)::numeric, 2) END AS spy_disc
  FROM trades t
  JOIN last l ON l.ticker = t.ticker
  CROSS JOIN (SELECT close FROM last WHERE ticker = %(spy)s) s1
  LEFT JOIN LATERAL (SELECT close FROM prices WHERE ticker = t.ticker AND d >= t.trade_date AND d <= t.trade_date + %(gap)s ORDER BY d LIMIT 1) p0
    ON t.trade_date IS NOT NULL
  LEFT JOIN LATERAL (SELECT close FROM prices WHERE ticker = t.ticker AND d >= t.disclosure_date AND d <= t.disclosure_date + %(gap)s ORDER BY d LIMIT 1) pd
    ON t.disclosure_date IS NOT NULL
  LEFT JOIN LATERAL (SELECT close FROM prices WHERE ticker = %(spy)s AND d >= t.disclosure_date AND d <= t.disclosure_date + %(gap)s ORDER BY d LIMIT 1) sd
    ON t.disclosure_date IS NOT NULL
  WHERE t.ticker IS NOT NULL AND t.option_kind IS NULL
)
UPDATE trades t SET chg_trade = x.chg_trade, chg_disc = x.chg_disc, spy_disc = x.spy_disc
FROM x
WHERE t.id = x.id
  AND (t.chg_trade IS DISTINCT FROM x.chg_trade OR t.chg_disc IS DISTINCT FROM x.chg_disc
       OR t.spy_disc IS DISTINCT FROM x.spy_disc)
"""


def refresh(c) -> int:
    """Recompute stored price moves for every trade with a ticker. Returns the number of rows changed."""
    n = c.execute(REFRESH_SQL, {"spy": BENCHMARK, "gap": MAX_ENTRY_GAP_DAYS}).rowcount
    # A ticker that lost its prices (or was re-matched away) keeps no stale numbers.
    n += c.execute("""UPDATE trades SET chg_trade = NULL, chg_disc = NULL, spy_disc = NULL
                      WHERE (chg_trade IS NOT NULL OR chg_disc IS NOT NULL OR spy_disc IS NOT NULL)
                        AND (ticker IS NULL OR option_kind IS NOT NULL OR NOT EXISTS (SELECT 1 FROM prices p WHERE p.ticker = trades.ticker))""").rowcount
    return n
