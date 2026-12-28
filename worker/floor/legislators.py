"""Members and committees from the unitedstates/congress-legislators project, plus filer -> member matching."""
from __future__ import annotations

import logging
import re
import unicodedata
from dataclasses import dataclass, field
from datetime import date

from .net import PoliteSession

log = logging.getLogger(__name__)

BASE = "https://unitedstates.github.io/congress-legislators/"
FILES = ("legislators-current.json", "legislators-historical.json", "committees-current.json",
         "committee-membership-current.json")

# Which sectors each committee oversees. Used for the "committee overlap" flag and alert rule.
COMMITTEE_SECTORS = {
    "HSAS": ["Defense"], "SSAS": ["Defense"],
    "HSIF": ["Energy", "Healthcare", "Technology", "Consumer"],
    "HSBA": ["Financials"], "SSBK": ["Financials"],
    "HSAG": ["Consumer"], "SSAF": ["Consumer"],
    "HSSY": ["Technology", "Defense"],
    "HSPW": ["Industrials"],
    "HSHM": ["Defense", "Technology"], "SSGA": ["Defense", "Technology"],
    "HSWM": ["Financials", "Healthcare"], "SSFI": ["Financials", "Healthcare"],
    "HLIG": ["Defense", "Technology"], "SLIN": ["Defense", "Technology"],
    "HSII": ["Energy"], "SSEG": ["Energy"],
    "HSAP": ["Defense"], "SSAP": ["Defense"],
    "HSSM": ["Consumer"], "SSSB": ["Consumer"],
    "HSED": ["Healthcare"], "SSHR": ["Healthcare"],
    "HSFA": ["Defense"], "SSFR": ["Defense"],
    "SSCM": ["Technology", "Industrials", "Consumer"],
    "SSEV": ["Energy", "Industrials"],
    "HSZS": ["Technology", "Defense"],
    "SPAG": ["Healthcare"],
    "HSVR": ["Healthcare"], "SSVA": ["Healthcare"],
}

SUFFIXES = {"jr", "sr", "ii", "iii", "iv", "md", "phd", "dr", "hon"}


def norm(s: str | None) -> str:
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode()
    s = re.sub(r"[^a-z ]", " ", s.lower())
    return " ".join(w for w in s.split() if w not in SUFFIXES)


def short_committee_name(name: str) -> str:
    for p in ("House Permanent Select Committee on ", "Senate Select Committee on ", "Senate Special Committee on ",
              "House Select Committee on ", "Senate Committee on ", "House Committee on ", "Committee on "):
        if name.startswith(p):
            name = name[len(p):]
            break
    if name.startswith("the "):
        name = name[4:]
    return name.replace(" and ", " & ")


@dataclass
class Person:
    bioguide: str
    first: str
    last: str
    nickname: str
    official: str
    terms: list[dict]
    fec: list[str] = field(default_factory=list)   # FEC candidate ids

    def term_on(self, d: date, kind: str) -> dict | None:
        ds = d.isoformat()
        for t in self.terms:
            if t["type"] == kind and t["start"] <= ds <= t["end"]:
                return t
        return None

    def last_term(self, kind: str | None = None) -> dict:
        ts = [t for t in self.terms if kind is None or t["type"] == kind]
        return ts[-1] if ts else self.terms[-1]


def party_code(p: str | None) -> str | None:
    if not p:
        return None
    return {"Democrat": "D", "Republican": "R"}.get(p, "I")


class Directory:
    """All members serving since 2023, for matching filers to bioguide IDs."""

    def __init__(self, current: list, historical: list, since: str = "2023-01-01"):
        self.people: list[Person] = []
        self.current_ids = {p["id"]["bioguide"] for p in current}
        for p in current + historical:
            terms = [t for t in p.get("terms", []) if t["end"] >= since]
            if not terms:
                continue
            n = p["name"]
            self.people.append(Person(
                bioguide=p["id"]["bioguide"], first=n.get("first", ""), last=n.get("last", ""),
                nickname=n.get("nickname", ""), official=n.get("official_full") or f"{n.get('first', '')} {n.get('last', '')}",
                terms=terms, fec=list(p["id"].get("fec") or []),
            ))
        self.by_id = {p.bioguide: p for p in self.people}

    def _last_matches(self, person: Person, last: str) -> bool:
        a, b = norm(person.last), norm(last)
        if not a or not b:
            return False
        return a == b or a.replace(" ", "") == b.replace(" ", "") or a.split()[-1] == b.split()[-1] or b in a or a in b

    def _first_matches(self, person: Person, first: str) -> bool:
        f = norm(first).split()
        if not f:
            return True
        names = {norm(person.first).split()[0] if norm(person.first) else "", norm(person.nickname),
                 norm(person.official).split()[0] if norm(person.official) else ""}
        return f[0] in names or any(n and (n.startswith(f[0]) or f[0].startswith(n)) for n in names)

    def match_house(self, last: str, first: str, state: str, district: int | None, on: date) -> Person | None:
        cands = [p for p in self.people if (t := p.term_on(on, "rep")) and t["state"] == state
                 and (district is None or int(t.get("district", -1)) in (district, 0 if district == 1 else district))]
        named = [p for p in cands if self._last_matches(p, last)]
        if len(named) == 1:
            return named[0]
        if len(cands) == 1 and not named and self._first_matches(cands[0], first):
            return cands[0]  # same seat on that date and the first name agrees (e.g. a name change)
        if len(named) > 1:
            f = [p for p in named if self._first_matches(p, first)]
            return f[0] if len(f) == 1 else None
        # Fall back to any House member from that state with that name (district data can lag redistricting).
        loose = [p for p in self.people if any(t["type"] == "rep" and t["state"] == state for t in p.terms)
                 and self._last_matches(p, last) and self._first_matches(p, first)]
        return loose[0] if len(loose) == 1 else None

    def match_senate(self, last: str, first: str, office: str, on: date) -> Person | None:
        # office looks like "Scott, Rick (Senator)"
        m = re.match(r"\s*([^,]+),\s*([^(]+)", office or "")
        o_last, o_first = (m.group(1), m.group(2)) if m else (last, first)
        cands = [p for p in self.people if p.term_on(on, "sen") or any(t["type"] == "sen" for t in p.terms)]
        named = [p for p in cands if self._last_matches(p, last) or self._last_matches(p, o_last)]
        if len(named) == 1:
            return named[0]
        f = [p for p in named if self._first_matches(p, first) or self._first_matches(p, o_first)]
        if len(f) == 1:
            return f[0]
        f = [p for p in f if p.term_on(on, "sen")]
        return f[0] if len(f) == 1 else None


def fetch_all(session: PoliteSession) -> dict:
    out = {}
    for f in FILES:
        r = session.get(BASE + f)
        r.raise_for_status()
        out[f] = r.json()
    return out


def slugify(name: str) -> str:
    return re.sub(r"-+", "-", re.sub(r"[^a-z0-9]+", "-", norm(name) or name.lower())).strip("-") or "member"


def upsert_person(c, d: Directory, p: Person, chamber: str) -> int:
    kind = "sen" if chamber == "Senate" else "rep"
    t = p.last_term(kind)
    row = c.execute("SELECT id FROM members WHERE bioguide = %s", (p.bioguide,)).fetchone()
    first = p.nickname or p.first
    full = p.official if p.official else f"{first} {p.last}"
    district = int(t["district"]) if t.get("district") not in (None, "") else None
    sclass = int(t["class"]) if chamber == "Senate" and t.get("class") not in (None, "") else None
    vals = (first, p.last, full, chamber, party_code(t.get("party")), t["state"], district, p.bioguide in d.current_ids, sclass,
            p.fec or None)
    if row:
        c.execute("""UPDATE members SET first_name=%s, last_name=%s, full_name=%s, chamber=%s, party=%s, state=%s,
                     district=%s, in_office=%s, senate_class=%s, fec_ids=%s, updated_at=now() WHERE id=%s""", vals + (row["id"],))
        return row["id"]
    return c.execute("""INSERT INTO members (first_name, last_name, full_name, chamber, party, state, district, in_office,
                        senate_class, fec_ids, bioguide, slug) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id""",
                     vals + (p.bioguide, unique_slug(c, full))).fetchone()["id"]


def unique_slug(c, name: str) -> str:
    base = slugify(name)
    slug, i = base, 2
    while c.execute("SELECT 1 FROM members WHERE slug = %s", (slug,)).fetchone():
        slug, i = f"{base}-{i}", i + 1
    return slug


def upsert_unmatched(c, full_name: str, first: str, last: str, chamber: str, state: str | None, district: int | None) -> int:
    """A filer we couldn't match (e.g. a candidate or a name mismatch). Kept so their trades still show."""
    row = c.execute("SELECT id FROM members WHERE bioguide IS NULL AND lower(full_name) = lower(%s) AND chamber = %s",
                    (full_name, chamber)).fetchone()
    if row:
        return row["id"]
    log.warning("Unmatched %s filer: %s (%s)", chamber, full_name, state)
    return c.execute("""INSERT INTO members (first_name, last_name, full_name, chamber, state, district, in_office, slug)
                        VALUES (%s,%s,%s,%s,%s,%s,false,%s) RETURNING id""",
                     (first, last, full_name, chamber, state, district, unique_slug(c, full_name))).fetchone()["id"]


def sync_members(c, data: dict) -> Directory:
    d = Directory(data["legislators-current.json"], data["legislators-historical.json"])
    # Current members get rows up front so committees can attach; former members are added when they file.
    for p in d.people:
        if p.bioguide in d.current_ids:
            upsert_person(c, d, p, "Senate" if p.last_term()["type"] == "sen" else "House")
    for cm in data["committees-current.json"]:
        cid = cm["thomas_id"]
        c.execute("""INSERT INTO committees (id, name, chamber, sectors) VALUES (%s,%s,%s,%s)
                     ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name, chamber=EXCLUDED.chamber, sectors=EXCLUDED.sectors""",
                  (cid, short_committee_name(cm["name"]), cm["type"], COMMITTEE_SECTORS.get(cid, [])))
    ids = {r["bioguide"]: r["id"] for r in c.execute("SELECT id, bioguide FROM members WHERE bioguide IS NOT NULL")}
    known = {r["id"] for r in c.execute("SELECT id FROM committees")}
    c.execute("DELETE FROM member_committees")
    for cid, roster in data["committee-membership-current.json"].items():
        if cid not in known:  # subcommittees have longer IDs, e.g. SSAF13
            continue
        for m in roster:
            mid = ids.get(m.get("bioguide"))
            if mid:
                c.execute("INSERT INTO member_committees (member_id, committee_id, role) VALUES (%s,%s,%s) ON CONFLICT DO NOTHING",
                          (mid, cid, m.get("title")))
    log.info("Members: %d current, %d people since 2023", len(d.current_ids), len(d.people))
    return d
