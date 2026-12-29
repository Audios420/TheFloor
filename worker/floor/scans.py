"""Scanned paper filings, read in the background (cron every 30 minutes: `cli scans`), apart from the 6-hourly sync.

OCR takes minutes a filing on this small shared server, so it no longer holds up a sync or an update:
- It holds its own lock (advisory lock 778), not the sync's (777), so deploys don't wait for it (deploy/autodeploy.sh
  waits only for 777). A restart cuts off at most the filing being read: each filing is committed as it's done.
- It runs at low priority (os.nice in ocr_pending) for at most OCR_MINUTES (25) a run and OCR_PER_SYNC (40) filings.
- Trades it adds need prices, returns, stats and flags. It does that itself when no sync is running; when one is, it
  leaves a note (kv scans.refresh_due) and does it on its next run, so the two never refresh the same tables at once.
- kv 'scans' tells Settings > Data what it's doing; whether it's running comes from the lock, not from the note.
"""
from __future__ import annotations

import logging
import os
import time
from datetime import datetime, timezone

from . import context, sync
from .db import connect, kv_get, kv_set
from .redact import redact

log = logging.getLogger(__name__)

LOCK = 778
KEY = "scans"


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _note(c, **kw) -> dict:
    st = dict(kv_get(c, KEY) or {})
    st.update(kw)
    kv_set(c, KEY, st)
    return st


def _refresh(c, out: dict) -> bool:
    """Prices, returns, stats and flags for what scans added, only while no sync holds the sync lock."""
    if not c.execute("SELECT pg_try_advisory_lock(777) AS ok").fetchone()["ok"]:
        return False
    try:
        t = time.monotonic()
        stats = {"errors": 0}
        sync.refresh_after_scans(c, stats)
        out["context_flags"] = context.compute_all(c)
        c.commit()
        out["refresh_seconds"] = round(time.monotonic() - t, 1)
        return not stats["errors"]
    finally:
        c.execute("SELECT pg_advisory_unlock(777)")


def run() -> dict:
    c = connect()
    if not c.execute("SELECT pg_try_advisory_lock(%s) AS ok", (LOCK,)).fetchone()["ok"]:
        c.close()
        return {}  # the last run is still reading
    out: dict = {}
    try:
        left = sync.scans_left(c)
        st = kv_get(c, KEY) or {}
        if not left and not st.get("refresh_due") and kv_get(c, "retick_version") == sync.RETICK_VERSION:
            _note(c, left=0, checked_at=_now())
            c.commit()
            return {"left": 0}
        t0 = time.monotonic()
        _note(c, started_at=_now(), finished_at=None, done=0, total=min(left, int(os.environ.get("OCR_PER_SYNC", "40") or 0)), left=left)
        c.commit()

        def progress(stage, done=None, total=None):
            if total:
                _note(c, done=done, total=total)

        per_run = int(os.environ.get("OCR_PER_SYNC", "40") or 0)
        minutes = float(os.environ.get("OCR_MINUTES", "25") or 0)
        if per_run > 0 and left:
            out = sync.ocr_pending(c, limit=per_run, progress=progress, minutes=minutes or None)
        if kv_get(c, "retick_version") != sync.RETICK_VERSION:
            out["reticked"] = sync.retick_ocr(c)
            kv_set(c, "retick_version", sync.RETICK_VERSION)
            c.commit()
        due = bool(out.get("trades") or out.get("reticked") or st.get("refresh_due"))
        if due:
            due = not _refresh(c, out)
        out["seconds"] = round(time.monotonic() - t0)
        _note(c, finished_at=_now(), left=sync.scans_left(c), refresh_due=due,
              last={k: out.get(k, 0) for k in ("filings", "trades", "empty", "errors", "seconds")})
        c.commit()
        log.info("Background scans: %s", out)
        return out
    except Exception as e:
        c.rollback()
        log.error("Background scans failed: %s", e)
        _note(c, finished_at=_now(), error=redact(e)[:200])
        c.commit()
        return {"error": redact(e)}
    finally:
        try:
            c.execute("SELECT pg_advisory_unlock(%s)", (LOCK,))
        finally:
            c.close()
