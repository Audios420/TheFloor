"""python -m floor.cli <command>

  migrate     apply the schema
  sync        one sync (new filings, prices, stats, alerts)
  backfill    full backfill from BACKFILL_FROM (default 2024-01-01); safe to re-run
  cron        apply the schema, run a sync if the database is empty, then run the crontab (every 6 hours)
  serve       analytics HTTP service for the web app (internal network only)
  stats       recompute leaderboard stats only
  ocr         OCR every scanned paper filing the current reader hasn't read yet (then refresh stats)
  outside     fetch hearings, insider purchases and PAC gifts (each needs its key), then rebuild context flags
  outside-data the same in the background, only for sites that are due (cron, every 10 minutes; floor/outside.py)
  requests    run a Sync now request from the app if one is waiting (cron, every minute)
  scans       read scanned paper filings in the background, apart from the sync (cron, every 30 minutes)
  senate-file import a Senate trades file the owner uploaded and confirmed in Settings (cron, every minute)
  reconcile   match filers kept unmatched to the member directory now, and list the ones still unmatched
"""
from __future__ import annotations

import logging
import os
import sys

from . import db

# Bump when member_stats or the track record tables gain columns, so the worker recomputes them once at start instead of waiting for a sync.
STATS_VERSION = 8


def main(argv: list[str]) -> None:
    logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO"),
                        format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    from .redact import protect_logs
    protect_logs()
    cmd = argv[1] if len(argv) > 1 else "sync"
    if cmd == "migrate":
        db.migrate()
    elif cmd in ("sync", "backfill"):
        db.migrate()
        from .sync import run
        run(cmd, skip_prices="--no-prices" in argv)
    elif cmd == "stats":
        from . import returns
        from .analytics import compute_member_stats
        with db.conn() as c:
            print(returns.refresh(c), "trade returns refreshed")
            print(compute_member_stats(c), "members")
            from .track import compute_track_records
            print(compute_track_records(c), "track records")
            from .signals import compute_unusual
            print(compute_unusual(c), "unusual-trade flags changed")
            from .options import refresh
            print(refresh(c), "option details changed")
            from .context import compute_all
            print(compute_all(c), "context flags")
    elif cmd == "ocr":
        db.migrate()
        from .analytics import compute_member_stats
        from .sync import ocr_pending
        from . import returns
        with db.conn() as c:
            print(ocr_pending(c))
            returns.refresh(c)
            print(compute_member_stats(c), "members' stats refreshed")
            from .signals import compute_unusual
            from .track import compute_track_records
            compute_track_records(c)
            compute_unusual(c)
            from .context import compute_all
            compute_all(c)
    elif cmd == "outside":
        db.migrate()
        from .outside import run as outside
        print(outside(force=True) or "The background job is reading them right now.")
    elif cmd == "outside-data":
        # Every 10 minutes from cron: outside sites, read apart from the sync (floor/outside.py). Quiet when none is due.
        from .outside import run as outside
        out = outside()
        if out:
            logging.info("Outside data: %s", out)
    elif cmd == "cron":
        db.migrate()
        # Fill columns a new release added (they would otherwise stay empty until the next 6-hourly sync).
        from . import returns
        from .analytics import compute_member_stats
        with db.conn() as c:
            logging.info("Startup refresh: %d trade returns", returns.refresh(c))
            if db.kv_get(c, "stats_version") != STATS_VERSION:
                from .track import compute_track_records
                logging.info("Startup refresh: %d members' stats", compute_member_stats(c))
                logging.info("Startup refresh: %d track records", compute_track_records(c))
                from .signals import compute_unusual
                logging.info("Startup refresh: %d unusual-trade flags", compute_unusual(c))
                from .options import refresh as options_refresh
                logging.info("Startup refresh: %d option details", options_refresh(c))
                from .context import compute_all
                logging.info("Startup refresh: context flags %s", compute_all(c))
                db.kv_set(c, "stats_version", STATS_VERSION)
        from .sync import reconcile_now, resume_needed, run
        try:
            reconcile_now()
        except Exception as e:  # the directory may be unreachable for a moment; every sync tries again
            logging.warning("Startup member matching skipped: %s", e)
        with db.conn() as c:
            empty = not c.execute("SELECT 1 FROM sync_runs WHERE status = 'ok' LIMIT 1").fetchone()
            resume = resume_needed(c)
        if empty and not resume:
            logging.info("No completed sync yet; starting the backfill now (this takes a while).")
            run("backfill")
        elif resume:
            # A restart (a crash, or an update that couldn't wait) cut off the last sync: start it again now instead
            # of waiting up to 6 hours for the next one. Each step fetches only what's still new.
            logging.info("The last sync was cut off; starting it again now.")
            run("resume")
        os.execv("/usr/local/bin/supercronic", ["/usr/local/bin/supercronic", "-quiet", "-passthrough-logs", "/app/crontab"])
    elif cmd == "scans":
        # Every 30 minutes from cron: scanned paper filings, read apart from the sync (floor/scans.py). Quiet when none wait.
        from .scans import run as scans
        out = scans()
        if out.get("filings") or out.get("error"):
            logging.info("Background scans: %s", out)
    elif cmd == "requests":
        # Every minute from cron: runs a Sync now request from the app, if one is waiting. Quiet when there is none.
        from .sync import take_request
        out = take_request()
        if out:
            logging.info("Sync request: %s", out)
    elif cmd == "senate-file":
        # Every minute from cron: imports a Senate trades file confirmed in Settings (floor/senate_file.py). Quiet when none waits.
        from .senate_file import run as senate_file
        out = senate_file()
        if out:
            logging.info("Senate trades file: %s", {k: v for k, v in out.items() if k != "context_flags"})
    elif cmd == "reconcile":
        db.migrate()
        from .sync import reconcile_now
        out = reconcile_now()
        print(out["merged"], "filers merged into their member record")
        for m in out["unmatched"]:
            print(f"Still unmatched: {m['full_name']} ({m['chamber']}, {m['state'] or 'no state'}): {m['why']}")
    elif cmd == "serve":
        db.migrate()
        from .server import serve
        serve()
    else:
        print(__doc__)
        sys.exit(2)


if __name__ == "__main__":
    main(sys.argv)
