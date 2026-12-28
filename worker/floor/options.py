"""Option details from filing text: strike price and expiry, where the filer wrote them.

Many filings leave one or both out, so these stay empty for a good share of option trades.
"""
from __future__ import annotations

import re
from datetime import date, timedelta

MONTHS = {m: i + 1 for i, m in enumerate(["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"])}
NUM = r"\$?\s*(\d{1,6}(?:,\d{3})*(?:\.\d+)?)"
STRIKE = [re.compile(r"strike(?:\s+price)?(?:\s+of)?\s*[:=@]?\s*" + NUM, re.I),
          re.compile(r"\$\s*(\d{1,6}(?:,\d{3})*(?:\.\d+)?)\s*strike", re.I),
          re.compile(r"\$\s*(\d{1,6}(?:\.\d+)?)\s+(?:calls?|puts?)\b", re.I)]
EXP_LEAD = re.compile(r"(?:exp(?:\.|iring|ires|iration)?(?:\s+date)?(?:\s+of|\s+on)?|matur\w*)\s*[:=]?\s*", re.I)
D_NUM = re.compile(r"(\d{1,2})/(\d{1,2})(?:/(\d{2,4}))?")
D_ISO = re.compile(r"(\d{4})-(\d{2})-(\d{2})")
D_TXT = re.compile(r"([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s*(\d{4})?")


def _year(y: str | None, m: int, d: int, near: date | None) -> date | None:
    try:
        if y:
            yy = int(y)
            return date(yy + 2000 if yy < 100 else yy, m, d)
        if not near:
            return None
        guess = date(near.year, m, d)
        return guess if guess >= near - timedelta(days=7) else date(near.year + 1, m, d)
    except ValueError:
        return None


def parse_expiry(text: str, near: date | None = None) -> date | None:
    m = EXP_LEAD.search(text)
    if not m:
        return None
    rest = text[m.end():m.end() + 40]
    if (x := D_ISO.match(rest)):
        return _year(x.group(1), int(x.group(2)), int(x.group(3)), near)
    if (x := D_NUM.match(rest)):
        return _year(x.group(3), int(x.group(1)), int(x.group(2)), near)
    if (x := D_TXT.match(rest)) and x.group(1)[:3].lower() in MONTHS:
        return _year(x.group(3), MONTHS[x.group(1)[:3].lower()], int(x.group(2)), near)
    return None


def parse_strike(text: str) -> float | None:
    for rx in STRIKE:
        if (m := rx.search(text)):
            v = float(m.group(1).replace(",", ""))
            if 0 < v < 1_000_000:
                return v
    return None


def refresh(c) -> int:
    """Fill option_strike and option_expiry for option trades. Returns rows changed."""
    n = 0
    for t in c.execute("""SELECT id, asset, description, trade_date, option_strike, option_expiry FROM trades
                          WHERE option_kind IS NOT NULL""").fetchall():
        text = f"{t['asset'] or ''} {t['description'] or ''}"
        strike, exp = parse_strike(text), parse_expiry(text, t["trade_date"])
        if (strike, exp) != (float(t["option_strike"]) if t["option_strike"] is not None else None, t["option_expiry"]):
            c.execute("UPDATE trades SET option_strike = %s, option_expiry = %s WHERE id = %s", (strike, exp, t["id"]))
            n += 1
    return n
