"""Context flags: coincidences on a trade that are worth a look, stored in trade_flags.

These are NOT signals of insider knowledge and they never feed the Floor Score (web/lib/v2/score.ts reads only
trades.unusual). Each flag should be backtested against past trades before it is allowed to change a score.

* held_past_election: a trade made before a general election the member was on the ballot for, disclosed after it,
  when at the member's usual filing pace (or the 45-day legal deadline) it would have been public before the vote.
  It shows timing, not intent: filing late is common and the law allows up to 45 days.

Flags from outside data live with their sources: before_hearing (floor/hearings.py), insider_buy (floor/insiders.py),
donor (floor/donors.py), before_earnings (floor/earnings.py), lobby_rise (floor/lobbying.py) and contract_rise
(floor/contracts.py).
"""
from __future__ import annotations

import logging
from datetime import date, timedelta
from statistics import median

from .flagstore import replace_flags

log = logging.getLogger(__name__)

LEGAL_DAYS = 45      # STOCK Act: disclose within 45 days of the trade
SLOWER_BY = 14       # days slower than their usual pace before it counts
USUAL_MIN = 5        # prior trades needed to know their usual pace
LOOKBACK = 120       # trades this many days before an election are checked
FIRST_YEAR = 2024


def election_day(year: int) -> date:
    """US general election: the Tuesday after the first Monday in November."""
    nov1 = date(year, 11, 1)
    first_monday = nov1 + timedelta(days=(0 - nov1.weekday()) % 7)
    return first_monday + timedelta(days=1)


def elections(today: date | None = None) -> list[date]:
    today = today or date.today()
    return [election_day(y) for y in range(FIRST_YEAR, today.year + 1, 2) if election_day(y) < today]


def on_ballot(chamber: str, senate_class: int | None, year: int) -> bool:
    """House seats are up every even year. Senate class 1 was up in 2024, class 2 in 2026, class 3 in 2028."""
    if chamber == "House":
        return year % 2 == 0
    return senate_class is not None and {2: 1, 4: 2, 0: 3}.get(year % 6) == senate_class


def held_past_election(trade_date: date, disclosed: date, election: date, usual: float | None) -> bool:
    if not (trade_date < election < disclosed):
        return False
    lag = (disclosed - trade_date).days
    if usual is not None:
        return trade_date + timedelta(days=round(usual)) < election and lag >= usual + SLOWER_BY
    return lag > LEGAL_DAYS and trade_date + timedelta(days=LEGAL_DAYS) < election


CANDIDATES_SQL = """
SELECT t.id, t.member_id, t.trade_date, t.disclosure_date, f.chamber, m.senate_class, u.n AS usual_n, u.lags
FROM trades t
JOIN filings f ON f.id = t.filing_id
JOIN members m ON m.id = t.member_id
LEFT JOIN LATERAL (
  SELECT count(*) AS n, array_agg(o.filing_lag_days) AS lags FROM trades o
  WHERE o.member_id = t.member_id AND o.filing_lag_days IS NOT NULL AND o.filing_lag_days >= 0
    AND o.trade_date < t.trade_date AND o.trade_date >= t.trade_date - interval '24 months'
) u ON true
WHERE t.trade_date BETWEEN %(e)s::date - %(back)s AND %(e)s::date - 1 AND t.disclosure_date > %(e)s
"""


def compute_election_flags(c, today: date | None = None) -> int:
    """Rebuild held_past_election flags. Returns how many trades are flagged."""
    found: dict[int, dict] = {}
    for e in elections(today):
        for r in c.execute(CANDIDATES_SQL, {"e": e, "back": LOOKBACK}):
            if not on_ballot(r["chamber"], r["senate_class"], e.year):
                continue
            usual = median(r["lags"]) if r["usual_n"] and r["usual_n"] >= USUAL_MIN else None
            if held_past_election(r["trade_date"], r["disclosure_date"], e, usual):
                lag = (r["disclosure_date"] - r["trade_date"]).days
                found[r["id"]] = {"election": e.isoformat(), "lag": lag,
                                  "usual": round(usual) if usual is not None else None, "late": lag > LEGAL_DAYS}
    return replace_flags(c, "held_past_election", found)


def compute_all(c) -> dict:
    """Rebuild every context flag from stored data (outside data is fetched by sync.outside_data). Counts per kind."""
    from . import contracts, donors, earnings, hearings, insiders, lobbying
    return {"held_past_election": compute_election_flags(c), "before_hearing": hearings.compute_flags(c),
            "insider_buy": insiders.compute_flags(c), "donor": donors.compute_flags(c),
            "before_earnings": earnings.compute_flags(c), "lobby_rise": lobbying.compute_flags(c),
            "contract_rise": contracts.compute_flags(c)}
