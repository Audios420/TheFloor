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


# Companies the price source spells differently from everyone else: "JP Morgan Chase" files as "JPMORGAN CHASE".
SPELLINGS = {"JPM": "JPMorgan Chase & Co."}


def company_name(ticker: str | None, name: str | None) -> str | None:
    """The company's name as it's written in public filings."""
    return SPELLINGS.get(ticker or "", name)


def stripped(name: str | None) -> str:
    """The name without company words at either end: "Wells Fargo & Company" -> "wells fargo"."""
    w = words(name)
    # "and" goes with the word that followed it ("& Company", "& Co."); "Johnson & Johnson" keeps its own.
    while w and (w[-1] in SUFFIXES or w[-1] == "and"):
        w.pop()
    while w and w[0] == "the":
        w.pop(0)
    return " ".join(w)


def core_name(name: str | None) -> str | None:
    core = stripped(name)
    if len(core) < 4 or core in TOO_COMMON:
        return None
    return core


def exact_name(name: str | None) -> str | None:
    """For a company core_name turns down as too short or common ("Apple Inc.", "3M Company"): its bare name, to be
    matched only against names that are the same once their company words are gone. None for every other company."""
    bare = stripped(name)
    return bare if bare and core_name(name) is None else None


def mentions(text: str | None, core: str | None) -> bool:
    """True if `core` (from core_name) appears in `text` as whole words."""
    if not core or not text:
        return False
    return re.search(r"(?<![a-z0-9])" + re.escape(core) + r"(?![a-z0-9])", " ".join(words(text))) is not None
