"""Lobbying spend from LDA.gov (Lobbying Disclosure Act reports), and the lobby_rise context flag.

No key is needed (15 requests a minute); a free LDA_API_KEY raises that to 120. lda.senate.gov closed after July 31,
2026, so this reads lda.gov. Set LDA_ENABLED=0 to turn the step off.

A quarter's spend for a company is the income outside lobbying firms reported from it plus the expenses it reported for
its own lobbyists. Clients are matched to stocks by name (floor/names.py), so a company that lobbies under another
name can be missed, and a namesake can slip in.

lobby_rise: a member traded a stock in a quarter when the company spent at least RISE times its average for the four
quarters before, and at least MIN_SPEND. Lobbying is routine for big companies, so this marks a change worth a look,
not a link to the trade.
"""
from __future__ import annotations

import logging
import os
from datetime import date

from .flagstore import replace_flags
from .names import core_name, words
from .net import PoliteSession

log = logging.getLogger(__name__)

API = "https://lda.gov/api/v1/filings/"
PERIODS = {"first_quarter": 1, "second_quarter": 2, "third_quarter": 3, "fourth_quarter": 4}
RISE = 1.5
MIN_SPEND = 100_000


def enabled() -> bool:
    return os.environ.get("LDA_ENABLED", "1") != "0"


def client_matches(name: str, core: str) -> bool:
    w = words(name)
    if w and w[0] == "the":
        w = w[1:]
    text = " ".join(w)
    return text == core or text.startswith(core + " ")


def quarter_rows(filings: list[dict], core: str) -> dict[tuple[int, int], dict]:
    """Sum one company's reports by (year, quarter). Skips reports for other clients and amendments' duplicates."""
    out: dict[tuple[int, int], dict] = {}
    seen: set[tuple] = set()
    for f in sorted(filings, key=lambda f: f.get("dt_posted") or "", reverse=True):
        q = PERIODS.get(f.get("filing_period") or "")
        if not q or not client_matches((f.get("client") or {}).get("name") or "", core):
            continue
        # An amendment restates a report: keep the latest per registrant, client and quarter.
        key = ((f.get("registrant") or {}).get("id"), (f.get("client") or {}).get("id"), f.get("filing_year"), q)
        if key in seen:
            continue
        seen.add(key)
        amt = float(f.get("income") or 0) + float(f.get("expenses") or 0)
        row = out.setdefault((int(f["filing_year"]), q), {"amount": 0.0, "filings": 0, "issues": set()})
        row["amount"] += amt
        row["filings"] += 1
        for a in f.get("lobbying_activities") or []:
            if a.get("general_issue_code_display"):
                row["issues"].add(a["general_issue_code_display"])
    return out


def sync(c, s: PoliteSession, since: date, budget: int = 300) -> dict:
    """Fetch reports for traded companies, a company-year at a time (the current year again after 30 days)."""
    if not enabled():
        return {"skipped": "LDA_ENABLED=0"}
    key = os.environ.get("LDA_API_KEY") or None
    headers = {"Authorization": f"Token {key}"} if key else {}
    used, out = 0, {"companies": 0, "quarters": 0}
    todo = c.execute("""
        SELECT t.ticker, max(s.name) AS name FROM trades t JOIN securities s ON s.ticker = t.ticker
        WHERE t.trade_date >= %s AND s.name IS NOT NULL GROUP BY t.ticker ORDER BY count(*) DESC""", (since,)).fetchall()
    for r in todo:
        core = core_name(r["name"])
        if not core:
            continue
        for year in range(since.year - 1, date.today().year + 1):
            done = c.execute("SELECT value #>> '{}' AS v FROM kv WHERE key = %s", (f"lda:{r['ticker']}:{year}",)).fetchone()
            if done and (year < date.today().year or (date.fromisoformat(done["v"]) - date.today()).days > -30):
                continue
            filings, url, params = [], API, {"client_name": core, "filing_year": year, "page_size": 25}
            try:
                while url and used < budget:
                    resp = s.get(url, params=params, headers=headers)
                    used += 1
                    resp.raise_for_status()
                    j = resp.json()
                    filings += j.get("results") or []
                    url, params = j.get("next"), None
            except Exception as e:
                log.warning("LDA %s %s failed: %s", r["ticker"], year, e)
                continue
            if url:  # budget ran out mid-company: try again next sync
                break
            rows = quarter_rows(filings, core)
            c.execute("DELETE FROM lobbying WHERE ticker = %s AND year = %s", (r["ticker"], year))
            for (y, q), v in rows.items():
                c.execute("""INSERT INTO lobbying (ticker, year, quarter, amount, filings, issues) VALUES (%s,%s,%s,%s,%s,%s)
                             ON CONFLICT (ticker, year, quarter) DO UPDATE SET amount = EXCLUDED.amount,
                             filings = EXCLUDED.filings, issues = EXCLUDED.issues""",
                          (r["ticker"], y, q, v["amount"], v["filings"], sorted(v["issues"])))
            c.execute("""INSERT INTO kv (key, value) VALUES (%s, to_jsonb(%s::text))
                         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value""", (f"lda:{r['ticker']}:{year}", date.today().isoformat()))
            out["quarters"] += len(rows)
            c.commit()
        out["companies"] += 1
        if used >= budget:
            out["budget_hit"] = True
            break
    out["requests"] = used
    return out


FLAGS_SQL = """
SELECT t.id, l.year, l.quarter, l.amount, l.issues,
       (SELECT avg(p.amount) FROM lobbying p WHERE p.ticker = l.ticker
          AND (p.year * 4 + p.quarter) BETWEEN (l.year * 4 + l.quarter) - 4 AND (l.year * 4 + l.quarter) - 1) AS prior,
       (SELECT count(*) FROM lobbying p WHERE p.ticker = l.ticker
          AND (p.year * 4 + p.quarter) BETWEEN (l.year * 4 + l.quarter) - 4 AND (l.year * 4 + l.quarter) - 1) AS n
FROM trades t
JOIN lobbying l ON l.ticker = t.ticker AND l.year = extract(year FROM t.trade_date)
  AND l.quarter = extract(quarter FROM t.trade_date)
WHERE t.trade_date IS NOT NULL AND t.type IN ('buy', 'sell')
"""


def compute_flags(c) -> int:
    found: dict[int, dict] = {}
    for r in c.execute(FLAGS_SQL).fetchall():
        prior = float(r["prior"] or 0)
        if r["n"] >= 2 and prior > 0 and r["amount"] >= MIN_SPEND and r["amount"] >= RISE * prior:
            found[r["id"]] = {"quarter": f"{r['year']} Q{r['quarter']}", "amount": round(r["amount"]),
                              "prior": round(prior), "issues": list(r["issues"] or [])[:3]}
    return replace_flags(c, "lobby_rise", found)
