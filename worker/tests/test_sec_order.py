"""The SEC steps read the stocks Congress trades most first, and each sync carries on down the list (finances,
insiders, which also notes earnings dates and call filings, and calls)."""
from datetime import date

import pytest

from floor import calls, financials, insiders


@pytest.fixture
def db(db, monkeypatch):
    """The sync steps commit as they go; keep everything inside the test's transaction so it is rolled back."""
    monkeypatch.setattr(db.c, "commit", lambda: None)
    return db


class R:
    def __init__(self, data=None, status=200):
        self._d, self.status_code, self.ok, self.text = data, status, status < 400, ""

    def json(self):
        return self._d

    def raise_for_status(self):
        if not self.ok:
            raise RuntimeError(self.status_code)


class S:
    def __init__(self):
        self.urls = []

    def get(self, url, **kw):
        self.urls.append(url)
        return R({"filings": {"recent": {"accessionNumber": [], "filingDate": [], "form": [], "primaryDocument": [], "items": []}, "files": []},
                  "facts": {}})


def seed(db):
    m = db.member()
    for i in range(5):
        db.trade(m, "MSFT", traded=date(2026, 6, 1 + i), disclosed=date(2026, 6, 20))
    for i in range(3):
        db.trade(m, "JPM", traded=date(2026, 5, 1 + i), disclosed=date(2026, 5, 20))
    db.trade(m, "AAPL", traded=date(2026, 12, 1), disclosed=date(2026, 12, 10))
    for t, cik in (("MSFT", 789019), ("JPM", 19617), ("AAPL", 320193)):
        db.execute("INSERT INTO sec_ciks (ticker, cik, title) VALUES (%s, %s, %s) ON CONFLICT (ticker) DO UPDATE SET updated_at = now()", (t, cik, t))


def test_finances_read_the_most_traded_first(db):
    seed(db)
    order = [r["ticker"] for r in db.c.execute(financials.TODO_SQL, (financials.REFRESH_DAYS,))]
    assert order[:3] == ["MSFT", "JPM", "AAPL"]  # not alphabetical


def test_insiders_carry_on_down_the_list_each_sync(db, monkeypatch):
    monkeypatch.setenv("SEC_USER_AGENT", "TheFloor tests")
    seed(db)
    s = S()
    insiders.sync(db.c, s, date(2026, 1, 1), budget=2)
    assert [u.split("CIK")[1][:10] for u in s.urls] == ["0000789019", "0000019617"]  # MSFT, then JPM
    s2 = S()
    insiders.sync(db.c, s2, date(2026, 1, 1), budget=2)
    assert [u.split("CIK")[1][:10] for u in s2.urls] == ["0000320193"]  # the next sync starts where the last stopped


def test_calls_read_the_most_traded_companies_filings_first(db, monkeypatch):
    monkeypatch.setenv("SEC_USER_AGENT", "TheFloor tests")
    seed(db)
    db.execute("""INSERT INTO event_filings (accession, ticker, cik, form, filed, primary_doc, items) VALUES
                  ('a-aapl', 'AAPL', 320193, '8-K', '2026-12-20', 'a.htm', '2.02'),
                  ('a-msft', 'MSFT', 789019, '8-K', '2026-10-20', 'm.htm', '2.02')""")
    db.execute("INSERT INTO kv (key, value) VALUES ('calls_rules', %s) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
               ('"' + calls.RULES_VERSION + '"',))
    s = S()
    calls.sync(db.c, s, date(2026, 1, 1), budget=1)
    assert "/789019/" in s.urls[0]  # MSFT's older filing before AAPL's newer one
