"""Federal contract awards from USAspending.gov, and the contract_rise context flag.

No key is needed. Set USASPENDING_ENABLED=0 to turn the step off. Awards are matched to a stock by searching recipient
names for the company's core name (floor/names.py), so subsidiaries with other names are missed and namesakes can be
counted. Amounts are obligations (money committed) per federal fiscal quarter, which starts in October.

contract_rise: a member bought a stock, and the company's awards in the two quarters after the trade's quarter came to
at least RISE times the two quarters up to it, and at least MIN_RISE more. All four quarters must have been read. Contract
news is often public before an award posts, so this marks a change worth a look, not a link to the trade.
"""
from __future__ import annotations

import logging
import os
import time
from datetime import date, timedelta

from .flagstore import replace_flags
from .names import company_name, core_name
from .net import PoliteSession

log = logging.getLogger(__name__)

API = "https://api.usaspending.gov/api/v2/search/spending_over_time/"
CONTRACTS = ["A", "B", "C", "D"]   # definitive contracts, purchase orders, delivery orders, BPA calls
RISE = 1.5
MIN_RISE = 50_000_000


def enabled() -> bool:
    return os.environ.get("USASPENDING_ENABLED", "1") != "0"


def fiscal_to_calendar(fy: int, fq: int) -> date:
    """Federal fiscal Q1 of FY2025 is Oct-Dec 2024."""
    month = (fq - 1) * 3 + 10
    year = fy - 1
    if month > 12:
        month -= 12
        year += 1
    return date(year, month, 1)


def quarter_start(d: date) -> date:
    return date(d.year, (d.month - 1) // 3 * 3 + 1, 1)


def add_quarters(d: date, n: int) -> date:
    m = d.month - 1 + 3 * n
    return date(d.year + m // 12, m % 12 + 1, 1)


def sync(c, s: PoliteSession, since: date, budget: int = 400) -> dict:
    """Awards per quarter for companies traded since `since`, refreshed weekly per company.

    USAspending can take 10 seconds an answer, so a run (floor/outside.py) stops asking after CONTRACTS_MINUTES (0 = no limit). Each company
    is saved as it's read, and the next run carries on: companies never read first, then the ones read longest ago."""
    if not enabled():
        return {"skipped": "USASPENDING_ENABLED=0"}
    minutes = float(os.environ.get("CONTRACTS_MINUTES", "10") or 0)
    t0 = time.monotonic()
    used, out = 0, {"companies": 0, "quarters": 0, "errors": 0}
    start = date(since.year - 1, 10, 1)
    # The check date is compared as text (YYYY-MM-DD sorts by date). Postgres may test it on every kv row before it looks
    # at the key, and kv also holds numbers and objects: a ::date cast there stopped this step on every sync.
    todo = c.execute("""
        SELECT t.ticker, max(s.name) AS name FROM trades t JOIN securities s ON s.ticker = t.ticker
        WHERE t.trade_date >= %s AND s.name IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM kv WHERE key = 'usas:' || t.ticker AND value #>> '{}' > (current_date - 7)::text)
        GROUP BY t.ticker
        ORDER BY (SELECT value #>> '{}' FROM kv WHERE key = 'usas:' || t.ticker) NULLS FIRST, count(*) DESC""", (since,)).fetchall()
    for r in todo:
        if used >= budget or (minutes and time.monotonic() - t0 >= minutes * 60):
            out["budget_hit"] = True
            break
        core = core_name(company_name(r["ticker"], r["name"]))
        if not core:
            continue
        body = {"group": "quarter", "filters": {"recipient_search_text": [core], "award_type_codes": CONTRACTS,
                                                "time_period": [{"start_date": start.isoformat(), "end_date": date.today().isoformat()}]}}
        try:
            resp = s.post(API, json=body)
            used += 1
            resp.raise_for_status()
            results = resp.json().get("results") or []
        except Exception as e:
            out["errors"] += 1
            log.warning("USAspending %s failed: %s", r["ticker"], e)
            continue
        c.execute("DELETE FROM contract_awards WHERE ticker = %s", (r["ticker"],))
        for x in results:
            tp = x.get("time_period") or {}
            fy, fq = int(tp.get("fiscal_year") or 0), int(tp.get("quarter") or 0)
            if not fy or not fq:
                continue
            c.execute("""INSERT INTO contract_awards (ticker, q_start, fiscal_year, fiscal_q, amount) VALUES (%s,%s,%s,%s,%s)
                         ON CONFLICT (ticker, q_start) DO UPDATE SET amount = EXCLUDED.amount""",
                      (r["ticker"], fiscal_to_calendar(fy, fq), fy, fq, float(x.get("aggregated_amount") or 0)))
            out["quarters"] += 1
        c.execute("""INSERT INTO kv (key, value) VALUES (%s, to_jsonb(%s::text))
                     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value""", ("usas:" + r["ticker"], date.today().isoformat()))
        out["companies"] += 1
        c.commit()
    out["requests"] = used
    return out


def rise_for(trade_date: date, by_q: dict[date, float]) -> dict | None:
    q0 = quarter_start(trade_date)
    before_qs = [add_quarters(q0, -1), q0]
    after_qs = [add_quarters(q0, 1), add_quarters(q0, 2)]
    # Wait until both later quarters have data. An earlier quarter that was never read (before the first one fetched) is
    # unknown, not $0; a quarter without awards is stored as 0.
    if any(q not in by_q for q in before_qs + after_qs):
        return None
    before = sum(by_q[q] for q in before_qs)
    after = sum(by_q[q] for q in after_qs)
    if after >= RISE * max(before, 1) and after - before >= MIN_RISE:
        return {"before": round(before), "after": round(after), "from": after_qs[0].isoformat(),
                "to": (add_quarters(after_qs[1], 1) - timedelta(days=1)).isoformat()}
    return None


def compute_flags(c) -> int:
    awards: dict[str, dict[date, float]] = {}
    for r in c.execute("SELECT ticker, q_start, amount FROM contract_awards"):
        awards.setdefault(r["ticker"], {})[r["q_start"]] = r["amount"]
    found: dict[int, dict] = {}
    if awards:
        for t in c.execute("""SELECT id, ticker, trade_date FROM trades WHERE type = 'buy' AND option_kind IS DISTINCT FROM 'put'
                              AND trade_date IS NOT NULL AND ticker = ANY(%s)""", (list(awards),)).fetchall():
            hit = rise_for(t["trade_date"], awards[t["ticker"]])
            if hit:
                found[t["id"]] = hit
    return replace_flags(c, "contract_rise", found)
