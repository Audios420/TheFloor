"""Candles from Yahoo's chart JSON, quarterly figures from SEC company facts, and Sync now requests."""
from datetime import date, datetime, timezone

from floor import financials
from floor.prices import parse_chart


def _ts(d: date) -> int:
    # 9:30 New York open as Yahoo stamps daily bars; gmtoffset below brings it back to the trading day.
    return int(datetime(d.year, d.month, d.day, 14, 30, tzinfo=timezone.utc).timestamp())


def test_parse_chart_scales_candles_to_the_adjusted_close():
    payload = {"chart": {"result": [{
        "meta": {"gmtoffset": -18000},
        "timestamp": [_ts(date(2025, 3, 3)), _ts(date(2025, 3, 4)), _ts(date(2025, 3, 5))],
        "indicators": {
            "quote": [{"open": [100, 101, None], "high": [104, 103, 105], "low": [99, 98, 100],
                       "close": [102, 100, 104], "volume": [1000, 2000, None]}],
            "adjclose": [{"adjclose": [51, 50, 52]}],      # a 2:1 split later on
        }}]}}
    rows = parse_chart(payload)
    assert [r[0] for r in rows] == [date(2025, 3, 3), date(2025, 3, 4), date(2025, 3, 5)]
    d, close, o, h, lo, vol = rows[0]
    assert close == 51 and o == 50 and h == 52 and lo == 49.5 and vol == 1000
    # A day with a missing open keeps its close but no candle.
    assert rows[2][1] == 52 and rows[2][2:5] == (None, None, None) and rows[2][5] is None


def test_parse_chart_unknown_symbol():
    assert parse_chart({"chart": {"result": None, "error": {"code": "Not Found"}}}) is None


def _fact(val, frame, form="10-Q"):
    return {"val": val, "frame": frame, "form": form}


FACTS = {"facts": {"us-gaap": {
    "CashAndCashEquivalentsAtCarryingValue": {"units": {"USD": [
        _fact(50, "CY2024Q4I", "10-K"), _fact(60, "CY2025Q1I"), _fact(55, "CY2025Q2I"), _fact(70, "CY2025Q3I")]}},
    "LongTermDebtNoncurrent": {"units": {"USD": [_fact(200, "CY2025Q2I"), _fact(190, "CY2025Q3I")]}},
    "LongTermDebtCurrent": {"units": {"USD": [_fact(10, "CY2025Q3I")]}},
    # The company switched revenue tags: the first one with quarterly values wins, the older tag is ignored.
    "Revenues": {"units": {"USD": [_fact(100, "CY2024Q1"), _fact(110, "CY2024Q2"), _fact(120, "CY2024Q3"),
                                   _fact(470, "CY2024", "10-K"), _fact(125, "CY2025Q1")]}},
    "SalesRevenueNet": {"units": {"USD": [_fact(1, "CY2019Q1")]}},
    "NetIncomeLoss": {"units": {"USD": [_fact(-5, "CY2025Q1"), _fact(8, "CY2025Q2"), {"val": 9, "form": "10-Q"}]}},
}}}


def test_financials_parse_picks_tags_and_derives_q4():
    rows = {r["period"]: r for r in financials.parse(FACTS)}
    assert rows["CY2024Q4"]["revenue"] == 470 - 100 - 110 - 120
    assert rows["CY2024Q4"]["cash"] == 50
    assert rows["CY2025Q1"]["net_income"] == -5 and rows["CY2025Q1"]["revenue"] == 125
    # Debt from its two parts where the company tags no total; no debt figure for quarters without the long-term part.
    assert rows["CY2025Q3"]["debt"] == 190 + 10
    assert rows["CY2025Q2"]["debt"] == 200
    assert rows["CY2025Q1"]["debt"] is None
    # A fact with no frame isn't placed in any quarter, and nothing is filled in for missing figures.
    assert rows["CY2025Q3"]["net_income"] is None and rows["CY2025Q3"]["revenue"] is None
    assert rows["CY2025Q3"]["period_end"] == date(2025, 9, 30)


def test_financials_parse_keeps_latest_quarters_and_handles_no_facts():
    assert financials.parse({"facts": {}}) == []
    assert len(financials.parse(FACTS, keep=3)) == 3
    assert financials.parse(FACTS, keep=3)[-1]["period"] == "CY2025Q3"


def test_q4_not_derived_without_all_three_quarters():
    facts = {"facts": {"us-gaap": {"Revenues": {"units": {"USD": [
        _fact(100, "CY2024Q1"), _fact(120, "CY2024Q3"), _fact(470, "CY2024", "10-K")]}}}}}
    assert "CY2024Q4" not in {r["period"] for r in financials.parse(facts)}


def test_sync_marks_cut_off_runs_interrupted(db, monkeypatch):
    """A deploy that kills the worker mid-sync leaves a run marked running; the next sync closes it."""
    from floor import sync
    c = db.c
    c.execute("INSERT INTO sync_runs (kind, status, stage) VALUES ('sync', 'running', 'Prices') RETURNING id")
    c.execute("INSERT INTO sync_requests (requested_by, status) VALUES ('owner', 'running')")
    # Run only the bookkeeping: stop right after the run row is created.
    class Stop(Exception):
        pass
    monkeypatch.setattr(sync, "connect", lambda: c)
    monkeypatch.setattr(sync.legislators, "fetch_all", lambda s: (_ for _ in ()).throw(Stop()))
    monkeypatch.setattr(c, "commit", lambda: None)
    monkeypatch.setattr(c, "rollback", lambda: None)   # the stub raises a Python error, so the transaction stays usable
    monkeypatch.setattr(c, "close", lambda: None)
    monkeypatch.setattr(sync, "Progress", lambda run_id: type("P", (), {"__call__": lambda self, *a, **k: None, "close": lambda self: None})())
    sync.run("sync")
    rows = c.execute("SELECT status, stage, finished_at IS NOT NULL AS done FROM sync_runs ORDER BY id").fetchall()
    assert rows[0]["status"] == "interrupted" and rows[0]["done"] and rows[0]["stage"] is None
    assert rows[-1]["status"] == "error" and rows[-1]["done"]   # the new run failed on the stub and is closed too
    assert c.execute("SELECT status FROM sync_requests").fetchone()["status"] == "interrupted"
    c.execute("SELECT pg_advisory_unlock_all()")


def test_take_request_reports_a_sync_already_running(db, monkeypatch):
    import psycopg
    from tests.conftest import URL
    from floor import sync
    c = db.c
    c.execute("INSERT INTO sync_runs (kind, status, stage) VALUES ('sync', 'running', 'House filings') RETURNING id")
    run_id = c.execute("SELECT max(id) AS id FROM sync_runs").fetchone()["id"]
    c.execute("INSERT INTO sync_requests (requested_by) VALUES ('owner'), ('owner')")
    monkeypatch.setattr(sync, "connect", lambda: c)
    monkeypatch.setattr(c, "commit", lambda: None)
    monkeypatch.setattr(c, "close", lambda: None)
    started = []
    monkeypatch.setattr(sync, "run", lambda *a, **k: started.append(1) or {"ok": 1})
    with psycopg.connect(URL, autocommit=True) as other:          # another sync holds the lock
        other.execute("SELECT pg_advisory_lock(777)")
        out = sync.take_request()
        other.execute("SELECT pg_advisory_unlock(777)")
    assert out["status"] == "already_running" and not started
    reqs = c.execute("SELECT status, run_id FROM sync_requests ORDER BY id").fetchall()
    assert [r["status"] for r in reqs] == ["already_running", "done"]
    assert reqs[0]["run_id"] == run_id
    # With the lock free, the next request starts a sync.
    c.execute("INSERT INTO sync_requests (requested_by) VALUES ('owner')")
    assert sync.take_request()["status"] == "done" and started == [1]
