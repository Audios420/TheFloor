"""The sync job: members -> House PTRs -> Senate PTRs -> prices -> leaderboard stats -> alerts."""
from __future__ import annotations

import json
import logging
import os
import re
import time
import traceback
from datetime import date, datetime, timedelta
from difflib import SequenceMatcher, get_close_matches

from . import (alerts, analytics, context, contracts, donors, hearings, house, insiders, legislators, lobbying, ocr, options,
               prices, returns,
               senate, signals, track)
from .db import connect, kv_get, kv_set
from .dedupe import remove_house_duplicates
from .net import PoliteSession

log = logging.getLogger(__name__)


def backfill_from() -> date:
    return date.fromisoformat(os.environ.get("BACKFILL_FROM", "2024-01-01"))


def _daily(c, key: str) -> bool:
    """True if the step keyed `key` hasn't run in the last 20 hours."""
    last = kv_get(c, key)
    return not last or datetime.fromisoformat(last) < datetime.now() - timedelta(hours=20)


def insert_trades(c, filing_id: int, member_id: int, rows: list[dict], disclosed: date | None, url: str,
                  dedupe: bool = False, source: str = "efile") -> int:
    """dedupe=True (amended reports): skip rows identical to a trade already on file from another filing."""
    c.execute("DELETE FROM trades WHERE filing_id = %s", (filing_id,))
    n = 0
    for i, t in enumerate(rows):
        td = t.get("trade_date")
        if td and (td.year < 2000 or (disclosed and td > disclosed + timedelta(days=1))):
            td = None  # an obvious typo in the filing (e.g. year 2002 for 2024)
        if dedupe and c.execute(
                """SELECT 1 FROM trades WHERE member_id=%s AND filing_id<>%s AND type=%s AND trade_date IS NOT DISTINCT FROM %s
                   AND owner=%s AND amount_low IS NOT DISTINCT FROM %s AND (ticker=%s OR (ticker IS NULL AND asset=%s)) LIMIT 1""",
                (member_id, filing_id, t["type"], td, t["owner"], t["amount_low"], t["ticker"], t["asset"][:500])).fetchone():
            continue
        lag = (disclosed - td).days if (disclosed and td) else None
        c.execute("""INSERT INTO trades (filing_id, row_no, member_id, owner, ticker, asset, asset_type, type,
                       amount_low, amount_high, trade_date, disclosure_date, filing_lag_days, description, source_url, source)
                     VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
                  (filing_id, i, member_id, t["owner"], t["ticker"], t["asset"][:500], t.get("asset_type"), t["type"],
                   t["amount_low"], t["amount_high"], td, disclosed, lag, (t.get("description") or None), url, source))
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
                # dedupe: an amended PTR repeats the original's rows (the House index doesn't mark amendments).
                stats["house_trades"] += insert_trades(c, fid, mid, rows, f.filing_date, f.url, dedupe=True)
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


# ---------------------------------------------------------------- scanned paper filings (OCR)

NAME_STOP = {"inc", "incorporated", "corp", "corporation", "co", "company", "cmn", "common", "stock", "shares", "shs",
             "class", "cl", "plc", "ltd", "limited", "the", "holdings", "hldgs", "holding", "group", "grp", "new", "sa",
             "nv", "ag", "adr", "ads", "spon", "sponsored", "ord", "ordinary", "de", "delaware", "lp", "llc", "a", "b"}


def name_key(name: str) -> str:
    """'Amazon.com, Inc. - Common Stock' and 'AMAZON COM INC CMN' both -> 'amazoncom'."""
    t = re.sub(r"\(.*?\)", " ", name.lower())
    t = re.sub(r"[^a-z0-9& ]+", " ", t)
    return "".join(w for w in t.split() if w not in NAME_STOP)


# Longer stop words that OCR often misspells ("HOLOINGS", "CMIN", "INCORPORATEO"); dropped from the loose key.
_FUZZY_STOP = sorted(w for w in NAME_STOP if len(w) >= 3)


def _stop_like(w: str) -> bool:
    if w in NAME_STOP:
        return True
    if len(w) < 4:
        return False
    for s in _FUZZY_STOP:
        if abs(len(s) - len(w)) <= 1 and SequenceMatcher(None, w, s).ratio() >= 0.85:
            return True
    return False


def loose_key(name: str) -> str:
    """name_key, but also drops misspelled stop words, so 'XYZ HOLOINGS CMIN' -> 'xyz'."""
    t = re.sub(r"\(.*?\)", " ", name.lower())
    t = re.sub(r"[^a-z0-9& ]+", " ", t)
    return "".join(w for w in t.split() if not _stop_like(w))


class TickerIndex:
    """Company name -> ticker, only where a name points at exactly one ticker.

    Exact match on name_key first. For OCR'd names it then tries the loose key, then a close spelling match
    (one or two misread letters), and only when one ticker clearly wins."""

    FUZZY_CUTOFF = 0.9
    FUZZY_MIN_LEN = 6

    def __init__(self, names: list[tuple[str, str]]):
        exact: dict[str, set[str]] = {}
        loose: dict[str, set[str]] = {}
        for name, ticker in names:
            k = name_key(name)
            if len(k) >= 4:
                exact.setdefault(k, set()).add(ticker)
            lk = loose_key(name)
            if len(lk) >= 4:
                loose.setdefault(lk, set()).add(ticker)
        self.exact = {k: next(iter(v)) for k, v in exact.items() if len(v) == 1}
        self.loose = {k: next(iter(v)) for k, v in loose.items() if len(v) == 1}
        self._ambiguous = {k for k, v in loose.items() if len(v) > 1}
        self._keys = list(self.loose)

    def get(self, name: str, fuzzy: bool = True) -> str | None:
        hit = self.exact.get(name_key(name))
        if hit or not fuzzy:
            return hit
        lk = loose_key(name)
        if lk in self.loose:
            return self.loose[lk]
        if len(lk) < self.FUZZY_MIN_LEN or lk in self._ambiguous:
            return None
        scored = []
        for k in get_close_matches(lk, self._keys, n=3, cutoff=self.FUZZY_CUTOFF):
            scored.append((SequenceMatcher(None, lk, k).ratio(), self.loose[k]))
        if not scored:
            return None
        best, ticker = scored[0]
        # Two different tickers almost equally close: don't guess.
        if any(t != ticker and best - r < 0.03 for r, t in scored[1:]):
            return None
        return ticker


def ticker_index(c) -> TickerIndex:
    rows = c.execute("""SELECT name, ticker FROM securities WHERE name IS NOT NULL
                        UNION SELECT asset, ticker FROM trades WHERE ticker IS NOT NULL AND source = 'efile'""").fetchall()
    return TickerIndex([(r["name"], r["ticker"]) for r in rows])


# Bump when TickerIndex improves: the next sync re-matches stored OCR trades that still have no ticker (no re-scan).
RETICK_VERSION = 1


def retick_ocr(c, index: TickerIndex | None = None) -> int:
    """Give tickers to stored OCR trades that have none, using the current matcher. Returns trades updated."""
    index = index or ticker_index(c)
    rows = c.execute("SELECT DISTINCT asset FROM trades WHERE source = 'ocr' AND ticker IS NULL").fetchall()
    n = 0
    for r in rows:
        t = index.get(r["asset"])
        if t:
            n += c.execute("""UPDATE trades SET ticker = %s, asset_type = 'Stock'
                              WHERE source = 'ocr' AND ticker IS NULL AND asset = %s""", (t, r["asset"])).rowcount
    return n


def ocr_filing(c, s: PoliteSession, client: senate.SenateClient | None, f: dict, index: TickerIndex) -> tuple[int, str]:
    """OCR one paper filing and store its trades. Returns (trades, note)."""
    if f["chamber"] == "House":
        r = s.get(f["url"])
        r.raise_for_status()
        res = ocr.read_pdf(r.content, "House", f["filing_date"])
    else:
        res = ocr.read_images(client.fetch_paper_images(f["url"]), "Senate", f["filing_date"])
    for t in res.trades:
        if not t["ticker"]:
            t["ticker"] = index.get(t["asset"])
            if t["ticker"]:
                t["asset_type"] = "Stock"
    note = res.summary()
    # insert_trades replaces the filing's trades, so a re-read never leaves stale rows behind.
    n = insert_trades(c, f["id"], f["member_id"], res.trades, f["filing_date"], f["url"], dedupe=True, source="ocr")
    c.execute("""UPDATE filings SET status = %s, trade_count = %s, ocr_version = %s, ocr_note = %s, parsed_at = now()
                 WHERE id = %s""", ("ocr" if n else "paper", n, ocr.VERSION, note, f["id"]))
    return n, note


def ocr_pending(c, limit: int | None = None) -> dict:
    """OCR paper filings this reader version hasn't tried yet. New paper filings from each sync land here too."""
    # Unread filings first. Filings an older reader already read are re-read only if that version is below
    # ocr.FULL_REREAD_BELOW, or (version 1) if they hit its 40-page cap and may have lost later pages.
    todo = c.execute("""SELECT id, chamber, source_id, member_id, filing_date, url FROM filings
                        WHERE status IN ('paper', 'ocr') AND member_id IS NOT NULL
                          AND (ocr_version IS NULL OR ocr_version < %(full)s
                               OR (ocr_version = 1 AND ocr_note LIKE '%%/40 pages%%'))
                        ORDER BY ocr_version IS NOT NULL, filing_date DESC NULLS LAST LIMIT %(limit)s""",
                     {"full": ocr.FULL_REREAD_BELOW, "limit": limit}).fetchall()
    out = {"filings": 0, "trades": 0, "empty": 0, "errors": 0}
    if not todo:
        return out
    try:
        os.nice(10)  # OCR is CPU-heavy and this server also runs other apps: let them go first
    except OSError:
        pass
    index = ticker_index(c)
    house_s, senate_s = PoliteSession(min_interval=0.5), PoliteSession(min_interval=1.5)
    client = senate.SenateClient(senate_s)
    for k, f in enumerate(todo, 1):
        try:
            n, note = ocr_filing(c, house_s, client, f, index)
            out["filings"] += 1
            out["trades"] += n
            out["empty"] += 0 if n else 1
            log.info("OCR %s %s: %s", f["chamber"], f["source_id"], note)
        except Exception as e:
            c.rollback()
            out["errors"] += 1
            log.warning("OCR %s %s failed: %s", f["chamber"], f["source_id"], e)
        c.commit()
        if k % 20 == 0:
            log.info("OCR: %d/%d filings", k, len(todo))
    return out


def outside_data(c) -> dict:
    """Hearings, insider purchases, PAC gifts, lobbying and contract awards for context flags. Hearings, insiders and PAC
    gifts need a free key or contact (.env.example) and are skipped without one; lobbying and contracts need none. Each run fetches only what's new, up to a request budget, so the first fill spreads over syncs."""
    out = {}
    since = backfill_from()
    steps = (
        ("hearings", hearings.sync, lambda: PoliteSession(min_interval=0.8), "HEARINGS_PER_SYNC", 1500),
        ("insiders", insiders.sync, lambda: PoliteSession(min_interval=0.15, user_agent=insiders.user_agent() or ""),
         "INSIDERS_PER_SYNC", 3000),
        ("donors", donors.sync, lambda: PoliteSession(min_interval=4), "FEC_PER_SYNC", 600),
        ("lobbying", lobbying.sync, lambda: PoliteSession(min_interval=4.5), "LDA_PER_SYNC", 300),
        ("contracts", contracts.sync, lambda: PoliteSession(min_interval=1), "CONTRACTS_PER_SYNC", 400),
    )
    for name, fn, session, env, default in steps:
        try:
            out[name] = fn(c, session(), since, budget=int(os.environ.get(env, default) or 0))
            c.commit()
        except Exception as e:
            c.rollback()
            out[name] = {"error": str(e)[:300]}
            log.warning("Outside data step %s failed (will retry next sync): %s", name, e)
    return out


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
        try:
            # A sync OCRs at most OCR_PER_SYNC scans (default 40, a few minutes); 0 turns it off.
            # `cli ocr` works through a backlog in one go.
            per_sync = int(os.environ.get("OCR_PER_SYNC", "40") or 0)
            if per_sync > 0:
                stats["ocr"] = ocr_pending(c, limit=per_sync)
            if kv_get(c, "retick_version") != RETICK_VERSION:
                stats["reticked"] = retick_ocr(c)
                kv_set(c, "retick_version", RETICK_VERSION)
                c.commit()
        except Exception as e:
            c.rollback()
            stats["errors"] += 1
            log.error("OCR pass failed: %s\n%s", e, traceback.format_exc())
        stats["house_duplicates_removed"] = remove_house_duplicates(c)
        c.commit()
        if not skip_prices:
            stats["prices"] = prices.update_all(c, PoliteSession(min_interval=0.35))
        stats["returns"] = returns.refresh(c)
        c.commit()
        n = analytics.compute_member_stats(c)
        c.commit()
        log.info("Leaderboard stats for %d members", n)
        log.info("Track records for %d members", track.compute_track_records(c))
        log.info("Unusual-trade flags: %d rows changed", signals.compute_unusual(c))
        c.commit()
        stats["option_details"] = options.refresh(c)
        stats["outside_data"] = outside_data(c)
        stats["context_flags"] = context.compute_all(c)
        c.commit()
        stats["notifications"] = alerts.generate(c, quiet=first_run or kind == "backfill")
        stats["flag_notifications"] = alerts.flag_alerts(c, quiet=first_run or kind == "backfill")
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
