"""python -m floor.cli <command>

  migrate     apply the schema
  sync        one sync (new filings, prices, stats, alerts)
  backfill    full backfill from BACKFILL_FROM (default 2024-01-01); safe to re-run
  cron        apply the schema, run a sync if the database is empty, then run the crontab (every 6 hours)
  serve       analytics HTTP service for the web app (internal network only)
  stats       recompute leaderboard stats only
  ocr         OCR every scanned paper filing the current reader hasn't read yet (then refresh stats)
"""
from __future__ import annotations

import logging
import os
import sys

from . import db


def main(argv: list[str]) -> None:
    logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO"),
                        format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    cmd = argv[1] if len(argv) > 1 else "sync"
    if cmd == "migrate":
        db.migrate()
    elif cmd in ("sync", "backfill"):
        db.migrate()
        from .sync import run
        run(cmd, skip_prices="--no-prices" in argv)
    elif cmd == "stats":
        from .analytics import compute_member_stats
        with db.conn() as c:
            print(compute_member_stats(c), "members")
    elif cmd == "ocr":
        db.migrate()
        from .analytics import compute_member_stats
        from .sync import ocr_pending
        with db.conn() as c:
            print(ocr_pending(c))
            print(compute_member_stats(c), "members' stats refreshed")
    elif cmd == "cron":
        db.migrate()
        with db.conn() as c:
            empty = not c.execute("SELECT 1 FROM sync_runs WHERE status = 'ok' LIMIT 1").fetchone()
        if empty:
            logging.info("No completed sync yet; starting the backfill now (this takes a while).")
            from .sync import run
            run("backfill")
        os.execv("/usr/local/bin/supercronic", ["/usr/local/bin/supercronic", "-passthrough-logs", "/app/crontab"])
    elif cmd == "serve":
        db.migrate()
        from .server import serve
        serve()
    else:
        print(__doc__)
        sys.exit(2)


if __name__ == "__main__":
    main(sys.argv)
