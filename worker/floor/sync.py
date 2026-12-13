"""The sync job: members -> House PTRs -> Senate PTRs -> prices -> leaderboard stats -> alerts."""
from __future__ import annotations

import json
import logging
import os
import time
import traceback
from datetime import date, datetime, timedelta

from . import alerts, analytics, house, legislators, prices, senate
from .db import connect, kv_get, kv_set
from .net import PoliteSession

log = logging.getLogger(__name__)


def backfill_from() -> date:
    return date.fromisoformat(os.environ.get("BACKFILL_FROM", "2024-01-01"))


def _daily(c, key: str) -> bool:
    """True if the step keyed `key` hasn't run in the last 20 hours."""
    last = kv_get(c, key)
    return not last or datetime.fromisoformat(last) < datetime.now() - timedelta(hours=20)


def insert_trades(c, filing_id: int, member_id: int, rows: list[dict], disclosed: date | None, url: str,
                  dedupe: bool = False) -> int:
    """dedupe=True (amended reports): skip rows identical to a trade already on file from another filing."""
    c.execute("DELETE FROM trades WHERE filing_id = %s", (filing_id,))
    n = 0
    for i, t in enumerate(rows):
        td = t.get("trade_date")
        if td and (td.year < 2000 or (disclosed and td > disclosed + timedelta(days=1))):
            td = None  # an obvious typo in the filing (e.g. year 2002 for 2024)
        if dedupe and c.execute(
                """SELECT 1 FROM trades WHERE member_id=%s AND filing_id<>%s AND type=%s AND trade_date IS NOT DISTINCT FROM %s
                   AND amount_low IS NOT DISTINCT FROM %s AND (ticker=%s OR (ticker IS NULL AND asset=%s)) LIMIT 1""",
                (member_id, filing_id, t["type"], td, t["amount_low"], t["ticker"], t["asset"][:500])).fetchone():
            continue
        lag = (disclosed - td).days if (disclosed and td) else None
        c.execute("""INSERT INTO trades (filing_id, row_no, member_id, owner, ticker, asset, asset_type, type,
                       amount_low, amount_high, trade_date, disclosure_date, filing_lag_days, description, source_url)
                     VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
                  (filing_id, i, member_id, t["owner"], t["ticker"], t["asset"][:500], t.get("asset_type"), t["type"],
                   t["amount_low"], t["amount_high"], td, disclosed, lag, (t.get("description") or None), url))
        n += 1
    return n


def record_filing(c, chamber: str, source_id: str, member_id: int | None, filer: str, filed: date | None, url: str,
                  status: str, error: str | None = None, count: int = 0) -> int:
    return c.execute("""INSERT INTO filings (chamber, source_id, member_id, filer_name, filing_date, url, status, error, trade_count, parsed_at)
                        VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s, now())
                        ON CONFLICT (chamber, source_id) DO UPDATE SET member_id=EXCLUDED.member_id, status=EXCLUDED.status,
                          error=EXCLUDED.error, trade_count=EXCLUDED.trade_count, parsed_at=now()
                        RETURNING id""",
                     (chamber, source_id, member_id, filer, filed, url, status, error, count)).fetchone()["id"]


def done_ids(c, chamber: str) -> set[str]:
    # 'error' filings are retried; everything else is final.
    return {r["source_id"] for r in c.execute("SELECT source_id FROM filings WHERE chamber=%s AND status <> 'error'", (chamber,))}


def sync_house(c, d: legislators.Directory, s: PoliteSession, stats: dict) -> None:
    start = backfill_from()
    done = done_ids(c, "House")
    for year in range(start.year, date.today().year + 1):
        r = s.get(house.INDEX_URL.format(year=year))
        if r.status_code == 404:
            continue
        r.raise_for_status()
        filings = [f for f in house.parse_index(r.content, year) if f.filing_date and f.filing_date >= start]
        todo = [f for f in filings if f.doc_id not in done]
        log.info("House %d: %d PTRs, %d new", year, len(filings), len(todo))
        for k, f in enumerate(todo, 1):
            name = " ".join(x for x in (f.first, f.last, f.suffix) if x)
            p = d.match_house(f.last, f.first, f.state, f.district, f.filing_date)
            mid = legislators.upsert_person(c, d, p, "House") if p else \
                legislators.upsert_unmatched(c, name, f.first, f.last, "House", f.state, f.district)
            c.commit()
            if f.likely_paper:
                # Scanned paper filings have no text layer. Skipped for now, but logged.
                record_filing(c, "House", f.doc_id, mid, name, f.filing_date, f.url, "paper")
                log.info("House paper filing skipped: %s %s %s", f.doc_id, name, f.url)
                stats["house_paper"] += 1
                continue
            try:
                pr = s.get(f.url)
                pr.raise_for_status()
                status, rows = house.parse_ptr_pdf(pr.content)
                fid = record_filing(c, "House", f.doc_id, mid, name, f.filing_date, f.url, status, count=len(rows))
                if status == "paper":
                    log.info("House scanned filing skipped: %s %s", f.doc_id, f.url)
                    stats["house_paper"] += 1
                stats["house_trades"] += insert_trades(c, fid, mid, rows, f.filing_date, f.url)
                stats["house_filings"] += 1
            except Exception as e:
                c.rollback()
                record_filing(c, "House", f.doc_id, mid, name, f.filing_date, f.url, "error", str(e)[:500])
                log.warning("House filing %s failed: %s", f.doc_id, e)
                stats["errors"] += 1
            c.commit()
            if k % 50 == 0:
                log.info("House %d: %d/%d", year, k, len(todo))


def sync_senate(c, d: legislators.Directory, s: PoliteSession, stats: dict) -> None:
    client = senate.SenateClient(s)
    done = done_ids(c, "Senate")
    listing = client.list_ptrs(backfill_from())
    # Oldest first, so an amendment is compared against the original it amends.
    todo = sorted((f for f in listing if f.uid not in done), key=lambda f: f.filed or date.min)
    log.info("Senate: %d PTRs listed, %d new", len(listing), len(todo))
    for k, f in enumerate(todo, 1):
        name = f"{f.first} {f.last}".strip()
        p = d.match_senate(f.last, f.first, f.office, f.filed or date.today())
        mid = legislators.upsert_person(c, d, p, "Senate") if p else \
            legislators.upsert_unmatched(c, name, f.first, f.last, "Senate", None, None)
        c.commit()
        if f.is_paper:
            record_filing(c, "Senate", f.uid, mid, name, f.filed, f.url, "paper")
            log.info("Senate paper filing skipped: %s %s", name, f.url)
            stats["senate_paper"] += 1
            c.commit()
            continue
        try:
            rows = senate.parse_ptr_html(client.fetch_ptr_html(f.url))
            fid = record_filing(c, "Senate", f.uid, mid, name, f.filed, f.url, "parsed" if rows else "empty", count=len(rows))
            stats["senate_trades"] += insert_trades(c, fid, mid, rows, f.filed, f.url, dedupe="amend" in f.title.lower())
            stats["senate_filings"] += 1
        except Exception as e:
            c.rollback()
            record_filing(c, "Senate", f.uid, mid, name, f.filed, f.url, "error", str(e)[:500])
            log.warning("Senate filing %s failed: %s", f.url, e)
            stats["errors"] += 1
        c.commit()
        if k % 50 == 0:
            log.info("Senate: %d/%d", k, len(todo))


def run(kind: str = "sync", skip_prices: bool = False) -> dict:
    c = connect()
    got = c.execute("SELECT pg_try_advisory_lock(777) AS ok").fetchone()["ok"]
    if not got:
        log.warning("Another sync is running; skipping this one.")
        c.close()
        return {}
    first_run = not c.execute("SELECT 1 FROM trades LIMIT 1").fetchone()
    run_id = c.execute("INSERT INTO sync_runs (kind) VALUES (%s) RETURNING id", (kind,)).fetchone()["id"]
    c.commit()
    stats = {k: 0 for k in ("house_filings", "house_trades", "house_paper", "senate_filings", "senate_trades",
                            "senate_paper", "errors", "notifications")}
    t0 = time.monotonic()
    try:
        gh = PoliteSession(min_interval=0.2)
        data = legislators.fetch_all(gh)
        if _daily(c, "legislators_at") or kind == "backfill":
            d = legislators.sync_members(c, data)
            kv_set(c, "legislators_at", datetime.now().isoformat())
            c.commit()
        else:
            d = legislators.Directory(data["legislators-current.json"], data["legislators-historical.json"])
        if _daily(c, "securities_at"):
            try:
                prices.refresh_securities(c, PoliteSession(min_interval=1))
                kv_set(c, "securities_at", datetime.now().isoformat())
                c.commit()
            except Exception as e:
                c.rollback()
                log.warning("Sector data refresh failed (will retry next sync): %s", e)
        for name, fn, sess in (("House", sync_house, PoliteSession(min_interval=0.5)),
                               ("Senate", sync_senate, PoliteSession(min_interval=1.5))):
            try:
                fn(c, d, sess, stats)
            except Exception as e:
                c.rollback()
                stats["errors"] += 1
                log.error("%s sync failed: %s\n%s", name, e, traceback.format_exc())
        if not skip_prices:
            stats["prices"] = prices.update_all(c, PoliteSession(min_interval=0.35))
        n = analytics.compute_member_stats(c)
        c.commit()
        log.info("Leaderboard stats for %d members", n)
        stats["notifications"] = alerts.generate(c, quiet=first_run or kind == "backfill")
        c.commit()
        alerts.email_digest(c)
        c.commit()
        status, err = "ok", None
    except Exception as e:
        c.rollback()
        status, err = "error", f"{e}\n{traceback.format_exc()}"[:4000]
        log.error("Sync failed: %s", err)
    stats["seconds"] = round(time.monotonic() - t0)
    c.execute("UPDATE sync_runs SET finished_at=now(), status=%s, stats=%s, error=%s WHERE id=%s",
              (status, json.dumps(stats), err, run_id))
    c.commit()
    c.execute("SELECT pg_advisory_unlock(777)")
    c.close()
    log.info("Sync %s finished: %s", status, stats)
    return stats
