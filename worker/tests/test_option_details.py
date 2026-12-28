from datetime import date

from floor import options


def test_strike_and_expiry():
    t = date(2025, 1, 10)
    assert options.parse_strike("Put option, strike price $215, exp. Feb. 21, 2025.") == 215
    assert options.parse_expiry("Put option, strike price $215, exp. Feb. 21, 2025.", t) == date(2025, 2, 21)
    assert options.parse_strike("Purchased 20 call options with a strike price of $1,100.50") == 1100.5
    assert options.parse_expiry("an expiration date of 1/17/2025", t) == date(2025, 1, 17)
    assert options.parse_expiry("expiring 6/20", t) == date(2025, 6, 20)
    assert options.parse_expiry("expires 1/3", date(2025, 12, 20)) == date(2026, 1, 3)  # year rolls over
    assert options.parse_expiry("Expiration: 2025-03-21", t) == date(2025, 3, 21)
    assert options.parse_strike("NVDA $120 Call") == 120
    assert options.parse_strike("Bought 5 call options") is None
    assert options.parse_expiry("Bought 5 call options", t) is None
    assert options.parse_expiry("exp 13/45/2025", t) is None  # not a date


def test_refresh_in_db(db):
    m = db.member()
    tid = db.trade(m, "AVGO", traded=date(2025, 1, 10), disclosed=date(2025, 1, 20), asset_type="Option",
                   description="Call options, strike $215, expiring 2/21/2025")
    stock = db.trade(m, "AAPL", traded=date(2025, 1, 10), disclosed=date(2025, 1, 20))
    assert options.refresh(db.c) >= 1
    r = db.execute("SELECT option_strike, option_expiry FROM trades WHERE id = %s", (tid,)).fetchone()
    assert float(r["option_strike"]) == 215 and r["option_expiry"] == date(2025, 2, 21)
    assert db.execute("SELECT option_strike FROM trades WHERE id = %s", (stock,)).fetchone()["option_strike"] is None
    assert options.refresh(db.c) == 0  # nothing changes the second time
