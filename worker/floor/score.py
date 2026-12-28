"""Floor Score (beta), the same rules as web/lib/v2/score.ts, for alerts. Keep the two in step.

One 1-99 rating per bullish buy (shares or calls), from signals already stored. Context flags (trade_flags) are NOT
inputs. Sells and bought puts get None.
"""
from __future__ import annotations

from .signals import top_trader_ids

WEIGHT = {"cluster": 22, "top_trader": 22, "size": 10, "first_position": 8, "direct": 8, "committee": 10,
          "fast_filer": 8, "ran_up": -12}
BASE = 28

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
SELECT DISTINCT ticker FROM anchor WHERE n >= 3
"""


class Scorer:
    def __init__(self, c):
        self.clusters = {r["ticker"] for r in c.execute(CLUSTER_SQL)}
        self.top = top_trader_ids(c)

    def score(self, t: dict) -> tuple[int | None, list[str]]:
        """t needs member_id, ticker, type, option_kind, unusual, committee_hit, chg_disc."""
        if t["type"] != "buy" or t.get("option_kind") == "put":
            return None, []
        reasons: set[str] = set()
        if t.get("ticker") and t["ticker"] in self.clusters:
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
