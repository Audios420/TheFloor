from datetime import date, timedelta

from floor import returns
from floor.analytics import simulate, load_prices


def kind(db, tid):
    return db.execute("SELECT option_kind FROM trades WHERE id = %s", (tid,)).fetchone()["option_kind"]


def test_option_kind_from_asset_type_and_text(db):
    m = db.member()
    d = date(2025, 1, 2)
    put = db.trade(m, "AVGO", traded=d, disclosed=d, asset_type="Option", description="Put option, strike price $215, exp. Feb. 21, 2025.")
    call = db.trade(m, "NVDA", traded=d, disclosed=d, asset_type="Option", description="Purchased 10 call options, strike $120")
    unknown = db.trade(m, "AAPL", traded=d, disclosed=d, asset_type="Option")
    # Typed as stock but the description says options (seen on some House filings).
    text = db.trade(m, "MSFT", traded=d, disclosed=d, asset_type="Stock", description="Bought 5 call options expiring 6/20")
    stock = db.trade(m, "AAPL", traded=d, disclosed=d, asset_type="Stock", description="Shares bought; Calloway trust")
    assert [kind(db, x) for x in (put, call, unknown, text, stock)] == ["put", "call", "option", "call", None]


def test_options_left_out_of_returns_and_simulation(db):
    start = date.today() - timedelta(days=30)
    db.prices("SPY", start, [100.0] * 31)
    db.prices("ABC", start, [10.0] * 10 + [5.0] * 21)
    m = db.member()
    put = db.trade(m, "ABC", traded=start, disclosed=start + timedelta(days=2), asset_type="Option",
                   description="Put options, strike $10")
    returns.refresh(db.c)
    r = db.execute("SELECT chg_trade, chg_disc FROM trades WHERE id = %s", (put,)).fetchone()
    assert r["chg_trade"] is None and r["chg_disc"] is None
    trades = db.execute("SELECT * FROM trades WHERE member_id = %s", (m,)).fetchall()
    sim = simulate(trades, load_prices(db.c, ["ABC"], start))
    assert not sim.invested.any()  # the bought put never becomes a share position
