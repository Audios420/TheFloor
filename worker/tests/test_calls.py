"""Earnings calls and annual meetings from SEC filings (floor/calls.py).

The sample texts follow the wording of real filings: Lockheed Martin's and Caterpillar's earnings releases, a bank's
call announcement and Bristol Myers Squibb's proxy statement.
"""
from datetime import date, datetime
from zoneinfo import ZoneInfo

from floor import calls

LMT = """<html><body><p>BETHESDA, Md., Oct. 22, 2026 /PRNewswire/ -- Lockheed Martin Corporation reported third quarter 2026
net sales of $18.6 billion.</p><p><b>Webcast Information</b></p><p>Lockheed Martin Corporation will webcast live the earnings
results conference call (listen-only mode) on Thursday, October 22, 2026, at 8:30&nbsp;a.m. ET on the Lockheed Martin Investor
Relations website at <a href="https://edge.prnewswire.com/c/link/?t=0&amp;l=en&amp;u=https%3A%2F%2Fwww.lockheedmartin.com%2Finvestor">www.lockheedmartin.com/investor</a>.
The accompanying presentation slides and relevant financial charts are also available at www.lockheedmartin.com/investor.</p></body></html>"""

CAT = """<p>v) Caterpillar will conduct a teleconference and live webcast, with a slide presentation, beginning at 7:30 a.m. Central Time
on Wednesday, Oct. 29, 2025, to discuss its 2025 third-quarter results. The accompanying slides will be available before the
webcast on the Caterpillar website at https://investors.caterpillar.com/events-presentations/default.aspx.</p>
<p>Caterpillar Inc. was founded in 1925. Visit https://investors.caterpillar.com/financials/quarterly-results/default.aspx (live
broadcast/replays of quarterly conference call).</p>"""

BANK = """Item 7.01 Regulation FD Disclosure. On October 9, 2026, Origin Bancorp, Inc. (the "Registrant") issued a press release
announcing that on Thursday, October 29, 2026, at 8:00 a.m. Central Time, the Registrant will host an investor conference call
and webcast to review its third quarter 2026 financial results."""

TODAY = """XYZ Corp. will host a conference call today at 5:00 p.m. Eastern Time to discuss fourth quarter results.
The live webcast can be accessed at http://ir.xyz.com/events."""

PROXY = """<div>NOTICE OF 2026 ANNUAL MEETING OF SHAREHOLDERS</div><p>The 2026 Annual Meeting of Shareholders of Bristol-Myers Squibb
Company will be held virtually on May 5, 2026, at 10:00 a.m. Eastern Daylight Time. To be admitted to the Annual Meeting, you
will need to visit www.virtualshareholdermeeting.com/BMY2026 and enter the 16-digit control number.</p>"""


def test_earnings_release_gives_call_time_and_investor_page():
    [ev] = calls.find_calls(LMT, date(2026, 10, 22))
    assert ev["event_date"] == date(2026, 10, 22)
    assert ev["time_text"] == "8:30 AM ET"
    assert ev["starts_at"] == datetime(2026, 10, 22, 8, 30, tzinfo=ZoneInfo("America/New_York"))
    # The visible address, not the newswire's tracking link.
    assert ev["url"] == "https://www.lockheedmartin.com/investor"


def test_short_month_names_and_central_time():
    [ev] = calls.find_calls(CAT, date(2025, 10, 29))
    assert ev["event_date"] == date(2025, 10, 29)
    assert ev["time_text"] == "7:30 AM CT"
    assert ev["starts_at"].astimezone(ZoneInfo("America/New_York")).hour == 8
    assert ev["url"] == "https://investors.caterpillar.com/events-presentations/default.aspx"


def test_an_announcement_ahead_of_the_call():
    [ev] = calls.find_calls(BANK, date(2026, 10, 9))
    assert ev["event_date"] == date(2026, 10, 29)  # the call, not the announcement date
    assert ev["time_text"] == "8:00 AM CT"
    assert ev["url"] is None  # this filing names no page


def test_today_means_the_filing_date_and_http_becomes_https():
    [ev] = calls.find_calls(TODAY, date(2027, 1, 28))
    assert ev["event_date"] == date(2027, 1, 28)
    assert ev["time_text"] == "5:00 PM ET"
    assert ev["url"] == "https://ir.xyz.com/events"


def test_text_without_a_results_call_finds_nothing():
    assert calls.find_calls("<p>The board declared a dividend payable on November 14, 2026.</p>", date(2026, 10, 1)) == []
    assert calls.find_calls("We will host a webcast on our new product on November 3, 2026.", date(2026, 10, 1)) == []


def test_proxy_gives_meeting_date_time_and_virtual_address():
    ev = calls.find_meeting(PROXY, date(2026, 3, 25))
    assert ev["kind"] == "annual_meeting"
    assert ev["event_date"] == date(2026, 5, 5)
    assert ev["time_text"] == "10:00 AM ET"
    assert ev["url"] == "https://www.virtualshareholdermeeting.com/BMY2026"


def test_safe_url_keeps_only_plain_https_addresses():
    ok = calls.safe_url
    assert ok("www.example.com/ir.") == "https://www.example.com/ir"
    assert ok("http://investors.example.com/events") == "https://investors.example.com/events"
    for bad in ["a.m.", "Inc.", "https://user:pw@www.example.com/", "https://www.example.com:8443/x", "https://203.0.113.9/x",
                "https://www.sec.gov/Archives/x", "https://edge.prnewswire.com/c/link/?u=x", "javascript:alert(1)",
                "https://www.example.com/<script>", "https://www.exa_mple.com/"]:
        assert ok(bad) is None, bad


def test_exhibit_names_prefer_the_press_release():
    idx = {"directory": {"item": [{"name": "cat-20261029.htm"}, {"name": "ex991toformcat3q2026earnin.htm"},
                                  {"name": "ex992retailstats.htm"}, {"name": "0000018230-26-000052-index.htm"}, {"name": "R1.htm"}]}}
    assert calls.exhibit_names(idx, "cat-20261029.htm") == ["ex991toformcat3q2026earnin.htm", "ex992retailstats.htm"]


class FakeResponse:
    def __init__(self, text="", status=200, data=None):
        self.text, self.status_code, self._data = text, status, data
        self.ok = status < 400

    def json(self):
        return self._data

    def raise_for_status(self):
        if not self.ok:
            raise RuntimeError(self.status_code)


class FakeSession:
    def __init__(self, pages):
        self.pages, self.calls = pages, []

    def get(self, url, **kw):
        self.calls.append((url, kw))
        for k, v in self.pages.items():
            if url.endswith(k):
                return v
        return FakeResponse(status=404)


def test_note_then_sync_stores_calls_and_meetings(db, monkeypatch):
    monkeypatch.setenv("SEC_USER_AGENT", "TheFloor tests")
    c = db.c
    sub = {"accessionNumber": ["0001-26-000001", "0001-26-000002", "0001-26-000003", "0001-24-000009"],
           "filingDate": ["2026-10-22", "2026-10-01", "2026-03-25", "2024-10-22"],
           "form": ["8-K", "8-K", "DEF 14A", "8-K"],
           "primaryDocument": ["lmt-20261022.htm", "lmt-20261001.htm", "lmt-def14a.htm", "old.htm"],
           "items": ["2.02,9.01", "5.02", "", "2.02"]}
    assert calls.note(c, "LMT", 936468, sub, today=date(2026, 12, 28)) == 2  # the 2.02 8-K and the proxy; not 5.02 or old
    assert calls.note(c, "LMT", 936468, sub, today=date(2026, 12, 28)) == 0  # noted once
    s = FakeSession({
        "000126000001/index.json": FakeResponse(data={"directory": {"item": [{"name": "lmt-20261022.htm"}, {"name": "ex991.htm"}]}}),
        "000126000001/ex991.htm": FakeResponse(LMT),
        "000126000003/lmt-def14a.htm": FakeResponse(PROXY.replace("May 5, 2026", "May 7, 2026"), status=206),
    })
    out = calls.sync(c, s, date(2026, 1, 1), budget=10)
    assert out == {"filings": 2, "calls": 1, "meetings": 1, "errors": 0}
    rows = {r["kind"]: r for r in c.execute("SELECT * FROM company_events WHERE ticker = 'LMT'")}
    assert rows["earnings_call"]["url"] == "https://www.lockheedmartin.com/investor"
    assert rows["earnings_call"]["source_url"].endswith("/936468/000126000001/ex991.htm")
    assert rows["annual_meeting"]["event_date"] == date(2026, 5, 7)
    # The proxy is read only as far as the meeting notice.
    assert any("Range" in (kw.get("headers") or {}) for _, kw in s.calls)
    assert calls.sync(c, s, date(2026, 1, 1), budget=10)["filings"] == 0  # nothing left to read


def test_failing_filings_are_retried_a_few_times_then_left(db, monkeypatch):
    monkeypatch.setenv("SEC_USER_AGENT", "TheFloor tests")
    c = db.c
    calls.note(c, "LMT", 936468, {"accessionNumber": ["0001-26-000007"], "filingDate": ["2026-12-01"], "form": ["8-K"],
                                   "primaryDocument": ["x.htm"], "items": ["2.02"]}, today=date(2026, 12, 28))
    s = FakeSession({})
    for _ in range(calls.MAX_TRIES):
        assert calls.sync(c, s, date(2026, 1, 1))["errors"] == 1
    assert calls.sync(c, s, date(2026, 1, 1)) == {"filings": 0, "calls": 0, "meetings": 0, "errors": 0}


def test_sync_skips_without_sec_contact(db, monkeypatch):
    monkeypatch.delenv("SEC_USER_AGENT", raising=False)
    assert calls.sync(db.c, FakeSession({}), date(2026, 1, 1)) == {"skipped": "no SEC_USER_AGENT"}


# A bank's release: the live call, then a replay "available until" a later date and time, and only a home page by the call.
REPLAY = """JPMorgan Chase & Co. will host a conference call to review third-quarter 2026 financial results on Tuesday, October 13,
2026 at 8:30 a.m. (Eastern). The live audio webcast and presentation slides will be available on the firm's website,
www.jpmorganchase.com. A replay of the conference call will be available beginning at approximately 12:00 p.m. on October 13,
2026 through 11:59 p.m. on October 29, 2026 by telephone. The replay will also be available via webcast on
www.jpmorganchase.com/ir under Events and Presentations."""


def test_a_replay_end_date_is_not_a_call_and_the_investor_page_wins():
    found = calls.find_calls(REPLAY, date(2026, 10, 13))
    assert [ev["event_date"] for ev in found] == [date(2026, 10, 13)]
    [ev] = found
    assert ev["time_text"] == "8:30 AM ET"
    # The /ir page named later in the release beats the bare home page next to the call.
    assert ev["url"] == "https://www.jpmorganchase.com/ir"


def test_home_pages_rank_last():
    assert calls.is_home("https://www.jpmorganchase.com") and calls.is_home("https://www.jpmorganchase.com/")
    assert not calls.is_home("https://www.jpmorganchase.com/ir")
    assert calls.url_rank("https://investors.caterpillar.com/") == 2
    assert calls.url_rank("https://www.x.com/about") == 1
    only_home = "XYZ will host a conference call to discuss first quarter results on May 4, 2027 at 9:00 a.m. ET at www.xyz.com."
    assert calls.find_calls(only_home, date(2027, 4, 20))[0]["url"] == "https://www.xyz.com"


def test_cleanup_drops_old_calls_once_and_rereads_their_filings(db):
    c = db.c
    c.execute("""INSERT INTO event_filings (accession, ticker, cik, form, filed, primary_doc, items, parsed_at, found)
                 VALUES ('a1', 'JPM', 19617, '8-K', '2026-10-13', 'x.htm', '2.02', now(), 2),
                        ('a2', 'JPM', 19617, 'DEF 14A', '2026-04-01', 'p.htm', '', now(), 1)""")
    c.execute("""INSERT INTO company_events (ticker, kind, event_date, time_text, url, accession)
                 VALUES ('JPM', 'earnings_call', '2026-10-13', '8:30 AM ET', 'https://www.jpmorganchase.com', 'a1'),
                        ('JPM', 'earnings_call', '2026-10-29', '11:59 PM ET', 'https://www.jpmorganchase.com', 'a1'),
                        ('JPM', 'annual_meeting', '2026-05-19', '10:00 AM ET', NULL, 'a2')""")
    assert calls.cleanup(c) == 2
    assert [r["kind"] for r in c.execute("SELECT kind FROM company_events WHERE ticker = 'JPM'")] == ["annual_meeting"]
    unread = {r["accession"] for r in c.execute("SELECT accession FROM event_filings WHERE parsed_at IS NULL")}
    assert unread == {"a1"}  # the proxy keeps its meeting
    assert calls.cleanup(c) == 0  # once per rules version
