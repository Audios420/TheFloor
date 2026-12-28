"""Company-name matching for outside data (hearing titles, witness lists, PAC names).

`core_name("Lockheed Martin Corporation")` -> "lockheed martin". Words like Inc, Corp, Holdings and share classes are
dropped. Names that are too short or too common to match safely come back as None, so they never match.
"""
from __future__ import annotations

import re
import unicodedata

SUFFIXES = {
    "inc", "incorporated", "corp", "corporation", "co", "company", "companies", "ltd", "limited", "plc", "llc", "lp",
    "holdings", "holding", "group", "the", "sa", "nv", "ag", "se", "class", "a", "b", "c", "common", "stock", "shares",
    "ordinary", "adr", "ads", "new", "de", "del", "trust", "com",
}
# A core name that is one of these alone matches far too much text.
TOO_COMMON = {
    "american", "general", "united", "first", "national", "international", "global", "energy", "financial", "capital",
    "health", "power", "target", "apple", "visa", "block", "ford", "best", "public", "service", "resources", "systems",
    "technologies", "technology", "industries", "pacific", "southern", "western", "eastern", "northern", "central",
    "federal", "republic", "liberty", "union", "mutual", "state", "street", "home", "data", "digital",
}


def words(s: str | None) -> list[str]:
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode().lower()
    s = s.replace("&", " and ").replace("'s", "")
    return re.findall(r"[a-z0-9]+", s)


def core_name(name: str | None) -> str | None:
    w = words(name)
    while w and w[-1] in SUFFIXES:
        w.pop()
    while w and w[0] == "the":
        w.pop(0)
    core = " ".join(w)
    if len(core) < 4 or core in TOO_COMMON:
        return None
    return core


def mentions(text: str | None, core: str | None) -> bool:
    """True if `core` (from core_name) appears in `text` as whole words."""
    if not core or not text:
        return False
    return re.search(r"(?<![a-z0-9])" + re.escape(core) + r"(?![a-z0-9])", " ".join(words(text))) is not None
