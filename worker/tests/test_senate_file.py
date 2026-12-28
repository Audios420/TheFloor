"""The Senate trades file: an uploaded CSV of Senate PTR rows, imported by the worker once the owner confirms it."""
from __future__ import annotations

import csv
import io
from datetime import date

import psycopg
import pytest

from floor import senate_file, sync
from floor.legislators import Directory
from tests.conftest import URL

UID_A = "aaaaaaaa-0000-4000-8000-000000000001"
UID_B = "bbbbbbbb-0000-4000-8000-000000000002"
UID_C = "cccccccc-0000-4000-8000-000000000003"
UID_D = "dddddddd-0000-4000-8000-000000000004"
HEAD = ["filer_name", "filing_date", "transaction_date", "ticker", "asset_name", "asset_type", "transaction_type",
        "amount_range", "owner", "source_url", "source"]


def senator(bioguide, first, last, state, nickname=""):
    return {"id": {"bioguide": bioguide}, "name": {"first": first, "last": last, "nickname": nickname,
                                                   "official_full": f"{nickname or first} {last}"},
            "terms": [{"type": "sen", "start": "2021-01-03", "end": "2027-01-03", "state": state, "class": "3",
                       "party": "Democrat"}]}


DIR = Directory([senator("T000901", "Ann", "Testa", "AZ"), senator("S000902", "Robert", "Sample", "OR", nickname="Bob")], [])


def url(uid, kind="ptr"):
    return f"https://efdsearch.senate.gov/search/view/{kind}/{uid}/"


A1 = ["Ann Q Testa, Jr.", "12/01/2026", "11/20/2026", "AAPL", "Apple Inc. Common Stock", "Stock", "Purchase",
      "$1,001 - $15,000", "Self", url(UID_A), "official"]
A2 = ["Ann Q Testa, Jr.", "12/01/2026", "11/21/2026", "--", "Springfield  City\nGeneral Obligation Bond",
      "Municipal Security", "Sale (Full)", "$15,001 - $50,000", "Spouse", url(UID_A), "official"]
B1 = ["Bob Sample,", "12/05/2026", "11/25/2026", "MSFT", "Microsoft Corporation", "Stock", "Sale (Partial)",
      "$50,001 - $100,000", "Joint", url(UID_B), "official"]
C1 = ["Zed Unknown", "12/10/2026", "12/01/2026", "--", "NVDA - NVIDIA Corporation", "Stock", "Purchase",
      "$1,001 - $15,000", "Child", url(UID_C), "official"]
BAD_URL = ["Bob Sample", "12/05/2026", "11/25/2026", "IBM", "IBM", "Stock", "Purchase", "$1,001 - $15,000", "Self",
           "https://example.com/search/view/ptr/" + UID_B + "/", "official"]
BAD_TYPE = ["Bob Sample", "12/05/2026", "11/25/2026", "IBM", "IBM", "Stock", "Gift", "$1,001 - $15,000", "Self",
            url(UID_B), "official"]
D1 = ["Bob Sample,", "12/20/2026", "11/25/2026", "MSFT", "Microsoft Corporation", "Stock", "Sale (Partial)",
      "$50,001 - $100,000", "Joint", url(UID_D), "official"]  # an amendment repeating B1
D2 = ["Bob Sample,", "12/20/2026", "12/02/2026", "GOOGL", "Alphabet Inc. Class A", "Stock", "Purchase",
      "$1,001 - $15,000", "Self", url(UID_D), "official"]


def to_csv(*rows) -> str:
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(HEAD)
    w.writerows(rows)
    return buf.getvalue()


FIRST = to_csv(A1, A2, B1, A1, BAD_URL, C1, BAD_TYPE)  # A1 again: an exact repeat inside report A
SECOND = to_csv(B1, D1, D2)


def test_split_name():
    assert senate_file.split_name("John Boozman") == ("John Boozman", "John", "Boozman")
    assert senate_file.split_name("A. Mitchell McConnell, Jr.") == ("A. Mitchell McConnell, Jr.", "A. Mitchell", "McConnell")
    assert senate_file.split_name("Jerry Moran,") == ("Jerry Moran", "Jerry", "Moran")
    assert senate_file.split_name("James Conley Justice, II")[1:] == ("James Conley", "Justice")
    assert senate_file.split_name("William F Hagerty, IV")[1:] == ("William F", "Hagerty")
    assert senate_file.split_name("Rafael E Cruz")[1:] == ("Rafael E", "Cruz")
    assert senate_file.split_name("  ") == ("", "", "")


def test_parse_groups_rows_by_report_and_keeps_repeats():
    reports, unreadable = senate_file.parse("\ufeff" + FIRST)
    assert unreadable == 2
    assert [r["uid"] for r in reports] == [UID_A, UID_B, UID_C]
    a = reports[0]
    assert (a["filer"], a["first"], a["last"], a["filed"]) == ("Ann Q Testa, Jr.", "Ann Q", "Testa", date(2026, 12, 1))
    assert a["url"] == url(UID_A)
    assert len(a["rows"]) == 3 and a["rows"][0] == a["rows"][2]  # the repeat stays, in the file's order
    bond = a["rows"][1]
    assert bond["asset"] == "Springfield City General Obligation Bond"
    assert bond["ticker"] is None and bond["asset_type"] == "Municipal Bond" and bond["type"] == "sell"
    assert bond["owner"] == "Spouse" and (bond["amount_low"], bond["amount_high"]) == (15001, 50000)
    assert a["rows"][0]["trade_date"] == date(2026, 11, 20) and a["rows"][0]["type"] == "buy"
    b = reports[1]
    assert (b["filer"], b["first"], b["last"]) == ("Bob Sample", "Bob", "Sample")
    assert b["rows"][0]["type"] == "sell" and b["rows"][0]["owner"] == "Joint"
    c = reports[2]["rows"][0]
    assert c["ticker"] == "NVDA" and c["asset"] == "NVIDIA Corporation" and c["owner"] == "Dependent"
    s = senate_file.summary(reports, unreadable)
    assert s == {"rows": 7, "reports": 3, "unreadable": 2, "filers": 3, "newest_filing": date(2026, 12, 10)}


def test_parse_refuses_a_file_without_the_columns():
    with pytest.raises(senate_file.Plain):
        senate_file.parse("name,date\nx,y\n")


class Shared:
    """The test's connection, with commit, rollback and close kept inside the test's transaction."""

    def __init__(self, c):
        self.c = c

    def __getattr__(self, k):
        return getattr(self.c, k)

    def commit(self):
        pass

    def rollback(self):
        pass

    def close(self):
        pass


@pytest.fixture
def quiet(db, monkeypatch):
    """No commits, and no price fetches or stats: the refresh is only recorded."""
    monkeypatch.setattr(db.c, "commit", lambda: None)
    refreshed = []
    monkeypatch.setattr(sync, "refresh_after_scans", lambda c, stats: refreshed.append(1))
    monkeypatch.setattr(senate_file.context, "compute_all", lambda c: {})
    monkeypatch.setattr(senate_file, "connect", lambda: Shared(db.c))
    monkeypatch.setattr(senate_file, "_directory", lambda: DIR)
    return refreshed


def upload(db, content, status="confirmed", age="0 hours"):
    return db.execute("""INSERT INTO senate_uploads (uploaded_by, uploaded_at, filename, content, status, confirmed_at)
                         VALUES ('owner', now() - %s::interval, 'senate_trades.csv', %s, %s, now()) RETURNING id""",
                      (age, content, status)).fetchone()["id"]


def test_import_matches_filers_and_a_reupload_adds_only_new_reports(db, quiet):
    c = db.c
    res = senate_file.import_upload(c, DIR, upload(db, FIRST))
    assert res["reports_added"] == 3 and res["trades_added"] == 5 and res["reports_skipped"] == 0
    assert res["unreadable"] == 2 and res["unmatched_filers"] == ["Zed Unknown"] and res["newest_filing"] == "2026-12-10"
    assert quiet == [1]
    f = c.execute("""SELECT f.id, f.status, f.trade_count, f.url, m.bioguide FROM filings f JOIN members m ON m.id = f.member_id
                     WHERE f.chamber = 'Senate' AND f.source_id = %s""", (UID_A,)).fetchone()
    assert f["status"] == "parsed" and f["trade_count"] == 3 and f["bioguide"] == "T000901" and f["url"] == url(UID_A)
    rows = c.execute("SELECT row_no, ticker, source FROM trades WHERE filing_id = %s ORDER BY row_no", (f["id"],)).fetchall()
    assert [(r["row_no"], r["ticker"]) for r in rows] == [(0, "AAPL"), (1, None), (2, "AAPL")]  # the repeat is its own trade
    assert {r["source"] for r in rows} == {"efile"}
    bob = c.execute("""SELECT m.bioguide, m.chamber FROM filings f JOIN members m ON m.id = f.member_id
                       WHERE f.source_id = %s""", (UID_B,)).fetchone()
    assert bob["bioguide"] == "S000902" and bob["chamber"] == "Senate"
    zed = c.execute("""SELECT m.bioguide, m.full_name FROM filings f JOIN members m ON m.id = f.member_id
                       WHERE f.source_id = %s""", (UID_C,)).fetchone()
    assert zed["bioguide"] is None and zed["full_name"] == "Zed Unknown"

    # The second file repeats report B and adds report D, an amendment that repeats B's trade and adds one more.
    res = senate_file.import_upload(c, DIR, upload(db, SECOND))
    assert res["reports_added"] == 1 and res["reports_skipped"] == 1
    assert res["trades_added"] == 1 and res["repeats_skipped"] == 1 and res["unmatched_filers"] == []
    assert c.execute("SELECT count(*) AS n FROM filings WHERE chamber = 'Senate' AND source_id = %s", (UID_B,)).fetchone()["n"] == 1
    assert c.execute("""SELECT count(*) AS n FROM trades t JOIN filings f ON f.id = t.filing_id
                        WHERE f.source_id = ANY(%s)""", ([UID_A, UID_B, UID_C, UID_D],)).fetchone()["n"] == 6

    # Nothing new at all: no refresh, and the note says so.
    quiet.clear()
    res = senate_file.import_upload(c, DIR, upload(db, SECOND))
    assert res["reports_added"] == 0 and res["reports_skipped"] == 2 and quiet == []
    assert senate_file.note_for(res) == "Nothing new: all 2 reports in the file were already on file."


def test_a_report_the_scraper_has_is_skipped(db, quiet):
    m = db.member("Robert Sample", chamber="Senate")
    sync.record_filing(db.c, "Senate", UID_B, m, "Bob Sample", date(2026, 12, 5), url(UID_B), "parsed", count=1)
    res = senate_file.import_upload(db.c, DIR, upload(db, to_csv(B1)))
    assert res["reports_added"] == 0 and res["reports_skipped"] == 1


def test_run_imports_the_oldest_confirmed_upload(db, quiet):
    stale = upload(db, FIRST, status="preview", age="2 days")
    fresh = upload(db, FIRST, status="preview")
    first = upload(db, FIRST)
    second = upload(db, SECOND)
    out = senate_file.run()
    assert out["upload"] == first and out["status"] == "done"
    up = db.execute("SELECT * FROM senate_uploads WHERE id = %s", (first,)).fetchone()
    assert up["status"] == "done" and up["content"] == "" and up["started_at"] and up["finished_at"]
    assert up["result"]["trades_added"] == 5 and up["result"]["unmatched_filers"] == ["Zed Unknown"]
    assert up["note"] == ("Added 5 trades from 3 reports. 2 rows couldn't be read and were left out. 1 filer didn't "
                          "match a senator in the member list and is kept under the name filed: Zed Unknown.")
    kv = db.execute("SELECT value FROM kv WHERE key = 'senate_file'").fetchone()["value"]
    assert kv["upload_id"] == first and kv["reports"] == 3 and kv["trades"] == 5
    assert kv["newest_filing"] == "2026-12-10" and kv["filename"] == "senate_trades.csv" and kv["loaded_at"]
    st = {r["id"]: (r["status"], r["content"]) for r in db.execute("SELECT id, status, content FROM senate_uploads")}
    assert st[stale] == ("dropped", "") and st[fresh] == ("preview", FIRST) and st[second] == ("confirmed", SECOND)
    # The next minute takes the next one.
    out = senate_file.run()
    assert out["upload"] == second
    note = db.execute("SELECT note FROM senate_uploads WHERE id = %s", (second,)).fetchone()["note"]
    assert note == "Added 1 trade from 1 report; 1 report was already on file."
    assert senate_file.run() == {}


def test_run_waits_while_a_sync_runs(db, quiet):
    if not URL:
        pytest.skip("TEST_DATABASE_URL not set")
    uid = upload(db, FIRST)
    db.execute("INSERT INTO sync_runs (kind, status, stage) VALUES ('sync', 'running', 'Prices')")
    with psycopg.connect(URL, autocommit=True) as other:  # the sync holds its lock
        other.execute("SELECT pg_advisory_lock(777)")
        try:
            assert senate_file.run() == {"upload": uid, "status": "waiting"}
        finally:
            other.execute("SELECT pg_advisory_unlock(777)")
    up = db.execute("SELECT status, note, content FROM senate_uploads WHERE id = %s", (uid,)).fetchone()
    assert up["status"] == "confirmed" and up["note"] == senate_file.WAITING and up["content"] == FIRST
    assert quiet == []
    # The sync finished: the next minute imports it.
    db.execute("UPDATE sync_runs SET finished_at = now(), status = 'ok'")
    assert senate_file.run()["status"] == "done"


def test_an_import_cut_off_by_a_restart_starts_again(db, quiet):
    uid = upload(db, FIRST, status="importing")
    assert senate_file.run()["upload"] == uid
    assert db.execute("SELECT status FROM senate_uploads WHERE id = %s", (uid,)).fetchone()["status"] == "done"


def test_a_failure_keeps_the_file_for_a_retry(db, quiet, monkeypatch):
    def down():
        raise ConnectionError("unitedstates.github.io unreachable")

    monkeypatch.setattr(senate_file, "_directory", down)
    uid = upload(db, FIRST)
    out = senate_file.run()
    assert out["status"] == "failed"
    up = db.execute("SELECT status, note, content, finished_at FROM senate_uploads WHERE id = %s", (uid,)).fetchone()
    assert up["status"] == "failed" and up["content"] == FIRST and up["finished_at"]
    assert up["note"].startswith("Couldn't load the list of members of Congress")
    assert db.execute("SELECT 1 FROM kv WHERE key = 'senate_file'").fetchone() is None

    bad = upload(db, "name,date\nx,y\n")
    monkeypatch.setattr(senate_file, "_directory", lambda: DIR)
    assert senate_file.run()["upload"] == bad
    up = db.execute("SELECT status, note, content FROM senate_uploads WHERE id = %s", (bad,)).fetchone()
    assert up["status"] == "failed" and up["content"] == "name,date\nx,y\n" and "missing filer_name" in up["note"]

    # An unexpected error says so plainly and still keeps the file.
    monkeypatch.setattr(sync, "insert_trades", lambda *a, **k: 1 / 0)
    db.execute("UPDATE senate_uploads SET status = 'confirmed' WHERE id = %s", (uid,))
    assert senate_file.run()["upload"] == uid
    up = db.execute("SELECT status, note, content FROM senate_uploads WHERE id = %s", (uid,)).fetchone()
    assert up["status"] == "failed" and up["content"] == FIRST and up["note"].startswith("The import stopped with an error")
