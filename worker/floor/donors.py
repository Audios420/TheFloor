"""FEC: corporate PAC money to members' campaigns, and the donor context flag.

Needs a free api.data.gov key (FEC_API_KEY, or DATA_GOV_API_KEY for one key across the FEC and Congress.gov). Without
one the step is skipped. The FEC allows 1,000 requests an hour per key, so the first fill takes a while: each run
stops at its request budget or OUTSIDE_MINUTES, and the next one (floor/outside.py) carries on.

How a PAC is tied to a stock: the FEC lists each corporate PAC (organization type C) under its own name, such as
"LOCKHEED MARTIN CORPORATION EMPLOYEES' POLITICAL ACTION COMMITTEE". A PAC counts for a company when its name starts with
the company's core name (floor/names.py). Mismatches go in ALIASES (another name to search) or company_pacs rows with
method 'manual'.

donor: a member traded a stock, and that company's PAC gave to the member's campaign in the same two-year cycle or the one
before. It shows a relationship, not a motive: big companies give to hundreds of members, and a PAC is funded by
employees, not company money.
"""
from __future__ import annotations

import json
import logging
import os
import time
from datetime import date

from .flagstore import replace_flags
from .names import company_name, core_name, words
from .net import PoliteSession, stop_time

log = logging.getLogger(__name__)

API = "https://api.open.fec.gov/v1"
# Tickers whose PAC goes by another name.
ALIASES = {"GOOGL": ["Google"], "GOOG": ["Google"], "META": ["Facebook", "Meta Platforms"], "BRK.B": ["Berkshire Hathaway"],
           "BRK-B": ["Berkshire Hathaway"]}


def api_key() -> str | None:
    return os.environ.get("FEC_API_KEY") or os.environ.get("DATA_GOV_API_KEY") or None


def cycle_of(d: date) -> int:
    """FEC two-year cycles end in even years: a 2025 or 2026 date is in the 2026 cycle."""
    return d.year + (d.year % 2)


def pac_matches(pac_name: str, core: str) -> bool:
    w = words(pac_name)
    if w and w[0] == "the":
        w = w[1:]
    return " ".join(w).startswith(core + " ") or " ".join(w) == core


class Fec:
    def __init__(self, s: PoliteSession, key: str, budget: int):
        self.s, self.key, self.budget, self.used, self.stop = s, key, budget, 0, stop_time()

    def get(self, path: str, **params) -> dict:
        if self.used >= self.budget or time.monotonic() >= self.stop:
            raise BudgetSpent()
        self.used += 1
        r = self.s.get(API + path, params={"api_key": self.key, **params})
        r.raise_for_status()
        return r.json()


class BudgetSpent(Exception):
    pass


def sync_member_committees(c, fec: Fec) -> int:
    rows = c.execute("SELECT id, fec_ids FROM members WHERE in_office AND fec_ids IS NOT NULL AND fec_ids <> '{}'").fetchall()
    by_cand = {cid: r["id"] for r in rows for cid in r["fec_ids"]}
    ids = list(by_cand)
    n = 0
    for i in range(0, len(ids), 50):
        page = fec.get("/candidates/search/", candidate_id=ids[i:i + 50], per_page=100)
        for cand in page.get("results", []):
            mid = by_cand.get(cand.get("candidate_id"))
            for pc in cand.get("principal_committees") or []:
                if mid and pc.get("committee_id"):
                    c.execute("""INSERT INTO fec_member_committees (committee_id, member_id, candidate_id, name)
                                 VALUES (%s,%s,%s,%s) ON CONFLICT (committee_id) DO UPDATE
                                 SET member_id = EXCLUDED.member_id, candidate_id = EXCLUDED.candidate_id, name = EXCLUDED.name""",
                              (pc["committee_id"], mid, cand["candidate_id"], pc.get("name")))
                    n += 1
    return n


def find_pacs(fec: Fec, ticker: str, company: str) -> list[dict]:
    names = ALIASES.get(ticker, []) + [company]
    found: dict[str, dict] = {}
    for name in names:
        core = core_name(name)
        if not core:
            continue
        page = fec.get("/committees/", q=core, organization_type="C", per_page=20)
        for cm in page.get("results", []):
            if pac_matches(cm.get("name") or "", core):
                found[cm["committee_id"]] = {"committee_id": cm["committee_id"], "name": cm["name"]}
    return list(found.values())


def cycles_since(since: date) -> list[int]:
    return sorted({cycle_of(since), *range(cycle_of(since), cycle_of(date.today()) + 1, 2)})


def store_gifts(c, fec: Fec, committee_id: str, cycles: list[int]) -> int:
    """One PAC's gifts per member campaign and cycle, replacing what's stored."""
    rows, pg = [], 1
    while True:
        j = fec.get("/schedules/schedule_b/by_recipient_id/", committee_id=committee_id, cycle=cycles, per_page=100, page=pg)
        rows += j.get("results", [])
        if pg >= (j.get("pagination") or {}).get("pages", 1):
            break
        pg += 1
    c.execute("DELETE FROM pac_gifts WHERE committee_id = %s", (committee_id,))
    for g in rows:
        if g.get("recipient_id") and g.get("cycle"):
            c.execute("""INSERT INTO pac_gifts (committee_id, recipient_id, cycle, total, n) VALUES (%s,%s,%s,%s,%s)
                         ON CONFLICT (committee_id, recipient_id, cycle) DO UPDATE SET total = EXCLUDED.total, n = EXCLUDED.n""",
                      (committee_id, g["recipient_id"], int(g["cycle"]), float(g.get("total") or 0), g.get("count")))
    _mark(c, "fec_gifts_at:" + committee_id)
    return len(rows)


def _mark(c, key: str) -> None:
    c.execute("INSERT INTO kv (key, value) VALUES (%s, %s) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
              (key, json.dumps(date.today().isoformat())))


MAX_ERRORS = 5   # in a row: the site is down or refusing, so leave the rest for the next sync


def sync(c, s: PoliteSession, since: date, budget: int = 600) -> dict:
    key = api_key()
    if not key:
        return {"skipped": "no FEC_API_KEY or DATA_GOV_API_KEY"}
    fec = Fec(s, key, budget)
    out = {"member_committees": 0, "companies_checked": 0, "pacs": 0, "gift_rows": 0, "errors": 0}
    try:
        if not c.execute("SELECT 1 FROM fec_member_committees LIMIT 1").fetchone() or \
                c.execute("SELECT 1 FROM kv WHERE key = 'fec_members_at' AND value #>> '{}' < (current_date - 30)::text").fetchone():
            out["member_committees"] = sync_member_committees(c, fec)
            c.execute("INSERT INTO kv (key, value) VALUES ('fec_members_at', %s) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
                      (json.dumps(date.today().isoformat()),))
            c.commit()
        # Companies traded since `since` whose PAC search is missing or older than 90 days.
        todo = c.execute("""
            SELECT t.ticker, s.name FROM trades t JOIN securities s ON s.ticker = t.ticker
            WHERE t.trade_date >= %s AND s.name IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM kv WHERE key = 'fec_pac_checked:' || t.ticker
                              AND value #>> '{}' > (current_date - 90)::text)  -- text, not ::date: see contracts.sync
            GROUP BY t.ticker, s.name ORDER BY count(*) DESC""", (since,)).fetchall()
        # Each company's gifts are read right after its PACs are found, so the most-traded stocks have flags after the first
        # sync instead of after every company has been looked up.
        cycles, failed = cycles_since(since), 0
        for r in todo:
            try:
                pacs = find_pacs(fec, r["ticker"], company_name(r["ticker"], r["name"]))
                c.execute("DELETE FROM company_pacs WHERE ticker = %s AND method = 'auto'", (r["ticker"],))
                for p in pacs:
                    c.execute("""INSERT INTO company_pacs (ticker, committee_id, pac_name, method) VALUES (%s,%s,%s,'auto')
                                 ON CONFLICT DO NOTHING""", (r["ticker"], p["committee_id"], p["name"]))
                _mark(c, "fec_pac_checked:" + r["ticker"])
                out["companies_checked"] += 1
                out["pacs"] += len(pacs)
                c.commit()
                for p in pacs:
                    out["gift_rows"] += store_gifts(c, fec, p["committee_id"], cycles)
                    c.commit()
                failed = 0
            except BudgetSpent:
                raise
            except Exception as e:  # one company's lookup shouldn't stop the rest
                c.rollback()
                out["errors"] += 1
                failed += 1
                log.warning("FEC lookup for %s failed: %s", r["ticker"], e)
                if failed >= MAX_ERRORS:
                    raise
        # Gifts not read yet (the budget ran out between the two) or more than a week old.
        pacs = c.execute("""SELECT DISTINCT committee_id FROM company_pacs cp
                            WHERE NOT EXISTS (SELECT 1 FROM kv WHERE key = 'fec_gifts_at:' || cp.committee_id
                                              AND value #>> '{}' > (current_date - 7)::text)""").fetchall()
        for p in pacs:
            out["gift_rows"] += store_gifts(c, fec, p["committee_id"], cycles)
            c.commit()
    except BudgetSpent:
        out["budget_hit"] = True
    out["requests"] = fec.used
    return out


FLAGS_SQL = """
SELECT t.id, json_agg(json_build_object('pac', cp.pac_name, 'cycle', g.cycle, 'total', g.total) ORDER BY g.cycle DESC) AS gifts
FROM trades t
JOIN company_pacs cp ON cp.ticker = t.ticker
JOIN fec_member_committees fm ON fm.member_id = t.member_id
JOIN pac_gifts g ON g.committee_id = cp.committee_id AND g.recipient_id = fm.committee_id AND g.total > 0
  AND g.cycle IN (extract(year FROM t.trade_date)::int + (extract(year FROM t.trade_date)::int %% 2),
                  extract(year FROM t.trade_date)::int + (extract(year FROM t.trade_date)::int %% 2) - 2)
WHERE t.ticker IS NOT NULL AND t.trade_date IS NOT NULL
GROUP BY t.id
"""


def compute_flags(c) -> int:
    """Rebuild donor flags from stored PAC gifts. Returns how many trades are flagged."""
    found: dict[int, dict] = {}
    for r in c.execute(FLAGS_SQL, {}).fetchall():  # {} so %% reads as %
        gifts = r["gifts"]
        detail = {"pac": gifts[0]["pac"], "total": round(sum(g["total"] for g in gifts)),
                  "cycles": sorted({g["cycle"] for g in gifts})}
        found[r["id"]] = detail
    return replace_flags(c, "donor", found)
