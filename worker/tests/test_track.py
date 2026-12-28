from datetime import date, timedelta

import numpy as np
import pandas as pd
import pytest

from floor.analytics import entry_index
from floor.signals import top_trader_ids
from floor.track import (HORIZONS, MEASURED, MIN_RANKED, TOO_OLD, UNPRICED, WAITING, Grid, classify,
                         compute_track_records, excess_returns, shrunk, summarize)


def frame(start: date, cols: dict[str, list[float]]) -> pd.DataFrame:
    n = len(next(iter(cols.values())))
    idx = pd.to_datetime([start + timedelta(days=i) for i in range(n)])
    return pd.DataFrame(cols, index=idx)


def test_excess_is_measured_from_disclosure_and_net_of_spy():
    start = date(2025, 1, 1)
    # Stock jumps before disclosure (day 5), then gains 10% more; SPY gains 5% after disclosure.
    stock = [100] * 5 + [200] * 10 + [220] * 40
    spy = [100] * 15 + [105] * 40
    px = frame(start, {"SPY": spy, "ABC": stock})
    t = {"ticker": "ABC", "disclosure_date": start + timedelta(days=10)}
    [(_, x)] = excess_returns([t], px, 30)
    assert x == pytest.approx(10 - 5)  # 200 -> 220 vs SPY 100 -> 105; the pre-disclosure jump doesn't count


def test_horizon_not_elapsed_is_skipped():
    start = date(2025, 1, 1)
    px = frame(start, {"SPY": [100.0] * 40, "ABC": [10.0] * 40})
    t = {"ticker": "ABC", "disclosure_date": start + timedelta(days=20)}
    assert excess_returns([t], px, 30) == []
    assert len(excess_returns([t], px, 15)) == 1


def test_exit_uses_last_close_on_or_before_horizon():
    # Calendar with a gap: the exit day falls in it, so the close before it is used.
    idx = pd.to_datetime(["2025-01-01", "2025-01-02", "2025-01-20", "2025-02-10"])
    px = pd.DataFrame({"SPY": [100, 100, 100, 100], "ABC": [10, 10, 12, 30]}, index=idx)
    [(_, x)] = excess_returns([{"ticker": "ABC", "disclosure_date": date(2025, 1, 1)}], px, 30)
    assert x == pytest.approx(20)


def test_shrinkage_pulls_small_samples_toward_zero():
    assert shrunk(10.0, 10) == pytest.approx(5.0)
    assert shrunk(10.0, 90) == pytest.approx(9.0)
    s = summarize([5.0, -1.0, 2.0])
    assert s["n"] == 3 and s["hits"] == 2 and s["mean_excess"] == pytest.approx(2.0)
    assert s["shrunk"] == pytest.approx(2.0 * 3 / 13)


def test_compute_track_records(db):
    today = date.today()
    start = today - timedelta(days=200)
    db.prices("SPY", start, [100.0] * 201)
    db.prices("UP", start, [10.0 + i * 0.1 for i in range(201)])
    m = db.member()
    for k in range(MIN_RANKED):
        db.trade(m, "UP", traded=start + timedelta(days=k), disclosed=start + timedelta(days=k + 5))
    db.trade(m, "UP", type_="buy", traded=start, disclosed=start + timedelta(days=5), asset_type="Option",
             description="Put options")  # ignored
    compute_track_records(db.c)
    rows = {r["horizon"]: r for r in db.execute("SELECT * FROM member_track_record WHERE member_id = %s", (m,))}
    assert rows[90]["n"] == MIN_RANKED and rows[90]["hits"] == MIN_RANKED
    assert rows[90]["mean_excess"] > 0 and rows[90]["shrunk"] == pytest.approx(rows[90]["mean_excess"] / 2)


def reference_excess(buys, prices, horizon, key="disclosure_date"):
    """The plain one-buy-at-a-time rule, to check the vectorised one against."""
    cal, out = prices.index, []
    for i, t in enumerate(buys):
        tk, d = t["ticker"], t[key]
        if tk not in prices or d is None or pd.Timestamp(d + timedelta(days=horizon)) > cal[-1]:
            continue
        i0 = entry_index(cal, d)
        i1 = int(cal.searchsorted(pd.Timestamp(d + timedelta(days=horizon)), side="right")) - 1
        if i0 is None or i1 <= i0:
            continue
        p0, p1 = prices[tk].iloc[i0], prices[tk].iloc[i1]
        s0, s1 = prices["SPY"].iloc[i0], prices["SPY"].iloc[i1]
        if not (p0 > 0) or np.isnan(p1):
            continue
        out.append((i, (p1 / p0 - s1 / s0) * 100))
    return out


@pytest.mark.parametrize("horizon", HORIZONS)
def test_same_results_as_the_one_at_a_time_rule(horizon):
    rng = np.random.default_rng(7)
    idx = pd.bdate_range("2024-01-01", periods=300)
    px = pd.DataFrame(100 * np.exp(np.cumsum(rng.normal(0, 0.02, (300, 4)), axis=0)), index=idx, columns=["SPY", "A", "B", "LATE"])
    px.loc[px.index[:120], "LATE"] = np.nan   # listed later
    buys = [{"ticker": ["A", "B", "LATE", "NONE"][int(rng.integers(4))],
             "disclosure_date": None if k % 50 == 0 else date(2023, 11, 1) + timedelta(days=int(rng.integers(520)))} for k in range(600)]
    got = excess_returns(buys, px, horizon)
    want = reference_excess(buys, px, horizon)
    assert len(want) > 50
    assert [id(t) for t, _ in got] == [id(buys[i]) for i, _ in want]
    assert [x for _, x in got] == [x for _, x in want]


def test_each_buy_gets_one_state():
    start = date(2025, 1, 1)
    px = frame(start, {"SPY": [100.0] * 60, "ABC": [10.0] * 60, "NEW": [float("nan")] * 50 + [5.0] * 10, "GONE": [float("nan")] * 60})
    last = start + timedelta(days=59)
    cases = [
        ("ABC", start, MEASURED),
        ("ABC", last - timedelta(days=30), MEASURED),              # elapsed exactly on the last close
        ("ABC", last - timedelta(days=29), WAITING),
        ("ABC", last + timedelta(days=5), WAITING),                # after the last stored close
        ("NEW", last + timedelta(days=5), WAITING),
        ("ABC", start - timedelta(days=7), MEASURED),              # within the entry gap
        ("ABC", start - timedelta(days=8), TOO_OLD),
        ("NEW", start + timedelta(days=5), UNPRICED),              # not listed yet at the entry
        ("NEW", last - timedelta(days=25), UNPRICED),              # same, though its horizon hasn't elapsed
        ("GONE", last + timedelta(days=5), UNPRICED),              # a column without a single close
        ("NONE", last, UNPRICED),
        ("NONE", last + timedelta(days=5), UNPRICED),
        ("ABC", None, UNPRICED),
    ]
    for key in ("disclosure_date", "trade_date"):
        o = classify([{"ticker": tk, key: d} for tk, d, _ in cases], Grid(px), 30, key)
        assert o.state.tolist() == [s for _, _, s in cases]
    empty = classify([{"ticker": "ABC", "trade_date": start}], Grid(pd.DataFrame()), 30, "trade_date")
    assert empty.state.tolist() == [UNPRICED]


def records(db, table: str, member_id: int) -> dict:
    return {r["horizon"]: r for r in db.execute(f"SELECT * FROM {table} WHERE member_id = %s", (member_id,))}


def test_many_old_buys_all_disclosed_last_week(db):
    # Years of trades reported at once, 6 days before the last close.
    last = date(2026, 12, 28)
    first = date(2024, 1, 1)
    days = (last - first).days + 1
    db.prices("SPY", first, [100.0 + i * 0.01 for i in range(days)])
    db.prices("UP", first, [10.0 + i * 0.1 for i in range(days)])
    m = db.member("Bulk Filer")
    disclosed = last - timedelta(days=6)
    for k in range(5):
        db.trade(m, "UP", traded=date(2022, 3, 1) + timedelta(days=90 * k), disclosed=disclosed)   # before the history
    for k in range(20):
        db.trade(m, "UP", traded=date(2024, 2, 1) + timedelta(days=30 * k), disclosed=disclosed)
    db.trade(m, "UP", traded=last - timedelta(days=40), disclosed=disclosed)                       # only 30 days elapsed
    db.trade(m, "NOPRICE", traded=date(2025, 1, 6), disclosed=disclosed)
    db.trade(m, "UP", traded=date(2025, 1, 6), disclosed=disclosed, asset_type="Option", description="Call options")  # ignored
    assert compute_track_records(db.c) >= 1

    copy, own = records(db, "member_track_record", m), records(db, "member_own_record", m)
    assert set(copy) == set(own) == set(HORIZONS)
    for h in HORIZONS:
        r = copy[h]
        assert (r["n"], r["hits"], r["mean_excess"], r["shrunk"]) == (0, 0, None, None)
        assert (r["waiting"], r["unpriced"], r["too_old"]) == (26, 1, 0)
        assert r["next_due"] == r["grade_due"] == disclosed + timedelta(days=h)
        assert r["latest_buy"] == disclosed
        o = own[h]
        assert (o["too_old"], o["unpriced"]) == (5, 1)
        assert (o["n"], o["waiting"]) == ((21, 0) if h == 30 else (20, 1))
        assert o["next_due"] == (None if h == 30 else last + timedelta(days=h - 40))
        assert o["hits"] == o["n"] and o["mean_stock"] > o["mean_spy"] > 0
        assert o["mean_excess"] == pytest.approx(o["mean_stock"] - o["mean_spy"])


def test_grade_due_is_when_the_tenth_buy_is_measured(db):
    last = date(2026, 6, 30)
    first = last - timedelta(days=100)
    db.prices("SPY", first, [100.0] * 101)
    db.prices("ABC", first, [10.0] * 101)
    spread, few, after = db.member("Spread Out"), db.member("Too Few"), db.member("After Close")
    for k in range(4):                                       # measured at 30 days
        db.trade(spread, "ABC", traded=first, disclosed=first + timedelta(days=k))
    dates = [last - timedelta(days=2 * k) for k in range(8)]  # waiting, newest first
    for d in dates:
        db.trade(spread, "ABC", traded=first, disclosed=d)
    for d in dates[:5]:
        db.trade(few, "ABC", traded=first, disclosed=d)
    db.trade(after, "ABC", traded=last, disclosed=last + timedelta(days=3))
    compute_track_records(db.c)

    r = records(db, "member_track_record", spread)[30]
    assert (r["n"], r["waiting"]) == (4, 8)
    assert r["next_due"] == min(dates) + timedelta(days=30)
    assert r["grade_due"] == sorted(dates)[5] + timedelta(days=30)   # 4 measured + the 6th waiting one = 10
    r = records(db, "member_track_record", few)[30]
    assert r["waiting"] == 5 and r["next_due"] is not None and r["grade_due"] is None
    r = records(db, "member_track_record", after)[30]
    assert (r["n"], r["waiting"], r["unpriced"]) == (0, 1, 0) and r["next_due"] == last + timedelta(days=33)


def test_own_record_never_reaches_the_top_trader_signal(db):
    last = date(2026, 6, 30)
    first = last - timedelta(days=200)
    db.prices("SPY", first, [100.0] * 201)
    db.prices("JUMP", first, [10.0] * 20 + [50.0] * 181)
    db.prices("SLOW", first, [10.0 + i * 0.01 for i in range(201)])
    db.prices("FLAT", first, [10.0] * 201)
    great, ranked, lower = db.member("Great Own Record"), db.member("Ranked"), db.member("Ranked Lower")
    for k in range(MIN_RANKED + 2):
        db.trade(great, "JUMP", traded=first + timedelta(days=k), disclosed=last - timedelta(days=5))
        for x, tk in ((ranked, "SLOW"), (lower, "FLAT")):
            db.trade(x, tk, traded=first + timedelta(days=k), disclosed=first + timedelta(days=k + 10))
    compute_track_records(db.c)
    own = records(db, "member_own_record", great)[90]
    assert own["n"] == MIN_RANKED + 2 and own["mean_excess"] > 300
    assert records(db, "member_track_record", ranked)[90]["grade_due"] is None    # already has enough
    before = top_trader_ids(db.c)
    assert before == {ranked}
    db.execute("DELETE FROM member_own_record")
    assert top_trader_ids(db.c) == before


def test_records_are_emptied_without_buys_and_go_with_the_member(db):
    db.prices("SPY", date(2026, 1, 1), [100.0] * 5)
    m, gone = db.member(), db.member("Gone")
    for x in (m, gone):
        db.trade(x, "NOPRICE", traded=date(2026, 1, 1), disclosed=date(2026, 1, 2))
    compute_track_records(db.c)
    assert len(records(db, "member_own_record", m)) == 3
    db.execute("DELETE FROM trades WHERE member_id = %s", (gone,))
    db.execute("DELETE FROM filings WHERE member_id = %s", (gone,))
    db.execute("DELETE FROM members WHERE id = %s", (gone,))
    assert not records(db, "member_own_record", gone) and not records(db, "member_track_record", gone)
    db.execute("DELETE FROM trades")
    assert compute_track_records(db.c) == 0
    assert db.execute("SELECT (SELECT count(*) FROM member_own_record) + (SELECT count(*) FROM member_track_record) AS n").fetchone()["n"] == 0
