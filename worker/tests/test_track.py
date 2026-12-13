from datetime import date, timedelta

import pandas as pd
import pytest

from floor.track import MIN_RANKED, compute_track_records, excess_returns, shrunk, summarize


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
