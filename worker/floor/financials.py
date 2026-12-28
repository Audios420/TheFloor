"""Quarterly cash, debt, revenue and net income from the SEC's free XBRL companyfacts API (no key, SEC_USER_AGENT).

Companies tag the same idea with different names, so each figure tries a short list of standard tags in order and takes
the first one the company uses. A figure it can't find stays empty: nothing is estimated. ETFs and funds file no XBRL
company facts and get no panel.

Periods use the SEC's calendar frames (CY2025Q3 for a quarter's flow, CY2025Q3I for a balance at the quarter's end),
which already pick one value per period across amendments. Most companies report the fourth quarter only inside the
annual total, so a Q4 flow is the year (CY2025) minus that year's first three quarters, and only when all three exist.
"""
from __future__ import annotations

import logging
import re
from datetime import date

from .insiders import refresh_ciks, sec_ticker, user_agent
from .net import PoliteSession

log = logging.getLogger(__name__)

FACTS = "https://data.sec.gov/api/xbrl/companyfacts/CIK{cik:010d}.json"
QUARTERS = 8          # quarters kept per company
REFRESH_DAYS = 30     # companies file every quarter; once a month is enough

# First tag the company uses wins. Balances are read at the quarter's end, flows for the quarter.
CASH_TAGS = ("CashAndCashEquivalentsAtCarryingValue",
             "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents", "Cash")
DEBT_TAGS = ("LongTermDebt", "LongTermDebtAndCapitalLeaseObligations", "DebtLongtermAndShorttermCombinedAmount")
DEBT_PARTS = (("LongTermDebtNoncurrent", "LongTermDebtAndCapitalLeaseObligations"),
              ("LongTermDebtCurrent", "LongTermDebtAndCapitalLeaseObligationsCurrent", "DebtCurrent"))
REVENUE_TAGS = ("Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax",
                "RevenueFromContractWithCustomerIncludingAssessedTax", "SalesRevenueNet")
INCOME_TAGS = ("NetIncomeLoss", "ProfitLoss", "NetIncomeLossAvailableToCommonStockholdersBasic")

Q_FRAME = re.compile(r"^CY(\d{4})Q([1-4])$")
I_FRAME = re.compile(r"^CY(\d{4})Q([1-4])I$")
Y_FRAME = re.compile(r"^CY(\d{4})$")


def _usd(facts: dict, tag: str) -> list[dict]:
    return (((facts.get("facts") or {}).get("us-gaap") or {}).get(tag) or {}).get("units", {}).get("USD") or []


def _by_frame(rows: list[dict], pattern: re.Pattern) -> dict[str, dict]:
    out = {}
    for r in rows:
        fr = r.get("frame") or ""
        if pattern.match(fr) and isinstance(r.get("val"), (int, float)):
            out[fr] = r
    return out


def _balances(facts: dict, tags: tuple[str, ...]) -> dict[str, float]:
    """Quarter -> balance at its end, from the first tag that has any quarter-end values."""
    for tag in tags:
        got = _by_frame(_usd(facts, tag), I_FRAME)
        if got:
            return {fr[:-1]: float(r["val"]) for fr, r in got.items()}
    return {}


def _debt(facts: dict) -> dict[str, float]:
    total = _balances(facts, DEBT_TAGS)
    if total:
        return total
    # Some companies tag only the two parts. Use them only for quarters where the non-current part is there.
    long_part = _balances(facts, DEBT_PARTS[0])
    short_part = _balances(facts, DEBT_PARTS[1])
    return {q: v + short_part.get(q, 0.0) for q, v in long_part.items()}


def _flows(facts: dict, tags: tuple[str, ...]) -> dict[str, float]:
    """Quarter -> amount for the quarter, from the first tag with quarterly values. Q4 = year minus Q1..Q3."""
    for tag in tags:
        rows = _usd(facts, tag)
        quarters = {fr: float(r["val"]) for fr, r in _by_frame(rows, Q_FRAME).items()}
        if not quarters:
            continue
        for fr, r in _by_frame(rows, Y_FRAME).items():
            y = fr[2:]
            parts = [f"CY{y}Q{k}" for k in (1, 2, 3)]
            q4 = f"CY{y}Q4"
            if q4 not in quarters and all(p in quarters for p in parts):
                quarters[q4] = float(r["val"]) - sum(quarters[p] for p in parts)
        return quarters
    return {}


def quarter_end(period: str) -> date:
    y, q = int(period[2:6]), int(period[-1])
    return {1: date(y, 3, 31), 2: date(y, 6, 30), 3: date(y, 9, 30), 4: date(y, 12, 31)}[q]


def parse(facts: dict, keep: int = QUARTERS) -> list[dict]:
    """companyfacts JSON -> the latest `keep` quarters, each with whatever figures were found (others None)."""
    cols = {"cash": _balances(facts, CASH_TAGS), "debt": _debt(facts),
            "revenue": _flows(facts, REVENUE_TAGS), "net_income": _flows(facts, INCOME_TAGS)}
    periods = sorted({p for v in cols.values() for p in v}, key=lambda p: (int(p[2:6]), int(p[-1])))[-keep:]
    return [{"period": p, "period_end": quarter_end(p), **{k: v.get(p) for k, v in cols.items()}} for p in periods]


def save(c, ticker: str, rows: list[dict]) -> None:
    c.execute("DELETE FROM financials WHERE ticker = %s", (ticker,))
    for r in rows:
        c.execute("""INSERT INTO financials (ticker, period, period_end, cash, debt, revenue, net_income)
                     VALUES (%s,%s,%s,%s,%s,%s,%s)""",
                  (ticker, r["period"], r["period_end"], r["cash"], r["debt"], r["revenue"], r["net_income"]))


def mark(c, ticker: str, status: str) -> None:
    c.execute("""INSERT INTO financials_meta (ticker, fetched_at, status) VALUES (%s, now(), %s)
                 ON CONFLICT (ticker) DO UPDATE SET fetched_at = now(), status = EXCLUDED.status""", (ticker, status))


# Most-traded stocks first (then never-read before refreshes), so MSFT and JPM fill in before small names starting with A.
TODO_SQL = """
    SELECT t.ticker FROM trades t
    LEFT JOIN financials_meta f ON f.ticker = t.ticker
    WHERE t.ticker IS NOT NULL AND t.trade_date >= current_date - 730
      AND (f.ticker IS NULL OR f.fetched_at < now() - make_interval(days => %s)
           OR (f.status = 'error' AND f.fetched_at < now() - interval '1 day'))
    GROUP BY t.ticker
    ORDER BY bool_or(f.ticker IS NULL) DESC, count(*) DESC, t.ticker"""


def sync(c, s: PoliteSession, since: date | None = None, budget: int = 150) -> dict:
    """Fetch company facts for stocks Congress traded in the last two years, most-traded first, at most `budget` requests."""
    if not user_agent():
        return {"skipped": "no SEC_USER_AGENT"}
    out = {"companies": 0, "none": 0, "errors": 0}
    used = 0
    if not c.execute("SELECT 1 FROM sec_ciks WHERE updated_at > now() - interval '7 days' LIMIT 1").fetchone():
        refresh_ciks(c, s)
        used += 1
        c.commit()
    ciks = {r["ticker"]: r["cik"] for r in c.execute("SELECT ticker, cik FROM sec_ciks")}
    for row in c.execute(TODO_SQL, (REFRESH_DAYS,)).fetchall():
        if used >= budget:
            break
        t = row["ticker"]
        cik = ciks.get(sec_ticker(t))
        if not cik:
            mark(c, t, "none")      # funds, ETFs and foreign listings without an SEC filer number
            out["none"] += 1
            continue
        try:
            r = s.get(FACTS.format(cik=cik))
            used += 1
            if r.status_code == 404:
                mark(c, t, "none")
                out["none"] += 1
                continue
            r.raise_for_status()
            rows = parse(r.json())
            save(c, t, rows)
            mark(c, t, "ok" if rows else "none")
            out["companies" if rows else "none"] += 1
        except Exception as e:
            c.rollback()
            mark(c, t, "error")
            out["errors"] += 1
            log.warning("Company facts for %s failed: %s", t, e)
        c.commit()
    return out
