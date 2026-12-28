"""Amended reports: the row an amendment corrected replaces the original's row (floor/amendments.py)."""
from __future__ import annotations

from datetime import date

from floor import amendments, sync


def report(db, member: int, uid: str, filed: date, rows: list[dict], chamber: str = "Senate") -> int:
    fid = sync.record_filing(db.c, chamber, uid, member, "x", filed, "https://example.com/" + uid, "parsed",
                             count=len(rows))
    sync.insert_trades(db.c, fid, member, rows, filed, "https://example.com/" + uid, dedupe=True)
    return fid


def r(ticker: str | None, traded: date, low: int = 1001, type_: str = "buy", asset: str | None = None,
      owner: str = "Joint") -> dict:
    return {"owner": owner, "ticker": ticker, "asset": asset or f"{ticker} Common Stock", "asset_type": "Stock",
            "type": type_, "amount_low": low, "amount_high": 15000 if low == 1001 else 50000, "trade_date": traded}


BASE = [r("AAPL", date(2025, 4, 15), type_="sell"), r("MSFT", date(2025, 4, 15), type_="sell"),
        r("GOOGL", date(2025, 9, 17), low=15001), r("FTGC", date(2025, 4, 8))]


def stored(db, member: int) -> list[dict]:
    return db.execute("""SELECT t.ticker, t.amount_low, t.disclosure_date, t.filing_lag_days, t.amended_on, f.source_id
                         FROM trades t JOIN filings f ON f.id = t.filing_id WHERE t.member_id = %s
                         ORDER BY t.ticker, t.amount_low""", (member,)).fetchall()


def test_an_amendment_replaces_the_rows_it_corrected(db):
    m = db.member("Amending Senator", chamber="Senate")
    report(db, m, "orig", date(2025, 10, 10), BASE)
    fixed = [BASE[0], BASE[1], r("GOOGL", date(2025, 9, 17), low=1001), r("CBOE", date(2025, 4, 8))]
    report(db, m, "amend", date(2026, 5, 11), fixed)
    assert len(stored(db, m)) == 6          # the two corrected rows sit beside the originals
    assert amendments.apply(db.c) == 2
    rows = stored(db, m)
    assert [(x["ticker"], x["amount_low"]) for x in rows] == [("AAPL", 1001), ("CBOE", 1001), ("GOOGL", 1001),
                                                              ("MSFT", 1001)]
    cbo = next(x for x in rows if x["ticker"] == "CBOE")
    # The correction keeps the original's disclosure date, so the filing lag isn't stretched by the amendment.
    assert cbo["disclosure_date"] == date(2025, 10, 10) and cbo["filing_lag_days"] == (date(2025, 10, 10) - date(2025, 4, 8)).days
    assert cbo["amended_on"] == date(2026, 5, 11) and cbo["source_id"] == "amend"
    assert amendments.apply(db.c) == 0      # running again changes nothing


def test_separate_reports_are_never_merged(db):
    m = db.member("Busy Senator", chamber="Senate")
    report(db, m, "a", date(2025, 5, 1), BASE)
    # A later report with mostly new trades: few repeats, so it isn't an amendment.
    report(db, m, "b", date(2025, 6, 1), [BASE[0], r("NVDA", date(2025, 5, 20)), r("AMD", date(2025, 5, 21)),
                                          r("FTGC", date(2025, 4, 9))])
    # A report with a different number of rows, even with one row a near match.
    report(db, m, "c", date(2025, 7, 1), BASE[:3] + [r("FTGC", date(2025, 4, 10)), r("XOM", date(2025, 6, 2))])
    before = len(stored(db, m))
    assert amendments.apply(db.c) == 0
    assert len(stored(db, m)) == before


def test_a_row_that_changed_in_two_ways_is_left_alone(db):
    m = db.member("Careful Senator", chamber="Senate")
    report(db, m, "a", date(2025, 5, 1), BASE)
    report(db, m, "b", date(2025, 8, 1), BASE[:3] + [r("CBOE", date(2025, 4, 9))])   # other asset and other date
    assert amendments.apply(db.c) == 0
    assert len(stored(db, m)) == 5


def test_a_same_day_copy_that_only_adds_the_ticker(db):
    m = db.member("Same Day Senator", chamber="Senate")
    rows = BASE[:3] + [r(None, date(2025, 4, 8), asset="SPDR Portfolio S&P 500 ETF")]
    report(db, m, "first", date(2026, 6, 16), rows)
    report(db, m, "second", date(2026, 6, 16), BASE[:3] + [r("SPYM", date(2025, 4, 8), asset="SPDR Portfolio S&P 500 ETF")])
    # The import already treats the copy with the ticker as a repeat of the row without one: nothing is doubled.
    assert amendments.apply(db.c) == 0
    assert len(stored(db, m)) == 4


def test_house_amendments_too(db):
    m = db.member("House Member")
    report(db, m, "h1", date(2025, 10, 5), BASE, chamber="House")
    report(db, m, "h2", date(2025, 10, 19), BASE[:3] + [r("FTGC", date(2025, 4, 9))], chamber="House")
    assert amendments.apply(db.c) == 1
    assert len(stored(db, m)) == 4


def test_alerts_follow_the_correction(db):
    m = db.member("Alerted Senator", chamber="Senate")
    report(db, m, "a", date(2025, 10, 10), BASE)
    old = db.execute("SELECT id FROM trades WHERE ticker = 'FTGC'").fetchone()["id"]
    u = db.execute("""INSERT INTO users (username, password_hash) VALUES ('amend-test', 'x') RETURNING id""").fetchone()["id"]
    db.execute("INSERT INTO notifications (user_id, trade_id, kind, title, body) VALUES (%s,%s,'follow','t','b')", (u, old))
    report(db, m, "b", date(2026, 5, 11), BASE[:3] + [r("CBOE", date(2025, 4, 8))])
    assert amendments.apply(db.c) == 1
    new = db.execute("SELECT id FROM trades WHERE ticker = 'CBOE'").fetchone()["id"]
    assert db.execute("SELECT trade_id FROM notifications WHERE user_id = %s", (u,)).fetchone()["trade_id"] == new
