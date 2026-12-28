"""Filers kept unmatched (no bioguide), like "Lucia Kay Ms McBath", are folded into their member record each sync."""
from datetime import date

from floor import legislators
from floor.legislators import Directory, clean_name, match_unmatched, reconcile_unmatched


def person(bioguide, first, last, state, kind="rep", district="6", nickname="", official=None):
    return {"id": {"bioguide": bioguide}, "name": {"first": first, "last": last, "nickname": nickname, "official_full": official or f"{nickname or first} {last}"},
            "terms": [{"type": kind, "start": "2025-01-03", "end": "2027-01-03", "state": state, "district": district, "party": "Democrat"}]}


DIR = Directory([person("M001208", "Lucia", "McBath", "GA", nickname="Lucy", official="Lucy McBath"),
                 person("C000001", "Ann", "Carter", "GA", district="1"),
                 person("C000002", "Bob", "Carter", "GA", district="2")], [])


def test_titles_are_dropped_from_names():
    assert clean_name("Lucia Kay Ms") == "lucia kay"
    assert clean_name("Hon. Ms McBath") == "mcbath"
    assert clean_name("Mrs") == ""


def test_name_only_match_needs_one_clear_person():
    assert match_unmatched(DIR, "House", "Lucia Kay Ms McBath", "Lucia Kay Ms", "McBath", "GA").bioguide == "M001208"
    # However the name fields were split, the full name still finds her.
    assert match_unmatched(DIR, "House", "Lucia Kay Ms McBath", "Lucia Kay", "Ms", "GA").bioguide == "M001208"
    assert match_unmatched(DIR, "House", "Lucia Kay Ms McBath", None, None, "TX") is None      # wrong state
    assert match_unmatched(DIR, "Senate", "Lucia Kay Ms McBath", None, None, "GA") is None     # not a senator
    assert match_unmatched(DIR, "House", "Carter", None, "Carter", "GA") is None               # two Carters
    assert match_unmatched(DIR, "House", "Ann Carter", "Ann", "Carter", "GA").bioguide == "C000001"
    assert match_unmatched(DIR, "House", "Jane Candidate", "Jane", "Candidate", "GA") is None


def test_match_house_ignores_a_title_in_the_name_fields():
    assert DIR.match_house("Ms McBath", "Lucia Kay Ms", "GA", 6, date(2026, 12, 22)).bioguide == "M001208"


def test_reconcile_merges_trades_and_follows_without_losing_any(db):
    c = db.c
    good = legislators.upsert_person(c, DIR, DIR.by_id["M001208"], "House")
    bad = legislators.upsert_unmatched(c, "Lucia Kay Ms McBath", "Lucia Kay Ms", "McBath", "House", "GA", 6)
    t1 = db.trade(bad, "MSFT", traded=date(2019, 8, 1), disclosed=date(2026, 12, 22))
    t2 = db.trade(bad, "AAPL", traded=date(2023, 3, 1), disclosed=date(2026, 12, 22))
    t3 = db.trade(good, "NVDA", traded=date(2026, 11, 1), disclosed=date(2026, 11, 20))
    u1 = c.execute("INSERT INTO users (username) VALUES ('rec-a') RETURNING id").fetchone()["id"]
    u2 = c.execute("INSERT INTO users (username) VALUES ('rec-b') RETURNING id").fetchone()["id"]
    c.execute("INSERT INTO follows (user_id, member_id, bell) VALUES (%s,%s,true), (%s,%s,true), (%s,%s,false)",
              (u1, bad, u2, bad, u2, good))  # u2 follows both records
    assert reconcile_unmatched(c, DIR) == 1
    assert c.execute("SELECT 1 FROM members WHERE id = %s", (bad,)).fetchone() is None
    assert {r["id"] for r in c.execute("SELECT id FROM trades WHERE member_id = %s", (good,))} >= {t1, t2, t3}
    assert c.execute("SELECT count(*) AS n FROM filings WHERE member_id = %s", (good,)).fetchone()["n"] == 3
    follows = {(r["user_id"], r["bell"]) for r in c.execute("SELECT user_id, bell FROM follows WHERE member_id = %s", (good,))}
    assert follows == {(u1, True), (u2, False)}  # u1's follow moved; u2 keeps the one they had
    m = c.execute("SELECT party, full_name FROM members WHERE id = %s", (good,)).fetchone()
    assert m["party"] == "D" and m["full_name"] == "Lucy McBath"
    assert reconcile_unmatched(c, DIR) == 0  # nothing left to do on the next sync


def test_reconcile_leaves_real_unknowns_alone(db):
    c = db.c
    cand = legislators.upsert_unmatched(c, "Jane Candidate", "Jane", "Candidate", "House", "GA", 3)
    assert reconcile_unmatched(c, DIR) == 0
    assert c.execute("SELECT 1 FROM members WHERE id = %s", (cand,)).fetchone()


# The directory's real record (congress-legislators): first name Lucy, no nickname, official name "Lucy McBath".
# Her House filings say "Lucia Kay Ms McBath", which no prefix rule ties to Lucy.
REAL = Directory([person("M001208", "Lucy", "McBath", "GA", district="6", official="Lucy McBath"),
                  person("C000001", "Ann", "Carter", "GA", district="1")], [])


def test_lucia_is_lucy_mcbath_with_the_stored_names():
    assert match_unmatched(REAL, "House", "Lucia Kay Ms McBath", "Lucia Kay Ms", "McBath", "GA").bioguide == "M001208"
    # The House match on her filings: the seat on the filing date, then the loose fallback when the district lags.
    assert REAL.match_house("Ms McBath", "Lucia Kay Ms", "GA", 6, date(2026, 12, 22)).bioguide == "M001208"
    assert REAL.match_house("McBath", "Lucia Kay", "GA", 7, date(2026, 12, 22)).bioguide == "M001208"


def test_the_lucia_rule_does_not_merge_anyone_else():
    # A relative or another person with her last name and a different first name stays separate.
    assert match_unmatched(REAL, "House", "Lucia Kay Ms McBath", "Lucia Kay Ms", "McBath", "TX") is None
    assert match_unmatched(REAL, "House", "Leon McBath", "Leon", "McBath", "GA") is None
    assert match_unmatched(REAL, "House", "Lucia Carter", "Lucia", "Carter", "GA") is None
    assert REAL.match_house("McBath", "Leon", "GA", 7, date(2026, 12, 22)) is None
    # Two McBaths who could both be "Lucy" or "Lucia": no match at all.
    two = Directory([person("M001208", "Lucy", "McBath", "GA", official="Lucy McBath"),
                     person("M999999", "Lucia", "McBath", "GA", district="7", official="Lucia McBath")], [])
    assert match_unmatched(two, "House", "Lucia Kay Ms McBath", "Lucia Kay Ms", "McBath", "GA") is None


def test_reconcile_heals_the_stored_record_against_the_real_directory(db):
    c = db.c
    bad = legislators.upsert_unmatched(c, "Lucia Kay Ms McBath", "Lucia Kay Ms", "McBath", "House", "GA", 6)
    t = db.trade(bad, "MSFT", traded=date(2026, 11, 1), disclosed=date(2026, 12, 22))
    assert reconcile_unmatched(c, REAL) == 1
    m = c.execute("SELECT m.full_name, m.party, m.bioguide FROM trades t JOIN members m ON m.id = t.member_id WHERE t.id = %s", (t,)).fetchone()
    assert (m["full_name"], m["party"], m["bioguide"]) == ("Lucy McBath", "D", "M001208")
