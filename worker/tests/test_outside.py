"""Hearings, insider purchases and PAC gifts. The live APIs aren't called: responses are fixtures in the documented shapes."""
import json
from datetime import date, datetime, timezone
from pathlib import Path

import pytest

from floor import donors, hearings, insiders
from floor.names import core_name, mentions

FIX = Path(__file__).parent / "fixtures" / "outside"


@pytest.fixture
def db(db, monkeypatch):
    """The sync steps commit as they go; keep everything inside the test's transaction so it is rolled back."""
    monkeypatch.setattr(db.c, "commit", lambda: None)
    return db


class FakeResponse:
    def __init__(self, data=None, text=None, status=200):
        self._data, self.text, self.status_code = data, text if text is not None else json.dumps(data), status
        self.ok = status < 400

    def json(self):
        return self._data

    def raise_for_status(self):
        if not self.ok:
            raise RuntimeError(f"HTTP {self.status_code}")


class FakeSession:
    """Answers GETs from a list of (url substring, response) pairs, in order; records every call."""

    def __init__(self, routes):
        self.routes, self.calls = routes, []

    def get(self, url, params=None, **kw):
        self.calls.append((url, params))
        for part, resp in self.routes:
            if part in url:
                return resp(url, params) if callable(resp) else resp
        return FakeResponse({}, status=404)


# --- names ---

def test_core_name_and_mentions():
    assert core_name("Lockheed Martin Corporation") == "lockheed martin"
    assert core_name("The Boeing Company") == "boeing"
    assert core_name("NVIDIA Corp") == "nvidia"
    assert core_name("Alphabet Inc. Class A") == "alphabet"
    assert core_name("Visa Inc.") is None  # too common a word to match safely
    assert core_name("3M Co") is None      # too short
    assert mentions("Sustainment costs at Lockheed Martin's plants", "lockheed martin")
    assert not mentions("Lockheedmartin", "lockheed martin")
    assert not mentions("Boeingville", "boeing")


# --- hearings ---

def meeting():
    return json.loads((FIX / "committee_meeting.json").read_text())["committeeMeeting"]


def test_parse_meeting_and_congress():
    m = hearings.parse_meeting(meeting())
    assert m["committee_ids"] == ["HSAS"]  # the subcommittee rolls up to Armed Services
    assert m["starts_at"] == datetime(2026, 3, 10, 14, tzinfo=timezone.utc)
    assert m["witness_orgs"] == ["Government Accountability Office", "Lockheed Martin Corporation"]
    assert hearings.congress_for(date(2026, 6, 1)) == 119
    assert hearings.congress_for(date(2025, 1, 2)) == 118
    assert hearings.congress_for(date(2024, 3, 1)) == 118


def test_find_match():
    h = hearings.parse_meeting(meeting())
    idx = hearings.HearingIndex([h])
    hit = hearings.find_match(date(2026, 3, 1), "lockheed martin", {"HSAS", "HSBA"}, idx)
    assert hit["days"] == 9 and hit["via"] == "title" and hit["hearing_date"] == "2026-03-10"
    assert hearings.find_match(date(2026, 3, 1), "lockheed martin", {"HSBA"}, idx) is None    # not their committee
    assert hearings.find_match(date(2026, 1, 1), "lockheed martin", {"HSAS"}, idx) is None    # more than 30 days before
    assert hearings.find_match(date(2026, 3, 11), "lockheed martin", {"HSAS"}, idx) is None   # after the hearing
    assert hearings.find_match(date(2026, 3, 1), "raytheon", {"HSAS"}, idx) is None
    witness_only = dict(h, title="F-35 sustainment", event_id="2")
    hit = hearings.find_match(date(2026, 3, 1), "lockheed martin", {"HSAS"}, hearings.HearingIndex([witness_only]))
    assert hit["via"] == "witness"
    canceled = dict(h, status="Canceled", event_id="3")
    assert hearings.find_match(date(2026, 3, 1), "lockheed martin", {"HSAS"}, hearings.HearingIndex([canceled])) is None


def test_hearings_sync_pages_and_skips_unchanged(db, monkeypatch):
    monkeypatch.setenv("CONGRESS_API_KEY", "test-key")
    listing = {"committeeMeetings": [{"eventId": "118001", "updateDate": "2026-03-11T09:00:00Z", "chamber": "House",
                                      "congress": 119, "url": "https://api.congress.gov/v3/committee-meeting/119/house/118001?format=json"}]}
    s = FakeSession([("/committee-meeting/119/house/118001", FakeResponse(json.loads((FIX / "committee_meeting.json").read_text()))),
                     ("/committee-meeting/119/house", FakeResponse(listing)),
                     ("/committee-meeting/", FakeResponse({"committeeMeetings": []}))])
    out = hearings.sync(db.c, s, date(2026, 1, 1))
    assert out["fetched"] == 1 and out["errors"] == 0
    assert db.execute("SELECT committee_ids FROM hearings WHERE event_id = '118001'").fetchone()["committee_ids"] == ["HSAS"]
    again = hearings.sync(db.c, FakeSession(s.routes), date(2026, 1, 1))
    assert again["fetched"] == 0  # same updateDate, not fetched again
    assert all(p and p.get("api_key") == "test-key" for _, p in s.calls)


def test_hearings_skipped_without_key(db, monkeypatch):
    monkeypatch.delenv("CONGRESS_API_KEY", raising=False)
    monkeypatch.delenv("DATA_GOV_API_KEY", raising=False)
    assert "skipped" in hearings.sync(db.c, FakeSession([]), date(2026, 1, 1))


def test_before_hearing_flag(db):
    m = db.member("Armed Services Member")
    db.execute("INSERT INTO committees (id, name, chamber) VALUES ('HSAS', 'Armed Services', 'house') ON CONFLICT DO NOTHING")
    db.execute("INSERT INTO member_committees (member_id, committee_id) VALUES (%s, 'HSAS')", (m,))
    db.execute("INSERT INTO securities (ticker, name) VALUES ('LMT', 'Lockheed Martin Corporation') ON CONFLICT (ticker) DO UPDATE SET name = EXCLUDED.name")
    hearings.save_meeting(db.c, hearings.parse_meeting(meeting()))
    near = db.trade(m, "LMT", traded=date(2026, 3, 2), disclosed=date(2026, 3, 20))
    far = db.trade(m, "LMT", traded=date(2025, 12, 1), disclosed=date(2025, 12, 20))
    assert hearings.compute_flags(db.c) >= 1
    got = {r["trade_id"]: r["detail"] for r in db.execute("SELECT trade_id, detail FROM trade_flags WHERE kind = 'before_hearing'")}
    assert near in got and far not in got and got[near]["days"] == 8


# --- insiders ---

def test_parse_form4():
    buys = insiders.parse_form4((FIX / "form4.xml").read_text())
    assert buys == [{"insider": "Doe Jane Q", "role": "Director", "trade_date": date(2026, 3, 4), "shares": 1000.0, "price": 450.25}]


def test_form4_list_and_url():
    sub = {"accessionNumber": ["0001-26-000001", "0001-26-000002"], "filingDate": ["2026-03-06", "2026-03-07"],
           "form": ["4", "10-Q"], "primaryDocument": ["xslF345X05/wk-form4_1.xml", "q.htm"]}
    forms = insiders.form4_list(sub)
    assert forms == [{"accession": "0001-26-000001", "filed": date(2026, 3, 6), "doc": "xslF345X05/wk-form4_1.xml"}]
    assert insiders.xml_url(936468, forms[0]["accession"], forms[0]["doc"]) == \
        "https://www.sec.gov/Archives/edgar/data/936468/000126000001/wk-form4_1.xml"
    assert insiders.sec_ticker("BRK.B") == "BRK-B"


def test_insiders_sync_reads_forms_near_member_buys(db, monkeypatch):
    monkeypatch.setenv("SEC_USER_AGENT", "TheFloor test test@example.com")
    m = db.member()
    db.trade(m, "LMT", traded=date(2026, 3, 1), disclosed=date(2026, 3, 20))
    db.execute("INSERT INTO sec_ciks (ticker, cik, title) VALUES ('LMT', 936468, 'LOCKHEED MARTIN CORP') ON CONFLICT (ticker) DO UPDATE SET updated_at = now()")
    sub = {"filings": {"recent": {"accessionNumber": ["0001-26-000001", "0001-25-000009"],
                                  "filingDate": ["2026-03-06", "2025-06-01"], "form": ["4", "4"],
                                  "primaryDocument": ["xslF345X05/wk-form4_1.xml", "xslF345X05/old.xml"]}, "files": []}}
    s = FakeSession([("/submissions/CIK0000936468.json", FakeResponse(sub)),
                     ("/wk-form4_1.xml", FakeResponse(text=(FIX / "form4.xml").read_text()))])
    out = insiders.sync(db.c, s, date(2026, 1, 1))
    assert out["forms"] == 1 and out["buys"] == 1  # the June 2025 filing is far from any member buy, so it isn't read
    assert not any("old.xml" in u for u, _ in s.calls)
    assert insiders.compute_flags(db.c) >= 1


def test_insider_flag(db):
    m = db.member()
    buy = db.trade(m, "LMT", traded=date(2026, 3, 1), disclosed=date(2026, 3, 20))
    sell = db.trade(m, "LMT", type_="sell", traded=date(2026, 3, 1), disclosed=date(2026, 3, 20))
    late = db.trade(m, "LMT", traded=date(2026, 5, 1), disclosed=date(2026, 5, 20))
    db.execute("INSERT INTO insider_filings (accession, ticker, filed, status) VALUES ('A1', 'LMT', '2026-03-06', 'ok')")
    db.execute("""INSERT INTO insider_buys (accession, row_no, ticker, insider, role, trade_date, shares, price)
                  VALUES ('A1', 0, 'LMT', 'Doe Jane Q', 'Director', '2026-03-04', 1000, 450)""")
    insiders.compute_flags(db.c)
    got = {r["trade_id"]: r["detail"] for r in db.execute("SELECT trade_id, detail FROM trade_flags WHERE kind = 'insider_buy'")}
    assert buy in got and sell not in got and late not in got
    assert got[buy]["names"] == ["Doe Jane Q (Director)"] and got[buy]["value"] == 450000


# --- donors ---

def test_pac_matching_and_cycles():
    assert donors.pac_matches("LOCKHEED MARTIN CORPORATION EMPLOYEES' POLITICAL ACTION COMMITTEE", "lockheed martin")
    assert donors.pac_matches("THE BOEING COMPANY POLITICAL ACTION COMMITTEE", "boeing")
    assert not donors.pac_matches("FRIENDS OF LOCKHEED MARTIN WORKERS", "lockheed martin")
    assert not donors.pac_matches("BOEINGVILLE PAC", "boeing")
    assert donors.cycle_of(date(2025, 6, 1)) == 2026 and donors.cycle_of(date(2026, 6, 1)) == 2026


def test_donors_sync(db, monkeypatch):
    monkeypatch.setenv("FEC_API_KEY", "test-key")
    m = db.member()
    db.execute("UPDATE members SET fec_ids = '{H6CA00001}', in_office = true WHERE id = %s", (m,))
    db.execute("INSERT INTO securities (ticker, name) VALUES ('LMT', 'Lockheed Martin Corporation') ON CONFLICT (ticker) DO UPDATE SET name = EXCLUDED.name")
    t = db.trade(m, "LMT", traded=date(2026, 3, 1), disclosed=date(2026, 3, 20))
    s = FakeSession([
        ("/candidates/search/", FakeResponse({"results": [{"candidate_id": "H6CA00001",
                                                           "principal_committees": [{"committee_id": "C001", "name": "FRIENDS OF TEST"}]}]})),
        ("/committees/", FakeResponse({"results": [
            {"committee_id": "C900", "name": "LOCKHEED MARTIN CORPORATION EMPLOYEES' POLITICAL ACTION COMMITTEE"},
            {"committee_id": "C901", "name": "FRIENDS OF LOCKHEED MARTIN WORKERS"}]})),
        ("/schedules/schedule_b/by_recipient_id/", FakeResponse({"results": [
            {"committee_id": "C900", "recipient_id": "C001", "cycle": 2026, "total": 5000, "count": 2},
            {"committee_id": "C900", "recipient_id": "C777", "cycle": 2026, "total": 1000, "count": 1}],
            "pagination": {"pages": 1}})),
    ])
    out = donors.sync(db.c, s, date(2026, 1, 1))
    assert out["pacs"] == 1 and out["member_committees"] == 1
    assert donors.compute_flags(db.c) >= 1
    d = db.execute("SELECT detail FROM trade_flags WHERE kind = 'donor' AND trade_id = %s", (t,)).fetchone()["detail"]
    assert d == {"pac": "LOCKHEED MARTIN CORPORATION EMPLOYEES' POLITICAL ACTION COMMITTEE", "total": 5000, "cycles": [2026]}
