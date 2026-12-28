"""Member track records: how a member's stock buys did, measured two ways.

For every buy of a stock (not options) with a ticker and prices:

    excess(N) = (close at start+N days / entry close - 1) - (same for SPY), in percentage points

* member_track_record starts at the DISCLOSURE date: what someone who copied them could get. It feeds the grade, the
  top_trader signal and the Floor Score.
* member_own_record starts at the TRADE date: what the member got. Nobody could have copied that, so it must never feed
  any of those. That's why it is a separate table.

* Entry: the first close on/after the start date (the same entry as the paper mirror and "% since disclosed").
* Exit: the last close on/before start + N calendar days.

Each buy is in exactly one state per horizon, so the site can say why a result is empty and when the first one is due:

* measured: the horizon has elapsed and both closes are there.
* waiting:  the ticker has a price to start from; only time is missing (a start after the last stored close included).
* too_old:  the start is before the stored price history, so there's no entry close.
* unpriced: anything else (no prices for the ticker, no price yet at the entry, no date).

Per member and horizon: n, hits (excess > 0), mean excess, and (copy record only) a shrunk score mean * n / (n + SHRINK)
so a member with three lucky trades doesn't outrank one with forty good ones. Members need MIN_RANKED buys to be ranked.
Every number is an estimate from disclosed ranges (we don't know the exact fill or size).
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date

import numpy as np
import pandas as pd

from .analytics import DATA_START, MAX_ENTRY_GAP_DAYS, load_prices
from .prices import BENCHMARK

HORIZONS = (30, 90, 180)
SHRINK = 10
MIN_RANKED = 10


def shrunk(mean: float, n: int, k: int = SHRINK) -> float:
    return mean * n / (n + k)


UNPRICED, TOO_OLD, WAITING, MEASURED = range(4)


class Grid:
    """load_prices() as plain arrays, so every member, horizon and start date shares one conversion."""

    def __init__(self, prices: pd.DataFrame):
        self.ok = not prices.empty and BENCHMARK in prices
        if self.ok:
            self.cal = prices.index.to_numpy().astype("datetime64[D]")
            self.close = prices.to_numpy(dtype=float)
            self.col = {t: i for i, t in enumerate(prices.columns)}
            self.spy = self.close[:, self.col[BENCHMARK]]


@dataclass
class Outcomes:
    """One entry per buy, in the order given. `stock` and `spy` are % moves, NaN unless the buy is measured."""
    state: np.ndarray
    due: np.ndarray      # start + horizon (NaT without a start date)
    stock: np.ndarray
    spy: np.ndarray
    excess: np.ndarray


def classify(buys: list[dict], grid: Grid, horizon: int, key: str = "disclosure_date") -> Outcomes:
    """The state and result of each buy `horizon` days after its `key` date ("disclosure_date" or "trade_date").

    The entry rule is analytics.entry_index, applied to all buys at once."""
    m = len(buys)
    start = np.array([b[key] for b in buys], dtype="datetime64[D]")
    due = start + np.timedelta64(horizon, "D")
    state = np.full(m, UNPRICED)
    stock, spy, excess = (np.full(m, np.nan) for _ in range(3))
    if not m or not grid.ok:
        return Outcomes(state, due, stock, spy, excess)
    cal, size = grid.cal, len(grid.cal)
    col = np.array([grid.col.get(b["ticker"], -1) for b in buys])
    dated, listed = ~np.isnat(start), col >= 0
    i0 = np.searchsorted(cal, start)
    after = dated & (i0 == size)                  # nothing stored on or after the start yet
    i0 = np.minimum(i0, size - 1)
    gap = cal[i0] - start > np.timedelta64(MAX_ENTRY_GAP_DAYS, "D")
    i1 = np.searchsorted(cal, due, side="right") - 1
    elapsed = due <= cal[-1]

    p0 = grid.close[i0, col]
    startable = dated & listed & ~after & ~gap & (p0 > 0) & (grid.spy[i0] > 0)
    p1 = grid.close[i1, col]
    measured = startable & elapsed & (i1 > i0) & ~np.isnan(p1)
    state[dated & gap & (i0 == 0)] = TOO_OLD
    state[(startable & ~elapsed) | (after & listed & (grid.close[-1, col] > 0))] = WAITING
    state[measured] = MEASURED

    a, b = i0[measured], i1[measured]
    r, r_spy = p1[measured] / p0[measured], grid.spy[b] / grid.spy[a]
    stock[measured], spy[measured], excess[measured] = (r - 1) * 100, (r_spy - 1) * 100, (r - r_spy) * 100
    return Outcomes(state, due, stock, spy, excess)


def excess_returns(buys: list[dict], prices: pd.DataFrame, horizon: int) -> list[tuple[dict, float]]:
    """(trade, excess %) for each buy whose horizon has elapsed. `prices` = load_prices() (SPY calendar, forward-filled)."""
    o = classify(buys, Grid(prices), horizon)
    return [(buys[i], float(o.excess[i])) for i in np.flatnonzero(o.state == MEASURED)]


def pending(state: np.ndarray, due: np.ndarray) -> dict:
    """Why a member's buys aren't measured, and the dates the first result and the MIN_RANKED-th one come due.

    The dates are calendar days: a result shows once a close on or after that day is stored."""
    waiting = np.sort(due[state == WAITING])
    short = MIN_RANKED - int((state == MEASURED).sum())
    return {"waiting": len(waiting), "too_old": int((state == TOO_OLD).sum()), "unpriced": int((state == UNPRICED).sum()),
            "next_due": waiting[0].item() if len(waiting) else None,
            "grade_due": waiting[short - 1].item() if 0 < short <= len(waiting) else None}


def summarize(values: list[float]) -> dict:
    n = len(values)
    if not n:
        return {"n": 0, "hits": 0, "mean_excess": None, "shrunk": None}
    mean = float(np.mean(values))
    return {"n": n, "hits": sum(1 for v in values if v > 0), "mean_excess": mean, "shrunk": shrunk(mean, n)}


def stock_buys(c) -> list[dict]:
    return c.execute("""SELECT id, member_id, ticker, trade_date, disclosure_date FROM trades
                        WHERE type = 'buy' AND ticker IS NOT NULL AND option_kind IS NULL
                        ORDER BY member_id, disclosure_date, id""").fetchall()


def compute_track_records(c) -> int:
    """Rebuild member_track_record and member_own_record. Returns the number of members written."""
    buys = stock_buys(c)
    c.execute("DELETE FROM member_track_record")
    c.execute("DELETE FROM member_own_record")
    if not buys:
        return 0
    grid = Grid(load_prices(c, sorted({b["ticker"] for b in buys}), DATA_START))
    by_member: dict[int, list[int]] = {}
    for i, b in enumerate(buys):
        by_member.setdefault(b["member_id"], []).append(i)
    latest = {mid: max((buys[i]["disclosure_date"] for i in ix if buys[i]["disclosure_date"]), default=None)
              for mid, ix in by_member.items()}
    copied, own = [], []
    for h in HORIZONS:
        disc, trad = classify(buys, grid, h, "disclosure_date"), classify(buys, grid, h, "trade_date")
        for mid, ix in by_member.items():
            state = disc.state[ix]
            copied.append({"member_id": mid, "horizon": h, "latest_buy": latest[mid],
                           **summarize(disc.excess[ix][state == MEASURED].tolist()), **pending(state, disc.due[ix])})
            state = trad.state[ix]
            done = state == MEASURED
            own.append({"member_id": mid, "horizon": h, **summarize(trad.excess[ix][done].tolist()),
                        "mean_stock": float(trad.stock[ix][done].mean()) if done.any() else None,
                        "mean_spy": float(trad.spy[ix][done].mean()) if done.any() else None,
                        **pending(state, trad.due[ix])})
    with c.cursor() as cur:
        cur.executemany("""INSERT INTO member_track_record (member_id, horizon, n, hits, mean_excess, shrunk, latest_buy,
                             waiting, next_due, grade_due, unpriced, too_old)
                           VALUES (%(member_id)s, %(horizon)s, %(n)s, %(hits)s, %(mean_excess)s, %(shrunk)s, %(latest_buy)s,
                             %(waiting)s, %(next_due)s, %(grade_due)s, %(unpriced)s, %(too_old)s)""", copied)
        cur.executemany("""INSERT INTO member_own_record (member_id, horizon, n, hits, mean_excess, mean_stock, mean_spy,
                             waiting, next_due, unpriced, too_old)
                           VALUES (%(member_id)s, %(horizon)s, %(n)s, %(hits)s, %(mean_excess)s, %(mean_stock)s, %(mean_spy)s,
                             %(waiting)s, %(next_due)s, %(unpriced)s, %(too_old)s)""", own)
    return len(by_member)
