"""The background reader of outside sites: when a site is due, time limits, flags, and hearings order."""
from __future__ import annotations

from datetime import date

import psycopg
import pytest

from floor import donors, hearings, lobbying, net, outside, sync
from tests.conftest import URL
from tests.test_faster_sync import FakeConn, Shared
from tests.test_outside import FakeResponse, FakeSession, meeting


@pytest.fixture
def bg(db, monkeypatch):
    """outside.run on the test's connection, with two sites whose answers the test sets, and flags counted."""
    db.execute("DELETE FROM kv WHERE key IN ('outside', 'steps')")
    db.execute("DELETE FROM sync_runs")
    monkeypatch.setattr(db.c, "rollback", lambda: None)
    monkeypatch.setattr(outside, "connect", lambda: Shared(db.c))
    monkeypatch.setattr(sync, "connect", FakeConn)
    db.reads, db.flags, db.answers = [], [], {"hearings": {"listed": 9, "fetched": 5, "left": 40}, "donors": {"companies_checked": 1}}

    def step(name):
        def fn(c, s, since, budget):
            db.reads.append(name)
            if isinstance(db.answers[name], Exception):
                raise db.answers[name]
            return db.answers[name]
        return fn
    monkeypatch.setattr(sync, "OUTSIDE_GROUPS", tuple((n, ((n, step(n), "X_" + n, 5),), object) for n in db.answers))
    monkeypatch.setattr(outside.context, "compute_all", lambda c: db.flags.append(1) or {})
    return db


def state(db):
    return db.execute("SELECT value FROM kv WHERE key = 'outside'").fetchone()["value"]


def test_a_site_is_read_again_only_with_a_backlog_or_after_a_sync(bg):
    outside.run()
    assert sorted(bg.reads) == ["donors", "hearings"] and bg.flags == [1]
    assert state(bg)["sites"]["hearings"]["left"] == 40 and state(bg)["refresh_due"] is False
    bg.answers["hearings"] = {"listed": 9, "fetched": 40, "left": 0}
    outside.run()                         # only the one with a backlog
    assert bg.reads[2:] == ["hearings"] and len(bg.flags) == 2
    assert outside.run() == {} and len(bg.reads) == 3 and len(bg.flags) == 2
    bg.answers["donors"] = RuntimeError("site down")
    bg.execute("INSERT INTO sync_runs (kind, status, finished_at) VALUES ('sync', 'ok', clock_timestamp() + interval '1 minute')")
    bg.execute("UPDATE sync_runs SET finished_at = clock_timestamp()")
    outside.run()
    assert sorted(bg.reads[3:]) == ["donors", "hearings"]
    assert bg.execute("SELECT value FROM kv WHERE key = 'steps'").fetchone()["value"]["donors"]["state"] == "error"
    assert outside.run() == {}            # a site that's down waits for the next sync


def test_flags_wait_for_a_running_sync_and_are_not_lost(bg):
    with psycopg.connect(URL, autocommit=True) as other:
        other.execute("SELECT pg_advisory_lock(777)")
        bg.answers["hearings"] = {"fetched": 1, "left": 0}
        outside.run()
        assert bg.flags == [] and state(bg)["refresh_due"] is True
        other.execute("SELECT pg_advisory_unlock(777)")
        other.execute("SELECT pg_advisory_lock(779)")
        assert outside.run() == {} and bg.flags == []   # another run is still reading
        other.execute("SELECT pg_advisory_unlock(779)")
    outside.run()
    assert bg.flags == [1] and len(bg.reads) == 2 and state(bg)["refresh_due"] is False


class Clock:
    """Each request takes `cost` seconds."""

    def __init__(self, monkeypatch, cost):
        self.t, self.cost = 0.0, cost
        monkeypatch.setattr(net.time, "monotonic", lambda: self.t)  # the time module is shared, so this covers every step
        monkeypatch.setenv("OUTSIDE_MINUTES", "10")

    def session(self, routes):
        clock = self

        class S(FakeSession):
            def get(self, url, params=None, **kw):
                clock.t += clock.cost
                return super().get(url, params, **kw)
        return S(routes)


def hearing_routes(monkeypatch, bad=()):
    monkeypatch.setenv("CONGRESS_API_KEY", "k")
    items = [{"eventId": f"9{i}", "updateDate": f"2026-03-0{i}T00:00:00Z", "url": f"https://x/meeting/9{i}"} for i in range(1, 5)]

    def one(url, params):
        eid = url.rsplit("/", 1)[1]
        return FakeResponse({}, status=500) if eid in bad else FakeResponse({"committeeMeeting": {**meeting(), "eventId": eid}})
    return [("/meeting/", one), ("/committee-meeting/119/house", FakeResponse({"committeeMeetings": items})),
            ("/committee-meeting/", FakeResponse({}, status=404))]


def read(s):
    return [u.rsplit("/", 1)[1] for u, _ in s.calls if "/meeting/" in u]


def test_hearings_stop_at_the_time_limit_latest_changed_first(db, monkeypatch):
    monkeypatch.setattr(db.c, "commit", lambda: None)
    clock = Clock(monkeypatch, 301)       # the lists alone take longer than the limit; two meetings are still read
    s = clock.session(hearing_routes(monkeypatch))
    out = hearings.sync(db.c, s, date(2026, 1, 1))
    assert read(s) == ["94", "93"] and out["fetched"] == 2 and out["left"] == 2
    s = clock.session(s.routes)
    out = hearings.sync(db.c, s, date(2026, 1, 1))
    assert read(s) == ["92", "91"] and out["left"] == 0


def test_a_meeting_that_fails_goes_last_and_is_not_a_backlog(db, monkeypatch):
    monkeypatch.setattr(db.c, "commit", lambda: None)
    clock = Clock(monkeypatch, 301)
    s = clock.session(hearing_routes(monkeypatch, bad={"94"}))
    assert hearings.sync(db.c, s, date(2026, 1, 1))["left"] == 2 and read(s) == ["94", "93"]
    s = clock.session(s.routes)
    out = hearings.sync(db.c, s, date(2026, 1, 1))
    assert read(s) == ["92", "91"] and out["left"] == 0
    s = clock.session(hearing_routes(monkeypatch))
    assert hearings.sync(db.c, s, date(2026, 1, 1))["fetched"] == 1 and read(s) == ["94"]
    assert db.execute("SELECT value FROM kv WHERE key = 'hearings_failed'").fetchone()["value"] == {}


def test_donors_and_lobbying_stop_at_the_time_limit_and_carry_on(db, monkeypatch):
    monkeypatch.setattr(db.c, "commit", lambda: None)
    monkeypatch.setenv("FEC_API_KEY", "k")
    db.execute("DELETE FROM kv WHERE key LIKE 'fec_%' OR key LIKE 'lda:%'")
    db.execute("DELETE FROM trades")
    m = db.member()
    for t, name in (("LMT", "Lockheed Martin Corporation"), ("BA", "The Boeing Company")):
        db.execute("INSERT INTO securities (ticker, name) VALUES (%s, %s) ON CONFLICT (ticker) DO UPDATE SET name = EXCLUDED.name", (t, name))
        db.trade(m, t, traded=date(2026, 2, 1), disclosed=date(2026, 3, 1))
    clock = Clock(monkeypatch, 601)
    for step in (donors.sync, lobbying.sync):
        runs = 0
        while True:
            s = clock.session([("", FakeResponse({"results": [], "next": None}))])
            out = step(db.c, s, date(2026, 1, 1))
            assert out["requests"] <= 1
            runs += 1
            if not out.get("budget_hit"):
                break
            assert runs < 12
        assert runs > 1
