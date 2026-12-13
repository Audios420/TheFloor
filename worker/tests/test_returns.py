from datetime import date

from floor import returns


def test_stored_moves_from_trade_and_disclosure_dates(db):
    start = date(2025, 1, 1)
    db.prices("SPY", start, [100, 100, 100, 110, 110, 121])
    db.prices("ABC", start, [50, 50, 60, 75, 75, 90])
    m = db.member()
    t = db.trade(m, "ABC", traded=date(2025, 1, 1), disclosed=date(2025, 1, 3))
    none = db.trade(m, None, traded=date(2025, 1, 1), disclosed=date(2025, 1, 3), asset="Private LLC")
    returns.refresh(db.c)
    r = db.execute("SELECT chg_trade, chg_disc, spy_disc FROM trades WHERE id = %s", (t,)).fetchone()
    assert float(r["chg_trade"]) == 80.0      # 50 -> 90
    assert float(r["chg_disc"]) == 50.0       # 60 on the disclosure date -> 90
    assert float(r["spy_disc"]) == 21.0       # 100 -> 121
    r = db.execute("SELECT chg_trade, chg_disc FROM trades WHERE id = %s", (none,)).fetchone()
    assert r["chg_trade"] is None and r["chg_disc"] is None


def test_disclosure_on_weekend_uses_next_close(db):
    db.execute("INSERT INTO prices (ticker, d, close) VALUES ('SPY','2025-01-03',100),('SPY','2025-01-06',100),"
               "('XYZ','2025-01-03',10),('XYZ','2025-01-06',20),('XYZ','2025-01-07',30)")
    db.execute("INSERT INTO prices (ticker, d, close) VALUES ('SPY','2025-01-07',100)")
    m = db.member()
    t = db.trade(m, "XYZ", traded=date(2025, 1, 3), disclosed=date(2025, 1, 4))  # a Saturday
    returns.refresh(db.c)
    r = db.execute("SELECT chg_disc, spy_disc FROM trades WHERE id = %s", (t,)).fetchone()
    assert float(r["chg_disc"]) == 50.0       # Monday's 20 -> 30
    assert float(r["spy_disc"]) == 0.0


def test_member_stats_store_disclosure_date_returns(db):
    from datetime import timedelta

    from floor.analytics import compute_member_stats

    today = date.today()
    start = today - timedelta(days=200)
    n = 201
    db.prices("SPY", start, [100.0] * n)
    # Flat for 100 days, then doubles: the member bought before the jump, the disclosure came after it.
    db.prices("JMP", start, [10.0] * 100 + [20.0] * (n - 100))
    m = db.member()
    db.trade(m, "JMP", traded=start + timedelta(days=50), disclosed=start + timedelta(days=120))
    compute_member_stats(db.c)
    r = db.execute("SELECT est_return, est_return_disc FROM member_stats WHERE member_id = %s AND period = '1Y'", (m,)).fetchone()
    assert round(r["est_return"]) == 100
    assert round(r["est_return_disc"]) == 0
