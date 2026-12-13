from datetime import date

from floor.legislators import Directory
from floor.sync import TickerIndex


def person(bid, first, last, terms, nickname=None):
    n = {"first": first, "last": last}
    if nickname:
        n["nickname"] = nickname
    return {"id": {"bioguide": bid}, "name": n, "terms": terms}


REP = lambda st, d, s, e, p="Democrat": {"type": "rep", "state": st, "district": d, "start": s, "end": e, "party": p}
SEN = lambda st, s, e, p="Republican": {"type": "sen", "state": st, "start": s, "end": e, "party": p}

D = Directory(
    current=[
        person("M1", "Addison", "McDowell", [REP("NC", 6, "2025-01-03", "2027-01-03", "Republican")]),
        person("S1", "Rick", "Scott", [SEN("FL", "2019-01-03", "2031-01-03")]),
        person("S2", "Tim", "Scott", [SEN("SC", "2013-01-02", "2029-01-03")]),
        person("R1", "Richard", "McCormick", [REP("GA", 7, "2023-01-03", "2027-01-03", "Republican")], nickname="Rich"),
    ],
    historical=[person("K1", "Kathy", "Manning", [REP("NC", 6, "2021-01-03", "2025-01-03")])],
)


def test_former_member_filing_after_leaving_office():
    # Filed in 2025 for trades while in office; the seat now belongs to someone else.
    assert D.match_house("Manning", "Kathy", "NC", 6, date(2025, 3, 1)).bioguide == "K1"


def test_name_with_title_and_redistricting():
    assert D.match_house("McCormick", "Richard Dean Dr", "GA", 6, date(2025, 2, 1)).bioguide == "R1"


def test_two_senators_same_last_name():
    assert D.match_senate("Scott", "Rick", "Scott, Rick (Senator)", date(2026, 12, 9)).bioguide == "S1"
    assert D.match_senate("Scott", "Timothy E", "Scott, Tim (Senator)", date(2026, 12, 9)).bioguide == "S2"


def test_ticker_index_fuzzy_for_ocr_slips():
    idx = TickerIndex([("Amazon.com, Inc. - Common Stock", "AMZN"), ("Berkshire Hathaway Inc.", "BRK.B"),
                       ("Lockheed Martin Corporation", "LMT"), ("Marathon Oil Corp", "MRO"),
                       ("Marathon Petroleum Corp", "MPC"), ("Visa Inc.", "V")])
    assert idx.get("AMAZON COM INC CMN") == "AMZN"                 # exact, as before
    assert idx.get("BERKSHIRE HATHAWAY HOLOINGS CMIN") == "BRK.B"  # misspelled stop words
    assert idx.get("LOCKHEEO MARTIN CORP") == "LMT"                # one misread letter
    assert idx.get("MARATHON CORP") is None                        # two candidates: don't guess
    assert idx.get("VISTA OUTDOOR INC") is None                    # short names need an exact match
    assert idx.get("LOCKHEEO MARTIN CORP", fuzzy=False) is None
