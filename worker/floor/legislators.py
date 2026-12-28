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
# Titles a filing can carry inside a name field ("Lucia Kay Ms McBath"); dropped before matching.
TITLES = {"mr", "mrs", "ms", "miss", "mx", "dr", "hon", "honorable", "rep", "representative", "sen", "senator", "the"}


def norm(s: str | None) -> str:
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode()
    s = re.sub(r"[^a-z ]", " ", s.lower())
    return " ".join(w for w in s.split() if w not in SUFFIXES)


def clean_name(s: str | None) -> str:
    """A filer's name part without titles, for matching."""
    return " ".join(w for w in norm(s).split() if w not in TITLES)


def short_committee_name(name: str) -> str:
    for p in ("House Permanent Select Committee on ", "Senate Select Committee on ", "Senate Special Committee on ",
              "House Select Committee on ", "Senate Committee on ", "House Committee on ", "Committee on "):
        if name.startswith(p):
            name = name[len(p):]
            break
    if name.startswith("the "):
        name = name[4:]
    return name.replace(" and ", " & ")


# A member's familiar first name and the formal one their filings use, where neither starts with the other (so the
# prefix rule in _first_matches can't see it). Only counts alongside the last name, chamber and state, and only when
# one person fits, so a relative with the same last name isn't merged.
FORMAL_NAMES = {
    "lucy": ("lucia",),        # Lucy McBath files as "Lucia Kay McBath"
}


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
        names |= {alt for n in list(names) for alt in FORMAL_NAMES.get(n, ())}
        return f[0] in names or any(n and (n.startswith(f[0]) or f[0].startswith(n)) for n in names)

    def match_house(self, last: str, first: str, state: str, district: int | None, on: date) -> Person | None:
        last, first = clean_name(last) or last, clean_name(first)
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
        last, first = clean_name(last) or last, clean_name(first)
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


def load_directory(session: PoliteSession) -> "Directory":
    data = fetch_all(session)
    return Directory(data["legislators-current.json"], data["legislators-historical.json"])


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


def match_unmatched(d: Directory, chamber: str, full_name: str, first: str | None, last: str | None, state: str | None) -> Person | None:
    """A directory person for a filer kept unmatched, from the name alone (titles dropped) and the state when known.
    Only an unambiguous match counts: exactly one person of that chamber with the last name and a first name that fits."""
    kind = "sen" if chamber == "Senate" else "rep"
    words = clean_name(full_name).split()
    lasts = {x for x in (clean_name(last), words[-1] if words else "") if x}
    firsts = {x for x in (clean_name(first), words[0] if len(words) > 1 else "") if x}
    if not lasts:
        return None
    hits = [p for p in d.people if any(t["type"] == kind and (not state or t["state"] == state) for t in p.terms)
            and any(d._last_matches(p, l) for l in lasts) and (not firsts or any(d._first_matches(p, f) for f in firsts))]
    return hits[0] if len(hits) == 1 else None


def why_unmatched(d: Directory, chamber: str, full_name: str, first: str | None, last: str | None, state: str | None) -> str:
    """Plain words on why match_unmatched found nobody (for the sync log and `cli reconcile`)."""
    kind = "sen" if chamber == "Senate" else "rep"
    words = clean_name(full_name).split()
    lasts = {x for x in (clean_name(last), words[-1] if words else "") if x}
    firsts = {x for x in (clean_name(first), words[0] if len(words) > 1 else "") if x}
    same_last = [p for p in d.people if any(d._last_matches(p, l) for l in lasts)]
    if not same_last:
        return f"no one in the directory with the last name {sorted(lasts)}"
    in_chamber = [p for p in same_last if any(t["type"] == kind for t in p.terms)]
    if not in_chamber:
        return f"last name found, but not in the {chamber}"
    in_state = [p for p in in_chamber if any(t["type"] == kind and (not state or t["state"] == state) for t in p.terms)]
    if not in_state:
        return f"last name found in the {chamber}, but not for state {state}"
    named = [p for p in in_state if not firsts or any(d._first_matches(p, f) for f in firsts)]
    if not named:
        return f"first name {sorted(firsts)} doesn't fit " + ", ".join(p.official for p in in_state[:3])
    if len(named) == 1:
        return f"fits {named[0].official}; the next reconcile merges it"
    return "more than one person fits: " + ", ".join(p.official for p in named[:3])


def unmatched_report(c, d: Directory) -> list[dict]:
    rows = c.execute("""SELECT full_name, first_name, last_name, chamber, state FROM members
                        WHERE bioguide IS NULL AND chamber IN ('House', 'Senate') ORDER BY full_name""").fetchall()
    return [{**r, "why": why_unmatched(d, r["chamber"], r["full_name"], r["first_name"], r["last_name"], r["state"])} for r in rows]


def _member_refs(c) -> list[tuple[str, str, list[list[str]]]]:
    """Every column that points at members.id, with the unique keys of its table that include that column."""
    out = []
    for r in c.execute("""SELECT con.conrelid::regclass::text AS tbl, a.attname AS col FROM pg_constraint con
                          JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = con.conkey[1]
                          WHERE con.contype = 'f' AND con.confrelid = 'members'::regclass AND array_length(con.conkey, 1) = 1""").fetchall():
        keys = [k["cols"] for k in c.execute("""
            SELECT array_agg(a.attname::text ORDER BY a.attnum) AS cols FROM pg_index i
            JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
            WHERE i.indrelid = %s::regclass AND i.indisunique AND i.indexprs IS NULL AND i.indpred IS NULL
            GROUP BY i.indexrelid""", (r["tbl"],)).fetchall() if r["col"] in k["cols"]]
        out.append((r["tbl"], r["col"], keys))
    return out


def merge_members(c, src: int, dst: int) -> dict:
    """Move everything that points at member `src` to `dst`, then delete `src`. Where `dst` already has the same row
    (a follow by the same user, say), the copy on `src` is dropped. Returns rows moved per table."""
    from psycopg import sql
    moved = {}
    for tbl, col, keys in _member_refs(c):
        t, cl = sql.Identifier(*tbl.split(".")), sql.Identifier(col)
        clash = sql.SQL(" OR ").join(
            sql.SQL("EXISTS (SELECT 1 FROM {t} o WHERE o.{c} = %(dst)s{more})").format(
                t=t, c=cl, more=sql.SQL("").join(sql.SQL(" AND o.{k} IS NOT DISTINCT FROM x.{k}").format(k=sql.Identifier(k)) for k in key if k != col))
            for key in keys) if keys else sql.SQL("false")
        n = c.execute(sql.SQL("UPDATE {t} x SET {c} = %(dst)s WHERE x.{c} = %(src)s AND NOT ({clash})").format(t=t, c=cl, clash=clash),
                      {"src": src, "dst": dst}).rowcount
        c.execute(sql.SQL("DELETE FROM {t} WHERE {c} = %(src)s").format(t=t, c=cl), {"src": src})
        if n:
            moved[tbl] = n
    c.execute("DELETE FROM members WHERE id = %s", (src,))
    return moved


def reconcile_unmatched(c, d: Directory) -> int:
    """Match filers that were kept unmatched (no bioguide) to the directory where the name now fits, and fold them into
    the matched member. Runs every sync, so a record fixed here stays fixed. Returns how many were merged."""
    merged = 0
    for m in c.execute("""SELECT id, full_name, first_name, last_name, chamber, state FROM members
                          WHERE bioguide IS NULL AND chamber IN ('House', 'Senate') ORDER BY id""").fetchall():
        p = match_unmatched(d, m["chamber"], m["full_name"], m["first_name"], m["last_name"], m["state"])
        if not p:
            continue
        dst = upsert_person(c, d, p, m["chamber"])
        if dst == m["id"]:
            continue
        moved = merge_members(c, m["id"], dst)
        log.info("Merged unmatched %s filer %r (id %s) into %s (id %s): %s", m["chamber"], m["full_name"], m["id"], p.official, dst, moved)
        merged += 1
    left = unmatched_report(c, d)
    if left:
        log.info("Filers still not matched to the member directory: %d (candidates and former staff file too)", len(left))
        for m in left[:50]:
            log.info("  Not matched: %s (%s, %s): %s", m["full_name"], m["chamber"], m["state"] or "no state", m["why"])
    return merged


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
