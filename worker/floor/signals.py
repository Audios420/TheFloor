"""Screening signals stored for the Signals screen and alerts. Estimates from disclosed ranges; not investment advice.

Unusual-trade flags, for buys (shares or calls, never a bought put) disclosed in the last FLAG_DAYS:

* size:           amount midpoint >= 3x the member's median trade midpoint over the prior 24 months (5+ prior trades)
* first_position: the member's first buy of that ticker in our data (since 2024)
* direct:         owned by the member themself (not spouse/dependent), a single stock (not a fund, ETF or option)
* fast_filer:     disclosed within 10 days of the trade
* top_trader:     the member is in the top 20% by shrunk 90-day score (floor/track.py, ranked members only)
* committee:      the stock's sector is one a committee the member sits on oversees
"""
from __future__ import annotations

from .track import MIN_RANKED

FLAG_DAYS = 180
TOP_SHARE = 0.2

TOP_TRADERS_SQL = """
  SELECT member_id FROM (
    SELECT member_id, percent_rank() OVER (ORDER BY shrunk) AS pr
    FROM member_track_record WHERE horizon = 90 AND n >= %(min_ranked)s AND shrunk IS NOT NULL
  ) x WHERE pr >= 1 - %(top)s
"""

FLAGS_SQL = """
WITH top AS (""" + TOP_TRADERS_SQL + """),
cand AS (
  SELECT t.id, t.member_id, t.ticker, t.trade_date, t.owner, t.asset_type, t.option_kind, t.filing_lag_days,
         (coalesce(t.amount_low, 0) + coalesce(t.amount_high, t.amount_low, 0)) / 2.0 AS mid
  FROM trades t
  WHERE t.type = 'buy' AND t.option_kind IS DISTINCT FROM 'put' AND t.disclosure_date >= current_date - %(days)s
),
flags AS (
  SELECT c.id, array_remove(ARRAY[
    CASE WHEN med.n >= 5 AND med.m > 0 AND c.mid >= 3 * med.m THEN 'size' END,
    CASE WHEN c.ticker IS NOT NULL AND c.trade_date IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM trades o WHERE o.member_id = c.member_id AND o.ticker = c.ticker AND o.type = 'buy'
             AND o.id <> c.id AND (o.trade_date < c.trade_date OR (o.trade_date = c.trade_date AND o.id < c.id)))
         THEN 'first_position' END,
    CASE WHEN c.owner = 'Self' AND c.asset_type = 'Stock' AND c.option_kind IS NULL AND c.ticker IS NOT NULL THEN 'direct' END,
    CASE WHEN c.filing_lag_days IS NOT NULL AND c.filing_lag_days <= 10 THEN 'fast_filer' END,
    CASE WHEN c.member_id IN (SELECT member_id FROM top) THEN 'top_trader' END,
    CASE WHEN EXISTS (SELECT 1 FROM securities s JOIN member_committees mc ON mc.member_id = c.member_id
                      JOIN committees cm ON cm.id = mc.committee_id
                      WHERE s.ticker = c.ticker AND s.sector IS NOT NULL AND s.sector = ANY(cm.sectors)) THEN 'committee' END
  ]::text[], NULL) AS reasons
  FROM cand c
  LEFT JOIN LATERAL (
    SELECT count(*) AS n,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY (coalesce(o.amount_low, 0) + coalesce(o.amount_high, o.amount_low, 0)) / 2.0) AS m
    FROM trades o
    WHERE o.member_id = c.member_id AND o.trade_date < c.trade_date AND o.trade_date >= c.trade_date - interval '24 months'
  ) med ON c.trade_date IS NOT NULL
)
UPDATE trades t SET unusual = nullif(f.reasons, '{}')
FROM flags f
WHERE t.id = f.id AND t.unusual IS DISTINCT FROM nullif(f.reasons, '{}')
"""


def top_trader_ids(c) -> set[int]:
    return {r["member_id"] for r in c.execute(TOP_TRADERS_SQL, {"min_ranked": MIN_RANKED, "top": TOP_SHARE})}


def compute_unusual(c) -> int:
    """Refresh trades.unusual for recent buys and clear it on older ones. Returns the rows changed."""
    n = c.execute(FLAGS_SQL, {"min_ranked": MIN_RANKED, "top": TOP_SHARE, "days": FLAG_DAYS}).rowcount
    n += c.execute("""UPDATE trades SET unusual = NULL WHERE unusual IS NOT NULL
                      AND NOT (type = 'buy' AND option_kind IS DISTINCT FROM 'put' AND disclosure_date >= current_date - %s)""",
                   (FLAG_DAYS,)).rowcount
    return n


def cluster_members(c, ticker: str, trade_date, exclude_member: int) -> int:
    """Distinct OTHER members with a bullish buy of `ticker` in the 30 days before or after `trade_date` (the busier side)."""
    r = c.execute("""
        SELECT count(DISTINCT member_id) FILTER (WHERE trade_date BETWEEN %(d)s::date - 30 AND %(d)s) AS before,
               count(DISTINCT member_id) FILTER (WHERE trade_date BETWEEN %(d)s AND %(d)s::date + 30) AS after
        FROM trades WHERE ticker = %(t)s AND type = 'buy' AND option_kind IS DISTINCT FROM 'put' AND member_id <> %(m)s""",
                  {"t": ticker, "d": trade_date, "m": exclude_member}).fetchone()
    return max(r["before"], r["after"])
