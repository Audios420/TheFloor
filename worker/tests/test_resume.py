"""A sync cut off by a restart starts again at worker start (floor/sync.py resume_needed), and unmatched filers say why."""
from __future__ import annotations

from floor import legislators
from floor.sync import resume_needed


def _run(db, kind, status, finished=True, hours_ago=1):
    db.execute(f"""INSERT INTO sync_runs (kind, status, started_at, finished_at)
                   VALUES (%s, %s, now() - interval '{hours_ago} hours', {"now()" if finished else "NULL"})""", (kind, status))


def test_resume_after_a_cut_off_sync(db):
    db.execute("DELETE FROM sync_runs")
    _run(db, "backfill", "ok", hours_ago=30)
    _run(db, "sync", "running", finished=False)
    assert resume_needed(db.c) is True


def test_resume_when_marked_interrupted(db):
    db.execute("DELETE FROM sync_runs")
    _run(db, "backfill", "ok", hours_ago=30)
    _run(db, "sync", "interrupted")
    assert resume_needed(db.c) is True


def test_no_resume_after_a_finished_sync_or_a_cut_off_resume(db):
    db.execute("DELETE FROM sync_runs")
    _run(db, "sync", "ok")
    assert resume_needed(db.c) is False
    _run(db, "resume", "running", finished=False)  # the resumed run itself was cut off: don't loop
    assert resume_needed(db.c) is False


def test_no_resume_for_an_old_cut_off_sync_or_before_any_finished_one(db):
    db.execute("DELETE FROM sync_runs")
    _run(db, "sync", "interrupted")
    assert resume_needed(db.c) is False  # nothing ever finished: the startup backfill handles it
    db.execute("DELETE FROM sync_runs")
    _run(db, "sync", "ok", hours_ago=50)
    _run(db, "sync", "interrupted", hours_ago=30)
    assert resume_needed(db.c) is False


def _dir():
    cur = [{"id": {"bioguide": "M001225"}, "name": {"first": "Lucia", "last": "McBath", "nickname": "Lucy", "official_full": "Lucy McBath"},
            "terms": [{"type": "rep", "state": "GA", "district": 6, "start": "2025-01-03", "end": "2027-01-03", "party": "Democrat"}]}]
    return legislators.Directory(cur, [])


def test_why_unmatched_says_what_failed():
    d = _dir()
    assert legislators.match_unmatched(d, "House", "Lucia Kay Ms McBath", "Lucia Kay", "McBath", "GA").bioguide == "M001225"
    assert "state TX" in legislators.why_unmatched(d, "House", "Lucia Kay Ms McBath", "Lucia Kay", "McBath", "TX")
    assert "no one" in legislators.why_unmatched(d, "House", "Pat Nobody", "Pat", "Nobody", "GA")
    assert "not in the Senate" in legislators.why_unmatched(d, "Senate", "Lucia McBath", "Lucia", "McBath", None)
