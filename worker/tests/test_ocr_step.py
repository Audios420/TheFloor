"""The scanned-filings step of a sync: progress as it goes, a time limit, and prices and returns for what it adds."""
from __future__ import annotations

import inspect
from datetime import date

from floor import sync


def _paper(db, n):
    m = db.member()
    ids = []
    for i in range(n):
        ids.append(db.execute("""INSERT INTO filings (chamber, source_id, member_id, filer_name, filing_date, url, status)
                                 VALUES ('House', %s, %s, 'x', %s, 'https://example.com', 'paper') RETURNING id""",
                              (f"P{i}-{m}", m, date(2026, 12, 1))).fetchone()["id"])
    return m, ids


def _no_commit(db, monkeypatch):
    # The step commits as it goes; keep everything inside the test's transaction so it's rolled back.
    monkeypatch.setattr(db.c, "commit", lambda: None)


def test_ocr_reports_progress_and_stops_at_its_time_limit(db, monkeypatch):
    _no_commit(db, monkeypatch)
    m, _ = _paper(db, 3)
    seen, clock = [], [0.0]
    monkeypatch.setattr(sync.time, "monotonic", lambda: clock[0])

    def fake_ocr(c, hs, client, f, index):
        clock[0] += 600  # ten minutes a filing
        return 0, "0 trades"
    monkeypatch.setattr(sync, "ocr_filing", fake_ocr)
    monkeypatch.setattr(sync.senate, "SenateClient", lambda s: None)
    db.execute("UPDATE filings SET status = 'parsed' WHERE status = 'paper' AND member_id <> %s", (m,))
    out = sync.ocr_pending(db.c, limit=10, progress=lambda stage, done=None, total=None: seen.append((done, total)), minutes=15)
    assert out["filings"] == 2 and out["stopped_at_time_limit"] == 1
    assert seen == [(0, 3), (1, 3)]


def test_trades_from_scans_get_prices_and_returns_in_the_same_sync(db, monkeypatch):
    _no_commit(db, monkeypatch)
    calls = []
    monkeypatch.setattr(sync, "ocr_pending", lambda c, **k: {"filings": 1, "trades": 2})
    monkeypatch.setattr(sync, "kv_get", lambda c, k: sync.RETICK_VERSION)
    monkeypatch.setattr(sync.prices, "update_ticker", lambda c, s, t: calls.append(("price", t)))
    for mod, fn in ((sync.returns, "refresh"), (sync.analytics, "compute_member_stats"), (sync.track, "compute_track_records"),
                    (sync.signals, "compute_unusual"), (sync.options, "refresh")):
        monkeypatch.setattr(mod, fn, lambda c, _n=fn: calls.append((_n, None)) or 0)
    m = db.member()
    db.trade(m, "NEWT", traded=date(2026, 11, 2), disclosed=date(2026, 12, 1))
    stages = []
    out = sync.scanned_filings(db.c, lambda stage, *a: stages.append(stage), {"errors": 0})
    assert out["trades"] == 2
    assert ("price", "NEWT") in calls
    assert [n for n, _ in calls if n != "price"] == ["refresh", "compute_member_stats", "compute_track_records", "compute_unusual", "refresh"]
    assert stages[-1] == "Scanned filings: prices and scores"


def test_a_sync_no_longer_waits_for_scans():
    # Scans run in their own job (floor/scans.py); a sync starts the outside sites before prices and joins them before flags.
    src = inspect.getsource(sync.run)
    assert "scanned_filings" not in src and "ocr_pending" not in src
    assert src.index("Outside(progress, timings).start()") < src.index('progress("Prices")') < src.index("outside.join()")
    assert src.index("outside.join()") < src.index('progress("Context flags")')
