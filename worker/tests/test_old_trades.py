"""Trades from before the stored price history get no return, instead of the move from the first stored close."""
from __future__ import annotations

from datetime import date, timedelta

import pandas as pd

from floor import analytics, returns, track


def test_old_trades_get_no_stored_return(db):
    start = date(2025, 1, 1)
    db.prices("SPY", start, [100] * 10)
    db.prices("OLD", start, [50, 50, 50, 50, 60, 60, 60, 60, 60, 75])
    m = db.member()
    old = db.trade(m, "OLD", traded=date(2023, 2, 23), disclosed=date(2023, 3, 20))
    older = db.trade(m, "OLD", traded=date(2022, 3, 14), disclosed=date(2022, 4, 1))
    week = db.trade(m, "OLD", traded=start - timedelta(days=3), disclosed=start + timedelta(days=4))  # 3 days before: still fine
    returns.refresh(db.c)
    rows = {r["id"]: r for r in db.execute("SELECT id, chg_trade, chg_disc, spy_disc FROM trades WHERE member_id = %s", (m,))}
    for t in (old, older):
        assert rows[t]["chg_trade"] is None and rows[t]["chg_disc"] is None and rows[t]["spy_disc"] is None
    assert float(rows[week]["chg_trade"]) == 50.0      # 50 on Jan 1 -> 75
    assert float(rows[week]["chg_disc"]) == 25.0       # 60 on Jan 5 -> 75


def test_stale_stored_return_is_cleared(db):
    start = date(2025, 1, 1)
    db.prices("SPY", start, [100] * 5)
    db.prices("OLD", start, [10, 11, 12, 13, 20])
    m = db.member()
    t = db.trade(m, "OLD", traded=date(2023, 9, 11), disclosed=date(2023, 10, 2))
    db.execute("UPDATE trades SET chg_trade = 204.67, chg_disc = 204.67, spy_disc = 5 WHERE id = %s", (t,))
    returns.refresh(db.c)
    r = db.execute("SELECT chg_trade, chg_disc, spy_disc FROM trades WHERE id = %s", (t,)).fetchone()
    assert r["chg_trade"] is None and r["chg_disc"] is None and r["spy_disc"] is None


def _prices(days: int, start: date):
    idx = pd.date_range(pd.Timestamp(start), periods=days, freq="D")
    return pd.DataFrame({"SPY": [100.0] * days, "ABC": [10.0 + i for i in range(days)]}, index=idx)


def test_simulation_skips_trades_before_the_price_history():
    prices = _prices(40, date(2025, 1, 1))
    old = {"ticker": "ABC", "type": "buy", "trade_date": date(2023, 2, 23), "amount_low": 1001, "amount_high": 15000}
    assert analytics.simulate([old], prices) is not None
    sim = analytics.simulate([old], prices)
    assert not sim.invested.any()          # it never entered at the first stored close
    assert analytics.price_change(prices, "ABC", date(2023, 2, 23)) is None
    assert analytics.price_change(prices, "ABC", date(2025, 1, 10)) == round((49 / 19 - 1) * 100, 2)


def test_track_record_skips_buys_before_the_price_history():
    prices = _prices(200, date(2025, 1, 1))
    buys = [{"ticker": "ABC", "disclosure_date": date(2023, 3, 1)}, {"ticker": "ABC", "disclosure_date": date(2025, 1, 2)}]
    out = track.excess_returns(buys, prices, 30)
    assert [t["disclosure_date"] for t, _ in out] == [date(2025, 1, 2)]


def test_entry_index_allows_weekends_and_holidays():
    cal = pd.DatetimeIndex(["2025-01-02", "2025-01-03", "2025-01-06"])
    assert analytics.entry_index(cal, date(2025, 1, 4)) == 2
    assert analytics.entry_index(cal, date(2024, 12, 20)) is None
    assert analytics.entry_index(cal, date(2025, 1, 7)) is None
