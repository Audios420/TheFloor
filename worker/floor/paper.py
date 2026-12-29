"""Splits and dividends for paper trading accounts (web/lib/paper.ts). Pretend money only.

Each sync reads Yahoo's split and dividend events for the stocks held in paper accounts, and applies each event to
each account once (table paper_events):

- Split (or reverse split): the shares held before the ex-date are multiplied by the ratio; the cost stays the same.
  A fraction of a share left over is paid out in cash at that day's close, as brokerages do ("cash in lieu").
- Dividend: cash per share x the shares held before the ex-date, rounded to the cent, added to the account's cash on
  the ex-date. (Brokerages pay a few weeks later; crediting on the ex-date keeps it simple.)

"Shares held before the ex-date" is worked out from the account's own order history and earlier splits, so a sync
that runs late still pays the right amount. An order counts on the day its price is from, not the day it was placed: one
placed before the open on the ex-date filled at the close of the day before, a price that still included the dividend or
was still in old shares. Orders go when an account is reset, so events from before an account started never apply.
"""
from __future__ import annotations

import logging
from datetime import date, datetime, timedelta, timezone
from decimal import ROUND_HALF_UP, Decimal
from zoneinfo import ZoneInfo

from .net import PoliteSession
from .prices import CHART, yahoo_symbol

log = logging.getLogger(__name__)
NY = ZoneInfo("America/New_York")
LOOKBACK_DAYS = 120
CENT = Decimal("0.01")
MICRO = Decimal("0.000001")  # share counts are kept to six decimals
ORDER_DAY = "(coalesce(price_at, created_at) AT TIME ZONE 'America/New_York')::date"


def parse_events(payload: dict) -> tuple[list[tuple[date, Decimal]], list[tuple[date, Decimal]], dict[date, float]]:
    """Yahoo chart JSON to (dividends [(ex-date, per share)], splits [(ex-date, new shares per old)], raw closes)."""
    res = ((payload.get("chart") or {}).get("result") or [None])[0] or {}
    ev = res.get("events") or {}
    to_d = lambda t: datetime.fromtimestamp(int(t), tz=timezone.utc).astimezone(NY).date()
    divs = sorted((to_d(v["date"]), Decimal(str(v["amount"]))) for v in (ev.get("dividends") or {}).values()
                  if v.get("date") and v.get("amount"))
    splits = []
    for v in (ev.get("splits") or {}).values():
        num, den = v.get("numerator"), v.get("denominator")
        if v.get("date") and num and den and float(num) > 0 and float(den) > 0:
            splits.append((to_d(v["date"]), Decimal(str(num)) / Decimal(str(den))))
    closes = {}
    ts = res.get("timestamp") or []
    raw = ((res.get("indicators") or {}).get("quote") or [{}])[0].get("close") or []
    for t, cl in zip(ts, raw):
        if cl is not None:
            closes[to_d(t)] = float(cl)
    return divs, sorted(splits), closes


def _times(shares: Decimal, ratio: Decimal) -> Decimal:
    """Shares after a split. Rounded to six decimals first, so 30 x 1/3 is 10 and not 9.999..."""
    return (shares * ratio).quantize(MICRO, ROUND_HALF_UP)


def shares_before(c, account_id: int, ticker: str, d: date) -> Decimal:
    """Shares the account held at the end of the trading day before ex-date d, from its orders and applied splits.
    A split counts before that day's orders, which were already in post-split shares."""
    rows = c.execute(f"""
        SELECT {ORDER_DAY} AS on_d, 1 AS ord, side, shares, NULL::numeric AS ratio
        FROM paper_orders WHERE account_id = %(a)s AND ticker = %(t)s AND {ORDER_DAY} < %(d)s
        UNION ALL
        SELECT d, 0, 'split', shares, ratio FROM paper_events
        WHERE account_id = %(a)s AND ticker = %(t)s AND kind = 'split' AND d < %(d)s
        ORDER BY 1, 2""", {"a": account_id, "t": ticker, "d": d}).fetchall()
    n = Decimal(0)
    for r in rows:
        if r["side"] == "buy":
            n += Decimal(r["shares"])
        elif r["side"] == "sell":
            n -= Decimal(r["shares"])
        else:
            n = _times(n, Decimal(r["ratio"])).to_integral_value(rounding="ROUND_FLOOR")
    return max(n, Decimal(0))


def apply_split(c, a: dict, ticker: str, d: date, ratio: Decimal, close: float | None) -> bool:
    before = shares_before(c, a["id"], ticker, d)
    if before <= 0:
        return False
    exact = _times(before, ratio)
    whole = exact.to_integral_value(rounding="ROUND_FLOOR")
    frac = exact - whole
    lieu = (frac * Decimal(str(close))).quantize(CENT, ROUND_HALF_UP) if frac and close else Decimal(0)
    added = whole - before
    pos = c.execute("SELECT shares, cost FROM paper_positions WHERE account_id = %s AND ticker = %s FOR UPDATE", (a["id"], ticker)).fetchone()
    held = Decimal(pos["shares"]) if pos else Decimal(0)
    if held + added < 0:
        # Old shares sold at the new, higher price before this sync knew of the reverse split: take back the money for
        # the shares that never existed, down to an empty account at most.
        cash = Decimal(c.execute("SELECT cash FROM paper_accounts WHERE id = %s", (a["id"],)).fetchone()["cash"])
        lieu -= min(((-held - added) * Decimal(str(close))).quantize(CENT, ROUND_HALF_UP), cash + lieu)
    if pos:
        shares = held + added
        # The fraction paid out takes its share of the cost with it.
        cost = Decimal(pos["cost"]) - (Decimal(pos["cost"]) * frac / exact).quantize(CENT, ROUND_HALF_UP) if exact else Decimal(pos["cost"])
        if shares > 0:
            c.execute("UPDATE paper_positions SET shares = %s, cost = %s WHERE account_id = %s AND ticker = %s", (shares, cost, a["id"], ticker))
        else:
            c.execute("DELETE FROM paper_positions WHERE account_id = %s AND ticker = %s", (a["id"], ticker))
    elif added > 0:
        # Sold everything after the ex-date before this sync ran: the extra shares are still owed (at no cost).
        c.execute("INSERT INTO paper_positions (account_id, ticker, shares, cost) VALUES (%s, %s, %s, 0)", (a["id"], ticker, added))
    if lieu:
        c.execute("UPDATE paper_accounts SET cash = cash + %s WHERE id = %s", (lieu, a["id"]))
    c.execute("""INSERT INTO paper_events (account_id, ticker, kind, d, ratio, shares, cash) VALUES (%s, %s, 'split', %s, %s, %s, %s)""",
              (a["id"], ticker, d, ratio, before, lieu or None))
    return True


def apply_dividend(c, a: dict, ticker: str, d: date, per_share: Decimal) -> bool:
    before = shares_before(c, a["id"], ticker, d)
    if before <= 0:
        return False
    cash = (before * per_share).quantize(CENT, ROUND_HALF_UP)
    c.execute("UPDATE paper_accounts SET cash = cash + %s WHERE id = %s", (cash, a["id"]))
    c.execute("""INSERT INTO paper_events (account_id, ticker, kind, d, per_share, shares, cash) VALUES (%s, %s, 'dividend', %s, %s, %s, %s)""",
              (a["id"], ticker, d, per_share, before, cash))
    return True


def apply_for_ticker(c, ticker: str, divs, splits, closes, today: date | None = None) -> int:
    """Apply one stock's events to every account that held it. Returns how many were applied."""
    today = today or datetime.now(NY).date()
    accounts = c.execute("""
        SELECT a.id
        FROM paper_accounts a WHERE EXISTS (SELECT 1 FROM paper_orders o WHERE o.account_id = a.id AND o.ticker = %s)
        ORDER BY a.id""", (ticker,)).fetchall()
    done = 0
    # Splits before dividends on the same day, oldest first, so a later event counts the shares an earlier one made.
    evs = sorted([(d, 0, r) for d, r in splits] + [(d, 1, p) for d, p in divs])
    for a in accounts:
        c.execute("SELECT id FROM paper_accounts WHERE id = %s FOR UPDATE", (a["id"],))
        for d, kind, v in evs:
            if d > today:
                continue
            k = "split" if kind == 0 else "dividend"
            if kind == 0 and v % 1 and not closes.get(d):
                break  # no price yet to pay a fraction with: the next sync applies this and whatever follows it
            seen = c.execute("SELECT 1 FROM paper_events WHERE account_id = %s AND ticker = %s AND kind = %s AND d = %s",
                             (a["id"], ticker, k, d)).fetchone()
            if seen:
                continue
            ok = apply_split(c, a, ticker, d, v, closes.get(d)) if kind == 0 else apply_dividend(c, a, ticker, d, v)
            done += int(ok)
    return done


def sync(c, session: PoliteSession, today: date | None = None) -> dict:
    """Fetch and apply recent splits and dividends for every stock any paper account has traded."""
    today = today or datetime.now(NY).date()
    since = today - timedelta(days=LOOKBACK_DAYS)
    tickers = [r["ticker"] for r in c.execute("""
        SELECT ticker FROM paper_positions UNION SELECT ticker FROM paper_orders WHERE created_at >= %s ORDER BY 1""", (since,)).fetchall()]
    out = {"tickers": len(tickers), "applied": 0, "errors": 0}
    p1 = int(datetime(since.year, since.month, since.day, tzinfo=timezone.utc).timestamp())
    p2 = int((datetime(today.year, today.month, today.day, tzinfo=timezone.utc) + timedelta(days=1)).timestamp())
    for t in tickers:
        try:
            r = session.get(CHART.format(sym=yahoo_symbol(t)), params={"period1": p1, "period2": p2, "interval": "1d", "events": "div,splits"},
                            headers={"User-Agent": "Mozilla/5.0"})
            if r.status_code == 404:
                continue
            r.raise_for_status()
            divs, splits, closes = parse_events(r.json())
            out["applied"] += apply_for_ticker(c, t, divs, splits, closes, today)
            c.commit()
        except Exception as e:  # one stock's failure shouldn't stop the rest
            c.rollback()
            out["errors"] += 1
            log.warning("Paper splits and dividends for %s failed: %s", t, e)
    return out
