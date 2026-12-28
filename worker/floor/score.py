"""Floor Score (beta), the same rules as web/lib/v2/score.ts, for alerts. Keep the two in step.

One 1-99 rating per bullish buy (shares or calls), from signals already stored. Context flags (trade_flags) are NOT
inputs. Sells and bought puts get None.
"""
from __future__ import annotations

from datetime import timedelta

from .signals import top_trader_ids

WEIGHT = {"cluster": 22, "top_trader": 22, "size": 10, "first_position": 8, "direct": 8, "committee": 10,
          "fast_filer": 8, "ran_up": -12}
BASE = 28
# Same as MAX_LAG_DAYS and CLUSTER_SLACK_DAYS in web/lib/v2/score.ts: a buy filed more than 90 days after the trade gets
# no score (it shows as a late filing), and a buy is part of a cluster only when traded within 30 days of its buys.
MAX_LAG_DAYS = 90
CLUSTER_SLACK_DAYS = 30

# Same as clusterBuys(3, 60, ...) in web/lib/analysis.ts: tickers with a buy disclosed in the last 60 days where 3+
# members bought within one 30-day window.
CLUSTER_SQL = """
WITH recent AS (
  SELECT DISTINCT ticker FROM trades
  WHERE type = 'buy' AND option_kind IS DISTINCT FROM 'put' AND ticker IS NOT NULL AND disclosure_date >= current_date - 60
),
anchor AS (
  SELECT t.ticker, t.trade_date, count(DISTINCT o.member_id) AS n
  FROM trades t JOIN recent r ON r.ticker = t.ticker
  JOIN trades o ON o.ticker = t.ticker AND o.type = 'buy' AND o.option_kind IS DISTINCT FROM 'put'
       AND o.trade_date BETWEEN t.trade_date AND t.trade_date + 30
  WHERE t.type = 'buy' AND t.option_kind IS DISTINCT FROM 'put' AND t.trade_date >= current_date - 150
  GROUP BY t.ticker, t.trade_date
)
SELECT DISTINCT ON (a.ticker) a.ticker, a.trade_date AS start,
       (SELECT min(o.trade_date) FROM trades o WHERE o.ticker = a.ticker AND o.type = 'buy' AND o.option_kind IS DISTINCT FROM 'put'
          AND o.trade_date BETWEEN a.trade_date AND a.trade_date + 30) AS first,
       (SELECT max(o.trade_date) FROM trades o WHERE o.ticker = a.ticker AND o.type = 'buy' AND o.option_kind IS DISTINCT FROM 'put'
          AND o.trade_date BETWEEN a.trade_date AND a.trade_date + 30) AS last
FROM anchor a WHERE a.n >= 3 ORDER BY a.ticker, a.n DESC, a.trade_date DESC
"""


class Scorer:
    def __init__(self, c):
        self.clusters = {r["ticker"]: (r["first"], r["last"]) for r in c.execute(CLUSTER_SQL)}
        self.top = top_trader_ids(c)

    def score(self, t: dict) -> tuple[int | None, list[str]]:
        """t needs member_id, ticker, type, option_kind, unusual, committee_hit, chg_disc; trade_date and disclosure_date
        (dates) turn on the filing-lag and cluster-window checks."""
        if t["type"] != "buy" or t.get("option_kind") == "put":
            return None, []
        td, dd = t.get("trade_date"), t.get("disclosure_date")
        if td and dd and (dd - td).days > MAX_LAG_DAYS:
            return None, []
        reasons: set[str] = set()
        window = self.clusters.get(t.get("ticker")) if t.get("ticker") else None
        if window and (not td or window[0] - timedelta(days=CLUSTER_SLACK_DAYS) <= td <= window[1] + timedelta(days=CLUSTER_SLACK_DAYS)):
            reasons.add("cluster")
        if t["member_id"] in self.top:
            reasons.add("top_trader")
        for u in t.get("unusual") or []:
            if u in WEIGHT:
                reasons.add(u)
        if t.get("committee_hit"):
            reasons.add("committee")
        if t.get("chg_disc") is not None and float(t["chg_disc"]) > 15:
            reasons.add("ran_up")
        s = BASE + sum(WEIGHT[r] for r in reasons)
        return max(1, min(99, round(s))), sorted(reasons)
