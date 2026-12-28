"""Estimates from disclosed ranges.

Every number here is an estimate: members disclose dollar *ranges*, not share counts, and never
disclose what they held before. We simulate a portfolio from the disclosures:

* A buy adds (range midpoint / price on the entry day) shares.
* A sell removes the same dollar amount, capped at what the simulation holds (sells of holdings
  bought before our data starts are ignored).
* The portfolio's daily return is the value-weighted return of what it holds. Chaining those gives
  a time-weighted index (100 = start), which we compare with SPY over the same days.

The member's own simulation enters on the trade date. The paper mirror enters on the disclosure date,
which is the earliest you could have copied the trade.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta

import numpy as np
import pandas as pd

from .prices import BENCHMARK

RANGE_DAYS = {"1M": 30, "3M": 91, "1Y": 365}
DATA_START = date(2024, 1, 1)
LATE_DAYS = 45


# A trade enters at the first close on or after its date, but only if that close is within a week of it. A trade from
# before the stored price history (prices.HISTORY_START) would otherwise enter at the first stored close, months or
# years late, and every old trade in a stock would show the same return.
MAX_ENTRY_GAP_DAYS = 7


def entry_index(cal: pd.DatetimeIndex, d) -> int | None:
    """Index of the first trading day on or after d, or None when there's none within MAX_ENTRY_GAP_DAYS."""
    ts = pd.Timestamp(d)
    i = int(cal.searchsorted(ts))
    if i >= len(cal) or cal[i] - ts > pd.Timedelta(days=MAX_ENTRY_GAP_DAYS):
        return None
    return i


def mid(low, high) -> float:
    if low is None:
        return 0.0
    return (float(low) + float(high)) / 2 if high else float(low)


def load_prices(c, tickers: list[str], start: date) -> pd.DataFrame:
    """Adjusted closes on SPY's trading calendar, forward-filled. Columns = tickers (SPY included)."""
    tickers = sorted(set(tickers) | {BENCHMARK})
    rows = c.execute("SELECT ticker, d, close FROM prices WHERE ticker = ANY(%s) AND d >= %s",
                     (tickers, start - timedelta(days=10))).fetchall()
    if not rows:
        return pd.DataFrame()
    df = pd.DataFrame(rows).pivot(index="d", columns="ticker", values="close").sort_index()
    df.index = pd.to_datetime(df.index)
    if BENCHMARK not in df:
        return pd.DataFrame()
    cal = df[BENCHMARK].dropna().index
    df = df.reindex(cal).ffill()
    return df[df.index >= pd.Timestamp(start - timedelta(days=7))]


@dataclass
class SimResult:
    index: pd.Series          # 100 = first day
    invested: np.ndarray      # True on days the simulation held something
    shares: dict              # ticker -> (mid, low, high) shares at the end
    prices: pd.DataFrame


def simulate(trades: list[dict], prices: pd.DataFrame, entry: str = "trade_date", start: date | None = None,
             end: date | None = None) -> SimResult | None:
    if prices.empty:
        return None
    cal = prices.index
    if start is not None:
        cal = cal[cal >= pd.Timestamp(start)]
    if end is not None:
        cal = cal[cal <= pd.Timestamp(end)]
    if len(cal) == 0:
        return None
    cols = [c for c in prices.columns]
    col = {t: i for i, t in enumerate(cols)}
    P = prices.loc[cal].to_numpy(dtype=float)
    n = len(cal)
    events: dict[int, list] = {}
    for t in trades:
        tk, d = t.get("ticker"), t.get(entry)
        if not tk or tk not in col or d is None or t["type"] not in ("buy", "sell"):
            continue
        if t.get("option_kind"):
            continue  # options aren't shares: a bought put is a bet against the stock, and notional isn't value
        i = entry_index(cal, d)
        if i is None:
            continue
        events.setdefault(i, []).append(t)
    k = len(cols)
    sh = np.zeros(k)
    lo = np.zeros(k)
    hi = np.zeros(k)
    idx = np.empty(n)
    inv = np.zeros(n, dtype=bool)
    level = 100.0
    for i in range(n):
        if i > 0:
            prev, cur = P[i - 1], P[i]
            held = sh > 0
            if held.any():
                v0 = np.nansum(sh[held] * prev[held])
                v1 = np.nansum(sh[held] * np.where(np.isnan(cur[held]), prev[held], cur[held]))
                if v0 > 0:
                    level *= v1 / v0
        for t in events.get(i, ()):
            j = col[t["ticker"]]
            p = P[i, j]
            if not p or np.isnan(p):
                continue
            m = mid(t["amount_low"], t["amount_high"])
            if m <= 0:
                continue
            if t["type"] == "buy":
                sh[j] += m / p
                lo[j] += float(t["amount_low"] or 0) / p
                hi[j] += float(t["amount_high"] or t["amount_low"] or 0) / p
            elif sh[j] > 0:
                f = min(1.0, (m / p) / sh[j])
                sh[j] *= 1 - f
                lo[j] *= 1 - f
                hi[j] *= 1 - f
                if sh[j] < 1e-9:
                    sh[j] = lo[j] = hi[j] = 0.0
        idx[i] = level
        inv[i] = bool((sh > 0).any())
    shares = {cols[j]: (sh[j], lo[j], hi[j]) for j in range(k) if sh[j] > 0}
    return SimResult(pd.Series(idx, index=cal), inv, shares, prices.loc[cal])


def period_return(sim: SimResult, days: int | None) -> tuple[float | None, float | None]:
    """(simulated %, SPY %) over the trailing window. None if nothing was held in the window."""
    s = sim.index
    if days is None:
        i0 = 0
    else:
        i0 = int(s.index.searchsorted(s.index[-1] - pd.Timedelta(days=days)))
    if i0 >= len(s) - 1 or not sim.invested[i0:].any():
        return None, None
    spy = sim.prices[BENCHMARK]
    return (float(s.iloc[-1] / s.iloc[i0] - 1) * 100, float(spy.iloc[-1] / spy.iloc[i0] - 1) * 100)


def series_for(sim: SimResult, rng: str, first_trade: pd.Timestamp | None, max_points: int = 120) -> dict:
    s = sim.index
    spy = sim.prices[BENCHMARK]
    if rng == "All":
        start = max(first_trade or s.index[0], s.index[0])
    else:
        start = s.index[-1] - pd.Timedelta(days=RANGE_DAYS[rng])
    sel = s.index >= start
    a, b = s[sel], spy[sel]
    if len(a) < 2:
        return {"d": [], "m": [], "s": []}
    step = max(1, int(np.ceil(len(a) / max_points)))
    pos = list(range(0, len(a), step))
    if pos[-1] != len(a) - 1:
        pos.append(len(a) - 1)
    a0, b0 = a.iloc[0], b.iloc[0]
    return {
        "d": [a.index[p].date().isoformat() for p in pos],
        "m": [round(float(a.iloc[p] / a0 * 100), 2) for p in pos],
        "s": [round(float(b.iloc[p] / b0 * 100), 2) for p in pos],
    }


def largest_remainder(pairs: list[tuple[str, float]]) -> list[list]:
    tot = sum(v for _, v in pairs)
    if tot <= 0:
        return []
    raw = [(k, v / tot * 100) for k, v in pairs]
    fl = [(k, int(np.floor(x)), x - np.floor(x)) for k, x in raw]
    short = 100 - sum(f for _, f, _ in fl)
    order = sorted(range(len(fl)), key=lambda i: -fl[i][2])
    out = {fl[i][0]: fl[i][1] for i in range(len(fl))}
    for i in order[:short]:
        out[fl[i][0]] += 1
    return [[k, out[k]] for k, _ in sorted(pairs, key=lambda kv: -kv[1]) if out[k] > 0]


def member_trades(c, member_id: int) -> list[dict]:
    return c.execute("""SELECT id, ticker, asset, asset_type, type, owner, amount_low, amount_high, trade_date,
                               disclosure_date, filing_lag_days, source_url, source, chg_disc, spy_disc,
                               option_kind
                        FROM trades WHERE member_id = %s ORDER BY trade_date DESC NULLS LAST, id DESC""",
                     (member_id,)).fetchall()


def sectors_for(c, tickers: list[str]) -> dict:
    if not tickers:
        return {}
    return {r["ticker"]: r for r in c.execute("SELECT ticker, name, sector FROM securities WHERE ticker = ANY(%s)", (tickers,))}


def committee_sectors(c, member_id: int) -> set[str]:
    rows = c.execute("""SELECT unnest(cm.sectors) AS s FROM member_committees mc
                        JOIN committees cm ON cm.id = mc.committee_id WHERE mc.member_id = %s""", (member_id,)).fetchall()
    return {r["s"] for r in rows}


def price_change(prices: pd.DataFrame, ticker: str | None, d: date | None) -> float | None:
    if prices.empty or not ticker or ticker not in prices or d is None:
        return None
    col = prices[ticker]
    i = entry_index(prices.index, d)
    if i is None:
        return None
    p0, p1 = col.iloc[i], col.iloc[-1]
    if pd.isna(p0) or pd.isna(p1) or not p0:
        return None
    return round(float(p1 / p0 - 1) * 100, 2)


def member_profile(c, member_id: int) -> dict:
    trades = member_trades(c, member_id)
    today = date.today()
    tickers = sorted({t["ticker"] for t in trades if t["ticker"]})
    first_trade = min((t["trade_date"] for t in trades if t["trade_date"] and t["trade_date"] >= DATA_START), default=None)
    prices = load_prices(c, tickers, min(first_trade or today, today - timedelta(days=400)))
    sec = sectors_for(c, tickers)
    sim = simulate(trades, prices) if not prices.empty else None

    yr = [t for t in trades if t["trade_date"] and t["trade_date"] >= today - timedelta(days=365)]
    lags = [t["filing_lag_days"] for t in yr if t["filing_lag_days"] is not None]
    out: dict = {
        "trades_12m": len(yr),
        "trades_total": len(trades),
        "avg_lag": round(sum(lags) / len(lags)) if lags else None,
        "late_12m": sum(1 for l in lags if l > LATE_DAYS),
        "ret": {}, "spy": {}, "chart": {}, "holdings": [], "sectors": [], "sector_basis": None,
        "est_low": None, "est_high": None,
    }
    if sim is not None:
        for k, days in (("1M", 30), ("3M", 91), ("1Y", 365), ("All", None)):
            r, s = period_return(sim, days)
            out["ret"][k], out["spy"][k] = (round(r, 2) if r is not None else None), (round(s, 2) if s is not None else None)
            out["chart"][k] = series_for(sim, k, pd.Timestamp(first_trade) if first_trade else None)
        last = sim.prices.iloc[-1]
        vals = []
        lo_t = hi_t = 0.0
        for tk, (m, lo, hi) in sim.shares.items():
            p = last.get(tk)
            if p is None or pd.isna(p):
                continue
            vals.append((tk, m * p))
            lo_t += lo * p
            hi_t += hi * p
        out["est_low"], out["est_high"] = (round(lo_t), round(hi_t)) if vals else (None, None)
        total = sum(v for _, v in vals)
        vals.sort(key=lambda kv: -kv[1])
        out["holdings"] = [{"ticker": tk, "name": (sec.get(tk) or {}).get("name") or tk, "pct": round(v / total * 100, 1),
                            "sector": (sec.get(tk) or {}).get("sector") or "Other"} for tk, v in vals[:5]] if total else []
        by_sector: dict[str, float] = {}
        for tk, v in vals:
            s = (sec.get(tk) or {}).get("sector") or "Other"
            by_sector[s] = by_sector.get(s, 0) + v
        if by_sector:
            out["sectors"], out["sector_basis"] = largest_remainder(list(by_sector.items())), "holdings"
    if not out["sectors"]:
        by_sector = {}
        for t in trades:
            if t["ticker"]:
                s = (sec.get(t["ticker"]) or {}).get("sector") or "Other"
                by_sector[s] = by_sector.get(s, 0) + mid(t["amount_low"], t["amount_high"])
        if by_sector:
            out["sectors"], out["sector_basis"] = largest_remainder(list(by_sector.items())), "trades"
    # Committee overlap: share of stock trades in sectors their committees oversee.
    cs = committee_sectors(c, member_id)
    stock_trades = [t for t in trades if t["ticker"]]
    if cs and stock_trades:
        hits = [t for t in stock_trades if (sec.get(t["ticker"]) or {}).get("sector") in cs]
        out["overlap"] = {"pct": round(len(hits) / len(stock_trades) * 100), "n": len(hits), "total": len(stock_trades),
                          "sectors": sorted(cs)}
    else:
        out["overlap"] = None
    out["history"] = [{
        "id": t["id"], "ticker": t["ticker"], "asset": t["asset"], "type": t["type"], "owner": t["owner"],
        "low": t["amount_low"], "high": t["amount_high"],
        "traded": t["trade_date"].isoformat() if t["trade_date"] else None,
        "disclosed": t["disclosure_date"].isoformat() if t["disclosure_date"] else None,
        "lag": t["filing_lag_days"], "url": t["source_url"], "source": t.get("source", "efile"),
        "chg": None if t.get("option_kind") else price_change(prices, t["ticker"], t["trade_date"]),
        "chg_disc": float(t["chg_disc"]) if t.get("chg_disc") is not None else None,
        "option": t.get("option_kind"),
        "name": (sec.get(t["ticker"]) or {}).get("name") if t["ticker"] else None,
    } for t in trades[:150]]
    out["as_of"] = sim.index.index[-1].date().isoformat() if sim is not None else None
    return out


def mirror(c, member_id: int, amount: float, start: date, paused_at: date | None = None) -> dict:
    """Paper-trade a member: copy each disclosed trade on its DISCLOSURE date with virtual money."""
    trades = member_trades(c, member_id)
    end = paused_at or date.today()
    copied = [t for t in trades if t["disclosure_date"] and start <= t["disclosure_date"] <= end]
    # The member's own result over the same window, entering on trade dates.
    theirs = [t for t in trades if t["trade_date"] and start <= t["trade_date"] <= end]
    tickers = sorted({t["ticker"] for t in copied + theirs if t["ticker"]})
    prices = load_prices(c, tickers, start)
    you = simulate(copied, prices, entry="disclosure_date", start=start, end=end)
    them = simulate(theirs, prices, entry="trade_date", start=start, end=end)

    def ret(sim):
        if sim is None or len(sim.index) < 2:
            return 0.0
        return float(sim.index.iloc[-1] / sim.index.iloc[0] - 1) * 100

    r_you, r_them = ret(you), ret(them)
    spy = prices[BENCHMARK] if not prices.empty else None
    r_spy = None
    if spy is not None:
        s = spy[(spy.index >= pd.Timestamp(start)) & (spy.index <= pd.Timestamp(end))]
        if len(s) >= 2:
            r_spy = float(s.iloc[-1] / s.iloc[0] - 1) * 100
    chart = {"d": [], "v": []}
    if you is not None and len(you.index) >= 2:
        s = you.index
        step = max(1, int(np.ceil(len(s) / 90)))
        pos = list(range(0, len(s), step)) + ([len(s) - 1] if (len(s) - 1) % step else [])
        chart = {"d": [s.index[p].date().isoformat() for p in pos], "v": [round(amount * float(s.iloc[p] / s.iloc[0]), 2) for p in pos]}
    return {
        "value": round(amount * (1 + r_you / 100), 2),
        "ret": round(r_you, 2),
        "member_ret": round(r_them, 2),
        "spy_ret": round(r_spy, 2) if r_spy is not None else None,
        "copied": sum(1 for t in copied if t["ticker"] and t["type"] in ("buy", "sell") and not t.get("option_kind")),
        "chart": chart,
        "as_of": end.isoformat(),
    }


def compute_member_stats(c) -> int:
    """Leaderboard numbers for every member with trades. Loads all prices once."""
    members = [r["member_id"] for r in c.execute("SELECT DISTINCT member_id FROM trades")]
    all_tickers = [r["ticker"] for r in c.execute("SELECT DISTINCT ticker FROM trades WHERE ticker IS NOT NULL")]
    today = date.today()
    prices = load_prices(c, all_tickers, DATA_START)
    n = 0
    for mid_ in members:
        trades = member_trades(c, mid_)
        sim = simulate(trades, prices) if not prices.empty else None
        # What a follower could have earned: the same simulation entering on disclosure dates.
        sim_d = simulate(trades, prices, entry="disclosure_date") if not prices.empty else None
        for period, days in (("3M", 91), ("1Y", 365)):
            since = today - timedelta(days=days)
            win = [t for t in trades if t["trade_date"] and t["trade_date"] >= since]
            filed = [t for t in trades if t["disclosure_date"] and t["disclosure_date"] >= since]
            r, s = period_return(sim, days) if sim is not None else (None, None)
            rd, sd = period_return(sim_d, days) if sim_d is not None else (None, None)
            lags = [t["filing_lag_days"] for t in win if t["filing_lag_days"] is not None]
            big = max(filed, key=lambda t: (t["amount_low"] or 0), default=None)
            c.execute("""INSERT INTO member_stats (member_id, period, est_return, spy_return, trades, last_filed,
                           biggest_low, biggest_high, avg_lag, est_return_disc, spy_return_disc, computed_at)
                         VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s, now())
                         ON CONFLICT (member_id, period) DO UPDATE SET est_return=EXCLUDED.est_return,
                           spy_return=EXCLUDED.spy_return, trades=EXCLUDED.trades, last_filed=EXCLUDED.last_filed,
                           biggest_low=EXCLUDED.biggest_low, biggest_high=EXCLUDED.biggest_high, avg_lag=EXCLUDED.avg_lag,
                           est_return_disc=EXCLUDED.est_return_disc, spy_return_disc=EXCLUDED.spy_return_disc,
                           computed_at=now()""",
                      (mid_, period, r, s, len(win), max((t["disclosure_date"] for t in trades if t["disclosure_date"]), default=None),
                       big["amount_low"] if big else None, big["amount_high"] if big else None,
                       sum(lags) / len(lags) if lags else None, rd, sd))
        n += 1
    return n
