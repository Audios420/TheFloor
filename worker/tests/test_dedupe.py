from datetime import date

from floor.dedupe import count_house_duplicates, remove_house_duplicates


def test_amended_house_rows_removed_once(db):
    m = db.member()
    d = date(2025, 3, 3)
    orig = db.trade(m, "AAPL", traded=d, disclosed=date(2025, 3, 20))
    amended = db.trade(m, "AAPL", traded=d, disclosed=date(2025, 4, 2))        # same row in a later filing
    spouse = db.trade(m, "AAPL", traded=d, disclosed=date(2025, 4, 2), owner="Spouse")  # different owner: kept
    other_day = db.trade(m, "AAPL", traded=date(2025, 3, 4), disclosed=date(2025, 4, 2))  # kept
    undated_a = db.trade(m, None, traded=None, disclosed=date(2025, 3, 20), asset="Fund LP")
    undated_b = db.trade(m, None, traded=None, disclosed=date(2025, 4, 2), asset="Fund LP")  # no date: never touched
    assert count_house_duplicates(db.c) == 1
    assert remove_house_duplicates(db.c) == 1
    left = {r["id"] for r in db.execute("SELECT id FROM trades WHERE member_id = %s", (m,))}
    assert left == {orig, spouse, other_day, undated_a, undated_b}
    assert amended not in left
    assert remove_house_duplicates(db.c) == 0  # idempotent


def test_efiled_copy_kept_over_ocr(db):
    m = db.member()
    d = date(2025, 5, 1)
    ocr = db.trade(m, "MSFT", traded=d, disclosed=date(2025, 5, 10), source="ocr")
    efile = db.trade(m, "MSFT", traded=d, disclosed=date(2025, 5, 20))
    remove_house_duplicates(db.c)
    left = {r["id"] for r in db.execute("SELECT id FROM trades WHERE member_id = %s", (m,))}
    assert left == {efile}
    assert ocr not in left
