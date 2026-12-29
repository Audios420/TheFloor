"""Paper trading splits and dividends (floor/paper.py): applied once, to the shares held before the ex-date."""
from __future__ import annotations

from datetime import date, datetime, timezone
from decimal import Decimal

from floor import paper


def _account(db, cash="10000.00", started="2026-09-01"):
    uid = db.c.execute("INSERT INTO users (username) VALUES ('paper-' || md5(random()::text)) RETURNING id").fetchone()["id"]
    return db.c.execute("""INSERT INTO paper_accounts (user_id, name, starting_cash, cash, started_at)
                           VALUES (%s, 't', %s, %s, %s) RETURNING id""", (uid, cash, cash, started + "T15:00:00Z")).fetchone()["id"]


def _order(db, a, ticker, side, shares, price, when, price_at=None):
    amt = (Decimal(shares) * Decimal(str(price))).quantize(Decimal("0.01"))
    db.c.execute("""INSERT INTO paper_orders (account_id, ticker, side, shares, price, amount, price_source, created_at, price_at)
                    VALUES (%s, %s, %s, %s, %s, %s, 'test', %s, %s)""", (a, ticker, side, shares, price, amt, when + "T15:00:00Z", price_at))
    if side == "buy":
        db.c.execute("""INSERT INTO paper_positions (account_id, ticker, shares, cost) VALUES (%s, %s, %s, %s)
                        ON CONFLICT (account_id, ticker) DO UPDATE SET shares = paper_positions.shares + EXCLUDED.shares,
                        cost = paper_positions.cost + EXCLUDED.cost""", (a, ticker, shares, amt))
    else:
        db.c.execute("DELETE FROM paper_positions WHERE shares = %s AND account_id = %s AND ticker = %s", (shares, a, ticker))
        db.c.execute("""UPDATE paper_positions SET cost = cost - round(cost * %s / shares, 2), shares = shares - %s
                        WHERE account_id = %s AND ticker = %s""", (shares, shares, a, ticker))


def _state(db, a, t):
    cash = db.c.execute("SELECT cash FROM paper_accounts WHERE id = %s", (a,)).fetchone()["cash"]
    p = db.c.execute("SELECT shares, cost FROM paper_positions WHERE account_id = %s AND ticker = %s", (a, t)).fetchone()
    return cash, (p and (p["shares"], p["cost"]))


def test_dividend_pays_shares_held_before_ex_date_once(db):
    a = _account(db)
    _order(db, a, "KO", "buy", 100, 60, "2026-10-01")
    _order(db, a, "KO", "buy", 50, 61, "2026-11-14")  # bought on the ex-date: no dividend for these
    divs = [(date(2026, 11, 14), Decimal("0.51"))]
    assert paper.apply_for_ticker(db.c, "KO", divs, [], {}, today=date(2026, 12, 1)) == 1
    assert paper.apply_for_ticker(db.c, "KO", divs, [], {}, today=date(2026, 12, 1)) == 0
    cash, _ = _state(db, a, "KO")
    assert cash == Decimal("10051.00")
    ev = db.c.execute("SELECT shares, cash FROM paper_events WHERE account_id = %s", (a,)).fetchone()
    assert (ev["shares"], ev["cash"]) == (Decimal(100), Decimal("51.00"))


def test_split_multiplies_shares_and_keeps_cost(db):
    a = _account(db)
    _order(db, a, "NVDA", "buy", 10, 1000, "2026-10-01")
    paper.apply_for_ticker(db.c, "NVDA", [], [(date(2026, 10, 20), Decimal(10))], {}, today=date(2026, 12, 1))
    _, pos = _state(db, a, "NVDA")
    assert pos == (Decimal(100), Decimal("10000.00"))


def test_reverse_split_pays_the_fraction_in_cash(db):
    a = _account(db, cash="1000.00")
    _order(db, a, "XYZ", "buy", 15, 2, "2026-10-01")  # $30, cash now 970 (the fixture doesn't move cash)
    paper.apply_for_ticker(db.c, "XYZ", [], [(date(2026, 10, 20), Decimal("0.1"))], {date(2026, 10, 20): 21.0}, today=date(2026, 12, 1))
    cash, pos = _state(db, a, "XYZ")
    assert pos == (Decimal(1), Decimal("20.00"))  # 1.5 shares -> 1; the half share is paid out and takes a third of the cost
    assert cash == Decimal("1010.50")  # 0.5 x $21


def test_events_before_the_account_started_dont_apply(db):
    a = _account(db, started="2026-11-01")
    _order(db, a, "KO", "buy", 10, 60, "2026-11-02")
    assert paper.apply_for_ticker(db.c, "KO", [(date(2026, 10, 15), Decimal("0.5"))], [], {}, today=date(2026, 12, 1)) == 0


def test_split_then_dividend_counts_the_new_shares(db):
    a = _account(db)
    _order(db, a, "ABC", "buy", 10, 100, "2026-10-01")
    _order(db, a, "ABC", "sell", 5, 55, "2026-10-25")  # after the split, in new shares
    applied = paper.apply_for_ticker(db.c, "ABC", [(date(2026, 11, 10), Decimal("0.25"))], [(date(2026, 10, 20), Decimal(2))], {}, today=date(2026, 12, 1))
    assert applied == 2
    cash, pos = _state(db, a, "ABC")
    assert pos[0] == Decimal(15)
    assert cash == Decimal("10003.75")  # 15 shares x $0.25


def test_parse_events():
    t = int(datetime(2026, 11, 14, 14, 30, tzinfo=timezone.utc).timestamp())
    payload = {"chart": {"result": [{"timestamp": [t], "indicators": {"quote": [{"close": [61.5]}]},
                                     "events": {"dividends": {str(t): {"amount": 0.51, "date": t}},
                                                "splits": {str(t): {"numerator": 3, "denominator": 2, "date": t}}}}]}}
    divs, splits, closes = paper.parse_events(payload)
    assert divs == [(date(2026, 11, 14), Decimal("0.51"))]
    assert splits == [(date(2026, 11, 14), Decimal("1.5"))]
    assert closes == {date(2026, 11, 14): 61.5}


def test_one_for_three_split_keeps_every_whole_share(db):
    a = _account(db)
    _order(db, a, "THR", "buy", 30, 2, "2026-10-01")
    third = Decimal(1) / Decimal(3)
    paper.apply_for_ticker(db.c, "THR", [(date(2026, 11, 10), Decimal("1"))], [(date(2026, 10, 20), third)], {date(2026, 10, 20): 6.0}, today=date(2026, 12, 1))
    cash, pos = _state(db, a, "THR")
    assert pos == (Decimal(10), Decimal("60.00"))
    assert cash == Decimal("10010.00")  # the later dividend counts 10 shares, not 9


def test_order_before_the_open_on_the_ex_date_counts_as_the_day_before(db):
    """It filled at the previous close: old shares, dividend still in the price. The account opened that morning too."""
    a = _account(db, started="2026-10-20")
    _order(db, a, "PRE", "buy", 10, 1000, "2026-10-20", price_at="2026-10-19T20:00:00Z")
    ex = date(2026, 10, 20)
    assert paper.apply_for_ticker(db.c, "PRE", [(ex, Decimal("1"))], [(ex, Decimal(10))], {ex: 100.0}, today=ex) == 2
    cash, pos = _state(db, a, "PRE")
    assert pos == (Decimal(100), Decimal("10000.00"))
    assert cash == Decimal("10010.00")


def test_old_shares_sold_after_a_reverse_split_are_taken_back(db):
    a = _account(db, cash="10000.00")
    _order(db, a, "REV", "buy", 100, 2, "2026-10-01")
    _order(db, a, "REV", "sell", 100, 20, "2026-10-20")  # really 10 new shares: 90 never existed
    ex = date(2026, 10, 20)
    paper.apply_for_ticker(db.c, "REV", [], [(ex, Decimal("0.1"))], {ex: 20.0}, today=ex)
    cash, pos = _state(db, a, "REV")
    assert pos is None
    assert cash == Decimal("8200.00")  # 90 x $20 back


def test_a_fraction_waits_for_that_days_price(db):
    a = _account(db)
    _order(db, a, "WAI", "buy", 15, 2, "2026-10-01")
    ex = date(2026, 10, 20)
    assert paper.apply_for_ticker(db.c, "WAI", [], [(ex, Decimal("0.1"))], {}, today=ex) == 0
    assert paper.apply_for_ticker(db.c, "WAI", [], [(ex, Decimal("0.1"))], {ex: 21.0}, today=ex) == 1
