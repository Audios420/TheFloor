"""Quarterly figures from SEC company facts (floor/financials.py).

The fixtures mirror the shapes and values of the SEC's companyconcept data for Microsoft, FedEx, JPMorgan and Apple
as read in December 2026, cut down to the facts each test needs.
"""
from datetime import date

from floor import financials

B = 1_000_000_000


def f(start, end, val, form="10-Q", filed=None, frame=None):
    r = {"end": end, "val": val, "form": form, "filed": filed or end}
    if start:
        r["start"] = start
    if frame:
        r["frame"] = frame
    return r


def facts(**tags):
    return {"facts": {"us-gaap": {t: {"units": {"USD": rows}} for t, rows in tags.items()}}}


def by_period(fx, keep=financials.QUARTERS):
    return {r["period"]: r for r in financials.parse(fx, keep)}


# Microsoft: June fiscal year. Revenues stopped in 2010; current revenue is under RevenueFromContractWith...
MSFT = facts(
    Revenues=[f("2010-07-01", "2010-09-30", 16_195_000_000, frame="CY2010Q3"),
              f("2010-10-01", "2010-12-31", 19_953_000_000, frame="CY2010Q4")],
    RevenueFromContractWithCustomerExcludingAssessedTax=[
        f("2024-07-01", "2024-09-30", 65_585_000_000, filed="2024-10-30"),
        f("2024-07-01", "2024-09-30", 65_585_000_000, filed="2025-10-29", frame="CY2024Q3"),
        f("2024-10-01", "2024-12-31", 69_632_000_000, frame="CY2024Q4"),
        f("2024-07-01", "2024-12-31", 135_217_000_000),                      # six months to date: not a quarter
        f("2025-01-01", "2025-03-31", 70_066_000_000, frame="CY2025Q1"),
        f("2024-07-01", "2025-06-30", 281_724_000_000, "10-K", "2025-07-30", "CY2025"),
        f("2025-07-01", "2025-09-30", 77_673_000_000, frame="CY2025Q3"),
        f("2025-10-01", "2025-12-31", 81_273_000_000, frame="CY2025Q4"),
        f("2026-01-01", "2026-03-31", 82_886_000_000, frame="CY2026Q1"),
        f("2025-07-01", "2026-06-30", 331_839_000_000, "10-K", "2026-07-29", "CY2026"),
        f("2026-07-01", "2026-09-30", 92_279_000_000, frame="CY2026Q3")],
    NetIncomeLoss=[
        f("2025-07-01", "2025-09-30", 27_747_000_000, frame="CY2025Q3"),
        f("2025-10-01", "2025-12-31", 38_458_000_000, frame="CY2025Q4"),
        f("2026-01-01", "2026-03-31", 31_778_000_000, frame="CY2026Q1"),
        f("2025-07-01", "2026-06-30", 133_749_000_000, "10-K", "2026-07-29"),
        # The proxy statement repeats the year later, and the SEC's frame picks it. It must not count.
        f("2025-07-01", "2026-06-30", 133_749_000_000, "DEF 14A", "2026-10-21", "CY2026"),
        f("2026-07-01", "2026-09-30", 36_629_000_000, frame="CY2026Q3")],
)


def test_a_stale_tag_doesnt_hide_the_current_one():
    rows = by_period(MSFT)
    assert rows["CY2026Q3"]["revenue"] == 92_279_000_000
    assert rows["CY2025Q1"]["revenue"] == 70_066_000_000
    assert "CY2010Q4" not in rows    # only the latest quarters are kept


def test_fiscal_fourth_quarter_from_the_years_own_dates():
    rows = by_period(MSFT)
    # Fiscal 2025 (July 2024 to June 2025) minus its first three quarters.
    assert rows["CY2025Q2"]["revenue"] == 281_724_000_000 - 65_585_000_000 - 69_632_000_000 - 70_066_000_000 == 76_441_000_000
    assert rows["CY2026Q2"]["revenue"] == 331_839_000_000 - 77_673_000_000 - 81_273_000_000 - 82_886_000_000
    assert rows["CY2026Q2"]["net_income"] == 133_749_000_000 - 27_747_000_000 - 38_458_000_000 - 31_778_000_000
    assert rows["CY2026Q2"]["period_end"] == date(2026, 6, 30)
    # No calendar-year shortcut: a year that isn't the company's fiscal year gives nothing.
    assert rows["CY2025Q2"]["net_income"] is None


# FedEx: quarters ended in August, November, February and May; in June 2026 it moved to calendar years, so its
# latest 10-Q has a one-month stub (June 2026), July to September 2026, and July to September 2025 recast.
FDX = facts(
    RevenueFromContractWithCustomerExcludingAssessedTax=[
        f("2024-06-01", "2024-08-31", 21_579_000_000, filed="2024-09-19"),
        f("2024-09-01", "2024-11-30", 21_967_000_000, filed="2024-12-19"),
        f("2024-12-01", "2025-02-28", 22_160_000_000, filed="2025-03-20"),
        f("2024-06-01", "2025-05-31", 87_926_000_000, "10-K", "2025-07-21"),
        f("2025-06-01", "2025-08-31", 22_244_000_000, filed="2025-09-18"),
        f("2025-06-01", "2025-06-30", 6_462_000_000, filed="2026-10-28"),
        f("2025-07-01", "2025-09-30", 20_432_000_000, filed="2026-10-28", frame="CY2025Q3"),
        f("2025-06-01", "2025-09-30", 26_894_000_000, filed="2026-10-28"),
        f("2025-09-01", "2025-11-30", 23_469_000_000, filed="2025-12-18", frame="CY2025Q4"),
        f("2025-12-01", "2026-02-28", 24_000_000_000, filed="2026-03-19", frame="CY2026Q1"),
        f("2025-06-01", "2026-05-31", 94_720_000_000, "10-K", "2026-07-20", "CY2025"),
        f("2026-06-01", "2026-06-30", 7_787_000_000, filed="2026-10-28"),
        f("2026-07-01", "2026-09-30", 22_855_000_000, filed="2026-10-28", frame="CY2026Q3")],
    NetIncomeLoss=[
        f("2025-06-01", "2025-08-31", 824_000_000, filed="2025-09-18"),
        f("2025-07-01", "2025-09-30", 920_000_000, filed="2026-10-28", frame="CY2025Q3"),
        f("2025-09-01", "2025-11-30", 956_000_000, filed="2025-12-18", frame="CY2025Q4"),
        f("2025-12-01", "2026-02-28", 1_056_000_000, filed="2026-03-19", frame="CY2026Q1"),
        f("2025-06-01", "2026-05-31", 4_433_000_000, "10-K", "2026-07-20"),
        f("2025-06-01", "2026-05-31", 4433, "DEF 14A", "2026-08-17", "CY2025"),   # in millions, from the proxy
        f("2026-07-01", "2026-09-30", 290_000_000, filed="2026-10-28", frame="CY2026Q3")],
    CashAndCashEquivalentsAtCarryingValue=[
        f(None, "2025-05-31", 5_502_000_000, "10-K", "2025-07-21"),
        f(None, "2025-05-31", 5_502_000_000, "10-K", "2026-07-20", "CY2025Q2I"),
        f(None, "2025-08-31", 6_166_000_000, filed="2025-09-18", frame="CY2025Q3I"),
        f(None, "2025-11-30", 6_570_000_000, filed="2025-12-18", frame="CY2025Q4I"),
        f(None, "2026-02-28", 8_008_000_000, filed="2026-03-19", frame="CY2026Q1I"),
        f(None, "2026-05-31", 13_311_000_000, "10-K", "2026-07-20", "CY2026Q2I")],
)


def test_non_calendar_quarters_keep_their_real_end_dates():
    rows = by_period(FDX)
    assert rows["CY2025Q3"]["period_end"] == date(2025, 8, 31)
    assert rows["CY2025Q4"]["period_end"] == date(2025, 11, 30)
    assert rows["CY2026Q1"]["period_end"] == date(2026, 2, 28)
    assert rows["CY2026Q2"]["period_end"] == date(2026, 5, 31)
    # After the move to calendar years the quarter really does end on September 30.
    assert rows["CY2026Q3"]["period_end"] == date(2026, 9, 30) and rows["CY2026Q3"]["revenue"] == 22_855_000_000
    # Balances sit in the row of the quarter they close.
    assert rows["CY2025Q3"]["cash"] == 6_166_000_000 and rows["CY2026Q2"]["cash"] == 13_311_000_000


def test_fedex_fourth_quarters_and_recast_comparatives():
    rows = by_period(FDX)
    # March to May 2026: fiscal 2026 minus June-August, September-November and December-February.
    assert rows["CY2026Q2"]["revenue"] == 94_720_000_000 - 22_244_000_000 - 23_469_000_000 - 24_000_000_000
    assert rows["CY2026Q2"]["net_income"] == 4_433_000_000 - 824_000_000 - 956_000_000 - 1_056_000_000
    assert rows["CY2025Q2"]["revenue"] == 87_926_000_000 - 21_579_000_000 - 21_967_000_000 - 22_160_000_000
    assert rows["CY2025Q2"]["period_end"] == date(2025, 5, 31)
    # The 2026 report's July-September 2025 comparative doesn't replace the quarter FedEx reported at the time.
    assert rows["CY2025Q3"]["revenue"] == 22_244_000_000 and rows["CY2025Q3"]["net_income"] == 824_000_000
    # One-month and four-month stubs are no quarters.
    assert all(r["revenue"] not in (6_462_000_000, 7_787_000_000, 26_894_000_000) for r in rows.values())


# JPMorgan: Revenues is tagged only for whole years; the quarter's total net revenue is RevenuesNetOfInterestExpense.
JPM = facts(
    Revenues=[f("2024-01-01", "2024-12-31", 177_556_000_000, "10-K", "2025-02-14"),
              f("2025-01-01", "2025-12-31", 182_447_000_000, "10-K", "2026-02-13")],
    RevenuesNetOfInterestExpense=[
        f("2025-01-01", "2025-03-31", 45_310_000_000, filed="2025-05-01"),
        f("2025-04-01", "2025-06-30", 44_912_000_000, filed="2025-08-05"),
        f("2025-07-01", "2025-09-30", 46_427_000_000, filed="2025-11-04"),
        f("2025-01-01", "2025-09-30", 136_649_000_000, filed="2025-11-04"),
        f("2025-01-01", "2025-12-31", 182_447_000_000, "10-K", "2026-02-13"),
        f("2026-01-01", "2026-03-31", 49_836_000_000, filed="2026-05-01"),
        f("2026-04-01", "2026-06-30", 57_347_000_000, filed="2026-08-06"),
        f("2026-07-01", "2026-09-30", 50_172_000_000, filed="2026-11-03")],
    NetIncomeLoss=[
        f("2025-01-01", "2025-03-31", 14_643_000_000, filed="2025-05-01"),
        f("2025-04-01", "2025-06-30", 14_987_000_000, filed="2025-08-05"),
        f("2025-07-01", "2025-09-30", 14_393_000_000, filed="2025-11-04"),
        f("2025-01-01", "2025-12-31", 57_048_000_000, "10-K", "2026-02-13"),
        f("2025-01-01", "2025-12-31", 57_000_000_000, "DEF 14A", "2026-04-06", "CY2025")],
    CashAndCashEquivalentsAtCarryingValue=[f(None, "2018-12-31", 278_793_000_000, "10-K", "2019-02-26")],
    CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents=[
        f(None, "2025-12-31", 343_338_000_000, "10-K", "2026-02-13"),
        f(None, "2026-06-30", 309_811_000_000, filed="2026-08-06")],
    CashAndDueFromBanks=[f(None, "2026-06-30", 24_720_000_000, filed="2026-08-06")],
    LongTermDebt=[f(None, "2014-06-30", 269_929_000_000, filed="2014-08-04")],
)


def test_bank_revenue_cash_and_debt():
    rows = by_period(JPM)
    assert rows["CY2026Q2"]["revenue"] == 57_347_000_000
    assert rows["CY2025Q4"]["revenue"] == 182_447_000_000 - 45_310_000_000 - 44_912_000_000 - 46_427_000_000
    # The 10-K's year, not the proxy statement's rounded one.
    assert rows["CY2025Q4"]["net_income"] == 57_048_000_000 - 14_643_000_000 - 14_987_000_000 - 14_393_000_000
    # Cash and due from banks plus deposits with banks; the tag JPMorgan stopped using in 2018 is passed over.
    assert rows["CY2026Q2"]["cash"] == 309_811_000_000
    # No standard long-term debt tag since 2014: the figure stays empty, and the company is known to be a bank.
    assert all(r["debt"] is None for r in rows.values())
    assert financials.is_bank(JPM) and not financials.is_bank(MSFT) and not financials.is_bank(FDX)


# Apple: 52/53-week years ending on the last Saturday of September.
AAPL = facts(
    Revenues=[f("2018-07-01", "2018-09-29", 62_900_000_000, "10-K", "2018-11-05")],
    RevenueFromContractWithCustomerExcludingAssessedTax=[
        f("2025-09-28", "2025-12-27", 143_756_000_000, filed="2026-01-30"),
        f("2025-12-28", "2026-03-28", 111_184_000_000, filed="2026-05-01"),
        f("2026-03-29", "2026-06-27", 109_417_000_000, filed="2026-07-31"),
        f("2025-09-28", "2026-09-26", 478_834_000_000, "10-K", "2026-11-03")],
)


def test_fifty_two_week_years():
    rows = by_period(AAPL)
    assert rows["CY2025Q4"]["period_end"] == date(2025, 12, 27)
    assert rows["CY2026Q3"]["revenue"] == 478_834_000_000 - 143_756_000_000 - 111_184_000_000 - 109_417_000_000
    assert rows["CY2026Q3"]["period_end"] == date(2026, 9, 26)


def test_ties_go_to_the_list_order_and_older_tags_fill_only_their_own_quarters():
    fx = facts(
        Revenues=[f("2025-04-01", "2025-06-30", 100), f("2025-07-01", "2025-09-30", 110)],
        RevenueFromContractWithCustomerExcludingAssessedTax=[f("2025-07-01", "2025-09-30", 90),
                                                             f("2025-01-01", "2025-03-31", 80)],
        SalesRevenueNet=[f("2026-01-01", "2026-03-31", 130)])
    rows = by_period(fx)
    assert rows["CY2026Q1"]["revenue"] == 130          # the newest tag ranks first
    assert rows["CY2025Q3"]["revenue"] == 110          # same latest end: Revenues comes first in the list
    assert rows["CY2025Q1"]["revenue"] == 80           # a quarter only the lower-ranked tag has


def test_restatement_wins_and_q4_needs_all_three_quarters():
    fx = facts(Revenues=[
        f("2025-01-01", "2025-03-31", 100, filed="2025-05-01"),
        f("2025-01-01", "2025-03-31", 104, filed="2026-05-01"),   # restated a year later
        f("2025-07-01", "2025-09-30", 120),
        f("2025-01-01", "2025-12-31", 470, "10-K", "2026-02-10")])
    rows = by_period(fx)
    assert rows["CY2025Q1"]["revenue"] == 104
    assert "CY2025Q4" not in rows                       # the second quarter is missing, so nothing is worked out


def test_debt_from_its_parts_when_the_total_tag_is_stale():
    fx = facts(
        LongTermDebt=[f(None, "2019-12-31", 999, "10-K")],
        LongTermDebtNoncurrent=[f(None, "2025-06-30", 200), f(None, "2025-09-30", 190)],
        LongTermDebtCurrent=[f(None, "2025-09-30", 10)],
        CashAndCashEquivalentsAtCarryingValue=[f(None, "2025-03-31", 60), f(None, "2025-09-30", 70)])
    rows = by_period(fx)
    assert rows["CY2025Q3"]["debt"] == 200 and rows["CY2025Q2"]["debt"] == 200
    assert rows["CY2025Q1"]["debt"] is None and rows["CY2025Q1"]["cash"] == 60
    assert rows["CY2025Q3"]["period_end"] == date(2025, 9, 30)


def test_no_facts_and_keep():
    assert financials.parse({"facts": {}}) == []
    assert financials.parse({}) == []
    assert [r["period"] for r in financials.parse(MSFT, keep=2)] == ["CY2026Q2", "CY2026Q3"]


def test_companies_read_by_an_older_parser_are_due_again(db):
    m = db.member()
    for i in range(3):
        db.trade(m, "MSFT", traded=date(2026, 6, 1 + i), disclosed=date(2026, 6, 20))
    for i in range(2):
        db.trade(m, "JPM", traded=date(2026, 5, 1 + i), disclosed=date(2026, 5, 20))
    db.trade(m, "FDX", traded=date(2026, 5, 1), disclosed=date(2026, 5, 20))
    db.trade(m, "AAPL", traded=date(2026, 5, 1), disclosed=date(2026, 5, 20))
    # Read last week: MSFT and FDX by the old parser, JPM by this one; AAPL never.
    db.execute("""INSERT INTO financials_meta (ticker, fetched_at, status, parser_version) VALUES
                  ('MSFT', now() - interval '7 days', 'ok', 1), ('FDX', now() - interval '7 days', 'ok', 1)""")
    financials.mark(db.c, "JPM", "ok", True)
    due = [r["ticker"] for r in db.c.execute(financials.TODO_SQL, (financials.REFRESH_DAYS,))]
    assert due == ["MSFT", "AAPL", "FDX"]    # most traded first, whether never read or read by the old parser; JPM isn't due
    financials.mark(db.c, "MSFT", "ok")
    meta = db.c.execute("SELECT bank, parser_version FROM financials_meta WHERE ticker = 'JPM'").fetchone()
    assert meta["bank"] is True and meta["parser_version"] == financials.PARSER_VERSION
    assert "MSFT" not in [r["ticker"] for r in db.c.execute(financials.TODO_SQL, (financials.REFRESH_DAYS,))]


def test_save_writes_real_period_ends(db):
    financials.save(db.c, "FDX", financials.parse(FDX))
    got = {r["period"]: r["period_end"] for r in db.c.execute("SELECT period, period_end FROM financials WHERE ticker = 'FDX'")}
    assert got["CY2025Q3"] == date(2025, 8, 31) and got["CY2026Q3"] == date(2026, 9, 30)
