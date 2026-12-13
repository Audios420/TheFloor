"""Helpers shared by the House and Senate parsers: amounts, tickers, owners."""
from __future__ import annotations

import re
from datetime import date, datetime

AMOUNT_RE = re.compile(r"\$\s?([\d,]+)")

# The STOCK Act ranges. "Over $X" has no upper bound; we keep high = None.
def parse_amount(text: str) -> tuple[int | None, int | None]:
    """'$1,001 - $15,000' -> (1001, 15000); 'Over $50,000,000' -> (50000001, None)."""
    if not text:
        return None, None
    t = text.replace("–", "-").replace("—", "-")
    nums = [int(n.replace(",", "")) for n in AMOUNT_RE.findall(t) if n.replace(",", "")]
    if not nums:
        return None, None
    if re.search(r"\bover\b", t, re.I) or (len(nums) == 1 and "-" not in t):
        low = nums[0] + 1 if re.search(r"\bover\b", t, re.I) else nums[0]
        return low, None
    if len(nums) >= 2:
        return nums[0], nums[1]
    return nums[0], None


TICKER_OK = re.compile(r"^[A-Z]{1,5}(?:\.[A-Z]{1,2})?$")


def normalize_ticker(raw: str | None) -> str | None:
    """Canonical ticker: upper case, class shares as BRK.B. Returns None if it doesn't look like one."""
    if not raw:
        return None
    t = raw.strip().upper()
    t = re.sub(r"<[^>]+>", "", t)
    t = t.replace(" ", "").replace("/", ".").replace("-", ".")
    t = t.strip(".$")
    if t.endswith(".US"):
        t = t[:-3]
    if t in {"", "--", "N.A", "NA", "NONE", "N.A."}:
        return None
    return t if TICKER_OK.match(t) else None


OWNER_CODES = {"SP": "Spouse", "JT": "Joint", "DC": "Dependent", "": "Self", None: "Self"}


def normalize_owner(raw: str | None) -> str:
    if raw is None:
        return "Self"
    r = raw.strip()
    if r.upper() in OWNER_CODES:
        return OWNER_CODES[r.upper()]
    low = r.lower()
    if low.startswith("spouse"):
        return "Spouse"
    if low.startswith("joint"):
        return "Joint"
    if low.startswith("child") or low.startswith("dependent"):
        return "Dependent"
    return "Self"


def parse_date(text: str) -> date | None:
    text = (text or "").strip()
    for fmt in ("%m/%d/%Y", "%Y-%m-%d", "%m/%d/%y"):
        try:
            return datetime.strptime(text, fmt).date()
        except ValueError:
            pass
    return None
