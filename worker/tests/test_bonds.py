"""Details lines glued onto Senate asset names (bonds, options, private companies, crypto), and the one-time fix."""
from __future__ import annotations

from datetime import date
from pathlib import Path

from floor import bonds, senate, sync
from floor.senate import format_details, split_details

FIX = Path(__file__).parent / "fixtures"


def row(asset: str, asset_type: str = "Municipal Security", **k) -> dict:
    return senate.normalize_row(owner="Self", asset=asset, asset_type=asset_type, ticker="--", type_="Purchase",
                                trade_date="11/13/2026", amount="$1,001 - $15,000", **k)


def test_bond_details_come_off_the_name():
    t = row("Florida State Transportation Revenue BondRate/Coupon:5.0%Matures:2035-07-01")
    assert t["asset"] == "Florida State Transportation Revenue Bond"
    assert t["description"] == "Rate/Coupon: 5.0% · Matures: 2035-07-01"
    t = row("PHILADELPHIA PA WTR & WASTEWTR REVRate/Coupon:5%Matures:10/01/2034")
    assert t["asset"] == "PHILADELPHIA PA WTR & WASTEWTR REV"
    assert t["description"] == "Rate/Coupon: 5% · Matures: 10/01/2034"


def test_other_details_lines():
    t = row("MH Built to Last LLCCompany:MH Built to Last LLC\n      \xa0(New York, NY)Description:Partnership", "Other")
    assert t["asset"] == "MH Built to Last LLC"
    assert t["description"] == "Company: MH Built to Last LLC (New York, NY) · Description: Partnership"
    t = row("Williams Companies, Inc. (The) Common StockOption Type: CallStrike price:$80.00Expires:2026-12-18",
            "Stock Option")
    assert t["asset"] == "Williams Companies, Inc. (The) Common Stock"
    assert t["description"] == "Option Type: Call · Strike price: $80.00 · Expires: 2026-12-18"
    t = row("BitcoinExchange/Platform: eToro", "Cryptocurrency")
    assert (t["asset"], t["description"]) == ("Bitcoin", "Exchange/Platform: eToro")


def test_ordinary_names_stay_whole():
    for name in ("ElementCompany LLC", "Acme Company: Class A Shares", "Description: misc holdings", "Matures: 2030",
                 "Apple Inc. - Common Stock", "Rate Coupon Matures Fund"):
        assert split_details(name) == (name, "")
    # A name that has "Company" in it but not as the details label
    assert split_details("ElementCompany LLC – Select MedicalCompany:Select Medical") == (
        "ElementCompany LLC – Select Medical", "Company: Select Medical")


def test_details_go_ahead_of_the_comment():
    t = row("X Revenue BondRate/Coupon:5.0%Matures:2035-07-01", comment="Called early")
    assert t["description"] == "Rate/Coupon: 5.0% · Matures: 2035-07-01 · Called early"
    assert row("Plain Fund", "Other", comment="--")["description"] is None


def test_format_details_is_one_form_and_idempotent():
    assert format_details("Rate/Coupon: 5.0% Matures: 2043-01-01") == "Rate/Coupon: 5.0% · Matures: 2043-01-01"
    once = format_details("Rate/Coupon: 5.0% · Matures: 2043-01-01")
    assert once == "Rate/Coupon: 5.0% · Matures: 2043-01-01" == format_details(once)
    assert format_details("bought for the trust") == "bought for the trust"


def test_efd_page_uses_the_same_form():
    t = senate.parse_ptr_html((FIX / "senate_5bd12135-e879-4644-b658-8b2732c1ea80.html").read_text())
    bonds_ = [x for x in t if x["asset_type"] == "Municipal Bond"]
    assert bonds_ and all(" · Matures: " in x["description"] for x in bonds_)
    assert all("Rate/Coupon" not in x["asset"] for x in t)
    # A file row and the eFD row for the same bond end up alike.
    one = next(x for x in bonds_ if x["description"].endswith("2043-01-01"))
    f = row(one["asset"] + "Rate/Coupon:5.0%Matures:2043-01-01")
    assert (f["asset"], f["description"]) == (one["asset"], one["description"])


def _senate_trade(db, m: int, uid: str, asset: str, description: str | None) -> int:
    fid = sync.record_filing(db.c, "Senate", uid, m, "Sen. Test", date(2026, 12, 9), "https://example.com", "parsed", count=1)
    sync.insert_trades(db.c, fid, m, [{"owner": "Self", "ticker": None, "asset": asset, "asset_type": "Municipal Bond",
                                       "type": "buy", "trade_date": date(2026, 11, 13), "amount_low": 1001,
                                       "amount_high": 15000, "description": description}],
                       date(2026, 12, 9), "https://example.com")
    return db.execute("SELECT id FROM trades WHERE filing_id = %s", (fid,)).fetchone()["id"]


def test_fix_names_rewrites_stored_trades_once(db):
    m = db.member("Test Senator", chamber="Senate")
    glued = _senate_trade(db, m, "u1", "King County Washington Sewer Revenue BondRate/Coupon:5.0%Matures:2043-01-01", None)
    old_efd = _senate_trade(db, m, "u2", "Texas Water Dev Brd Revenue Bond", "Rate/Coupon: 5.0% Matures: 2031-10-15")
    plain = _senate_trade(db, m, "u3", "Plain Fund", "bought for the trust")
    house = db.trade(m, None, asset="Some BondRate/Coupon:5.0%Matures:2043-01-01")
    db.execute("DELETE FROM kv WHERE key = %s", (bonds.KV_KEY,))

    assert bonds.fix_names(db.c) == 2
    got = {r["id"]: (r["asset"], r["description"]) for r in db.execute("SELECT id, asset, description FROM trades")}
    assert got[glued] == ("King County Washington Sewer Revenue Bond", "Rate/Coupon: 5.0% · Matures: 2043-01-01")
    assert got[old_efd] == ("Texas Water Dev Brd Revenue Bond", "Rate/Coupon: 5.0% · Matures: 2031-10-15")
    assert got[plain] == ("Plain Fund", "bought for the trust")
    assert got[house][0] == "Some BondRate/Coupon:5.0%Matures:2043-01-01"  # House trades aren't touched

    # Once only, and a forced second pass finds nothing left to change.
    db.execute("UPDATE trades SET asset = %s WHERE id = %s", ("Y BondRate/Coupon:1%Matures:2040-01-01", plain))
    assert bonds.fix_names(db.c) == 0
    db.execute("UPDATE trades SET asset = %s WHERE id = %s", ("Plain Fund", plain))
    assert bonds.fix_names(db.c, force=True) == 0


def test_an_amended_import_dedupes_against_a_fixed_row(db):
    m = db.member("Test Senator", chamber="Senate")
    _senate_trade(db, m, "u1", "King County Washington Sewer Revenue BondRate/Coupon:5.0%Matures:2043-01-01", None)
    db.execute("DELETE FROM kv WHERE key = %s", (bonds.KV_KEY,))
    bonds.fix_names(db.c)
    new = row("King County Washington Sewer Revenue BondRate/Coupon:5.0%Matures:2043-01-01")
    new["trade_date"] = date(2026, 11, 13)
    fid = sync.record_filing(db.c, "Senate", "u9", m, "Sen. Test", date(2026, 12, 20), "https://example.com", "parsed", count=1)
    assert sync.insert_trades(db.c, fid, m, [new], date(2026, 12, 20), "https://example.com", dedupe=True) == 0
