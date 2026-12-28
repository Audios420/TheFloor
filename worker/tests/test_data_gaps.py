"""The outside data steps that stopped or came back empty: the date error, name matching, reading order, keys in error
text, and what Settings is told. The live services aren't called."""
import json
import logging
from datetime import date

import pytest
import requests

from floor import contracts, donors, hearings, lobbying, net, redact, steps
from floor.db import kv_get, kv_set
from floor.names import company_name, core_name, exact_name
from tests.test_outside import FakeResponse, FakeSession, meeting

KEY = "abcDEF1234567890secretkey"


@pytest.fixture
def db(db, monkeypatch):
    monkeypatch.setattr(db.c, "commit", lambda: None)
    monkeypatch.setattr(db.c, "rollback", lambda: None)
    return db


def company(db, ticker, name):
    db.execute("INSERT INTO securities (ticker, name) VALUES (%s, %s) ON CONFLICT (ticker) DO UPDATE SET name = EXCLUDED.name", (ticker, name))


def odd_settings(c):
    """kv as it is on the server: numbers, objects and plain words beside the check dates."""
    for k, v in (("a_number", 1), ("an_object", {"x": 1}), ("a_word", "hello"), ("a_flag", True)):
        kv_set(c, k, v)
    c.execute("INSERT INTO kv (key, value) SELECT 'filler:' || i, to_jsonb(i) FROM generate_series(1, 3000) i")


# --- the date error ---

@pytest.fixture
def every_plan(db):
    """Postgres picks how to read kv from its size, so check each way it can choose."""
    odd_settings(db.c)
    db.c.execute("ANALYZE kv")

    def each():
        for off in ("", "enable_nestloop", "enable_hashjoin", "enable_mergejoin"):
            for s in ("enable_nestloop", "enable_hashjoin", "enable_mergejoin"):
                db.c.execute(f"SET LOCAL {s} = {'off' if s == off else 'on'}")
            yield off
    return each


def test_contracts_step_with_other_settings_in_kv(db, every_plan):
    m = db.member()
    company(db, "LMT", "Lockheed Martin Corporation")
    db.trade(m, "LMT", traded=date(2026, 3, 1), disclosed=date(2026, 3, 20))

    class S:
        n = 0

        def post(self, url, json=None):
            self.n += 1
            return FakeResponse({"results": [{"time_period": {"fiscal_year": "2026", "quarter": "1"}, "aggregated_amount": 5e6}]})
    for _ in every_plan():
        db.execute("DELETE FROM kv WHERE key = 'usas:LMT'")
        s = S()
        assert contracts.sync(db.c, s, date(2026, 1, 1))["companies"] == 1
        assert contracts.sync(db.c, s, date(2026, 1, 1))["companies"] == 0 and s.n == 1  # read this week: not again
    db.execute("UPDATE kv SET value = to_jsonb((current_date - 8)::text) WHERE key = 'usas:LMT'")
    assert contracts.sync(db.c, S(), date(2026, 1, 1))["companies"] == 1


GIFTS = {"results": [{"committee_id": "C900", "recipient_id": "C001", "cycle": 2026, "total": 5000, "count": 2}], "pagination": {"pages": 1}}
MEMBERS = FakeResponse({"results": [{"candidate_id": "H6CA00001", "principal_committees": [{"committee_id": "C001", "name": "X"}]}]})


def fec_routes(committees):
    return [("/candidates/search/", MEMBERS), ("/committees/", committees), ("/schedules/schedule_b/by_recipient_id/", FakeResponse(GIFTS))]


def donor_trades(db, monkeypatch):
    monkeypatch.setenv("FEC_API_KEY", "test-key")
    m = db.member()
    db.execute("UPDATE members SET fec_ids = '{H6CA00001}', in_office = true WHERE id = %s", (m,))
    company(db, "LMT", "Lockheed Martin Corporation")
    company(db, "GE", "GE Aerospace")
    company(db, "BA", "The Boeing Company")
    for i in range(3):
        db.trade(m, "LMT", traded=date(2026, 3, 1 + i), disclosed=date(2026, 3, 20))
    db.trade(m, "BA", traded=date(2026, 3, 1), disclosed=date(2026, 3, 20))


LMT_PAC = {"committee_id": "C900", "name": "LOCKHEED MARTIN CORPORATION EMPLOYEES' POLITICAL ACTION COMMITTEE"}


def test_donors_step_with_other_settings_in_kv(db, every_plan, monkeypatch):
    donor_trades(db, monkeypatch)
    for _ in every_plan():
        db.execute("DELETE FROM kv WHERE key LIKE 'fec_%'")
        s = FakeSession(fec_routes(FakeResponse({"results": [LMT_PAC]})))
        assert donors.sync(db.c, s, date(2026, 1, 1))["companies_checked"] == 2
        assert donors.sync(db.c, s, date(2026, 1, 1))["companies_checked"] == 0


def test_donors_reads_gifts_right_after_each_company(db, monkeypatch):
    donor_trades(db, monkeypatch)
    s = FakeSession(fec_routes(FakeResponse({"results": [LMT_PAC]})))
    out = donors.sync(db.c, s, date(2026, 1, 1), budget=3)   # members, the first company's search, its gifts
    assert out["budget_hit"] and out["companies_checked"] == 1 and out["gift_rows"] == 1
    assert donors.compute_flags(db.c) == 3


def test_donors_one_failed_company_does_not_stop_the_rest(db, monkeypatch):
    donor_trades(db, monkeypatch)
    monkeypatch.setattr(db.c, "rollback", lambda: None)
    out = donors.sync(db.c, FakeSession(fec_routes(lambda url, p: FakeResponse(
        {"results": []}, status=500 if "lockheed" in json.dumps(p) else 200))), date(2026, 1, 1))
    assert out["errors"] == 1 and out["companies_checked"] == 1


# --- names ---

def test_company_names():
    assert core_name(company_name("JPM", "JP Morgan Chase & Co.")) == "jpmorgan chase"
    assert core_name("Wells Fargo & Company") == "wells fargo"
    assert core_name("Eli Lilly and Company") == "eli lilly"
    assert core_name("Merck & Company, Inc.") == "merck"
    assert core_name("Apple Inc.") is None and exact_name("Apple Inc.") == "apple"


def lda(*clients):
    return FakeResponse({"results": [{"filing_year": 2026, "filing_period": "first_quarter", "income": None, "expenses": amount,
                                      "dt_posted": "2026-04-20", "client": {"id": i, "name": n}, "registrant": {"id": i}}
                                     for i, (n, amount) in enumerate(clients)], "next": None})


def test_lobbying_finds_apple_and_jpmorgan(db):
    m = db.member()
    company(db, "AAPL", "Apple Inc.")
    company(db, "JPM", "JP Morgan Chase & Co.")
    for t in ("AAPL", "JPM"):
        db.trade(m, t, traded=date(2026, 3, 1), disclosed=date(2026, 3, 20))
    kv_set(db.c, "lda:JPM:2025", date.today().isoformat())    # read under the old name, so it found nothing
    kv_set(db.c, "lda:AAPL:2025", date.today().isoformat())

    def answer(url, p):
        if "apple" in p["client_name"]:
            return lda(("APPLE INC.", 2_000_000), ("APPLE VALLEY TRANSIT AUTHORITY", 50_000), ("Apple Leisure Group", 9_000))
        return lda(("JPMORGAN CHASE & CO.", 1_000_000), ("JPMorgan Chase Holdings LLC", 500_000))
    s = FakeSession([("lda.gov", answer)])
    out = lobbying.sync(db.c, s, date(2026, 1, 1))
    assert out["companies"] == 2 and out["errors"] == 0
    got = {r["ticker"]: float(r["amount"]) for r in db.execute("SELECT ticker, amount FROM lobbying WHERE year = 2026 AND quarter = 1")}
    assert got == {"AAPL": 2_000_000, "JPM": 1_500_000}
    assert {p["client_name"] for _, p in s.calls} == {"apple inc", "jpmorgan chase"}
    assert ("jpmorgan chase", 2025) in {(p["client_name"], p["filing_year"]) for _, p in s.calls}  # read again once
    assert kv_get(db.c, "lobby_names_version") == lobbying.NAMES_VERSION
    assert lobbying.reread_renamed(db.c, [{"ticker": "JPM", "name": "JP Morgan Chase & Co."}]) == 0


def test_lobbying_stops_when_the_site_is_down(db):
    m = db.member()
    for i in range(8):
        company(db, f"TS{i}", f"Testco{i} Industries")
        db.trade(m, f"TS{i}", traded=date(2026, 3, 1), disclosed=date(2026, 3, 20))
    s = FakeSession([("lda.gov", FakeResponse({}, status=503))])
    with pytest.raises(RuntimeError):
        lobbying.sync(db.c, s, date(2026, 1, 1))
    assert len(s.calls) == lobbying.MAX_ERRORS


# --- hearings ---

def test_congresses_newest_first():
    assert hearings.congresses(date(2024, 1, 1), date(2026, 6, 1)) == [119, 118]
    assert hearings.congresses(date(2024, 1, 1), date(2026, 12, 28)) == [120, 119, 118]


def test_hearings_update_time_and_next_congress(db, monkeypatch):
    monkeypatch.setenv("DATA_GOV_API_KEY", KEY)
    d = meeting()
    eid = str(d["eventId"])

    def answer(url, p):
        if url.endswith("/119/house"):
            return FakeResponse({"committeeMeetings": [{"eventId": eid, "updateDate": "2026-03-11T01:02:03Z", "url": f"https://x/meeting/{eid}?format=json"}]})
        if url.endswith("/120/house") or url.endswith("/120/senate"):
            return FakeResponse({}, status=404)
        if url.endswith(eid):
            return FakeResponse({"committeeMeeting": {**d, "updateDate": "2026-03-11T01:02:03.000+00:00"}})
        return FakeResponse({"committeeMeetings": []})
    s = FakeSession([("", answer)])
    assert hearings.sync(db.c, s, date(2026, 1, 1))["fetched"] == 1
    assert hearings.sync(db.c, s, date(2026, 1, 1))["fetched"] == 0   # unchanged: not fetched again


def test_senate_meetings_count():
    d = hearings.parse_meeting(meeting())
    row = {**d, "chamber": "Senate", "meeting_type": "Meeting"}
    assert hearings.HearingIndex([row]).by and not hearings.HearingIndex([{**row, "chamber": "House"}]).by


# --- keys never stored or logged ---

def test_redact(monkeypatch):
    monkeypatch.setenv("DATA_GOV_API_KEY", KEY)
    url = f"https://api.congress.gov/v3/x?api_key={KEY}&format=json"
    for text in (f"403 Client Error for url: {url}", f"Max retries exceeded with url: /v3/x?limit=2&api_key={KEY} (Caused by", f"Token {KEY}"):
        assert KEY not in redact.redact(text) and "hidden" in redact.redact(text)
    assert "format=json" in redact.redact(url)
    assert redact.redact("nothing to hide") == "nothing to hide"


@pytest.mark.parametrize("status", [403, 500, None])
def test_failed_request_never_shows_the_key(monkeypatch, caplog, status):
    """Whatever goes wrong, neither the error text nor what's chained to it, nor the log, holds the key."""
    monkeypatch.setattr(net.time, "sleep", lambda s: None)
    s = net.PoliteSession(min_interval=0)
    url = f"https://api.example.test/v3/x?api_key={KEY}"

    def send(*a, **k):
        if status is None:
            raise requests.ConnectionError(f"Max retries exceeded with url: /v3/x?api_key={KEY}")
        r = requests.Response()
        r.status_code, r.url, r.reason = status, url, "No"
        return r
    monkeypatch.setattr(requests.Session, "request", send)
    with caplog.at_level(logging.DEBUG), pytest.raises(Exception) as e:
        s.get(url).raise_for_status()
    seen = str(e.value) + repr(e.value.__cause__) + caplog.text
    assert KEY not in seen


def test_log_filter(monkeypatch):
    monkeypatch.setenv("FEC_API_KEY", KEY)
    out = []

    class H(logging.Handler):
        def emit(self, r):
            out.append(self.format(r))
    h = H()
    h.addFilter(redact.Filter())
    lg = logging.getLogger("floor.test_keys")
    lg.addHandler(h)
    try:
        raise RuntimeError(f"url: x?api_key={KEY}")
    except RuntimeError as e:
        lg.exception("failed: %s", e)
    lg.removeHandler(h)
    assert out and KEY not in out[0] and "RuntimeError" in out[0]


def test_old_runs_are_cleaned(db):
    stats = {"outside_data": {"hearings": {"error": f'403 for url: "https://x/v3?api_key={KEY}&a=1"'}}, "n": 3}
    i = db.execute("INSERT INTO sync_runs (kind, stats, error) VALUES ('full', %s, %s) RETURNING id", (json.dumps(stats), f"x api_key={KEY}")).fetchone()["id"]
    assert redact.clean_stored(db.c) >= 1
    r = db.execute("SELECT stats, error FROM sync_runs WHERE id = %s", (i,)).fetchone()
    assert KEY not in json.dumps(r["stats"]) and KEY not in r["error"]
    assert r["stats"]["n"] == 3 and r["stats"]["outside_data"]["hearings"]["error"].endswith('&a=1"')
    assert redact.clean_stored(db.c) == 0


# --- what Settings is told ---

def test_step_states(db):
    st = steps.record(db.c, {"contracts": {"error": f"bad api_key={KEY}"}, "hearings": {"skipped": "no CONGRESS_API_KEY or DATA_GOV_API_KEY"},
                             "insiders": {"skipped": "no SEC_USER_AGENT"}, "lobbying": {"skipped": "LDA_ENABLED=0"},
                             "financials": {"companies": 0, "none": 0, "errors": 9}, "calls": {"filings": 3, "errors": 1}})
    assert {k: v["state"] for k, v in st.items()} == {"contracts": "error", "hearings": "skipped", "insiders": "skipped",
                                                      "lobbying": "skipped", "financials": "error", "calls": "ok"}
    assert [st[k]["why"] for k in ("hearings", "insiders", "lobbying")] == ["data_key", "sec_contact", "off"]
    assert KEY not in json.dumps(kv_get(db.c, "steps"))
    began = st["contracts"]["since"]
    st = steps.record(db.c, {"contracts": {"error": "again"}})
    assert st["contracts"]["since"] == began and st["hearings"]["state"] == "skipped"
    assert "since" not in steps.record(db.c, {"contracts": {"companies": 4}})["contracts"]
