from __future__ import annotations

import json
import os
from contextlib import contextmanager
from pathlib import Path

import psycopg
from psycopg.rows import dict_row

SCHEMA = Path(__file__).with_name("schema.sql")


def dsn() -> str:
    return os.environ.get("DATABASE_URL", "postgresql://floor:floor@db:5432/floor")


def connect() -> psycopg.Connection:
    return psycopg.connect(dsn(), row_factory=dict_row)


@contextmanager
def conn():
    c = connect()
    try:
        yield c
        c.commit()
    except Exception:
        c.rollback()
        raise
    finally:
        c.close()


def migrate() -> None:
    with conn() as c:
        c.execute("SELECT pg_advisory_lock(424242)")
        c.execute(SCHEMA.read_text())
        user = os.environ.get("APP_USERNAME", "admin")
        c.execute("INSERT INTO users (username) VALUES (%s) ON CONFLICT (username) DO NOTHING", (user,))
        uid = c.execute("SELECT id FROM users WHERE username = %s", (user,)).fetchone()["id"]
        c.execute("INSERT INTO alert_settings (user_id) VALUES (%s) ON CONFLICT DO NOTHING", (uid,))
        # Every user gets each rule's default once, so rules added in a release show up for users added earlier too.
        everyone = [r["id"] for r in c.execute("SELECT id FROM users")] or [uid]
        for rule, on, th in (("big_trade", True, 100000), ("committee_sector", True, None), ("late_filing", False, 45),
                             ("cluster", True, None), ("top_trader", True, None), ("high_score", True, 70),
                             ("watch_exit", True, None), ("flag_election", True, None), ("flag_hearing", True, None),
                             ("flag_insider", True, None)):
            for u in everyone:
                c.execute("INSERT INTO alert_rules (user_id, rule, enabled, threshold) VALUES (%s,%s,%s,%s) ON CONFLICT DO NOTHING",
                          (u, rule, on, th))
        c.execute("SELECT pg_advisory_unlock(424242)")


def kv_get(c, key: str, default=None):
    r = c.execute("SELECT value FROM kv WHERE key = %s", (key,)).fetchone()
    return r["value"] if r else default


def kv_set(c, key: str, value) -> None:
    c.execute("INSERT INTO kv (key, value) VALUES (%s, %s) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
              (key, json.dumps(value)))
