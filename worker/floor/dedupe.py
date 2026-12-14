"""House duplicate trades.

The Senate marks amended reports, and sync_senate skips their rows that repeat the original. The House index lists an
amended PTR as just another PTR, so its unchanged rows were stored twice. This removes House rows that repeat a row
from ANOTHER filing by the same member: same type, owner, trade date, low end of the amount range, and ticker (or the
same asset name when there's no ticker). One copy is kept: an e-filed row over an OCR one, then the earliest filing.
Rows with no trade date are never touched. New House filings are also checked on insert (insert_trades dedupe=True).
"""
from __future__ import annotations

DUPES_SQL = """
SELECT t.id FROM trades t JOIN filings f ON f.id = t.filing_id
WHERE f.chamber = 'House' AND t.trade_date IS NOT NULL AND EXISTS (
  SELECT 1 FROM trades o JOIN filings fo ON fo.id = o.filing_id
  WHERE o.member_id = t.member_id AND o.filing_id <> t.filing_id AND fo.chamber = 'House'
    AND o.type = t.type AND o.owner = t.owner AND o.trade_date = t.trade_date
    AND o.amount_low IS NOT DISTINCT FROM t.amount_low
    AND (o.ticker = t.ticker OR (o.ticker IS NULL AND t.ticker IS NULL AND o.asset = t.asset))
    -- o is the copy we keep: e-filed before OCR, then the earlier filing, then the lower filing id.
    AND ((o.source = 'ocr')::int, coalesce(fo.filing_date, '1900-01-01'::date), o.filing_id)
      < ((t.source = 'ocr')::int, coalesce(f.filing_date, '1900-01-01'::date), t.filing_id)
)
"""


def count_house_duplicates(c) -> int:
    return c.execute(f"SELECT count(*) AS n FROM ({DUPES_SQL}) d").fetchone()["n"]


def remove_house_duplicates(c) -> int:
    """Delete duplicate House rows. Returns how many were removed."""
    n = c.execute(f"DELETE FROM trades WHERE id IN ({DUPES_SQL})").rowcount
    if n:
        # Filing trade counts follow what's stored.
        c.execute("""UPDATE filings f SET trade_count = x.n FROM (
                       SELECT f2.id, count(t.id)::int AS n FROM filings f2 LEFT JOIN trades t ON t.filing_id = f2.id
                       WHERE f2.chamber = 'House' GROUP BY f2.id) x
                     WHERE f.id = x.id AND f.trade_count <> x.n AND f.status = 'parsed'""")
    return n
