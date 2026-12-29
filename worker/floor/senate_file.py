"""The Senate trades file: a CSV of Senate PTR rows the owner uploads in Settings, loaded in place of the eFD pages.

The Senate's site (efdsearch.senate.gov) turns this server away, so the owner can upload a file instead. The web app
stores it in senate_uploads with status 'preview'; when the owner confirms it, status becomes 'confirmed'. Cron runs
`cli senate-file` every minute, and run() here picks up the oldest confirmed upload:

- It holds the sync lock (advisory lock 777) while it imports, so it never runs beside a sync. While a sync runs it
  leaves the upload confirmed with a note and starts on a later minute; it waits a little for the scan job's refresh.
- Each report becomes one Senate filing whose source_id is the report's eFD id, the same id the scraper uses, so the
  file and the scraper never record a report twice. Reports already on file are skipped.
- Rows are read with the same rules as the eFD pages (senate.normalize_row). Repeated rows inside one report stay
  separate trades, as on the pages; a row that repeats a trade from another of the filer's reports (an amendment) is
  skipped, as on the House side.
- Then prices for new tickers, returns, stats and flags, as after scans. Alerts are left to the next sync.
- The upload ends 'done' (content cleared, kv 'senate_file' written) or 'failed' (content kept for a retry).
"""
from __future__ import annotations

import csv
import io
import logging
import re
from datetime import datetime, timezone

from psycopg.types.json import Jsonb

from . import amendments, bonds, context, legislators, senate, sync
from .db import connect, kv_set
from .net import PoliteSession
from .parse_common import parse_date
from .redact import redact

log = logging.getLogger(__name__)

LOCK = 777  # the sync's lock
URL_RE = re.compile(r"^https://efdsearch\.senate\.gov/search/view/(ptr|paper)/"
                    r"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/?$", re.I)
COLUMNS = ("filer_name", "filing_date", "transaction_date", "ticker", "asset_name", "asset_type", "transaction_type",
           "amount_range", "owner", "source_url")
WAITING = "Waiting for the data sync to finish; the import starts right after."
WAITING_SCANS = "Waiting for the background job to finish; the import starts right after."


class Plain(ValueError):
    """An error whose message is shown to the owner as is (the file can't be read, the member list didn't load)."""


def split_name(name: str) -> tuple[str, str, str]:
    """'A. Mitchell McConnell, Jr.' -> ('A. Mitchell McConnell, Jr.', 'A. Mitchell', 'McConnell').
    Returns (display name, first, last): a suffix after a comma is dropped for matching, the last word is the last name."""
    full = re.sub(r"[\s,]+$", "", re.sub(r"\s+", " ", name or "")).strip()
    words = full.split(",")[0].split()
    if not words:
        return "", "", ""
    return full, " ".join(words[:-1]), words[-1]


def parse(text: str) -> tuple[list[dict], int]:
    """The file's rows grouped by report, in the file's order: (reports, unreadable rows).

    A report is {uid, url, filer, first, last, filed, rows}; rows are in insert_trades' shape. A row is unreadable when
    its source_url isn't an eFD report address, or its filer, transaction type or filing date can't be read."""
    reader = csv.DictReader(io.StringIO((text or "").lstrip("\ufeff"), newline=""))
    heads = {(h or "").strip().lower(): h for h in (reader.fieldnames or [])}
    missing = [k for k in COLUMNS if k not in heads]
    if missing:
        raise Plain("The file doesn't have the columns of a Senate trades file (missing " + ", ".join(missing) + ").")
    reports: dict[str, dict] = {}
    unreadable = 0
    for raw in reader:
        get = lambda k: (raw.get(heads[k]) or "").strip()
        m = URL_RE.match(get("source_url"))
        filed = parse_date(get("filing_date"))
        full, first, last = split_name(get("filer_name"))
        row = senate.normalize_row(owner=get("owner"), asset=get("asset_name"), asset_type=get("asset_type"),
                                   ticker=get("ticker"), type_=get("transaction_type"),
                                   trade_date=get("transaction_date"), amount=get("amount_range"))
        if not m or not filed or not last or row is None:
            unreadable += 1
            continue
        kind, uid = m.group(1).lower(), m.group(2).lower()
        rep = reports.get(uid)
        if rep is None:
            rep = reports[uid] = {"uid": uid, "url": f"{senate.BASE}/search/view/{kind}/{uid}/", "filer": full,
                                  "first": first, "last": last, "filed": filed, "rows": []}
        rep["rows"].append(row)
    return list(reports.values()), unreadable


def summary(reports: list[dict], unreadable: int) -> dict:
    return {"rows": sum(len(r["rows"]) for r in reports) + unreadable, "reports": len(reports), "unreadable": unreadable,
            "filers": len({r["filer"] for r in reports}),
            "newest_filing": max((r["filed"] for r in reports), default=None)}


def import_upload(c, d: legislators.Directory, upload_id: int) -> dict:
    """Record each new report in the upload as a Senate filing with its trades, then refresh prices, stats and flags.
    The filings and trades are committed together, so an error part way leaves none of them."""
    up = c.execute("SELECT content FROM senate_uploads WHERE id = %s", (upload_id,)).fetchone()
    if not up or not (up["content"] or "").strip():
        raise Plain("The uploaded file is empty or no longer stored; upload it again.")
    # Stored names in the same form as the file's, so the file's repeats are recognised (a no-op after the first time).
    bonds.fix_names(c)
    reports, unreadable = parse(up["content"])
    if not reports:
        raise Plain("No row in the file could be read as a Senate trade.")
    done = sync.done_ids(c, "Senate")
    out = {"reports_added": 0, "trades_added": 0, "reports_skipped": 0, "unreadable": unreadable,
           "repeats_skipped": 0, "unmatched_filers": []}
    # Oldest first, so an amendment is compared with the report it amends (as sync_senate does).
    for r in sorted(reports, key=lambda r: r["filed"]):
        if r["uid"] in done:
            out["reports_skipped"] += 1
            continue
        p = d.match_senate(r["last"], r["first"], "", r["filed"])
        if p:
            mid = legislators.upsert_person(c, d, p, "Senate")
        else:
            mid = legislators.upsert_unmatched(c, r["filer"], r["first"], r["last"], "Senate", None, None)
            if r["filer"] not in out["unmatched_filers"]:
                out["unmatched_filers"].append(r["filer"])
        rows = r["rows"]
        fid = sync.record_filing(c, "Senate", r["uid"], mid, r["filer"], r["filed"], r["url"],
                                 "parsed" if rows else "empty", count=len(rows))
        n = sync.insert_trades(c, fid, mid, rows, r["filed"], r["url"], dedupe=True)
        out["reports_added"] += 1
        out["trades_added"] += n
        out["repeats_skipped"] += len(rows) - n
        done.add(r["uid"])
    out["newest_filing"] = max(r["filed"] for r in reports).isoformat()
    # An amended report's corrected rows replace the original's.
    out["amended_rows"] = amendments.apply(c)
    c.commit()
    if out["trades_added"] or out["amended_rows"]:
        stats = {"errors": 0}
        sync.refresh_after_scans(c, stats)
        try:
            out["context_flags"] = context.compute_all(c)
            c.commit()
        except Exception as e:
            c.rollback()
            stats["errors"] += 1
            log.error("Context flags after the Senate trades file failed: %s", e)
        if stats["errors"]:
            out["refresh_error"] = True  # the trades are saved; the next sync redoes the refresh anyway
    return out


def _n(k: int, word: str) -> str:
    return f"{k:,} {word}{'' if k == 1 else 's'}"


def note_for(res: dict) -> str:
    added, skipped = res["reports_added"], res["reports_skipped"]
    if added:
        s = f"Added {_n(res['trades_added'], 'trade')} from {_n(added, 'report')}"
        if skipped:
            s += f"; {_n(skipped, 'report')} {'was' if skipped == 1 else 'were'} already on file"
        s += "."
    else:
        s = f"Nothing new: all {_n(skipped, 'report')} in the file {'was' if skipped == 1 else 'were'} already on file."
    if res.get("unreadable"):
        s += f" {_n(res['unreadable'], 'row')} couldn't be read and {'was' if res['unreadable'] == 1 else 'were'} left out."
    if res.get("unmatched_filers"):
        names = res["unmatched_filers"]
        s += (f" {_n(len(names), 'filer')} didn't match a senator in the member list and "
              f"{'is' if len(names) == 1 else 'are'} kept under the name filed: " + ", ".join(names) + ".")
    return s


def _directory() -> legislators.Directory:
    return legislators.load_directory(PoliteSession(min_interval=0.2))


def _plain(e: Exception) -> str:
    if isinstance(e, Plain):
        return str(e)
    return f"The import stopped with an error and nothing from the file was saved: {redact(e)[:200]}. You can try it again."


def drop_stale(c) -> int:
    """Uploads left unconfirmed for more than a day are dropped, and their text cleared."""
    return c.execute("""UPDATE senate_uploads SET status = 'dropped', content = '', finished_at = now(),
                          note = 'Not confirmed within a day, so it was dropped. Upload the file again to load it.'
                        WHERE status = 'preview' AND uploaded_at < now() - interval '1 day'""").rowcount


def run() -> dict:
    """Import the oldest confirmed upload, if any (cron every minute: `cli senate-file`). Returns {} when idle."""
    c = connect()
    locked = False
    uid = None
    try:
        dropped = drop_stale(c)
        c.commit()
        # 'importing' with nobody holding the lock means a restart cut the import off; it's picked up again below.
        up = c.execute("""SELECT id FROM senate_uploads WHERE status IN ('confirmed', 'importing')
                          ORDER BY id LIMIT 1""").fetchone()
        if not up:
            return {"dropped": dropped} if dropped else {}
        uid = up["id"]
        if not sync._take_lock(c):
            note = WAITING if sync.sync_running(c) else WAITING_SCANS
            c.execute("UPDATE senate_uploads SET note = %s WHERE id = %s AND status = 'confirmed'", (note, uid))
            c.commit()
            return {"upload": uid, "status": "waiting"}
        locked = True
        # Holding the lock, nothing else is importing: an upload still marked importing was cut off.
        c.execute("""UPDATE senate_uploads SET status = 'confirmed' WHERE status = 'importing'""")
        up = c.execute("""SELECT id, filename FROM senate_uploads WHERE status = 'confirmed' ORDER BY id LIMIT 1""").fetchone()
        if not up:
            c.commit()
            return {}
        uid = up["id"]
        c.execute("""UPDATE senate_uploads SET status = 'importing', started_at = now(), finished_at = NULL,
                       note = 'Importing…' WHERE id = %s""", (uid,))
        c.commit()
        try:
            d = _directory()
        except Exception as e:
            raise Plain("Couldn't load the list of members of Congress to match the filers to, so nothing was "
                             "imported. You can try it again in a few minutes.") from e
        res = import_upload(c, d, uid)
        note = note_for(res)
        c.execute("""UPDATE senate_uploads SET status = 'done', result = %s, note = %s, finished_at = now(), content = ''
                     WHERE id = %s""", (Jsonb(res), note, uid))
        kv_set(c, "senate_file", {"loaded_at": datetime.now(timezone.utc).isoformat(), "filename": up["filename"],
                                  "reports": res["reports_added"], "trades": res["trades_added"],
                                  "newest_filing": res["newest_filing"], "upload_id": uid})
        c.commit()
        log.info("Senate trades file %d: %s", uid, note)
        return {"upload": uid, "status": "done", **res}
    except Exception as e:
        c.rollback()
        log.error("Senate trades file %s failed: %s", uid, e, exc_info=not isinstance(e, Plain))
        if uid is not None:
            c.execute("""UPDATE senate_uploads SET status = 'failed', note = %s, finished_at = now() WHERE id = %s""",
                      (_plain(e), uid))
            c.commit()
        return {"upload": uid, "status": "failed", "error": redact(e)[:200]}
    finally:
        try:
            if locked:
                c.execute("SELECT pg_advisory_unlock(%s)", (LOCK,))
        finally:
            c.close()
