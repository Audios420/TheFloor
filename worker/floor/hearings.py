"""Congress.gov committee meetings, and the before_hearing context flag.

Needs a free api.data.gov key (CONGRESS_API_KEY, or DATA_GOV_API_KEY for one key across Congress.gov and the FEC).
Without one the step is skipped. Congress.gov allows 5,000 requests an hour per key.

before_hearing: a member traded a stock, and within HEARING_DAYS a committee they sit on held a hearing or markup whose
title, or a witness's organization, names the company. It shows timing only: hearings are usually announced a week or
more ahead, and a title match can be loose (a company named in passing). Committee seats are today's, so an older trade
may be matched to a committee the member joined later.
"""
from __future__ import annotations

import logging
import os
import time
from bisect import bisect_left
from datetime import date, datetime, timedelta

from .db import kv_get, kv_set
from .flagstore import replace_flags
from .names import core_name, mentions
from .net import PoliteSession, stop_time

log = logging.getLogger(__name__)

API = "https://api.congress.gov/v3"
HEARING_DAYS = 30
TYPES = {"Hearing", "Markup"}
SENATE_TYPES = TYPES | {"Meeting"}  # Congress.gov lists every Senate meeting, hearings included, as "Meeting"
MAX_ERRORS = 5   # in a row: the site is down or refusing, so leave the rest for later
FAILED_KEY = "hearings_failed"   # kv: {event id: the update time that failed}
DEAD = {"Canceled", "Cancelled", "Postponed"}


def api_key() -> str | None:
    return os.environ.get("CONGRESS_API_KEY") or os.environ.get("DATA_GOV_API_KEY") or None


def congress_for(d: date) -> int:
    """The Congress in session on date d (the 119th runs Jan 3, 2025 to Jan 3, 2027)."""
    year = d.year - (1 if (d.month, d.day) < (1, 3) else 0)
    return (year - 1789) // 2 + 1


def parent_committee(system_code: str | None) -> str | None:
    """Congress.gov system codes look like hsas00 (committee) or hsas25 (a subcommittee); thomas ids like HSAS."""
    if not system_code or len(system_code) < 4:
        return None
    return system_code[:4].upper()


def congresses(since: date, today: date) -> list[int]:
    """Newest first, so upcoming hearings don't wait behind years of old ones. The next Congress is asked for from
    December before it sits, when its first meetings can be on the calendar."""
    last = congress_for(today + timedelta(days=45))
    return list(range(last, congress_for(since) - 1, -1))


def parse_meeting(d: dict) -> dict:
    """One committee-meeting detail response (the object under "committeeMeeting") as a hearings row."""
    comms = d.get("committees") or []
    when = d.get("date")
    return {
        "event_id": str(d["eventId"]),
        "congress": int(d.get("congress") or 0),
        "chamber": d.get("chamber") or "",
        "committee_ids": sorted({c for c in (parent_committee(x.get("systemCode")) for x in comms) if c}),
        "committees": [x.get("name") or "" for x in comms],
        "title": (d.get("title") or "").strip(),
        "meeting_type": d.get("type"),
        "status": d.get("meetingStatus"),
        "starts_at": datetime.fromisoformat(when.replace("Z", "+00:00")) if when else None,
        "witness_orgs": sorted({(w.get("organization") or "").strip() for w in (d.get("witnesses") or []) if w.get("organization")}),
        "api_updated": d.get("updateDate"),
    }


def save_meeting(c, row: dict) -> None:
    c.execute("""INSERT INTO hearings (event_id, congress, chamber, committee_ids, committees, title, meeting_type, status,
                                       starts_at, witness_orgs, api_updated, fetched_at)
                 VALUES (%(event_id)s, %(congress)s, %(chamber)s, %(committee_ids)s, %(committees)s, %(title)s,
                         %(meeting_type)s, %(status)s, %(starts_at)s, %(witness_orgs)s, %(api_updated)s, now())
                 ON CONFLICT (event_id) DO UPDATE SET congress = EXCLUDED.congress, chamber = EXCLUDED.chamber,
                   committee_ids = EXCLUDED.committee_ids, committees = EXCLUDED.committees, title = EXCLUDED.title,
                   meeting_type = EXCLUDED.meeting_type, status = EXCLUDED.status, starts_at = EXCLUDED.starts_at,
                   witness_orgs = EXCLUDED.witness_orgs, api_updated = EXCLUDED.api_updated, fetched_at = now()""", row)


def sync(c, s: PoliteSession, since: date, budget: int = 1500) -> dict:
    """Fetch meetings of every Congress since `since`, refetching only new or changed ones, at most `budget` details and
    OUTSIDE_MINUTES of them (Congress.gov took about 4 seconds an answer in Dec 2026).

    Newest Congress first, and within it the latest changed first, so new and moved hearings never wait behind the backlog.
    A meeting that failed before goes last, so a few bad ones can't use up every run."""
    key = api_key()
    if not key:
        return {"skipped": "no CONGRESS_API_KEY or DATA_GOV_API_KEY"}
    known = {r["event_id"]: r["api_updated"] for r in c.execute("SELECT event_id, api_updated FROM hearings")}
    out = {"listed": 0, "fetched": 0, "errors": 0}
    failed_before = kv_get(c, FAILED_KEY) or {}
    todo: list[tuple[str, str, str | None]] = []   # event id, address, and the list's own update time
    for congress in congresses(since, date.today()):
        changed = []
        for chamber in ("house", "senate"):
            offset = 0
            while True:
                r = s.get(f"{API}/committee-meeting/{congress}/{chamber}",
                          params={"api_key": key, "format": "json", "limit": 250, "offset": offset})
                if r.status_code == 404:  # a Congress with nothing listed yet
                    break
                r.raise_for_status()
                items = r.json().get("committeeMeetings") or []
                for it in items:
                    out["listed"] += 1
                    eid = str(it.get("eventId"))
                    if known.get(eid) != it.get("updateDate"):
                        changed.append((eid, it.get("url") or f"{API}/committee-meeting/{congress}/{chamber}/{eid}", it.get("updateDate")))
                if len(items) < 250:
                    break
                offset += 250
        todo += sorted(changed, key=lambda x: x[2] or "", reverse=True)
    todo.sort(key=lambda x: x[0] in failed_before and failed_before[x[0]] == x[2])  # stable: keeps the order above
    failed = {eid: u for eid, _, u in todo if eid in failed_before and failed_before[eid] == u}
    stop, tried, in_a_row = stop_time(), 0, 0   # counted from after the lists, so every run reads some meetings
    for eid, url, updated in todo[:budget]:
        if time.monotonic() >= stop or in_a_row >= MAX_ERRORS:
            break
        tried += 1
        try:
            r = s.get(url.split("?")[0], params={"api_key": key, "format": "json"})
            r.raise_for_status()
            row = parse_meeting(r.json()["committeeMeeting"])
            # Kept as the list gives it, because that's what the next sync compares: the meeting's own page can write the
            # same time another way, and every meeting would then be fetched again on every sync.
            row["api_updated"] = updated or row["api_updated"]
            with c.transaction():  # a row the database turns down undoes itself, not the ones before it
                save_meeting(c, row)
            out["fetched"] += 1
            in_a_row = 0
            failed.pop(eid, None)
        except Exception as e:  # one bad meeting shouldn't stop the rest
            out["errors"] += 1
            in_a_row += 1
            failed[eid] = updated
            log.warning("Committee meeting %s failed: %s", url, e)
        if tried % 25 == 0:
            c.commit()
    # Failed ones aren't counted as left: they're tried again after the next sync, not on every run.
    out["left"] = 0 if in_a_row >= MAX_ERRORS else sum(eid not in failed for eid, *_ in todo[tried:])
    kv_set(c, FAILED_KEY, failed)
    c.commit()
    return out


class HearingIndex:
    """Hearings and markups by committee, in date order, for quick lookups by trade date."""

    def __init__(self, hearings: list[dict]):
        self.by: dict[str, list[tuple[date, dict]]] = {}
        for h in hearings:
            types = SENATE_TYPES if h["chamber"] == "Senate" else TYPES
            if not h["starts_at"] or h["meeting_type"] not in types or h["status"] in DEAD:
                continue
            for cid in h["committee_ids"]:
                self.by.setdefault(cid, []).append((h["starts_at"].date(), h))
        for lst in self.by.values():
            lst.sort(key=lambda x: x[0])

    def window(self, committees: set[str], start: date, days: int):
        seen = set()
        out = []
        for cid in committees:
            lst = self.by.get(cid, [])
            i = bisect_left(lst, start, key=lambda x: x[0])
            while i < len(lst) and lst[i][0] <= start + timedelta(days=days):
                h = lst[i][1]
                if h["event_id"] not in seen:
                    seen.add(h["event_id"])
                    out.append((lst[i][0], h))
                i += 1
        return sorted(out, key=lambda x: x[0])


def find_match(trade_date: date, core: str, committees: set[str], index: HearingIndex) -> dict | None:
    """The first hearing within HEARING_DAYS after the trade, by one of `committees`, that names the company."""
    for d, h in index.window(committees, trade_date, HEARING_DAYS):
        via = "title" if mentions(h["title"], core) else "witness" if any(mentions(o, core) for o in h["witness_orgs"]) else None
        if via:
            return {"hearing_date": d.isoformat(), "days": (d - trade_date).days, "title": h["title"][:200],
                    "committee": next((n for n in h["committees"] if n), None), "via": via, "event_id": h["event_id"],
                    "congress": h["congress"], "chamber": h["chamber"]}
    return None


def compute_flags(c) -> int:
    """Rebuild before_hearing flags from stored hearings. Returns how many trades are flagged."""
    hearings = c.execute("""SELECT event_id, congress, chamber, committee_ids, committees, title, meeting_type, status,
                                   starts_at, witness_orgs FROM hearings
                            WHERE starts_at IS NOT NULL ORDER BY starts_at""").fetchall()
    if not hearings:
        return replace_flags(c, "before_hearing", {})
    index = HearingIndex(hearings)
    seats: dict[int, set[str]] = {}
    for r in c.execute("SELECT member_id, committee_id FROM member_committees"):
        seats.setdefault(r["member_id"], set()).add(r["committee_id"])
    first = hearings[0]["starts_at"].date() - timedelta(days=HEARING_DAYS)
    trades = c.execute("""SELECT t.id, t.member_id, t.trade_date, s.name FROM trades t JOIN securities s ON s.ticker = t.ticker
                          WHERE t.ticker IS NOT NULL AND t.trade_date >= %s AND t.member_id = ANY(%s)""",
                       (first, list(seats))).fetchall()
    found: dict[int, dict] = {}
    for t in trades:
        core = core_name(t["name"])
        if not core or not t["trade_date"]:
            continue
        m = find_match(t["trade_date"], core, seats[t["member_id"]], index)
        if m:
            found[t["id"]] = m
    return replace_flags(c, "before_hearing", found)
