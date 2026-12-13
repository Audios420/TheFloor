"""Member track records: how a member's stock buys did for someone who copied them on the disclosure date.

For every buy of a stock (not options) with a ticker and prices:

    excess(N) = (close at disclosure+N days / entry close - 1) - (same for SPY), in percentage points

* Entry: the first close on/after the disclosure date (the same entry as the paper mirror and "% since disclosed").
* Exit: the last close on/before disclosure + N calendar days. Horizons that haven't elapsed yet are skipped.

Per member and horizon: n, hits (excess > 0), mean excess, and a shrunk score mean * n / (n + SHRINK) so a member
with three lucky trades doesn't outrank one with forty good ones. Members need MIN_RANKED buys to be ranked.
Every number is an estimate from disclosed ranges (we don't know the exact fill or size).
"""
from __future__ import annotations

from datetime import date, timedelta

import numpy as np
import pandas as pd

from .analytics import DATA_START, load_prices
from .prices import BENCHMARK

HORIZONS = (30, 90, 180)
SHRINK = 10
MIN_RANKED = 10


def shrunk(mean: float, n: int, k: int = SHRINK) -> float:
    return mean * n / (n + k)


def excess_returns(buys: list[dict], prices: pd.DataFrame, horizon: int) -> list[tuple[dict, float]]:
    """(trade, excess %) for each buy whose horizon has elapsed. `prices` = load_prices() (SPY calendar, forward-filled)."""
    if prices.empty or BENCHMARK not in prices:
        return []
    cal = prices.index
    last = cal[-1]
    spy = prices[BENCHMARK].to_numpy(dtype=float)
    cols: dict[str, np.ndarray] = {}
    out = []
    for t in buys:
        tk, d = t["ticker"], t["disclosure_date"]
        if tk not in prices or d is None:
            continue
        end = pd.Timestamp(d + timedelta(days=horizon))
        if end > last:
            continue
        i0 = int(cal.searchsorted(pd.Timestamp(d)))
        i1 = int(cal.searchsorted(end, side="right")) - 1
        if i0 >= len(cal) or i1 <= i0:
            continue
        col = cols.get(tk)
        if col is None:
            col = cols[tk] = prices[tk].to_numpy(dtype=float)
        p0, p1 = col[i0], col[i1]
        if not (p0 > 0) or np.isnan(p1) or not (spy[i0] > 0):
            continue
        out.append((t, (p1 / p0 - spy[i1] / spy[i0]) * 100))
    return out


def summarize(values: list[float]) -> dict:
    n = len(values)
    if not n:
        return {"n": 0, "hits": 0, "mean_excess": None, "shrunk": None}
    mean = float(np.mean(values))
    return {"n": n, "hits": sum(1 for v in values if v > 0), "mean_excess": mean, "shrunk": shrunk(mean, n)}


def stock_buys(c) -> list[dict]:
    return c.execute("""SELECT id, member_id, ticker, disclosure_date FROM trades
                        WHERE type = 'buy' AND ticker IS NOT NULL AND option_kind IS NULL AND disclosure_date IS NOT NULL
                        ORDER BY member_id, disclosure_date""").fetchall()


def compute_track_records(c) -> int:
    """Rebuild member_track_record. Returns the number of members written."""
    buys = stock_buys(c)
    if not buys:
        c.execute("DELETE FROM member_track_record")
        return 0
    prices = load_prices(c, sorted({b["ticker"] for b in buys}), DATA_START)
    by_member: dict[int, list[dict]] = {}
    for b in buys:
        by_member.setdefault(b["member_id"], []).append(b)
    c.execute("DELETE FROM member_track_record")
    for mid, bs in by_member.items():
        latest = max(b["disclosure_date"] for b in bs)
        for h in HORIZONS:
            s = summarize([x for _, x in excess_returns(bs, prices, h)])
            c.execute("""INSERT INTO member_track_record (member_id, horizon, n, hits, mean_excess, shrunk, latest_buy)
                         VALUES (%s,%s,%s,%s,%s,%s,%s)""", (mid, h, s["n"], s["hits"], s["mean_excess"], s["shrunk"], latest))
    return len(by_member)
