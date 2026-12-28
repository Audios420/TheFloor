"""One-time fix of Senate trades stored with an eFD details line glued onto the asset name.

The uploaded Senate trades file had names like "Florida State Transportation Revenue BondRate/Coupon:5.0%Matures:2035-07-01";
trades read from eFD pages had the same details as "Rate/Coupon: 5.0% Matures: 2043-01-01" in the description. This
rewrites both into the form senate.normalize_row now gives new imports (name alone; "Rate/Coupon: 5.0% · Matures: ..."
in front of the description), so amended reports still dedupe against older rows by asset text."""
from __future__ import annotations

import logging

from .db import kv_get, kv_set
from .senate import DETAIL_LABELS, format_details, join_description, split_details

log = logging.getLogger(__name__)

KV_KEY = "bond_names_version"
VERSION = 1

_PATTERN = "(" + "|".join(DETAIL_LABELS) + r")\s*:"  # a Postgres regex; the labels hold no special characters


def fixed(asset: str, description: str | None) -> tuple[str, str | None]:
    """The (asset, description) a stored Senate trade should have."""
    name, details = split_details(asset or "")
    return name[:500], join_description(details, format_details(description or ""))


def fix_names(c, force: bool = False) -> int:
    """Rewrite stored Senate trades once (kv bond_names_version); returns the trades changed. The caller commits."""
    if not force and kv_get(c, KV_KEY) == VERSION:
        return 0
    n = 0
    rows = c.execute(
        """SELECT t.id, t.asset, t.description FROM trades t JOIN filings f ON f.id = t.filing_id
           WHERE f.chamber = 'Senate' AND (t.asset ~ %s OR coalesce(t.description, '') ~ %s)""",
        (_PATTERN, _PATTERN)).fetchall()
    for t in rows:
        asset, desc = fixed(t["asset"], t["description"])
        if (asset, desc) != (t["asset"], t["description"]):
            c.execute("UPDATE trades SET asset = %s, description = %s WHERE id = %s", (asset, desc, t["id"]))
            n += 1
    kv_set(c, KV_KEY, VERSION)
    if n:
        log.info("Bond names: tidied %d Senate trades", n)
    return n
