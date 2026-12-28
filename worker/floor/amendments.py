"""Amended reports (PTRs): the corrected row replaces the original's wrong row.

A member who corrects a report files an amended one that repeats the whole report with a few rows changed. Imports
skip a row that repeats a trade already on file from another of the member's filings (sync.insert_trades with
dedupe=True), so the unchanged rows are stored once, but a corrected row no longer matches and was stored beside the
original's wrong row: the trade showed twice. apply() finds those pairs from what is stored and keeps only the
correction. It works from trades and filings alone, because the uploaded text is cleared after an import.

A later report B amends an earlier report A of the same member and chamber when all of these hold:
- both are e-filed and read ('parsed'), with the same number of rows (filings.trade_count counts every row of the
  report, repeats that were skipped included), at least MIN_ROWS;
- B was filed on or after A. On the same day the correction can't be told by date, so a same-day pair counts only where
  B's row adds the ticker A's row lacked and nothing else differs;
- most of B's rows were skipped as repeats: skipped >= kept, and at least one row kept;
- every row B kept pairs with A's row at the same place in the report (row_no keeps the report's own row index, as an
  amended report keeps the original's order) and that row differs in exactly one field: the trade date, the asset
  (ticker or name), the amount range, the type or the owner. Asset names that differ only in spacing, punctuation or
  how a bond's maturity date is written count as the same asset.
If any row B kept fails, B is left alone, and so is a B that pairs with more than one earlier report.

For each pair A's row is deleted and B's row stays, with A's row's disclosure date (so the filing lag stays honest:
the trade was disclosed with the original report) and trades.amended_on = B's filing date. Alerts and paper-trading
orders that pointed at A's row are moved to B's row; flags, returns and stats are rebuilt by the steps after.

Run it after new filings are stored and before dedupe.remove_house_duplicates, which rewrites House trade_count to the
rows stored and so hides how many rows a House report had. Running it twice changes nothing more: B's rows end marked
amended and are not looked at again.
"""
from __future__ import annotations

import logging
import re
from collections import defaultdict
from datetime import date, timedelta

log = logging.getLogger(__name__)

MIN_ROWS = 3

CANDIDATES_SQL = """
SELECT f.id, f.chamber, f.member_id, f.filing_date, f.trade_count, count(t.id)::int AS kept
FROM filings f JOIN trades t ON t.filing_id = f.id
WHERE f.status = 'parsed' AND f.member_id IS NOT NULL AND f.filing_date IS NOT NULL AND f.trade_count >= %(min)s
GROUP BY f.id
HAVING count(t.id) FILTER (WHERE t.amended_on IS NOT NULL) = 0
   AND count(t.id) >= 1 AND f.trade_count - count(t.id) >= count(t.id)
"""

ORIGINALS_SQL = """
SELECT f.id, f.filing_date FROM filings f
WHERE f.member_id = %(m)s AND f.chamber = %(ch)s AND f.id <> %(b)s AND f.status = 'parsed'
  AND f.trade_count = %(n)s AND f.filing_date IS NOT NULL AND f.filing_date <= %(d)s
"""

ROW_COLS = "id, row_no, owner, ticker, asset, type, amount_low, amount_high, trade_date, disclosure_date, source, amended_on"

_DATE_MDY = re.compile(r"\b(\d{1,2})[/-](\d{1,2})[/-](\d{4})\b")
_DATE_YMD = re.compile(r"\b(\d{4})-(\d{1,2})-(\d{1,2})\b")


def asset_key(name: str | None) -> str:
    """'...Revenue BondRate/Coupon:5.0%Matures:01/01/2040' and '...Revenue Bond Rate/Coupon: 5.0% Matures: 2040-01-01'
    -> the same key: dates written as yyyymmdd, then only letters and digits, lower case."""
    t = (name or "").lower()
    t = _DATE_MDY.sub(lambda m: f"{m.group(3)}{int(m.group(1)):02d}{int(m.group(2)):02d}", t)
    t = _DATE_YMD.sub(lambda m: f"{m.group(1)}{int(m.group(2)):02d}{int(m.group(3)):02d}", t)
    return re.sub(r"[^a-z0-9]+", "", t)


def changed_fields(a: dict, b: dict) -> list[str]:
    """Which of trade_date, asset, amount, type, owner differ between two rows."""
    out = []
    if a["trade_date"] != b["trade_date"]:
        out.append("trade_date")
    if (a["ticker"] or None) != (b["ticker"] or None) or asset_key(a["asset"]) != asset_key(b["asset"]):
        # A ticker added or changed counts as the asset changing. With the same ticker the names may be worded
        # differently (dedupe matches on the ticker alone), so only the ticker is compared then.
        if not (a["ticker"] and a["ticker"] == b["ticker"]):
            out.append("asset")
    if (a["amount_low"], a["amount_high"]) != (b["amount_low"], b["amount_high"]):
        out.append("amount")
    if a["type"] != b["type"]:
        out.append("type")
    if a["owner"] != b["owner"]:
        out.append("owner")
    return out


def _pairs(a_rows: list[dict], b_rows: list[dict], same_day: bool) -> list[tuple[dict, dict, str]] | None:
    """(A's row, B's row, changed field) for every row B kept, or None when any of them doesn't pair."""
    by_no = {r["row_no"]: r for r in a_rows}
    out = []
    for b in b_rows:
        a = by_no.get(b["row_no"])
        if a is None or a["source"] != "efile":
            return None
        diff = changed_fields(a, b)
        if len(diff) != 1:
            return None
        if b["trade_date"] is None:
            return None  # B's date didn't read (or was a typo): never drop A's row for it
        if a["disclosure_date"] and b["trade_date"] > a["disclosure_date"] + timedelta(days=1):
            return None  # the corrected trade would come after the original report: not a correction of it
        if same_day and not (diff == ["asset"] and b["ticker"] and not a["ticker"]
                             and asset_key(a["asset"]) == asset_key(b["asset"])):
            return None
        out.append((a, b, diff[0]))
    return out


def find(c) -> tuple[list[dict], dict]:
    """The amendments to apply: [{a, b, filed, pairs: [(A row, B row, field)]}], and counts of what was left alone."""
    found, skipped = [], defaultdict(int)
    for b in c.execute(CANDIDATES_SQL, {"min": MIN_ROWS}).fetchall():
        b_rows = c.execute(f"SELECT {ROW_COLS} FROM trades WHERE filing_id = %s ORDER BY row_no", (b["id"],)).fetchall()
        if any(r["source"] != "efile" for r in b_rows):
            skipped["mixed_source"] += 1
            continue
        hits = []
        for a in c.execute(ORIGINALS_SQL, {"m": b["member_id"], "ch": b["chamber"], "b": b["id"], "n": b["trade_count"],
                                           "d": b["filing_date"]}).fetchall():
            if a["filing_date"] == b["filing_date"] and a["id"] > b["id"]:
                continue  # same day: only the report stored first can be the original
            a_rows = c.execute(f"SELECT {ROW_COLS} FROM trades WHERE filing_id = %s", (a["id"],)).fetchall()
            p = _pairs(a_rows, b_rows, same_day=a["filing_date"] == b["filing_date"])
            if p:
                hits.append((a, p))
        if len(hits) == 1:
            a, p = hits[0]
            found.append({"a": a["id"], "b": b["id"], "filed": b["filing_date"], "pairs": p})
        elif len(hits) > 1:
            skipped["ambiguous"] += 1
            log.info("Amendment %s pairs with %d earlier reports; left alone", b["id"], len(hits))
    return found, dict(skipped)


def _replace(c, a: dict, b: dict, filed: date) -> None:
    disclosed = a["disclosure_date"] or b["disclosure_date"]
    lag = (disclosed - b["trade_date"]).days if disclosed and b["trade_date"] else None
    # What pointed at the original's row now points at the correction (an alert already sent for the same trade
    # stays one alert; anything that can't move is cleared by the foreign key).
    c.execute("""UPDATE notifications n SET trade_id = %(b)s WHERE n.trade_id = %(a)s AND NOT EXISTS (
                   SELECT 1 FROM notifications x WHERE x.user_id = n.user_id AND x.kind = n.kind AND x.trade_id = %(b)s)""",
              {"a": a["id"], "b": b["id"]})
    c.execute("UPDATE paper_orders SET source_trade_id = %s WHERE source_trade_id = %s", (b["id"], a["id"]))
    c.execute("DELETE FROM trades WHERE id = %s", (a["id"],))
    c.execute("""UPDATE trades SET disclosure_date = %s, filing_lag_days = %s, amended_on = %s WHERE id = %s""",
              (disclosed, lag, filed, b["id"]))


def apply(c) -> int:
    """Replace each original row an amended report corrected. Returns how many rows were replaced. Doesn't commit."""
    found, skipped = find(c)
    n = 0
    for f in found:
        for a, b, field in f["pairs"]:
            _replace(c, a, b, f["filed"])
            n += 1
        log.info("Amendment: filing %s corrects %d row(s) of filing %s (%s)", f["b"], len(f["pairs"]), f["a"],
                 ", ".join(p[2] for p in f["pairs"]))
    if skipped:
        log.info("Amendments left alone: %s", skipped)
    return n
