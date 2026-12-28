"""Buys filed long after the trade get no Floor Score and set off no buy-signal alerts; "cluster" needs the trade inside
the cluster's own dates (floor/score.py, the same rules as web/lib/v2/scoreCore.ts)."""
from datetime import date, timedelta

from floor import alerts
from floor.db import kv_set
from floor.score import MAX_LAG_DAYS, Scorer


def _cluster(db, ticker, start):
    """Three members buying `ticker` within 30 days, the last disclosed recently."""
    today = date.today()
    for i in range(3):
        m = db.member(f"Cluster {ticker} {i}")
        db.trade(m, ticker, traded=start + timedelta(days=i * 5), disclosed=today - timedelta(days=3))


def test_late_filed_buy_gets_no_score_and_old_trade_no_cluster(db):
    today = date.today()
    _cluster(db, "CLU", today - timedelta(days=40))
    s = Scorer(db.c)
    m = db.member("Late Filer")
    base = {"member_id": m, "ticker": "CLU", "type": "buy", "option_kind": None, "unusual": None, "committee_hit": False, "chg_disc": None}
    # In the cluster's dates: scored, with the cluster reason.
    assert s.score({**base, "trade_date": today - timedelta(days=35), "disclosure_date": today - timedelta(days=5)}) == (50, ["cluster"])
    # Same ticker, traded long before the cluster but filed within 90 days: scored, no cluster.
    assert s.score({**base, "trade_date": today - timedelta(days=150), "disclosure_date": today - timedelta(days=70)}) == (28, [])
    # Filed years late, like the 2019 trade disclosed this month: no score at all.
    assert s.score({**base, "trade_date": date(2019, 8, 1), "disclosure_date": today}) == (None, [])
    assert s.score({**base, "trade_date": today - timedelta(days=MAX_LAG_DAYS), "disclosure_date": today})[0] is not None


def test_late_filed_buy_sets_off_no_buy_signal_alerts(db):
    uid = db.execute("INSERT INTO users (username) VALUES ('late-test') RETURNING id").fetchone()["id"]
    for r, th in (("high_score", 30), ("cluster", None), ("late_filing", 45)):
        db.execute("INSERT INTO alert_rules (user_id, rule, enabled, threshold) VALUES (%s,%s,true,%s)", (uid, r, th))
    today = date.today()
    m = db.member("Old Buyer")
    bookmark = db.trade(m, "OLD", traded=today - timedelta(days=400), disclosed=today - timedelta(days=380))
    kv_set(db.c, "alerts_last_trade_id", bookmark)
    # Three years-old buys in one stock, all disclosed today: a "cluster" in 2023, with big-sounding signals.
    for i in range(3):
        o = db.member(f"Old cluster {i}")
        t = db.trade(o, "LATE", traded=date(2023, 3, 1) + timedelta(days=i), disclosed=today, low=1000001, high=5000000)
        db.execute("UPDATE trades SET unusual = '{size,direct,first_position}' WHERE id = %s", (t,))
    alerts.generate(db.c)
    kinds = {r["kind"] for r in db.execute("SELECT kind FROM notifications WHERE user_id = %s", (uid,))}
    assert "high_score" not in kinds and "cluster" not in kinds
    assert "late_filing" in kinds  # still shown, as a late filing
