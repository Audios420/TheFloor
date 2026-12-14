from datetime import date, timedelta

from floor import alerts, signals
from floor.db import kv_set


def reasons(db, tid):
    return set(db.execute("SELECT unusual FROM trades WHERE id = %s", (tid,)).fetchone()["unusual"] or [])


def test_unusual_flags(db):
    today = date.today()
    m = db.member()
    # Five small prior trades over the last two years set the median at ~$8K.
    for k in range(5):
        db.trade(m, "OLD", traded=today - timedelta(days=300 + k), disclosed=today - timedelta(days=280 + k), owner="Spouse",
                 asset_type="ETF")
    big = db.trade(m, "NEW", traded=today - timedelta(days=25), disclosed=today - timedelta(days=5), low=50001, high=100000)
    repeat = db.trade(m, "OLD", traded=today - timedelta(days=40), disclosed=today - timedelta(days=5), owner="Spouse",
                      asset_type="ETF")
    put = db.trade(m, "NEW", traded=today - timedelta(days=12), disclosed=today - timedelta(days=5), asset_type="Option",
                   description="Put options")
    signals.compute_unusual(db.c)
    assert reasons(db, big) == {"size", "first_position", "direct"}
    assert reasons(db, repeat) == set()
    assert reasons(db, put) == set()  # a bought put is never flagged as a buy
    # fast filer: 10 days or less
    fast = db.trade(m, "OLD", traded=today - timedelta(days=8), disclosed=today - timedelta(days=1), owner="Spouse", asset_type="ETF")
    signals.compute_unusual(db.c)
    assert reasons(db, fast) == {"fast_filer"}


def test_cluster_members_counts_others_within_30_days(db):
    d = date.today() - timedelta(days=20)
    a, b, c, far = db.member("A"), db.member("B"), db.member("C"), db.member("Far")
    db.trade(a, "CLU", traded=d, disclosed=d + timedelta(days=5))
    db.trade(b, "CLU", traded=d + timedelta(days=10), disclosed=d + timedelta(days=15))
    db.trade(far, "CLU", traded=d - timedelta(days=60), disclosed=d - timedelta(days=50))
    db.trade(b, "CLU", traded=d + timedelta(days=12), asset_type="Option", description="Put options", disclosed=d + timedelta(days=15))
    assert signals.cluster_members(db.c, "CLU", d + timedelta(days=12), c) == 2


def test_cluster_alert_fires_once(db):
    uid = db.execute("INSERT INTO users (username) VALUES ('tester') RETURNING id").fetchone()["id"]
    db.execute("INSERT INTO alert_rules (user_id, rule, enabled) VALUES (%s, 'cluster', true)", (uid,))
    db.execute("INSERT INTO alert_settings (user_id) VALUES (%s)", (uid,))
    today = date.today()
    a, b, c, d = (db.member(n) for n in "ABCD")
    db.trade(a, "CLX", traded=today - timedelta(days=9), disclosed=today - timedelta(days=3))
    db.trade(b, "CLX", traded=today - timedelta(days=8), disclosed=today - timedelta(days=3))
    kv_set(db.c, "alerts_last_trade_id", db.execute("SELECT max(id) AS m FROM trades").fetchone()["m"])
    db.trade(c, "CLX", traded=today - timedelta(days=7), disclosed=today - timedelta(days=2))
    db.trade(d, "CLX", traded=today - timedelta(days=6), disclosed=today - timedelta(days=2))
    alerts.generate(db.c)
    n = db.execute("SELECT count(*) AS n FROM notifications WHERE user_id = %s AND kind = 'cluster'", (uid,)).fetchone()["n"]
    assert n == 1


def test_committee_reason(db):
    today = date.today()
    m = db.member()
    db.execute("INSERT INTO committees (id, name, chamber, sectors) VALUES ('TSTX', 'Armed Services', 'house', '{Defense}')")
    db.execute("INSERT INTO member_committees (member_id, committee_id) VALUES (%s, 'TSTX')", (m,))
    db.execute("INSERT INTO securities (ticker, name, sector) VALUES ('DEFX', 'Defense Co', 'Defense') ON CONFLICT DO NOTHING")
    t = db.trade(m, "DEFX", traded=today - timedelta(days=30), disclosed=today - timedelta(days=3), owner="Spouse")
    signals.compute_unusual(db.c)
    assert "committee" in reasons(db, t)
