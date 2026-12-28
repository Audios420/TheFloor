"""Free daily prices (Yahoo Finance chart endpoint, the same source yfinance uses) and sector data, cached in Postgres.

Stooq's CSV download now sits behind a JavaScript browser check, so it can't be fetched by a script;
Yahoo is the free source that works. Prices are adjusted closes, so splits and dividends don't
show up as fake gains or losses. Each day also keeps open, high, low (adjusted the same way) and volume for candles.
"""
from __future__ import annotations

import logging
import re
import time
from datetime import date, datetime, timedelta, timezone

from .net import PoliteSession
from .redact import redact

log = logging.getLogger(__name__)

CHART = "https://query1.finance.yahoo.com/v8/finance/chart/{sym}"
SCREENER = "https://api.nasdaq.com/api/screener/stocks?tableonly=true&download=true"
HISTORY_START = date(2023, 12, 1)
BENCHMARK = "SPY"

DEFENSE = {"LMT", "RTX", "NOC", "GD", "LHX", "HII", "LDOS", "BAH", "CACI", "SAIC", "KTOS", "AVAV", "TXT", "BA",
           "TDG", "HWM", "AXON", "PLTR", "PSN", "BWXT", "MRCY", "CW", "HEI", "ESLT", "RKLB"}
SECTOR_MAP = {
    "Technology": "Technology", "Telecommunications": "Technology",
    "Health Care": "Healthcare",
    "Finance": "Financials", "Real Estate": "Financials",
    "Energy": "Energy", "Utilities": "Energy",
    "Industrials": "Industrials", "Basic Materials": "Industrials",
    "Consumer Discretionary": "Consumer", "Consumer Staples": "Consumer",
}
ETF_SECTORS = {"XLK": "Technology", "QQQ": "Technology", "SMH": "Technology", "SOXX": "Technology", "VGT": "Technology",
               "XLE": "Energy", "XLV": "Healthcare", "XLF": "Financials", "XLI": "Industrials", "ITA": "Defense",
               "XAR": "Defense", "XLY": "Consumer", "XLP": "Consumer"}


def yahoo_symbol(ticker: str) -> str:
    return ticker.replace(".", "-")


def bucket(sector: str | None, industry: str | None, ticker: str) -> str:
    if ticker in DEFENSE and ticker != "PLTR":
        return "Defense"
    if industry and re.search(r"aerospace|military|ordnance|defense", industry, re.I):
        return "Defense"
    if ticker in ETF_SECTORS:
        return ETF_SECTORS[ticker]
    return SECTOR_MAP.get(sector or "", "Other")


def clean_name(n: str) -> str:
    n = re.sub(r"\s+(Common Stock|Ordinary Shares|Class [A-C] (Common Stock|Ordinary Shares|Shares)|American Depositary Shares.*|"
               r"Common Shares|Depositary Shares.*|Class [A-C])\b.*$", "", n.strip())
    return n.strip(" ,-")


def refresh_securities(c, session: PoliteSession) -> int:
    """Name, sector and industry for every listed US stock from the Nasdaq screener (one free request)."""
    r = session.get(SCREENER, headers={"User-Agent": "Mozilla/5.0", "Accept": "application/json"})
    r.raise_for_status()
    rows = r.json()["data"]["rows"]
    n = 0
    with c.cursor() as cur:
        for row in rows:
            t = row["symbol"].strip().upper().replace("/", ".").replace("^", ".")
            if not re.match(r"^[A-Z]{1,5}(\.[A-Z]{1,2})?$", t):
                continue
            cur.execute("""INSERT INTO securities (ticker, name, sector, industry, updated_at) VALUES (%s,%s,%s,%s,now())
                           ON CONFLICT (ticker) DO UPDATE SET name=EXCLUDED.name, sector=EXCLUDED.sector,
                           industry=EXCLUDED.industry, updated_at=now()""",
                        (t, clean_name(row.get("name") or t), bucket(row.get("sector"), row.get("industry"), t), row.get("industry")))
            n += 1
    for t, s in ETF_SECTORS.items():
        c.execute("INSERT INTO securities (ticker, name, sector) VALUES (%s,%s,%s) ON CONFLICT (ticker) DO UPDATE SET sector=EXCLUDED.sector",
                  (t, t, s))
    c.execute("INSERT INTO securities (ticker, name, sector) VALUES ('SPY', 'SPDR S&P 500 ETF', 'Other') ON CONFLICT DO NOTHING")
    log.info("Securities: %d from the Nasdaq screener", n)
    return n


def fetch_history(session: PoliteSession, ticker: str, start: date, end: date | None = None) -> list[tuple] | None:
    """Daily rows (d, close, open, high, low, volume), all prices adjusted. None means Yahoo doesn't know the symbol."""
    end = end or date.today() + timedelta(days=1)
    p1 = int(datetime(start.year, start.month, start.day, tzinfo=timezone.utc).timestamp())
    p2 = int(datetime(end.year, end.month, end.day, tzinfo=timezone.utc).timestamp())
    r = session.get(CHART.format(sym=yahoo_symbol(ticker)),
                    params={"period1": p1, "period2": p2, "interval": "1d", "events": "div,splits", "includeAdjustedClose": "true"},
                    headers={"User-Agent": "Mozilla/5.0"})
    if r.status_code == 404:
        return None
    r.raise_for_status()
    return parse_chart(r.json())


def parse_chart(payload: dict) -> list[tuple] | None:
    """Yahoo chart JSON to (d, close, open, high, low, volume) rows.

    The close is the adjusted close. Open, high and low are scaled by the same day's adjclose / close, so a candle
    lines up with the adjusted close and earlier candles don't jump at a split. Volume is left as traded.
    """
    res = (payload.get("chart") or {}).get("result")
    if not res:
        return None
    res = res[0]
    ts = res.get("timestamp") or []
    ind = res.get("indicators", {})
    quote = (ind.get("quote") or [{}])[0]
    raw_close = quote.get("close") or []
    adj = (ind.get("adjclose") or [{}])[0].get("adjclose") or raw_close
    opens, highs, lows, vols = (quote.get(k) or [] for k in ("open", "high", "low", "volume"))
    tz = res.get("meta", {}).get("gmtoffset", -18000)
    at = lambda arr, i: arr[i] if i < len(arr) else None
    out = []
    for i, (t, v) in enumerate(zip(ts, adj)):
        if v is None:
            continue
        d = datetime.fromtimestamp(t + tz, tz=timezone.utc).date()
        rc = at(raw_close, i)
        f = (v / rc) if rc else None
        o, h, lo = at(opens, i), at(highs, i), at(lows, i)
        if f is None or None in (o, h, lo):
            o = h = lo = None
        else:
            o, h, lo = o * f, h * f, lo * f
            # Rounding in the feed can put the close a hair outside the day's range.
            h, lo = max(h, o, v), min(lo, o, v)
        vol = at(vols, i)
        out.append((d, float(v), o, h, lo, int(vol) if vol is not None else None))
    return out


def store(c, ticker: str, rows: list[tuple], replace: bool) -> None:
    if replace:
        c.execute("DELETE FROM prices WHERE ticker = %s", (ticker,))
    with c.cursor() as cur:
        cur.executemany("""INSERT INTO prices (ticker, d, close, open, high, low, volume) VALUES (%s,%s,%s,%s,%s,%s,%s)
                           ON CONFLICT (ticker, d) DO UPDATE SET close = EXCLUDED.close, open = EXCLUDED.open,
                             high = EXCLUDED.high, low = EXCLUDED.low, volume = EXCLUDED.volume""",
                        [(ticker, *r) for r in rows])


def update_ticker(c, session: PoliteSession, ticker: str) -> str:
    last = c.execute("SELECT max(d) AS d FROM prices WHERE ticker = %s", (ticker,)).fetchone()["d"]
    try:
        if last is None:
            rows = fetch_history(session, ticker, HISTORY_START)
            if rows is None:
                status = "missing"
            else:
                store(c, ticker, rows, replace=True)
                status = "ok"
        else:
            rows = fetch_history(session, ticker, last - timedelta(days=10))
            if rows is None:
                status = "missing"
            else:
                # Adjusted closes shift back in time after a split or dividend. If the overlap
                # disagrees with what we stored, refetch the whole history.
                stored = {r["d"]: r["close"] for r in c.execute(
                    "SELECT d, close FROM prices WHERE ticker = %s AND d >= %s", (ticker, last - timedelta(days=10)))}
                drift = any(r[0] in stored and abs(r[1] / stored[r[0]] - 1) > 0.002 for r in rows)
                # Rows stored before candles were kept have no open/high/low: fetch the whole history once.
                no_candles = c.execute("SELECT bool_and(open IS NULL) AS none FROM prices WHERE ticker = %s",
                                       (ticker,)).fetchone()["none"] is True
                if drift or no_candles:
                    rows = fetch_history(session, ticker, HISTORY_START) or rows
                store(c, ticker, rows, replace=drift or no_candles)
                status = "ok"
        err = None
    except Exception as e:  # keep going; one bad symbol shouldn't stop a sync
        status, err = "error", redact(e)[:500]
        log.warning("Price fetch failed for %s: %s", ticker, e)
    c.execute("""INSERT INTO price_meta (ticker, last_fetched, status, error) VALUES (%s, now(), %s, %s)
                 ON CONFLICT (ticker) DO UPDATE SET last_fetched = now(), status = EXCLUDED.status, error = EXCLUDED.error""",
              (ticker, status, err))
    return status


def update_all(c, session: PoliteSession, commit_every: int = 25, progress=None) -> dict:
    """Refresh prices for SPY and every ticker Congress has traded. Unknown symbols are retried weekly."""
    tickers = [r["ticker"] for r in c.execute("""
        SELECT DISTINCT t.ticker FROM trades t
        LEFT JOIN price_meta m ON m.ticker = t.ticker
        WHERE t.ticker IS NOT NULL
          AND (m.ticker IS NULL OR m.status <> 'missing' OR m.last_fetched < now() - interval '7 days')
          AND (m.last_fetched IS NULL OR m.last_fetched < now() - interval '3 hours')
        ORDER BY 1""")]
    if BENCHMARK not in tickers:
        tickers.insert(0, BENCHMARK)
    stats = {"ok": 0, "missing": 0, "error": 0}
    t0 = time.monotonic()
    for i, t in enumerate(tickers, 1):
        stats[update_ticker(c, session, t)] += 1
        if progress and (i % 10 == 0 or i == len(tickers)):
            progress("Prices", i, len(tickers))
        if i % commit_every == 0:
            c.commit()
            log.info("Prices: %d/%d (%.0fs)", i, len(tickers), time.monotonic() - t0)
    c.commit()
    log.info("Prices done: %s", stats)
    return stats
