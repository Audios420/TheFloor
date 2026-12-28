"""Quarterly cash, debt, revenue and net income from the SEC's free XBRL companyfacts API (no key, SEC_USER_AGENT).

Companies tag the same idea with different names, and switch names over the years (Microsoft's revenue was under
Revenues until 2010, Apple's until 2018). So each figure has a short list of standard tags, ranked by how recent each
tag's latest period is, newest first, ties going to the list order. Each quarter comes from the best-ranked tag that
has it, so a tag the company stopped using never hides the one it uses now. A figure it can't find stays empty:
nothing is estimated. ETFs and funds file no XBRL company facts and get no panel.

Only facts from the company's own 10-K and 10-Q reports count: a proxy statement repeats some figures rounded, at
times in millions, and the SEC's frames can pick those. Periods come from each fact's own start and end dates, not
from the SEC's calendar frames, because many companies' quarters don't follow the calendar (FedEx's ended in August,
November, February and May until it moved to calendar years in 2026). Each quarter is labelled by the calendar quarter
it mostly falls in (CY2025Q3), and period_end is the company's real end date. Most companies report the fourth
quarter only inside the annual total, so it is the fiscal year minus the three quarters inside that year, and only
when all three are there.
"""
from __future__ import annotations

import logging
import re
from datetime import date, timedelta

from .insiders import refresh_ciks, sec_ticker, user_agent
from .net import PoliteSession

log = logging.getLogger(__name__)

FACTS = "https://data.sec.gov/api/xbrl/companyfacts/CIK{cik:010d}.json"
QUARTERS = 8          # quarters kept per company
REFRESH_DAYS = 30     # companies file every quarter; once a month is enough
# Companies read by an older version of this parser are read again on the next syncs, most-traded first.
# 2: tags ranked by their latest period, fiscal fourth quarters, real period ends, 10-K/10-Q facts only, bank flag.
PARSER_VERSION = 2

# Balances are read at the quarter's end, flows for the quarter.
CASH_TAGS = ("CashAndCashEquivalentsAtCarryingValue",
             # Also what banks report as cash: cash and due from banks plus deposits with banks (JPMorgan).
             "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents", "Cash")
DEBT_TAGS = ("LongTermDebt", "LongTermDebtAndCapitalLeaseObligations", "DebtLongtermAndShorttermCombinedAmount")
DEBT_PARTS = (("LongTermDebtNoncurrent", "LongTermDebtAndCapitalLeaseObligations"),
              ("LongTermDebtCurrent", "LongTermDebtAndCapitalLeaseObligationsCurrent", "DebtCurrent"))
REVENUE_TAGS = ("Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax",
                "RevenueFromContractWithCustomerIncludingAssessedTax", "SalesRevenueNet",
                # Banks: total net revenue, the top line of JPMorgan's income statement.
                "RevenuesNetOfInterestExpense")
INCOME_TAGS = ("NetIncomeLoss", "ProfitLoss", "NetIncomeLossAvailableToCommonStockholdersBasic")
# Balance-sheet lines only banks have. JPMorgan tags its long-term debt in no standard way, so the stock page says
# that banks report it differently instead of showing it as missing.
BANK_TAGS = ("CashAndDueFromBanks", "InterestBearingDepositsInBanks")

FORMS = re.compile(r"^(10-K|10-Q|10-KT|10-QT|20-F|40-F)(/A)?$")
QUARTER_DAYS = (75, 105)    # a quarter's length, end minus start (a 14-week quarter is 97)
YEAR_DAYS = (340, 380)      # a fiscal year's length (a 53-week year is 370)
SLACK = timedelta(days=3)   # the next period starts the day after the last one ends, give or take a weekend
MATCH = timedelta(days=10)  # a figure whose end is further than this from its row's end is left out of that row
BANK_RECENT = timedelta(days=400)


def _d(s) -> date | None:
    try:
        return date.fromisoformat(str(s)[:10])
    except (TypeError, ValueError):
        return None


def _usd(facts: dict, tag: str) -> list[dict]:
    """The tag's USD facts from the company's own 10-K and 10-Q reports that have a number and readable dates."""
    rows = (((facts.get("facts") or {}).get("us-gaap") or {}).get(tag) or {}).get("units", {}).get("USD") or []
    out = []
    for r in rows:
        v = r.get("val")
        if isinstance(v, bool) or not isinstance(v, (int, float)) or not FORMS.match(str(r.get("form") or "")):
            continue
        end = _d(r.get("end"))
        start = _d(r.get("start")) if r.get("start") else None
        if not end or (r.get("start") and not start):
            continue
        out.append({"start": start, "end": end, "val": float(v), "filed": _d(r.get("filed")) or date.min,
                    "framed": bool(r.get("frame"))})
    return out


def _latest(rows: list[dict], key) -> dict:
    """One fact per period: the latest filed (a restatement replaces the first figure), noting when it was first filed."""
    out: dict = {}
    for r in rows:
        k = key(r)
        cur = out.get(k)
        if cur is None:
            out[k] = dict(r, first=r["filed"])
        elif (r["filed"], r["framed"]) > (cur["filed"], cur["framed"]):
            out[k] = dict(r, first=min(cur["first"], r["filed"]))
        else:
            cur["first"] = min(cur["first"], r["filed"])
    return out


def quarter_end(period: str) -> date:
    y, q = int(period[2:6]), int(period[-1])
    return {1: date(y, 3, 31), 2: date(y, 6, 30), 3: date(y, 9, 30), 4: date(y, 12, 31)}[q]


def flow_label(start: date, end: date) -> str:
    """The calendar quarter a period mostly falls in: the one holding its middle day."""
    mid = start + (end - start) / 2
    return f"CY{mid.year}Q{(mid.month - 1) // 3 + 1}"


def instant_label(end: date) -> str:
    """The calendar quarter whose last day is nearest a balance's date (FedEx's August 31 belongs to Q3)."""
    _, y, q = min((abs((quarter_end(f"CY{y}Q{q}") - end).days), y, q)
                  for y in (end.year - 1, end.year, end.year + 1) for q in (1, 2, 3, 4))
    return f"CY{y}Q{q}"


def _pick(out: dict, label: str, p: dict) -> None:
    """Two different periods with one label (a later report's recast comparative, say): reported beats derived, and
    the one the company reported first wins, which keeps a company's own quarters in order."""
    cur = out.get(label)
    if cur is None or (p.get("derived", False), p["first"]) < (cur.get("derived", False), cur["first"]):
        out[label] = p


def _tag_flows(rows: list[dict]) -> dict[str, dict]:
    """Quarter label -> {val, end, ...} for one tag, with fiscal fourth quarters worked out from the annual total."""
    def days(r):
        return (r["end"] - r["start"]).days
    quarters = list(_latest([r for r in rows if r["start"] and QUARTER_DAYS[0] <= days(r) <= QUARTER_DAYS[1]],
                            key=lambda r: (r["start"], r["end"])).values())
    years = _latest([r for r in rows if r["start"] and YEAR_DAYS[0] <= days(r) <= YEAR_DAYS[1]],
                    key=lambda r: (r["start"], r["end"])).values()
    periods = [dict(q, derived=False) for q in quarters]
    for y in years:
        # The year's first three quarters, each starting the day after the last one ends.
        chain, cur = [], y["start"]
        for _ in range(3):
            nxt = [q for q in quarters if abs(q["start"] - cur) <= SLACK and q["end"] < y["end"] - SLACK]
            if not nxt:
                break
            q = min(nxt, key=lambda q: abs(days(q) - 91))
            chain.append(q)
            cur = q["end"] + timedelta(days=1)
        if len(chain) < 3:
            continue
        if any(abs(q["start"] - cur) <= SLACK and abs(q["end"] - y["end"]) <= SLACK for q in quarters):
            continue  # the company reported its fourth quarter itself
        if not QUARTER_DAYS[0] <= (y["end"] - cur).days <= QUARTER_DAYS[1]:
            continue
        periods.append({"start": cur, "end": y["end"], "val": y["val"] - sum(q["val"] for q in chain),
                        "first": y["first"], "derived": True})
    out: dict[str, dict] = {}
    for p in periods:
        _pick(out, flow_label(p["start"], p["end"]), p)
    return out


def _tag_balances(rows: list[dict]) -> dict[str, dict]:
    """Quarter label -> {val, end, ...} for one tag's balances (facts with an end date only)."""
    out: dict[str, dict] = {}
    for p in _latest([r for r in rows if r["start"] is None], key=lambda r: r["end"]).values():
        _pick(out, instant_label(p["end"]), p)
    return out


def _merge(series: list[dict[str, dict]]) -> dict[str, dict]:
    """Each quarter from the best-ranked series that has it; series ranked by their latest end, then list order."""
    ranked = sorted((i for i, s in enumerate(series) if s),
                    key=lambda i: (-max(p["end"] for p in series[i].values()).toordinal(), i))
    out: dict[str, dict] = {}
    for i in ranked:
        for label, p in series[i].items():
            out.setdefault(label, p)
    return out


def _flows(facts: dict, tags: tuple[str, ...]) -> dict[str, dict]:
    return _merge([_tag_flows(_usd(facts, t)) for t in tags])


def _balances(facts: dict, tags: tuple[str, ...]) -> dict[str, dict]:
    return _merge([_tag_balances(_usd(facts, t)) for t in tags])


def _debt(facts: dict) -> dict[str, dict]:
    # Some companies tag only the two parts. They count for quarters where the non-current part is there.
    long_part, short_part = _balances(facts, DEBT_PARTS[0]), _balances(facts, DEBT_PARTS[1])
    parts = {}
    for label, p in long_part.items():
        s = short_part.get(label)
        parts[label] = dict(p, val=p["val"] + (s["val"] if s and abs(s["end"] - p["end"]) <= MATCH else 0.0))
    return _merge([_tag_balances(_usd(facts, t)) for t in DEBT_TAGS] + [parts])


def _order(period: str) -> tuple[int, int]:
    return int(period[2:6]), int(period[-1])


def parse(facts: dict, keep: int = QUARTERS) -> list[dict]:
    """companyfacts JSON -> the latest `keep` quarters, each with whatever figures were found (others None)."""
    cols = {"cash": _balances(facts, CASH_TAGS), "debt": _debt(facts),
            "revenue": _flows(facts, REVENUE_TAGS), "net_income": _flows(facts, INCOME_TAGS)}
    periods = sorted({p for v in cols.values() for p in v}, key=_order)[-keep:]
    out = []
    for p in periods:
        # The row ends when the company's quarter ended: the flows' end first, else the balance date.
        end = next(cols[k][p]["end"] for k in ("revenue", "net_income", "cash", "debt") if p in cols[k])
        row = {"period": p, "period_end": end}
        for k, v in cols.items():
            f = v.get(p)
            row[k] = f["val"] if f and abs(f["end"] - end) <= MATCH else None
        out.append(row)
    return out


def is_bank(facts: dict) -> bool:
    """The company has a bank's balance-sheet lines in its recent reports."""
    tags = CASH_TAGS + DEBT_TAGS + REVENUE_TAGS + INCOME_TAGS
    newest = max((r["end"] for t in tags for r in _usd(facts, t)), default=None)
    bank = max((r["end"] for t in BANK_TAGS for r in _usd(facts, t)), default=None)
    return bool(newest and bank and bank >= newest - BANK_RECENT)


def save(c, ticker: str, rows: list[dict]) -> None:
    c.execute("DELETE FROM financials WHERE ticker = %s", (ticker,))
    for r in rows:
        c.execute("""INSERT INTO financials (ticker, period, period_end, cash, debt, revenue, net_income)
                     VALUES (%s,%s,%s,%s,%s,%s,%s)""",
                  (ticker, r["period"], r["period_end"], r["cash"], r["debt"], r["revenue"], r["net_income"]))


def mark(c, ticker: str, status: str, bank: bool = False) -> None:
    c.execute("""INSERT INTO financials_meta (ticker, fetched_at, status, bank, parser_version) VALUES (%s, now(), %s, %s, %s)
                 ON CONFLICT (ticker) DO UPDATE SET fetched_at = now(), status = EXCLUDED.status, bank = EXCLUDED.bank,
                   parser_version = EXCLUDED.parser_version""", (ticker, status, bank, PARSER_VERSION))


# Most-traded stocks first, whether they were never read or are due again, so a parser fix reaches MSFT and JPM on the
# next sync instead of after every small company has had its first read. All of them fit in a few days of syncs.
# A company read by an older parser counts as due, so a fix reaches every company without waiting a month.
TODO_SQL = f"""
    SELECT t.ticker FROM trades t
    LEFT JOIN financials_meta f ON f.ticker = t.ticker
    WHERE t.ticker IS NOT NULL AND t.trade_date >= current_date - 730
      AND (f.ticker IS NULL OR f.fetched_at < now() - make_interval(days => %s)
           OR f.parser_version < {int(PARSER_VERSION)}
           OR (f.status = 'error' AND f.fetched_at < now() - interval '1 day'))
    GROUP BY t.ticker
    ORDER BY count(*) DESC, t.ticker"""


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
            facts = r.json()
            rows = parse(facts)
            save(c, t, rows)
            mark(c, t, "ok" if rows else "none", is_bank(facts))
            out["companies" if rows else "none"] += 1
        except Exception as e:
            c.rollback()
            mark(c, t, "error")
            out["errors"] += 1
            log.warning("Company facts for %s failed: %s", t, e)
        c.commit()
    return out
