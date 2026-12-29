"""The sync job: members -> House PTRs -> Senate PTRs -> prices -> leaderboard stats -> new-trade alerts ->
outside data -> flag alerts.

The outside sites (SEC, hearings, FEC, lobbying, contracts) are read in threads alongside prices and stats, each within
its own site's limits, and scanned paper filings are read by a separate background job (floor/scans.py), so a sync
finishes without waiting for them. Each sync records how long every step took (stats["timings"])."""
from __future__ import annotations

import json
import logging
import os
import re
import threading
import time
import traceback
from contextlib import contextmanager
from datetime import date, datetime, timedelta
from difflib import SequenceMatcher, get_close_matches

from . import (alerts, amendments, analytics, bonds, calls, context, contracts, donors, financials, hearings, house, insiders, legislators, lobbying, ocr, options, paper,
               prices, returns,
               senate, signals, sources, steps, track)
from .db import conn, connect, dsn, kv_get, kv_set
from .dedupe import remove_house_duplicates
from .net import PoliteSession
from .redact import clean_stored, redact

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
                record_filing(c, "House", f.doc_id, mid, name, f.filing_date, f.url, "error", redact(e)[:500])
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
            record_filing(c, "Senate", f.uid, mid, name, f.filed, f.url, "error", redact(e)[:500])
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


# Paper filings this reader version hasn't read yet (unread ones, or ones an older version should read again).
PENDING_SCANS = """status IN ('paper', 'ocr') AND member_id IS NOT NULL
    AND (ocr_version IS NULL OR ocr_version < %(full)s OR (ocr_version = 1 AND ocr_note LIKE '%%/40 pages%%'))"""


def scans_left(c) -> int:
    return c.execute(f"SELECT count(*)::int AS n FROM filings WHERE {PENDING_SCANS}", {"full": ocr.FULL_REREAD_BELOW}).fetchone()["n"]


def ocr_pending(c, limit: int | None = None, progress=None, minutes: float | None = None) -> dict:
    """OCR paper filings this reader version hasn't tried yet. New paper filings from each sync land here too."""
    # Unread filings first. Filings an older reader already read are re-read only if that version is below
    # ocr.FULL_REREAD_BELOW, or (version 1) if they hit its 40-page cap and may have lost later pages.
    todo = c.execute(f"""SELECT id, chamber, source_id, member_id, filing_date, url FROM filings WHERE {PENDING_SCANS}
                         ORDER BY ocr_version IS NOT NULL, filing_date DESC NULLS LAST LIMIT %(limit)s""",
                     {"full": ocr.FULL_REREAD_BELOW, "limit": limit}).fetchall()
    out = {"filings": 0, "trades": 0, "empty": 0, "errors": 0}
    if not todo:
        return out
    t0 = time.monotonic()
    try:
        os.nice(10)  # OCR is CPU-heavy and this server also runs other apps: let them go first
    except OSError:
        pass
    index = ticker_index(c)
    house_s, senate_s = PoliteSession(min_interval=0.5), PoliteSession(min_interval=1.5)
    client = senate.SenateClient(senate_s)
    for k, f in enumerate(todo, 1):
        # A time limit per sync: one long scan can take many minutes, and the rest waits for the next sync.
        if minutes and time.monotonic() - t0 > minutes * 60:
            out["stopped_at_time_limit"] = len(todo) - k + 1
            log.info("OCR: stopping after %.0f minutes; %d filings wait for the next sync", minutes, len(todo) - k + 1)
            break
        if progress:
            progress("Scanned filings", k - 1, len(todo))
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


def scanned_filings(c, progress, stats: dict) -> dict:
    """The OCR step of a sync, with its follow-up: prices for new tickers, then returns, stats and flags inputs."""
    out: dict = {}
    progress("Scanned filings")
    try:
        per_sync = int(os.environ.get("OCR_PER_SYNC", "40") or 0)
        minutes = float(os.environ.get("OCR_MINUTES", "30") or 0)
        if per_sync > 0:
            out = ocr_pending(c, limit=per_sync, progress=progress, minutes=minutes or None)
        if kv_get(c, "retick_version") != RETICK_VERSION:
            out["reticked"] = retick_ocr(c)
            kv_set(c, "retick_version", RETICK_VERSION)
            c.commit()
    except Exception as e:
        c.rollback()
        stats["errors"] += 1
        log.error("OCR pass failed: %s\n%s", e, traceback.format_exc())
    if not (out.get("trades") or out.get("reticked")):
        return out
    progress("Scanned filings: prices and scores")
    refresh_after_scans(c, stats)
    return out


def refresh_after_scans(c, stats: dict) -> None:
    """Prices for new tickers, then returns, stats, unusual flags and option details, for trades that scans added."""
    try:
        stats["amended_rows"] = stats.get("amended_rows", 0) + amendments.apply(c)
        stats["house_duplicates_removed"] = stats.get("house_duplicates_removed", 0) + remove_house_duplicates(c)
        c.commit()
        missing = [r["ticker"] for r in c.execute("""SELECT DISTINCT t.ticker FROM trades t WHERE t.ticker IS NOT NULL
                       AND NOT EXISTS (SELECT 1 FROM prices p WHERE p.ticker = t.ticker)
                       AND NOT EXISTS (SELECT 1 FROM price_meta m WHERE m.ticker = t.ticker AND m.status = 'missing')""")]
        s = PoliteSession(min_interval=0.35)
        for t in missing[:200]:
            prices.update_ticker(c, s, t)
            c.commit()
        returns.refresh(c)
        c.commit()
        analytics.compute_member_stats(c)
        track.compute_track_records(c)
        signals.compute_unusual(c)
        options.refresh(c)
        c.commit()
    except Exception as e:  # the next sync redoes all of this anyway
        c.rollback()
        stats["errors"] = stats.get("errors", 0) + 1
        log.error("Refresh after OCR failed: %s\n%s", e, traceback.format_exc())


class Timings:
    """Seconds per step of a sync, from any thread (stats["timings"])."""

    def __init__(self):
        self.d: dict[str, float] = {}
        self._lock = threading.Lock()

    @contextmanager
    def step(self, name: str):
        t = time.monotonic()
        try:
            yield
        finally:
            with self._lock:
                self.d[name] = round(self.d.get(name, 0) + time.monotonic() - t, 1)


def _sec_session():
    return PoliteSession(min_interval=0.15, user_agent=insiders.user_agent() or "")


def _lda_session():
    # 15 requests a minute without a key; a free LDA_API_KEY allows 120 (lobbying.py), so wait half a second then.
    return PoliteSession(min_interval=0.55 if os.environ.get("LDA_API_KEY") else 4.5)


# Each group runs in its own thread with its own database connection and its own site's limits. The SEC steps share one
# session in one thread: they're all EDGAR (10 requests a second at most), and calls reads the filings insiders notes.
OUTSIDE_GROUPS = (
    ("SEC filings", (("insiders", insiders.sync, "INSIDERS_PER_SYNC", 3000),
                     ("calls", calls.sync, "CALLS_PER_SYNC", 300),
                     ("financials", financials.sync, "FINANCIALS_PER_SYNC", 150)), _sec_session),
    ("hearings", (("hearings", hearings.sync, "HEARINGS_PER_SYNC", 1500),), lambda: PoliteSession(min_interval=0.8)),
    ("donors", (("donors", donors.sync, "FEC_PER_SYNC", 600),), lambda: PoliteSession(min_interval=4)),
    ("lobbying", (("lobbying", lobbying.sync, "LDA_PER_SYNC", 300),), _lda_session),
    ("contracts", (("contracts", contracts.sync, "CONTRACTS_PER_SYNC", 400),), lambda: PoliteSession(min_interval=1)),
)


class Outside:
    """Hearings, insider purchases, PAC gifts, lobbying, contract awards, earnings dates, finances and calls, read in
    threads while the rest of the sync goes on. Hearings, insiders and PAC gifts need a free key or contact
    (.env.example) and are skipped without one. Each fetches only what's new, up to a request budget, so the first fill
    spreads over syncs. A failed step never stops the others or the sync."""

    def __init__(self, progress=None, timings: Timings | None = None):
        self.progress, self.timings = progress, timings or Timings()
        self.out: dict = {}
        self.threads: list[threading.Thread] = []

    def _group(self, label: str, steps, session_factory) -> None:
        since = backfill_from()
        try:
            c = connect()
        except Exception as e:
            for name, *_ in steps:
                self.out[name] = {"error": redact(e)[:300]}
            return
        try:
            s = session_factory()
            for name, fn, env, default in steps:
                if self.progress:
                    self.progress.part(name, True)
                try:
                    with self.timings.step(f"outside: {name}"):
                        self.out[name] = fn(c, s, since, budget=int(os.environ.get(env, default) or 0))
                    c.commit()
                except Exception as e:
                    c.rollback()
                    self.out[name] = {"error": redact(e)[:300]}
                    log.warning("Outside data step %s failed (will retry next sync): %s", name, e)
                finally:
                    if self.progress:
                        self.progress.part(name, False)
        finally:
            c.close()

    def start(self) -> "Outside":
        for label, steps, factory in OUTSIDE_GROUPS:
            t = threading.Thread(target=self._group, args=(label, steps, factory), name=f"outside-{label}", daemon=True)
            t.start()
            self.threads.append(t)
        return self

    def join(self) -> dict:
        for t in self.threads:
            t.join()
        return self.out


def outside_data(c=None, progress=None, timings: Timings | None = None) -> dict:
    """All outside data, waiting for it (cli outside). A sync starts it early and joins it later (see run)."""
    out = Outside(progress, timings).start().join()
    if c is not None:
        steps.record(c, out)
        c.commit()
    return out


class Progress:
    """Writes the running sync's stage to sync_runs from its own autocommit connection, so the app sees it at once.
    Best effort: a failed write never stops the sync."""

    def __init__(self, run_id: int):
        self.run_id = run_id
        self.stage, self.done, self.total, self.parts = "Starting", None, None, []
        self._lock = threading.Lock()
        try:
            import psycopg
            self.c = psycopg.connect(dsn(), autocommit=True)
        except Exception:
            self.c = None

    def __call__(self, stage: str, done: int | None = None, total: int | None = None) -> None:
        with self._lock:
            self.stage, self.done, self.total = stage, done, total
            self._write()

    def part(self, name: str, on: bool) -> None:
        """An outside step starting or ending in its thread; the stage shows what's running alongside the main one."""
        with self._lock:
            if on and name not in self.parts:
                self.parts.append(name)
            elif not on and name in self.parts:
                self.parts.remove(name)
            self._write()

    def text(self) -> str:
        return self.stage + (f" · also reading {', '.join(self.parts)}" if self.parts else "")

    def _write(self) -> None:
        if not self.c:
            return
        try:
            self.c.execute("UPDATE sync_runs SET stage = %s, progress = %s WHERE id = %s",
                           (self.text(), json.dumps({"done": self.done, "total": self.total}) if self.total else None, self.run_id))
        except Exception:
            pass

    def close(self) -> None:
        if self.c:
            self.c.close()


# The background scan job (floor/scans.py) takes the sync lock for a few minutes to refresh stats after scans. That's
# not a sync, so a sync that finds the lock held with no sync running waits for it instead of skipping its turn.
LOCK_WAIT_MINUTES = 20


def sync_running(c) -> bool:
    """A sync (not the scan job's refresh) holds the lock: a sync_runs row is still open."""
    return bool(c.execute("SELECT 1 FROM sync_runs WHERE finished_at IS NULL LIMIT 1").fetchone())


def _take_lock(c) -> bool:
    deadline = time.monotonic() + LOCK_WAIT_MINUTES * 60
    while True:
        if c.execute("SELECT pg_try_advisory_lock(777) AS ok").fetchone()["ok"]:
            return True
        c.rollback()
        if sync_running(c) or time.monotonic() > deadline:
            return False
        time.sleep(10)


def run(kind: str = "sync", skip_prices: bool = False, request_id: int | None = None) -> dict:
    c = connect()
    got = _take_lock(c)
    if not got:
        log.warning("Another sync is running; skipping this one.")
        c.close()
        return {}
    # Holding the lock means no other sync is running, so a run still marked running was cut off (a deploy or restart).
    c.execute("UPDATE sync_runs SET status = 'interrupted', finished_at = now(), stage = NULL WHERE finished_at IS NULL")
    c.execute("""UPDATE sync_requests SET status = 'interrupted', finished_at = now()
                 WHERE status = 'running' AND id IS DISTINCT FROM %s""", (request_id,))
    first_run = not c.execute("SELECT 1 FROM trades LIMIT 1").fetchone()
    run_id = c.execute("INSERT INTO sync_runs (kind, stage) VALUES (%s, 'Starting') RETURNING id", (kind,)).fetchone()["id"]
    clean_stored(c)
    if request_id:
        c.execute("UPDATE sync_requests SET status = 'running', run_id = %s, picked_at = coalesce(picked_at, now()) WHERE id = %s",
                  (run_id, request_id))
    c.commit()
    progress = Progress(run_id)
    stats = {k: 0 for k in ("house_filings", "house_trades", "house_paper", "senate_filings", "senate_trades",
                            "senate_paper", "errors", "notifications")}
    t0 = time.monotonic()
    timings = Timings()
    outside = None
    try:
        progress("Members and committees")
        with timings.step("members"):
            gh = PoliteSession(min_interval=0.2)
            data = legislators.fetch_all(gh)
            if _daily(c, "legislators_at") or kind == "backfill":
                d = legislators.sync_members(c, data)
                kv_set(c, "legislators_at", datetime.now().isoformat())
                c.commit()
            else:
                d = legislators.Directory(data["legislators-current.json"], data["legislators-historical.json"])
            # Fold filers kept unmatched (a title in the name, say) into their member record once the name fits. Runs
            # first so a sync cut off later still fixes them.
            stats["members_merged"] = legislators.reconcile_unmatched(c, d)
            c.commit()
        if _daily(c, "securities_at"):
            try:
                prices.refresh_securities(c, PoliteSession(min_interval=1))
                kv_set(c, "securities_at", datetime.now().isoformat())
                c.commit()
            except Exception as e:
                c.rollback()
                log.warning("Sector data refresh failed (will retry next sync): %s", e)
        # Once: details lines glued onto Senate asset names are split off before new filings are compared with them.
        try:
            stats["bond_names_fixed"] = bonds.fix_names(c)
            c.commit()
        except Exception as e:
            c.rollback()
            log.warning("Asset name fix failed (will retry next sync): %s", e)
        for name, fn, sess in (("House", sync_house, PoliteSession(min_interval=0.5)),
                               ("Senate", sync_senate, PoliteSession(min_interval=1.5))):
            progress(f"{name} filings")
            try:
                with timings.step(name.lower()):
                    fn(c, d, sess, stats)
                sources.record(c, name)
            except senate.Refused as e:
                # The site refuses this server: one request a sync, no retries, and Settings > Data says so.
                c.rollback()
                stats[f"{name.lower()}_refused"] = True
                sources.record(c, name, e, refused=True)
                log.warning("%s sync skipped: %s", name, e)
            except Exception as e:
                c.rollback()
                stats["errors"] += 1
                sources.record(c, name, e)
                log.error("%s sync failed: %s\n%s", name, e, traceback.format_exc())
            c.commit()
        # Amended reports replace the rows they corrected (before House duplicates are removed, which rewrites how many
        # rows a House report had).
        stats["amended_rows"] = amendments.apply(c)
        stats["house_duplicates_removed"] = remove_house_duplicates(c)
        c.commit()
        # The outside sites are read in threads from here on, alongside prices and stats; each has its own connection
        # and its own site's limits. Scanned paper filings aren't part of a sync: floor/scans.py reads them in the
        # background, so nothing here waits for OCR.
        t_out = time.monotonic()
        outside = Outside(progress, timings).start()
        if not skip_prices:
            progress("Prices")
            with timings.step("prices"):
                stats["prices"] = prices.update_all(c, PoliteSession(min_interval=0.35), progress=progress)
        progress("Paper trading splits and dividends")
        try:
            with timings.step("paper trading"):
                stats["paper"] = paper.sync(c, PoliteSession(min_interval=0.35))
        except Exception as e:  # never stops the rest of the sync
            c.rollback()
            stats["paper"] = {"error": redact(e)[:300]}
        progress("Returns and scores")
        with timings.step("returns and stats"):
            stats["returns"] = returns.refresh(c)
            c.commit()
            n = analytics.compute_member_stats(c)
            c.commit()
            log.info("Leaderboard stats for %d members", n)
            log.info("Track records for %d members", track.compute_track_records(c))
            log.info("Unusual-trade flags: %d rows changed", signals.compute_unusual(c))
            c.commit()
            stats["option_details"] = options.refresh(c)
            c.commit()
        # New-trade alerts use only what's ready by now, so they don't wait for a slow outside site. Saved (with the
        # bookmark) before the wait, so a sync cut off during it doesn't send them again.
        quiet = first_run or kind == "backfill"
        progress("Alerts")
        with timings.step("alerts"):
            stats["notifications"] = alerts.generate(c, quiet=quiet)
            c.commit()
            alerts.email_digest(c)
            c.commit()
        progress("Outside data")
        with timings.step("waiting for outside data"):
            stats["outside_data"] = outside.join()
        steps.record(c, stats["outside_data"])
        c.commit()
        timings.d["outside data (all, side by side)"] = round(time.monotonic() - t_out, 1)
        progress("Context flags")
        with timings.step("context flags"):
            stats["context_flags"] = context.compute_all(c)
            c.commit()
        # Flag alerts need the outside data. The digest emails only what hasn't been emailed yet.
        progress("Flag alerts")
        with timings.step("alerts"):
            stats["flag_notifications"] = alerts.flag_alerts(c, quiet=quiet)
            c.commit()
            alerts.email_digest(c)
            c.commit()
        status, err = "ok", None
    except Exception as e:
        c.rollback()
        status, err = "error", redact(f"{e}\n{traceback.format_exc()}")[:4000]
        log.error("Sync failed: %s", err)
        if outside:  # let the threads finish their current step; their connections are their own
            outside.join()
    stats["timings"] = timings.d
    stats["seconds"] = round(time.monotonic() - t0)
    c.execute("UPDATE sync_runs SET finished_at=now(), status=%s, stats=%s, error=%s, stage=NULL WHERE id=%s",
              (status, json.dumps(stats), err, run_id))
    if request_id:
        c.execute("UPDATE sync_requests SET status = %s, finished_at = now() WHERE id = %s",
                  ("done" if status == "ok" else "error", request_id))
    c.commit()
    progress.close()
    c.execute("SELECT pg_advisory_unlock(777)")
    c.close()
    log.info("Sync %s finished: %s", status, stats)
    return stats


# A cut-off sync is started again when the worker restarts, unless that restart came from the resumed run itself
# (a crash that would repeat) or the cut-off run is older than this.
RESUME_WITHIN_HOURS = 24


def resume_needed(c) -> bool:
    """True when the latest sync was cut off (still marked running, or interrupted) and no sync has finished since."""
    last = c.execute("""SELECT kind, status, finished_at IS NULL AS open, started_at > now() - make_interval(hours => %s) AS recent
                        FROM sync_runs ORDER BY id DESC LIMIT 1""", (RESUME_WITHIN_HOURS,)).fetchone()
    if not last or not last["recent"] or last["kind"] == "resume":
        return False
    if not c.execute("SELECT 1 FROM sync_runs WHERE status = 'ok' LIMIT 1").fetchone():
        return False  # never finished one: the startup backfill handles that
    return bool(last["open"]) or last["status"] == "interrupted"


def reconcile_now() -> dict:
    """Fold unmatched filers into their member records now (also the start of every sync), and say why the rest
    didn't match. Used at worker start and by `cli reconcile`."""
    d = legislators.load_directory(PoliteSession(min_interval=0.2))
    with conn() as c:
        merged = legislators.reconcile_unmatched(c, d)
        c.commit()
        return {"merged": merged, "unmatched": legislators.unmatched_report(c, d)}


def take_request() -> dict:
    """Run a pending Sync now request from the app, if any (cron every minute: `cli requests`).

    A request that finds another sync running is marked already_running and points at that run, so the app can show its
    progress instead of starting a second one."""
    c = connect()
    try:
        req = c.execute("""SELECT id FROM sync_requests WHERE status = 'pending' ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED""").fetchone()
        if not req:
            c.rollback()
            return {}
        rid = req["id"]
        # Older pending requests are covered by this run.
        c.execute("UPDATE sync_requests SET status = 'done', finished_at = now() WHERE status = 'pending' AND id <> %s", (rid,))
        busy = c.execute("SELECT NOT pg_try_advisory_lock(777) AS busy").fetchone()["busy"]
        if busy:
            current = c.execute("SELECT id FROM sync_runs WHERE finished_at IS NULL ORDER BY id DESC LIMIT 1").fetchone()
            if not current:
                # The scan job is refreshing stats for a few minutes; leave the request waiting for the next minute.
                c.rollback()
                return {}
            c.execute("UPDATE sync_requests SET status = 'already_running', run_id = %s, picked_at = now(), finished_at = now() WHERE id = %s",
                      (current["id"] if current else None, rid))
            c.commit()
            return {"request": rid, "status": "already_running"}
        c.execute("SELECT pg_advisory_unlock(777)")
        c.execute("UPDATE sync_requests SET status = 'running', picked_at = now() WHERE id = %s", (rid,))
        c.commit()
    finally:
        c.close()
    log.info("Sync now requested from the app (request %d)", rid)
    out = run("sync", request_id=rid)
    if not out:
        # Another sync took the lock in the moment between the check and the start.
        with conn() as c2:
            c2.execute("UPDATE sync_requests SET status = 'already_running', finished_at = now() WHERE id = %s AND status = 'running'", (rid,))
        return {"request": rid, "status": "already_running"}
    return {"request": rid, "status": "done"}
