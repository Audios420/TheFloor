"""Parser tests against real filings saved in tests/fixtures (public STOCK Act records)."""
from datetime import date
from pathlib import Path

import pytest

from floor.house import parse_ptr_pdf, parse_ptr_text, is_scanned, extract_text
from floor.senate import parse_ptr_html, parse_search_row
from floor.parse_common import normalize_ticker, parse_amount

FX = Path(__file__).parent / "fixtures"


def house(name):
    return parse_ptr_pdf((FX / name).read_bytes())


# ---------- House ----------

def test_house_amount_split_across_lines_and_spouse_owner():
    status, t = house("house_20026537.pdf")  # Rep. Richard W. Allen, GA12
    assert status == "parsed"
    assert len(t) == 4
    rol = t[0]
    assert rol["ticker"] == "ROL"
    assert rol["owner"] == "Spouse"
    assert rol["type"] == "buy"
    assert rol["asset"] == "Rollins, Inc. Common Stock"
    assert (rol["amount_low"], rol["amount_high"]) == (15001, 50000)
    assert rol["trade_date"] == date(2024, 12, 12)


def test_house_treasuries_have_no_ticker():
    _, t = house("house_20026537.pdf")
    notes = [x for x in t if x["asset_type"] == "Government Security"]
    assert len(notes) == 3
    assert all(x["ticker"] is None for x in notes)  # (91282CJP7) is a CUSIP, not a ticker
    assert notes[0]["amount_low"] == 100001 and notes[0]["amount_high"] == 250000


def test_house_multiline_asset_and_page_break():
    _, t = house("house_20027923.pdf")  # Rep. Rob Bresnahan, PA08
    assert len(t) == 12
    baba = t[0]
    assert baba["ticker"] == "BABA"
    assert baba["asset"].startswith("Alibaba Group Holding Limited American Depositary Shares")
    tickers = [x["ticker"] for x in t]
    assert "MNDY" in tickers and "TTD" in tickers  # rows on both sides of the page break
    hood = next(x for x in t if x["ticker"] == "HOOD")
    assert hood["type"] == "sell"  # "S (partial)"


def test_house_dependent_child_owner():
    _, t = house("house_20029059.pdf")  # Rep. April McClain Delaney, MD06
    assert len(t) == 17
    assert all(x["owner"] == "Dependent" for x in t)
    assert t[0]["ticker"] == "AOS" and t[0]["type"] == "sell"


def test_house_long_filing_with_options():
    _, t = house("house_20026726.pdf")  # Rep. Gilbert Cisneros, CA31
    assert len(t) == 56
    opt = next(x for x in t if x["asset_type"] == "Option")
    assert opt["ticker"] == "AVGO"
    assert "Put option" in (opt["description"] or "")
    assert all(x["trade_date"] and x["amount_low"] for x in t)


def test_house_scanned_paper_filing_is_skipped():
    status, t = house("house_paper_8220747.pdf")
    assert status == "paper"
    assert t == []


def test_house_text_parser_synthetic_over_amount():
    text = (
        "ID Owner Asset Transaction Date Notification Amount Cap.\n"
        "Type Date Gains >\n$200?\n"
        "JT Nvidia Corporation - Common Stock P 03/01/2025 03/02/2025 Over $50,000,000\n"
        "(NVDA) [ST]\n"
        "F      S     : New\n"
        "* For the complete list of asset type abbreviations\n"
    )
    t = parse_ptr_text(text)
    assert len(t) == 1
    assert t[0]["owner"] == "Joint"
    assert t[0]["ticker"] == "NVDA"
    assert t[0]["amount_low"] == 50000001 and t[0]["amount_high"] is None


# ---------- Senate ----------

def senate(uid):
    return parse_ptr_html((FX / f"senate_{uid}.html").read_text())


def test_senate_ticker_links_and_comments():
    t = senate("1d75cb4e-2c07-44bc-b985-ef13e1142388")  # Sen. John Hickenlooper
    assert len(t) == 3
    assert t[0]["ticker"] == "FWONK"
    assert t[0]["owner"] == "Spouse" and t[0]["type"] == "sell"
    assert (t[0]["amount_low"], t[0]["amount_high"]) == (100001, 250000)
    assert t[1]["ticker"] == "SIRI"
    assert "Fidelity" in t[1]["description"]


def test_senate_ticker_inside_asset_name():
    t = senate("66d86a8b-53af-49e8-b99d-95da7b3bdbe6")  # Sen. Tommy Tuberville
    assert [x["ticker"] for x in t] == ["AAPL", "GOOGL", "ORCL"]
    assert t[0]["asset"] == "Apple Inc. - Common Stock"
    assert t[2]["owner"] == "Joint"


def test_senate_municipal_bonds_have_no_ticker():
    t = senate("5bd12135-e879-4644-b658-8b2732c1ea80")  # Sen. Rick Scott
    assert len(t) == 7
    assert all(x["ticker"] is None for x in t if x["asset_type"] == "Municipal Bond")
    assert t[0]["trade_date"] == date(2026, 11, 13)
    assert "Matures" in t[0]["description"]


def test_senate_search_row_electronic_and_paper():
    e = parse_search_row(["Rick", "Scott", "Scott, Rick (Senator)",
                          '<a href="/search/view/ptr/5bd12135-e879-4644-b658-8b2732c1ea80/" target="_blank">Periodic Transaction Report for 12/09/2026</a>',
                          "12/09/2026"])
    assert e.uid == "5bd12135-e879-4644-b658-8b2732c1ea80"
    assert not e.is_paper and e.filed == date(2026, 12, 9)
    p = parse_search_row(["A", "B", "B, A (Senator)", '<a href="/search/view/paper/ABC-123/">Periodic Transaction Report</a>', "01/02/2025"])
    assert p.is_paper


# ---------- helpers ----------

@pytest.mark.parametrize("raw,expected", [
    ("aapl", "AAPL"), ("BRK/B", "BRK.B"), ("BRK-B", "BRK.B"), ("--", None), ("91282CJP7", None), (" msft ", "MSFT"),
])
def test_normalize_ticker(raw, expected):
    assert normalize_ticker(raw) == expected


@pytest.mark.parametrize("raw,expected", [
    ("$1,001 - $15,000", (1001, 15000)),
    ("$1,000,001 - $5,000,000", (1000001, 5000000)),
    ("Over $50,000,000", (50000001, None)),
    ("", (None, None)),
])
def test_parse_amount(raw, expected):
    assert parse_amount(raw) == expected
