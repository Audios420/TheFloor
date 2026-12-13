"""Database fixture for tests that need Postgres.

Set TEST_DATABASE_URL (CI does) to run them; they're skipped otherwise. Each test runs inside a transaction that is
rolled back, so the database is left as it was.
"""
from __future__ import annotations

import os
from datetime import date, timedelta

import pytest

URL = os.environ.get("TEST_DATABASE_URL")


@pytest.fixture
def db():
    if not URL:
        pytest.skip("TEST_DATABASE_URL not set")
    import psycopg
    from psycopg.rows import dict_row

    from floor.db import SCHEMA

    with psycopg.connect(URL, row_factory=dict_row, autocommit=True) as c0:
        c0.execute(SCHEMA.read_text())
    c = psycopg.connect(URL, row_factory=dict_row)
    try:
        yield Fixture(c)
    finally:
        c.rollback()
        c.close()


class Fixture:
    """Small helpers to build members, trades and prices."""

    def __init__(self, c):
        self.c = c
        self._n = 0

    def execute(self, *a, **k):
        return self.c.execute(*a, **k)

    def member(self, name: str = "Test Member", party: str = "D", chamber: str = "House") -> int:
        self._n += 1
        slug = f"test-{self._n}-{name.lower().replace(' ', '-')}"
        return self.c.execute("INSERT INTO members (slug, full_name, chamber, party, state) VALUES (%s,%s,%s,%s,'CA') RETURNING id",
                              (slug, name, chamber, party)).fetchone()["id"]

    def trade(self, member_id: int, ticker: str | None, type_: str = "buy", traded: date | None = None,
              disclosed: date | None = None, low: int = 1001, high: int = 15000, owner: str = "Self",
              asset_type: str | None = "Stock", asset: str | None = None, description: str | None = None,
              source: str = "efile") -> int:
        self._n += 1
        fid = self.c.execute("""INSERT INTO filings (chamber, source_id, member_id, filer_name, filing_date, url, status)
                                VALUES ('House', %s, %s, 'x', %s, 'https://example.com', 'parsed') RETURNING id""",
                             (f"T{self._n}", member_id, disclosed)).fetchone()["id"]
        lag = (disclosed - traded).days if traded and disclosed else None
        return self.c.execute("""INSERT INTO trades (filing_id, row_no, member_id, owner, ticker, asset, asset_type, type,
                                   amount_low, amount_high, trade_date, disclosure_date, filing_lag_days, description, source_url, source)
                                 VALUES (%s,0,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,'https://example.com',%s) RETURNING id""",
                              (fid, member_id, owner, ticker, asset or ticker or "Asset", asset_type, type_, low, high,
                               traded, disclosed, lag, description, source)).fetchone()["id"]

    def prices(self, ticker: str, start: date, closes: list[float]) -> None:
        """One close per calendar day from `start`."""
        for i, p in enumerate(closes):
            self.c.execute("INSERT INTO prices (ticker, d, close) VALUES (%s,%s,%s) ON CONFLICT (ticker, d) DO UPDATE SET close = EXCLUDED.close",
                           (ticker, start + timedelta(days=i), p))
