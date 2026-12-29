from datetime import date, timedelta

from floor import alerts
from floor.db import kv_set
from floor.flagstore import replace_flags
from floor.score import Scorer


def owner(db):
    uid = db.execute("INSERT INTO users (username) VALUES ('alert-test') ON CONFLICT (username) DO UPDATE SET username = EXCLUDED.username RETURNING id").fetchone()["id"]
    db.execute("DELETE FROM alert_rules WHERE user_id = %s", (uid,))
    return uid


def rule(db, uid, name, threshold=None):
    db.execute("INSERT INTO alert_rules (user_id, rule, enabled, threshold) VALUES (%s, %s, true, %s)", (uid, name, threshold))


def test_scorer_matches_web_rules(db):
    m = db.member()
    s = Scorer(db.c)
    base = {"member_id": m, "ticker": "ZZZ", "type": "buy", "option_kind": None, "unusual": None, "committee_hit": False, "chg_disc": None}
    assert s.score(base) == (28, [])
    assert s.score({**base, "unusual": ["size", "direct"], "committee_hit": True}) == (56, ["committee", "direct", "size"])
    assert s.score({**base, "chg_disc": 20}) == (16, ["ran_up"])
    assert s.score({**base, "type": "sell"}) == (None, [])
    assert s.score({**base, "option_kind": "put"}) == (None, [])


def test_high_score_and_watch_exit(db):
    uid = owner(db)
    rule(db, uid, "high_score", 50)
    rule(db, uid, "watch_exit")
    db.execute("INSERT INTO ticker_watches (user_id, ticker) VALUES (%s, 'WAT')", (uid,))
    today = date.today()
    a, b = db.member("Seller A"), db.member("Seller B")
    old = db.trade(a, "OLD", traded=today - timedelta(days=400), disclosed=today - timedelta(days=380))
    kv_set(db.c, "alerts_last_trade_id", old)  # alerts only look at trades added after the bookmark
    db.trade(a, "WAT", type_="sell", traded=today - timedelta(days=10), disclosed=today - timedelta(days=2))
    db.trade(b, "WAT", type_="sell", traded=today - timedelta(days=8), disclosed=today - timedelta(days=1))
    big = db.trade(a, "BIG", traded=today - timedelta(days=5), disclosed=today - timedelta(days=1), low=1000001, high=5000000)
    db.execute("UPDATE trades SET unusual = '{size,direct,first_position}' WHERE id = %s", (big,))
    alerts.generate(db.c)
    kinds = [r["kind"] for r in db.execute("SELECT kind FROM notifications WHERE user_id = %s ORDER BY id", (uid,))]
    assert kinds.count("watch_exit") == 1   # one alert for the ticker, not one per sale
    assert "high_score" in kinds              # 28 + 10 + 8 + 8 = 54, at or above 50


def test_flag_alerts_only_new_flags(db):
    uid = owner(db)
    rule(db, uid, "flag_election")
    today = date.today()
    m = db.member()
    t1 = db.trade(m, "AAA", traded=today - timedelta(days=60), disclosed=today - timedelta(days=3))
    t2 = db.trade(m, "BBB", traded=today - timedelta(days=60), disclosed=today - timedelta(days=3))
    detail = {"election": "2026-11-03", "lag": 57, "usual": 20, "late": True}
    replace_flags(db.c, "held_past_election", {t1: detail})
    assert alerts.flag_alerts(db.c) == 0      # first run only sets the bookmark
    db.execute("UPDATE kv SET value = to_jsonb((now() - interval '1 minute')::text) WHERE key = 'flag_alerts_at'")
    db.execute("UPDATE trade_flags SET computed_at = now() - interval '1 hour' WHERE trade_id = %s", (t1,))
    replace_flags(db.c, "held_past_election", {t1: detail, t2: detail})  # t1 is kept, t2 is new
    alerts.flag_alerts(db.c)  # other users (the owner from migrate) may get it too; check this user's
    n = db.execute("SELECT trade_id, body FROM notifications WHERE user_id = %s AND kind = 'flag_election'", (uid,)).fetchall()
    assert [r["trade_id"] for r in n] == [t2] and "not proof" in n[0]["body"]


def test_replace_flags_keeps_first_seen(db):
    m = db.member()
    t = db.trade(m, "AAA", traded=date(2026, 1, 1), disclosed=date(2026, 1, 10))
    replace_flags(db.c, "held_past_election", {t: {"x": 1}})
    db.execute("UPDATE trade_flags SET computed_at = '2026-01-01' WHERE trade_id = %s", (t,))
    replace_flags(db.c, "held_past_election", {t: {"x": 2}})
    r = db.execute("SELECT detail, computed_at FROM trade_flags WHERE trade_id = %s", (t,)).fetchone()
    assert r["detail"] == {"x": 2} and r["computed_at"].year == 2026 and r["computed_at"].month == 1
    replace_flags(db.c, "held_past_election", {})
    assert not db.execute("SELECT 1 FROM trade_flags WHERE trade_id = %s", (t,)).fetchone()


def test_billions_are_written_with_b():
    """The same cases as web/tests/format.test.mjs."""
    for n, want in ((13962607042, "$14B"), (6787481998, "$6.8B"), (10**9, "$1B"), (999_950_000, "$1B"), (999_500_000, "$1B"),
                    (9_960_000_000, "$10B"), (999_400_000, "$999M"), (290197623, "$290M"), (5_000_000, "$5M"), (1_500_000, "$1.5M"),
                    (15000, "$15K")):
        assert alerts.short_money(n) == want, n
    assert alerts.amount_text(1_000_000, 5_000_000) == "$1M–$5M"
    assert alerts.amount_text(50_000_001, None) == "over $50M"
