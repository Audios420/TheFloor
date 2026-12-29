"""Lobbying (LDA.gov), contract awards (USAspending) and earnings dates (SEC 8-K). Fixtures in the documented shapes."""
from datetime import date

import pytest

from floor import contracts, earnings, lobbying
from floor.names import core_name
from tests.test_outside import FakeResponse, FakeSession


@pytest.fixture
def db(db, monkeypatch):
    monkeypatch.setattr(db.c, "commit", lambda: None)
    return db


def lda(client, year, period, income=None, expenses=None, registrant=1, posted="2026-01-01", issues=("Defense",)):
    return {"client": {"id": 9, "name": client}, "registrant": {"id": registrant}, "filing_year": year,
            "filing_period": period, "income": income, "expenses": expenses, "dt_posted": posted,
            "lobbying_activities": [{"general_issue_code_display": i} for i in issues]}


def test_lobbying_quarters():
    core = core_name("Lockheed Martin Corporation")
    rows = lobbying.quarter_rows([
        lda("LOCKHEED MARTIN CORPORATION", 2026, "first_quarter", expenses="3000000.00", registrant=1),
        lda("LOCKHEED MARTIN CORP", 2026, "first_quarter", income="120000.00", registrant=2, issues=("Aerospace",)),
        # An amendment from the same registrant replaces its earlier report.
        lda("LOCKHEED MARTIN CORP", 2026, "first_quarter", income="150000.00", registrant=2, posted="2026-05-01"),
        lda("FRIENDS OF LOCKHEED MARTIN", 2026, "first_quarter", income="5000.00", registrant=3),
        lda("LOCKHEED MARTIN CORPORATION", 2026, "mid_year", expenses="1.00"),
    ], core)
    assert list(rows) == [(2026, 1)]
    assert rows[(2026, 1)]["amount"] == 3_150_000 and rows[(2026, 1)]["filings"] == 2
    assert rows[(2026, 1)]["issues"] == {"Defense"}  # the amendment's issues replace the first report's


def test_lobbying_sync_and_flag(db, monkeypatch):
    m = db.member()
    db.execute("INSERT INTO securities (ticker, name) VALUES ('LMT', 'Lockheed Martin Corporation') ON CONFLICT (ticker) DO UPDATE SET name = EXCLUDED.name")
    t = db.trade(m, "LMT", traded=date(2026, 5, 10), disclosed=date(2026, 6, 1))
    page = {"results": [lda("LOCKHEED MARTIN CORPORATION", y, p, expenses=str(a))
                        for y, p, a in ((2025, "second_quarter", 1e6), (2025, "third_quarter", 1e6), (2025, "fourth_quarter", 1e6),
                                        (2026, "first_quarter", 1e6), (2026, "second_quarter", 2e6))], "next": None}
    s = FakeSession([("lda.gov/api/v1/filings/", FakeResponse(page))])
    out = lobbying.sync(db.c, s, date(2026, 1, 1))
    assert out["companies"] == 1 and s.calls[0][1]["client_name"] == "lockheed martin"
    assert lobbying.compute_flags(db.c) >= 1
    d = db.execute("SELECT detail FROM trade_flags WHERE kind = 'lobby_rise' AND trade_id = %s", (t,)).fetchone()["detail"]
    assert d["quarter"] == "2026 Q2" and d["amount"] == 2_000_000 and d["prior"] == 1_000_000


def test_contract_quarters():
    assert contracts.fiscal_to_calendar(2025, 1) == date(2024, 10, 1)
    assert contracts.fiscal_to_calendar(2025, 2) == date(2025, 1, 1)
    assert contracts.fiscal_to_calendar(2025, 4) == date(2025, 7, 1)
    by_q = {date(2026, 1, 1): 40e6, date(2026, 4, 1): 50e6, date(2026, 7, 1): 120e6, date(2026, 10, 1): 90e6}
    hit = contracts.rise_for(date(2026, 5, 15), by_q)
    assert hit == {"before": 90_000_000, "after": 210_000_000, "from": "2026-07-01", "to": "2026-12-31"}
    assert contracts.rise_for(date(2026, 8, 1), by_q) is None  # the second later quarter has no data yet



def test_quarters_never_read_are_unknown_not_zero():
    later = {date(2023, 10, 1): 200e6, date(2024, 1, 1): 100e6}  # contracts are read from Oct 2023
    assert contracts.rise_for(date(2023, 9, 11), later) is None
    assert contracts.rise_for(date(2023, 9, 11), {**later, date(2023, 7, 1): 0.0}) is None  # one of the two is still missing
    hit = contracts.rise_for(date(2023, 9, 11), {**later, date(2023, 4, 1): 0.0, date(2023, 7, 1): 0.0})
    assert hit["before"] == 0 and hit["after"] == 300_000_000


def test_contracts_stop_at_the_time_limit_and_carry_on(db, monkeypatch):
    m = db.member()
    names = {"AAA": "Alpha Rockets", "BBB": "Bravo Ships", "CCC": "Charlie Tanks"}
    for n, (t, name) in enumerate(names.items()):
        db.execute("INSERT INTO securities (ticker, name) VALUES (%s, %s) ON CONFLICT (ticker) DO UPDATE SET name = EXCLUDED.name", (t, name))
        for _ in range(3 - n):  # AAA is traded most
            db.trade(m, t, traded=date(2026, 2, 10), disclosed=date(2026, 3, 1))
    # AAA was read nine days ago, so it's due again, but after the ones never read.
    db.execute("INSERT INTO kv (key, value) VALUES ('usas:AAA', to_jsonb((current_date - 9)::text))")
    clock, asked = [0.0], []
    monkeypatch.setattr(contracts.time, "monotonic", lambda: clock[0])
    monkeypatch.setenv("CONTRACTS_MINUTES", "10")

    class Slow:
        def post(self, url, json=None, **kw):
            clock[0] += 301  # two answers use up the ten minutes
            asked.append(json["filters"]["recipient_search_text"][0])
            return FakeResponse({"results": [{"aggregated_amount": 5e6, "time_period": {"fiscal_year": "2026", "quarter": "1"}}]})

    out = contracts.sync(db.c, Slow(), date(2026, 1, 1))
    assert out["budget_hit"] and out["companies"] == 2 and asked == ["bravo ships", "charlie tanks"]
    assert {r["ticker"] for r in db.execute("SELECT ticker FROM contract_awards")} >= {"BBB", "CCC"}
    out = contracts.sync(db.c, Slow(), date(2026, 1, 1))
    assert "budget_hit" not in out and out["companies"] == 1 and asked[2:] == ["alpha rockets"]


def test_contracts_sync_and_flag(db):
    m = db.member()
    db.execute("INSERT INTO securities (ticker, name) VALUES ('LMT', 'Lockheed Martin Corporation') ON CONFLICT (ticker) DO UPDATE SET name = EXCLUDED.name")
    t = db.trade(m, "LMT", traded=date(2026, 2, 10), disclosed=date(2026, 3, 1))
    res = {"group": "quarter", "results": [
        {"aggregated_amount": 30e6, "time_period": {"fiscal_year": "2026", "quarter": "1"}},   # Oct-Dec 2025
        {"aggregated_amount": 40e6, "time_period": {"fiscal_year": "2026", "quarter": "2"}},   # Jan-Mar 2026
        {"aggregated_amount": 90e6, "time_period": {"fiscal_year": "2026", "quarter": "3"}},
        {"aggregated_amount": 80e6, "time_period": {"fiscal_year": "2026", "quarter": "4"}}]}

    class PostSession(FakeSession):
        def post(self, url, json=None, **kw):
            self.calls.append((url, json))
            return FakeResponse(res)

    s = PostSession([])
    out = contracts.sync(db.c, s, date(2026, 1, 1))
    assert out["companies"] == 1 and s.calls[0][1]["filters"]["recipient_search_text"] == ["lockheed martin"]
    assert contracts.compute_flags(db.c) >= 1
    d = db.execute("SELECT detail FROM trade_flags WHERE kind = 'contract_rise' AND trade_id = %s", (t,)).fetchone()["detail"]
    assert d["before"] == 70_000_000 and d["after"] == 170_000_000


def test_earnings_dates_and_flag(db):
    sub = {"form": ["8-K", "8-K", "4", "10-Q"], "items": ["2.02,9.01", "5.02", "", ""],
           "filingDate": ["2026-04-23", "2026-03-01", "2026-03-02", "2026-04-24"],
           "reportDate": ["2026-04-22", "2026-02-28", "", "2026-03-31"],
           "accessionNumber": ["A1", "A2", "A3", "A4"]}
    assert earnings.earnings_list(sub) == [{"d": date(2026, 4, 22), "accession": "A1"}]
    m = db.member()
    near = db.trade(m, "LMT", traded=date(2026, 4, 17), disclosed=date(2026, 5, 1), low=15001, high=50000)
    small = db.trade(m, "LMT", traded=date(2026, 4, 17), disclosed=date(2026, 5, 1))  # $1K-$15K: left out
    far = db.trade(m, "LMT", traded=date(2026, 4, 10), disclosed=date(2026, 4, 30), low=15001, high=50000)
    earnings.save(db.c, "LMT", earnings.earnings_list(sub))
    earnings.compute_flags(db.c)
    got = {r["trade_id"]: r["detail"] for r in db.execute("SELECT trade_id, detail FROM trade_flags WHERE kind = 'before_earnings'")}
    assert got.get(near) == {"earnings_date": "2026-04-22", "days": 5} and far not in got and small not in got
