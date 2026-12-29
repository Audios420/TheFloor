"""Outside data (SEC, hearings, FEC, lobbying, contracts), read in the background (cron every 10 minutes:
`cli outside-data`), apart from the 6-hourly sync.

These sites are slow or allow few requests a minute (the FEC step alone is 600 requests 4 seconds apart), so a sync that
waited for them took over an hour and a half. Now a sync never waits for them:
- A site is read once after each finished sync, and again on every run while it still has a backlog, so the first fill
  goes on around the clock instead of only during syncs. Once everything is read, a site gets no more requests than before.
- Each site has its own thread, connection and limits (sync.OUTSIDE_GROUPS). Hearings, donors and lobbying stop after
  OUTSIDE_MINUTES (20), contracts after CONTRACTS_MINUTES (10); what was read is saved and the next run carries on.
- It holds its own lock (advisory lock 779), not the sync's (777), so deploys don't wait for it. A restart cuts it off,
  and the next run carries on.
- New data can mean new context flags. It works those out (and their alerts) itself when no sync is running; when one is,
  it leaves a note (refresh_due) and does it on its next run.
- kv 'outside' tells Settings > Data what's still being read; kv 'steps' says which steps failed or were skipped.
"""
from __future__ import annotations

import logging
import time
from datetime import datetime, timezone

from . import alerts, context, steps, sync
from .db import connect, kv_get, kv_set
from .redact import redact

log = logging.getLogger(__name__)

LOCK = 779
KEY = "outside"


def is_behind(out: dict | None) -> bool:
    """A step that stopped at its limit with more to read. One that failed waits for the next sync instead."""
    return bool(out and (out.get("budget_hit") or out.get("left")))


def due_groups(c, state: dict, groups) -> list:
    """Groups with a backlog, never read, or not read since the last finished sync."""
    synced = c.execute("SELECT max(finished_at) AS at FROM sync_runs WHERE status = 'ok'").fetchone()["at"]
    due = []
    for g in groups:
        st = (state.get("sites") or {}).get(g[0]) or {}
        if not st.get("at") or st.get("behind") or (synced and synced > datetime.fromisoformat(st["at"])):
            due.append(g)
    return due


def refresh_flags(c) -> dict | None:
    """Context flags and their alerts, only while no sync holds the sync lock. None when one does."""
    if not c.execute("SELECT pg_try_advisory_lock(777) AS ok").fetchone()["ok"]:
        return None
    try:
        out = {"context_flags": context.compute_all(c)}
        c.commit()
        out["flag_notifications"] = alerts.flag_alerts(c)
        c.commit()
        alerts.email_digest(c)
        c.commit()
        return out
    except Exception:
        c.rollback()
        raise
    finally:
        c.execute("SELECT pg_advisory_unlock(777)")


def run(force: bool = False) -> dict:
    """One background run. `force` reads every site, due or not (cli outside)."""
    c = connect()
    if not c.execute("SELECT pg_try_advisory_lock(%s) AS ok", (LOCK,)).fetchone()["ok"]:
        c.close()
        return {}  # the last run is still reading
    try:
        state = dict(kv_get(c, KEY) or {})
        groups = sync.OUTSIDE_GROUPS if force else due_groups(c, state, sync.OUTSIDE_GROUPS)
        if not groups and not state.get("refresh_due"):
            c.rollback()
            return {}
        t0, started = time.monotonic(), datetime.now(timezone.utc).isoformat()
        c.commit()  # no transaction stays open during the reading
        out: dict = {}
        if groups:
            timings = sync.Timings()
            out = sync.Outside(timings=timings, groups=groups).start().join()
            steps.record(c, out)
            sites = dict(state.get("sites") or {})
            for label, group_steps, _ in groups:
                names = [name for name, *_ in group_steps]
                sites[label] = {"at": started, "behind": [n for n in names if is_behind(out.get(n))],
                                "left": sum(int((out.get(n) or {}).get("left") or 0) for n in names),
                                "seconds": round(sum(timings.d.get(f"outside: {n}", 0) for n in names))}
            # The flags are owed from here on, so a restart before they're worked out doesn't lose them.
            state = {**state, "sites": sites, "refresh_due": True}
            kv_set(c, KEY, state)
            c.commit()
        flags = refresh_flags(c)
        kv_set(c, KEY, {**state, "refresh_due": flags is None})
        c.commit()
        return {**out, **(flags or {}), "seconds": round(time.monotonic() - t0)}
    except Exception as e:
        c.rollback()
        log.error("Outside data failed: %s", redact(e))
        return {"error": redact(e)}
    finally:
        try:
            c.execute("SELECT pg_advisory_unlock(%s)", (LOCK,))
        finally:
            c.close()
