"""SEC fixes: every traded company's filing list is read before Form 4s use up the budget (FedEx had no earnings dates or
calls), and a Form 4 counts only for the company whose shares it is about (JPMorgan Chase & Co, a 10% owner of another
issuer, showed as buying its own stock). Responses are small synthetic copies of the SEC's shapes."""
import json
from datetime import date

import pytest

from floor import earnings, insiders


@pytest.fixture
def db(db, monkeypatch):
    monkeypatch.setattr(db.c, "commit", lambda: None)
    monkeypatch.setattr(db.c, "rollback", lambda: None)
    monkeypatch.setenv("SEC_USER_AGENT", "TheFloor tests")
    return db


class R:
    def __init__(self, data=None, text=None, status=200):
        self._d, self.status_code, self.ok = data, status, status < 400
        self.text = text if text is not None else json.dumps(data)

    def json(self):
        return self._d

    def raise_for_status(self):
        if not self.ok:
            raise RuntimeError(self.status_code)


class S:
    """Answers from a dict of url substring -> response; records every url."""

    def __init__(self, routes):
        self.routes, self.urls = routes, []

    def get(self, url, **kw):
        self.urls.append(url)
        for k, v in self.routes.items():
            if k in url:
                return v
        return R({}, status=404)


def block(rows):
    """A submissions block from (accession, filed, form, doc, items, reportDate) rows."""
    keys = ("accessionNumber", "filingDate", "form", "primaryDocument", "items", "reportDate")
    return {k: [r[i] for r in rows] for i, k in enumerate(keys)}


def form4(issuer_cik, symbol, owner_cik, owner, ten_pct=False, director=False, shares=10, price=5.1, day="2026-05-02"):
    return f"""<?xml version="1.0"?>
<ownershipDocument>
  <documentType>4</documentType>
  <issuer><issuerCik>{issuer_cik:010d}</issuerCik><issuerName>X</issuerName><issuerTradingSymbol>{symbol}</issuerTradingSymbol></issuer>
  <reportingOwner>
    <reportingOwnerId><rptOwnerCik>{owner_cik:010d}</rptOwnerCik><rptOwnerName>{owner.replace("&", "&amp;")}</rptOwnerName></reportingOwnerId>
    <reportingOwnerRelationship><isDirector>{int(director)}</isDirector><isOfficer>0</isOfficer>
      <isTenPercentOwner>{int(ten_pct)}</isTenPercentOwner></reportingOwnerRelationship>
  </reportingOwner>
  <nonDerivativeTable><nonDerivativeTransaction>
    <transactionDate><value>{day}</value></transactionDate>
    <transactionCoding><transactionCode>P</transactionCode></transactionCoding>
    <transactionAmounts><transactionShares><value>{shares}</value></transactionShares>
      <transactionPricePerShare><value>{price}</value></transactionPricePerShare>
      <transactionAcquiredDisposedCode><value>A</value></transactionAcquiredDisposedCode></transactionAmounts>
  </nonDerivativeTransaction></nonDerivativeTable>
</ownershipDocument>"""


def cik(db, ticker, n):
    db.execute("INSERT INTO sec_ciks (ticker, cik, title) VALUES (%s, %s, %s) ON CONFLICT (ticker) DO UPDATE SET cik = EXCLUDED.cik, updated_at = now()",
               (ticker, n, ticker))


def rules_done(db):
    db.execute("INSERT INTO kv (key, value) VALUES ('insider_rules', %s) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
               ('"' + insiders.RULES_VERSION + '"',))


# --- B: the issuer of a Form 4 -----------------------------------------------------------------------------------

def test_form4_about_another_company_is_not_the_filers_purchase():
    f4 = insiders.read_form4(form4(1234567, "XFND", 19617, "JPMORGAN CHASE & CO", ten_pct=True))
    assert f4["issuer_cik"] == 1234567 and f4["issuer_symbol"] == "XFND"
    assert not insiders.issuer_matches(f4, 19617, "JPM")
    assert insiders.issuer_matches(f4, 1234567, "XFND")
    assert insiders.issuer_matches({"issuer_cik": None, "issuer_symbol": "BRK.B", "buys": []}, 1, "BRK-B")


def test_the_issuer_itself_is_not_an_insider():
    assert insiders.parse_form4(form4(19617, "JPM", 19617, "JPMORGAN CHASE & CO", ten_pct=True)) == []
    buys = insiders.parse_form4(form4(19617, "JPM", 555, "DOE JANE", director=True))
    assert buys[0]["insider"] == "Doe Jane" and buys[0]["role"] == "Director"


def test_jpm_listed_form4_for_another_issuer_goes_to_that_issuer(db):
    rules_done(db)
    m = db.member()
    jpm = db.trade(m, "JPM", traded=date(2026, 5, 1), disclosed=date(2026, 5, 20))
    xf = db.trade(m, "XFND", traded=date(2026, 5, 3), disclosed=date(2026, 5, 20))
    cik(db, "JPM", 19617)
    cik(db, "XFND", 1234567)
    # JPM's own list holds a Form 4 it filed as a 10% owner of XFND, and a real JPM insider's Form 4.
    jsub = {"filings": {"recent": block([
        ("0000019617-26-000001", "2026-05-04", "4", "xslF345X05/own.xml", "", "2026-05-02"),
        ("0000019617-26-000002", "2026-05-05", "4", "xslF345X05/dir.xml", "", "2026-05-02")]), "files": []}}
    s = S({"CIK0000019617.json": R(jsub), "CIK0001234567.json": R({"filings": {"recent": block([]), "files": []}}),
           "/own.xml": R(text=form4(1234567, "XFND", 19617, "JPMORGAN CHASE & CO", ten_pct=True, shares=10, price=5.1)),
           "/dir.xml": R(text=form4(19617, "JPM", 555, "DOE JANE", director=True, shares=100, price=300))})
    out = insiders.sync(db.c, s, date(2026, 1, 1))
    assert out["forms"] == 2
    rows = {r["accession"]: r["ticker"] for r in db.execute("SELECT accession, ticker FROM insider_buys")}
    assert rows == {"0000019617-26-000001": "XFND", "0000019617-26-000002": "JPM"}
    insiders.compute_flags(db.c)
    got = {r["trade_id"]: r["detail"] for r in db.execute("SELECT trade_id, detail FROM trade_flags WHERE kind = 'insider_buy'")}
    assert got[jpm]["names"] == ["Doe Jane (Director)"]          # not "Jpmorgan Chase & Co (10% owner)"
    assert got[xf]["names"] == ["Jpmorgan Chase & Co (10% owner)"]


def test_form4_for_an_unknown_issuer_is_kept_out(db):
    rules_done(db)
    m = db.member()
    db.trade(m, "JPM", traded=date(2026, 5, 1), disclosed=date(2026, 5, 20))
    cik(db, "JPM", 19617)
    jsub = {"filings": {"recent": block([("0000019617-26-000009", "2026-05-04", "4", "own.xml", "", "")]), "files": []}}
    s = S({"CIK0000019617.json": R(jsub), "/own.xml": R(text=form4(7654321, "", 19617, "JPMORGAN CHASE & CO", ten_pct=True))})
    insiders.sync(db.c, s, date(2026, 1, 1))
    assert db.execute("SELECT count(*) AS n FROM insider_buys").fetchone()["n"] == 0
    assert db.execute("SELECT status FROM insider_filings WHERE accession = '0000019617-26-000009'").fetchone()["status"] == "other_issuer"


def test_old_wrong_purchases_are_cleared_once(db):
    m = db.member()
    t = db.trade(m, "JPM", traded=date(2026, 5, 1), disclosed=date(2026, 5, 20))
    db.execute("INSERT INTO insider_filings (accession, ticker, filed, status) VALUES ('OLD1', 'JPM', '2026-05-04', 'ok'), ('NOB', 'JPM', '2026-05-04', 'ok')")
    db.execute("""INSERT INTO insider_buys (accession, row_no, ticker, insider, role, trade_date, shares, price)
                  VALUES ('OLD1', 0, 'JPM', 'Jpmorgan Chase & Co', '10% owner', '2026-05-02', 10, 5.1)""")
    insiders.compute_flags(db.c)
    assert db.execute("SELECT count(*) AS n FROM trade_flags WHERE kind = 'insider_buy' AND trade_id = %s", (t,)).fetchone()["n"] == 1
    db.execute("DELETE FROM kv WHERE key = 'insider_rules'")
    assert insiders.cleanup(db.c) == 1
    assert insiders.cleanup(db.c) == 0  # once per rules version
    left = {r["accession"] for r in db.execute("SELECT accession FROM insider_filings")}
    assert left == {"NOB"}  # filings that gave no purchase stay read
    insiders.compute_flags(db.c)
    assert db.execute("SELECT count(*) AS n FROM trade_flags WHERE kind = 'insider_buy' AND trade_id = %s", (t,)).fetchone()["n"] == 0


# --- A: every company's filing list before the Form 4s --------------------------------------------------------------

def test_form4s_of_big_companies_dont_starve_the_rest(db):
    rules_done(db)
    m = db.member()
    for i in range(6):
        db.trade(m, "MSFT", traded=date(2026, 6, 1 + i), disclosed=date(2026, 6, 20))
    db.trade(m, "FDX", type_="sell", traded=date(2026, 6, 10), disclosed=date(2026, 6, 20))
    cik(db, "MSFT", 789019)
    cik(db, "FDX", 1048911)
    msub = {"filings": {"recent": block([(f"0000789019-26-0000{i:02d}", "2026-06-05", "4", f"f{i}.xml", "", "") for i in range(20)]),
                        "files": []}}
    fsub = {"filings": {"recent": block([
        ("0001048911-26-000050", "2026-06-23", "8-K", "fdx-20260623.htm", "2.02,9.01", "2026-06-23"),
        ("0001048911-26-000046", "2026-06-20", "4", "form4.xml", "", "2026-06-18")]), "files": []}}
    s = S({"CIK0000789019.json": R(msub), "CIK0001048911.json": R(fsub),
           ".xml": R(text=form4(789019, "MSFT", 555, "DOE JANE", director=True))})
    out = insiders.sync(db.c, s, date(2026, 1, 1), budget=5)
    assert any("CIK0001048911.json" in u for u in s.urls)  # FedEx's list read though MSFT has 20 Form 4s to read
    assert [r["d"] for r in db.execute("SELECT d FROM earnings_dates WHERE ticker = 'FDX'")] == [date(2026, 6, 23)]
    assert db.execute("SELECT count(*) AS n FROM event_filings WHERE ticker = 'FDX'").fetchone()["n"] == 1
    assert out["forms"] == 3 and out["budget_hit"]


def test_earnings_and_call_filings_from_the_older_files_pages(db):
    """Companies that file a lot (JPM's structured notes) have last quarter's 8-K only in an older "files" page."""
    rules_done(db)
    m = db.member()
    db.trade(m, "JPM", type_="sell", traded=date(2026, 9, 1), disclosed=date(2026, 9, 20))
    cik(db, "JPM", 19617)
    recent = block([("0001213900-26-000001", "2026-12-20", "424B2", "n.htm", "", "")])
    recent.pop("items")  # a page can lack a key; the merged lists must stay aligned
    older = block([("0000019617-26-000300", "2026-10-14", "8-K", "jpm-8k.htm", "2.02,9.01", "2026-10-14"),
                   ("0000019617-26-000299", "2026-10-13", "424B2", "x.htm", "", "")])
    sub = {"filings": {"recent": recent, "files": [{"name": "CIK0000019617-submissions-001.json", "filingFrom": "2026-08-01",
                                                    "filingTo": "2026-12-01"}]}}
    s = S({"CIK0000019617.json": R(sub), "CIK0000019617-submissions-001.json": R(older)})
    insiders.sync(db.c, s, date(2026, 1, 1))
    assert [r["d"] for r in db.execute("SELECT d FROM earnings_dates WHERE ticker = 'JPM'")] == [date(2026, 10, 14)]
    noted = [r["accession"] for r in db.execute("SELECT accession FROM event_filings WHERE ticker = 'JPM'")]
    assert noted == ["0000019617-26-000300"]


def test_merge_blocks_pads_missing_keys():
    a = {"accessionNumber": ["A1", "A2"], "form": ["4", "8-K"]}
    b = {"accessionNumber": ["B1"], "form": ["8-K"], "items": ["2.02"], "filingDate": ["2026-01-01"]}
    mb = insiders.merge_blocks([a, b])
    assert mb["items"] == ["", "", "2.02"] and mb["filingDate"] == ["", "", "2026-01-01"] and mb["form"] == ["4", "8-K", "8-K"]
    assert earnings.earnings_list({**mb, "reportDate": ["", "", ""]}) == [{"d": date(2026, 1, 1), "accession": "B1"}]
