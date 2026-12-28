from datetime import date, timedelta

from floor import context


def test_election_day():
    assert context.election_day(2024) == date(2024, 11, 5)
    assert context.election_day(2026) == date(2026, 11, 3)
    assert context.election_day(2028) == date(2028, 11, 7)
    assert context.elections(date(2026, 12, 1)) == [date(2024, 11, 5), date(2026, 11, 3)]
    assert context.elections(date(2026, 11, 3)) == [date(2024, 11, 5)]  # not until the day has passed


def test_on_ballot():
    assert context.on_ballot("House", None, 2026)
    assert context.on_ballot("Senate", 1, 2024) and not context.on_ballot("Senate", 2, 2024)
    assert context.on_ballot("Senate", 2, 2026) and not context.on_ballot("Senate", 3, 2026)
    assert context.on_ballot("Senate", 3, 2028)
    assert not context.on_ballot("Senate", None, 2026)


def test_held_past_election_rule():
    e = date(2026, 11, 3)
    # Usual pace 20 days: a trade on Sep 20 would have been out by Oct 10; it came out Nov 20 (61 days).
    assert context.held_past_election(date(2026, 9, 20), date(2026, 11, 20), e, 20)
    # Two days before the vote: even a fast filer couldn't have disclosed before it.
    assert not context.held_past_election(date(2026, 11, 1), date(2026, 11, 25), e, 20)
    # Only a little slower than usual.
    assert not context.held_past_election(date(2026, 10, 1), date(2026, 11, 4), e, 30)
    # No usual pace known: only past the 45-day deadline counts.
    assert context.held_past_election(date(2026, 9, 1), date(2026, 11, 10), e, None)
    assert not context.held_past_election(date(2026, 10, 10), date(2026, 11, 10), e, None)
    # Disclosed before the vote.
    assert not context.held_past_election(date(2026, 9, 1), date(2026, 10, 30), e, 20)


def test_election_flags_in_db(db):
    e = date(2024, 11, 5)
    m = db.member("House Member")
    for k in range(6):  # usual pace: 15 days
        d = date(2024, 3, 1) + timedelta(days=10 * k)
        db.trade(m, "OLD", traded=d, disclosed=d + timedelta(days=15))
    held = db.trade(m, "NEW", traded=date(2024, 9, 10), disclosed=date(2024, 11, 20))
    normal = db.trade(m, "NEW", traded=date(2024, 9, 12), disclosed=date(2024, 9, 27))
    s = db.member("Senator Off Year", chamber="Senate")
    db.execute("UPDATE members SET senate_class = 2 WHERE id = %s", (s,))
    db.execute("UPDATE filings SET chamber = 'Senate' WHERE member_id = %s", (s,))
    off = db.trade(s, "NEW", traded=date(2024, 8, 1), disclosed=date(2024, 12, 1))
    db.execute("UPDATE filings SET chamber = 'Senate' WHERE member_id = %s", (s,))
    n = context.compute_election_flags(db.c, today=date(2025, 1, 10))
    flagged = {r["trade_id"]: r["detail"] for r in db.execute("SELECT trade_id, detail FROM trade_flags WHERE kind = 'held_past_election'")}
    assert held in flagged and normal not in flagged and off not in flagged
    assert flagged[held] == {"election": "2024-11-05", "lag": 71, "usual": 15, "late": True}
    assert n == len(flagged)
