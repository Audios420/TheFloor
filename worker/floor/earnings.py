"""Earnings release dates from SEC 8-K filings (item 2.02, results of operations), and the before_earnings flag.

The dates come from the same SEC submissions files the Form 4 step reads (floor/insiders.py), so this needs the same
SEC_USER_AGENT and no extra requests.

before_earnings: a member traded at least MIN_AMOUNT of a stock within EARNINGS_DAYS before the company reported
results. Earnings dates are announced ahead and are public, so this shows timing, not knowledge, and with four reports a
year about one trade in thirteen lands in such a window by chance. The 8-K date can trail the release by a day.
"""
from __future__ import annotations

from datetime import date, timedelta

from .flagstore import replace_flags

EARNINGS_DAYS = 7
MIN_AMOUNT = 15_001   # the $15,001-$50,000 range and up; smaller trades are mostly noise here


def earnings_list(sub: dict) -> list[dict]:
    """8-K filings with item 2.02 in one submissions block: the report date (or the filing date) and accession."""
    out = []
    forms, items = sub.get("form", []), sub.get("items", [])
    filed, report, acc = sub.get("filingDate", []), sub.get("reportDate", []), sub.get("accessionNumber", [])
    for i, form in enumerate(forms):
        if form != "8-K" or i >= len(items) or "2.02" not in (items[i] or "").split(","):
            continue
        d = (report[i] if i < len(report) and report[i] else None) or (filed[i] if i < len(filed) else None)
        if d:
            out.append({"d": date.fromisoformat(d), "accession": acc[i] if i < len(acc) else None})
    return out


def save(c, ticker: str, rows: list[dict]) -> int:
    for r in rows:
        c.execute("INSERT INTO earnings_dates (ticker, d, accession) VALUES (%s,%s,%s) ON CONFLICT DO NOTHING",
                  (ticker, r["d"], r["accession"]))
    return len(rows)


def compute_flags(c) -> int:
    """Rebuild before_earnings flags. Returns how many trades are flagged."""
    found: dict[int, dict] = {}
    for r in c.execute("""
            SELECT t.id, t.trade_date, min(e.d) AS d FROM trades t
            JOIN earnings_dates e ON e.ticker = t.ticker AND e.d > t.trade_date AND e.d <= t.trade_date + %s
            WHERE t.type IN ('buy', 'sell') AND t.trade_date IS NOT NULL AND coalesce(t.amount_low, 0) >= %s
            GROUP BY t.id, t.trade_date""", (EARNINGS_DAYS, MIN_AMOUNT)).fetchall():
        found[r["id"]] = {"earnings_date": r["d"].isoformat(), "days": (r["d"] - r["trade_date"]).days}
    return replace_flags(c, "before_earnings", found)


def next_after(d: date, dates: list[date]) -> date | None:
    """The first earnings date after d, within EARNINGS_DAYS (for tests and callers that hold dates)."""
    later = [x for x in sorted(dates) if d < x <= d + timedelta(days=EARNINGS_DAYS)]
    return later[0] if later else None
