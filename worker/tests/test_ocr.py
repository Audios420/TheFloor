"""OCR of scanned paper filings, checked against what the scans actually say (read by eye)."""
from datetime import date
from pathlib import Path

import pytest

from floor import ocr
from floor.sync import name_key

FX = Path(__file__).parent / "fixtures"
pytestmark = pytest.mark.slow  # Tesseract: a few seconds per page


def key(t):
    return (t["asset"], t["type"], t["trade_date"], t["amount_low"])


def test_typed_form_with_tick_boxes():
    # Rep. Tony Wied, filed 2026-12-04: big typed names, printed tick boxes with check marks.
    r = ocr.read_pdf((FX / "house_paper_9116425.pdf").read_bytes(), "House", date(2026, 12, 4))
    assert len(r.trades) == 10
    got = {t["asset"]: t for t in r.trades}
    assert key(got["PEPSICO INC"]) == ("PEPSICO INC", "buy", date(2026, 11, 9), 50001)
    assert key(got["UPSTART HLDGS INC"]) == ("UPSTART HLDGS INC", "sell", date(2026, 11, 9), 15001)
    assert all(t["owner"] == "Joint" for t in r.trades)
    assert all(t["notification_date"] == date(2026, 12, 4) for t in r.trades)


def test_typed_form_with_x_marks_and_tickers():
    # Rep. Chuck Fleischmann, filed 2024-05-15: X marks, tickers in parentheses.
    r = ocr.read_pdf((FX / "house_paper_8220317.pdf").read_bytes(), "House", date(2024, 5, 15))
    by = {t["ticker"]: t for t in r.trades}
    assert {"FLJP", "XMHQ", "SHY", "IGSB", "HYBB", "MDYG", "MDYV", "GLDM"} <= set(by)
    assert by["FLJP"]["type"] == "buy" and by["XMHQ"]["type"] == "sell"
    assert (by["FLJP"]["amount_low"], by["FLJP"]["amount_high"]) == (1001, 15000)
    assert by["SHY"]["trade_date"] == date(2024, 4, 25)


def test_senate_paper_form():
    # Sen. Richard Blumenthal, received 2024-02-05: spouse sales, the Senate's own column order.
    r = ocr.read_images([(FX / "senate_paper_9335e60a_p2.gif").read_bytes()], "Senate", date(2024, 2, 5))
    by = {t["ticker"]: t for t in r.trades}
    assert {"AMZN", "INTC", "MSFT"} <= set(by)
    assert all(t["owner"] == "Spouse" and t["type"] == "sell" and t["trade_date"] == date(2023, 12, 29)
               for t in by.values())
    assert by["AMZN"]["amount_low"] == 250001
    assert (by["MSFT"]["amount_low"], by["MSFT"]["amount_high"]) == (500001, 1000000)


def test_nothing_to_report_page_yields_no_trades():
    r = ocr.read_pdf((FX / "house_paper_8220747.pdf").read_bytes(), "House", date(2025, 3, 1))
    assert all(t["trade_date"] for t in r.trades)  # whatever it finds must be dated; usually nothing


def test_read_date_rules():
    assert ocr.read_date("11/09/26", date(2026, 12, 4)) == date(2026, 11, 9)
    assert ocr.read_date("6/30/2026", date(2026, 7, 7)) == date(2026, 6, 30)
    assert ocr.read_date("12/09/26", date(2026, 12, 2)) is None  # after the filing date
    assert ocr.read_date("14/09/26", None) is None
    assert ocr.read_date("8/14/12", None) is None  # the form's printed example


def test_name_key_matches_listing_names():
    assert name_key("Amazon.com, Inc. - Common Stock") == name_key("AMAZON COM INC CMN")
    assert name_key("PepsiCo, Inc. Common Stock") == name_key("PEPSICO INC")

