"""Faster syncs: outside sites side by side, scans in the background, and how long each step took."""
from __future__ import annotations

import threading
import time

import psycopg
import pytest

from floor import scans, sync
from tests.conftest import URL


class FakeConn:
    def __init__(self):
        self.commits = self.rollbacks = 0

    def commit(self):
        self.commits += 1

    def rollback(self):
        self.rollbacks += 1

    def close(self):
        pass


def test_outside_sites_run_side_by_side_and_a_failure_stops_no_other(monkeypatch):
    monkeypatch.setattr(sync, "connect", FakeConn)
    started = []

    def slow(name):
        def fn(c, s, since, budget):
            started.append((name, time.monotonic()))
            time.sleep(0.3)
            return {"read": budget}
        return fn

    def boom(c, s, since, budget):
        raise RuntimeError("site down")

    monkeypatch.setattr(sync, "OUTSIDE_GROUPS", (
        ("SEC filings", (("insiders", slow("insiders"), "X_INS", 5), ("calls", slow("calls"), "X_CALLS", 6)), object),
        ("lobbying", (("lobbying", slow("lobbying"), "X_LDA", 7),), object),
        ("contracts", (("contracts", boom, "X_CON", 8),), object),
    ))
    parts = []

    class P:
        def part(self, name, on):
            parts.append((name, on))

    timings = sync.Timings()
    t0 = time.monotonic()
    out = sync.Outside(P(), timings).start().join()
    took = time.monotonic() - t0
    assert out["insiders"] == {"read": 5} and out["calls"] == {"read": 6} and out["lobbying"] == {"read": 7}
    assert out["contracts"] == {"error": "site down"}
    # The SEC steps run one after the other in their thread (shared limit; calls needs insiders), the rest alongside.
    assert 0.55 < took < 0.9
    s = dict(started)
    assert s["calls"] - s["insiders"] >= 0.29 and abs(s["lobbying"] - s["insiders"]) < 0.1
    assert set(timings.d) == {"outside: insiders", "outside: calls", "outside: lobbying", "outside: contracts"}
    assert ("lobbying", True) in parts and ("lobbying", False) in parts


def test_progress_shows_what_runs_alongside():
    p = sync.Progress.__new__(sync.Progress)
    p.run_id, p.c, p.stage, p.done, p.total, p.parts, p._lock = 1, None, "Starting", None, None, [], threading.Lock()
    p("Prices", 10, 400)
    p.part("lobbying", True)
    p.part("insiders", True)
    assert p.text() == "Prices · also reading lobbying, insiders"
    p.part("lobbying", False)
    p("Returns and scores")
    assert p.text() == "Returns and scores · also reading insiders"


def test_lobbying_uses_the_faster_limit_with_a_key(monkeypatch):
    monkeypatch.delenv("LDA_API_KEY", raising=False)
    assert sync._lda_session().min_interval == 4.5
    monkeypatch.setenv("LDA_API_KEY", "k")
    assert sync._lda_session().min_interval == 0.55


def test_timings_add_up_per_step():
    t = sync.Timings()
    with t.step("prices"):
        time.sleep(0.05)
    with t.step("prices"):
        time.sleep(0.05)
    assert 0.09 <= t.d["prices"] <= 0.3


class Shared:
    """The test's connection, handed to scans.run without being closed or committed."""

    def __init__(self, c):
        self.c = c

    def __getattr__(self, k):
        return getattr(self.c, k)

    def commit(self):
        pass

    def close(self):
        pass


def _paper(db):
    m = db.member()
    db.execute("""INSERT INTO filings (chamber, source_id, member_id, filer_name, filing_date, url, status)
                  VALUES ('House', 'SCAN-1', %s, 'x', '2026-12-01', 'https://example.com', 'paper')""", (m,))
    db.execute("INSERT INTO kv (key, value) VALUES ('retick_version', %s) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
               (str(sync.RETICK_VERSION),))


def test_scans_refresh_when_no_sync_runs(db, monkeypatch):
    _paper(db)
    monkeypatch.setattr(scans, "connect", lambda: Shared(db.c))
    monkeypatch.setattr(sync, "ocr_pending", lambda c, **k: {"filings": 1, "trades": 3, "empty": 0, "errors": 0})
    refreshed = []
    monkeypatch.setattr(sync, "refresh_after_scans", lambda c, stats: refreshed.append(1))
    monkeypatch.setattr(scans.context, "compute_all", lambda c: {})
    out = scans.run()
    assert out["trades"] == 3 and refreshed == [1]
    st = db.execute("SELECT value FROM kv WHERE key = 'scans'").fetchone()["value"]
    assert st["refresh_due"] is False and st["last"]["trades"] == 3 and st["finished_at"]


def test_scans_leave_the_refresh_for_later_while_a_sync_runs(db, monkeypatch):
    if not URL:
        pytest.skip("TEST_DATABASE_URL not set")
    _paper(db)
    monkeypatch.setattr(scans, "connect", lambda: Shared(db.c))
    monkeypatch.setattr(sync, "ocr_pending", lambda c, **k: {"filings": 1, "trades": 3, "empty": 0, "errors": 0})
    refreshed = []
    monkeypatch.setattr(sync, "refresh_after_scans", lambda c, stats: refreshed.append(1))
    monkeypatch.setattr(scans.context, "compute_all", lambda c: {})
    with psycopg.connect(URL, autocommit=True) as other:  # a sync holding its lock
        other.execute("SELECT pg_advisory_lock(777)")
        scans.run()
        assert refreshed == []
        assert db.execute("SELECT value FROM kv WHERE key = 'scans'").fetchone()["value"]["refresh_due"] is True
        # A second scan job while the first holds 778 does nothing.
        other.execute("SELECT pg_advisory_lock(778)")
        assert scans.run() == {}
        other.execute("SELECT pg_advisory_unlock(778)")
        other.execute("SELECT pg_advisory_unlock(777)")
    # Next run, with no sync running and nothing new scanned: it does the refresh it owed.
    monkeypatch.setattr(sync, "ocr_pending", lambda c, **k: {"filings": 0, "trades": 0, "empty": 0, "errors": 0})
    scans.run()
    assert refreshed == [1]
    assert db.execute("SELECT value FROM kv WHERE key = 'scans'").fetchone()["value"]["refresh_due"] is False


def test_a_sync_waits_for_the_scan_jobs_refresh_but_not_for_another_sync(db, monkeypatch):
    if not URL:
        pytest.skip("TEST_DATABASE_URL not set")
    c = db.c
    monkeypatch.setattr(c, "rollback", lambda: None)
    with psycopg.connect(URL, autocommit=True) as other:
        other.execute("SELECT pg_advisory_lock(777)")  # the scan job's refresh: lock held, no sync_runs row open
        sleeps = []
        monkeypatch.setattr(sync.time, "sleep", lambda s: sleeps.append(s) or other.execute("SELECT pg_advisory_unlock(777)"))
        assert sync._take_lock(c) is True and sleeps == [10]
        c.execute("SELECT pg_advisory_unlock(777)")
        other.execute("SELECT pg_advisory_lock(777)")  # now a real sync: its row is open
        c.execute("INSERT INTO sync_runs (kind, status, stage) VALUES ('sync', 'running', 'Prices')")
        sleeps.clear()
        assert sync._take_lock(c) is False and sleeps == []
        other.execute("SELECT pg_advisory_unlock(777)")


def test_sync_now_waits_while_the_scan_job_refreshes(db, monkeypatch):
    if not URL:
        pytest.skip("TEST_DATABASE_URL not set")
    c = db.c
    c.execute("INSERT INTO sync_requests (requested_by) VALUES ('owner')")
    for k in ("connect",):
        monkeypatch.setattr(sync, k, lambda: c)
    monkeypatch.setattr(c, "commit", lambda: None)
    monkeypatch.setattr(c, "rollback", lambda: None)
    monkeypatch.setattr(c, "close", lambda: None)
    with psycopg.connect(URL, autocommit=True) as other:
        other.execute("SELECT pg_advisory_lock(777)")
        assert sync.take_request() == {}
        other.execute("SELECT pg_advisory_unlock(777)")
    assert c.execute("SELECT status FROM sync_requests ORDER BY id DESC LIMIT 1").fetchone()["status"] == "pending"
