"""Earnings calls and annual shareholder meetings from SEC filings, with links to the company's own listen page.

Where the dates come from (all free, public SEC EDGAR filings, read with the same SEC_USER_AGENT):
- Earnings calls: the press release attached to an 8-K (item 2.02 results, or 7.01/8.01 announcements). Most say when
  the call is and where its webcast is, e.g. "will webcast live the earnings results conference call ... on Thursday,
  October 22, 2026, at 8:30 a.m. ET ... at www.lockheedmartin.com/investor". Big companies usually announce the next
  call only on a newswire, so an upcoming call is mostly an estimate (the app works that out from past report dates).
- Annual meetings: the proxy statement (DEF 14A), which gives the meeting's date, time and, for a virtual meeting, its
  address (often www.virtualshareholdermeeting.com/XXX2027).

Only the date, the time and the address of the company's or webcast host's page are kept. Nothing is recorded, copied or
rehosted. Addresses come from filings, so they are treated as untrusted: https only, a plain host name, no user name,
port or odd characters, and the page shows the host so the reader sees where a link goes.

The Form 4 step (floor/insiders.py) already reads each traded company's submissions file; it hands the list of filings to
note(), so finding candidates costs no extra requests. sync() then reads up to `budget` filing documents per run.
"""
from __future__ import annotations

import html
import logging
import os
import re
from datetime import date, datetime, time, timedelta
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

from .db import kv_get, kv_set
from .net import PoliteSession

log = logging.getLogger(__name__)

ARCHIVES = "https://www.sec.gov/Archives/edgar/data/"
LOOKBACK_DAYS = 400       # filings this recent are read (past calls for the page, last year's meeting for the estimate)
PER_TICKER = 6            # newest candidate 8-Ks kept per company
PROXY_BYTES = 400_000     # the meeting notice is on the first pages of a proxy statement, which can run to megabytes

MAX_TRIES = 3             # a filing that fails this often is left alone


def user_agent() -> str | None:
    return (os.environ.get("SEC_USER_AGENT") or "").strip() or None


# ---- Text ------------------------------------------------------------------------------------------------------

_TAG = re.compile(r"<(script|style)[^>]*>.*?</\1>|<[^>]+>", re.S | re.I)


def text_of(doc: str) -> str:
    """Visible text of an HTML or text filing, on one line."""
    t = _TAG.sub(" ", doc)
    t = html.unescape(t).replace("\xa0", " ")
    return re.sub(r"\s+", " ", t)


MONTHS = {m: i + 1 for i, m in enumerate(["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"])}
DATE_RE = re.compile(
    r"(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day,?\s+)?"
    r"(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)"
    r"\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b(?:,?\s+(20\d\d))?", re.I)
TIME_RE = re.compile(
    r"\b(\d{1,2})(?::(\d{2}))?\s*(a\.\s?m\.?|p\.\s?m\.?|am\b|pm\b)\s*"
    r"(?:\(?\s*(eastern|central|mountain|pacific|e[sd]?t|c[sd]?t|m[sd]?t|p[sd]?t)\b(?:\s+(?:daylight|standard))?(?:\s+time)?\)?)?", re.I)
ZONES = {"e": "America/New_York", "c": "America/Chicago", "m": "America/Denver", "p": "America/Los_Angeles"}
ZONE_NAMES = {"e": "ET", "c": "CT", "m": "MT", "p": "PT"}

CALL_WORDS = re.compile(r"conference call|earnings call|teleconference|webcast|audio cast|audiocast", re.I)
RESULTS_WORDS = re.compile(r"quarter|results|earnings|fiscal", re.I)
MEETING_WORDS = re.compile(r"annual meeting of (?:share|stock)holders|annual meeting", re.I)
# A replay's sentence ("a replay will be available until October 29 at 11:59 p.m.") names a date that isn't the call.
REPLAY_WORDS = re.compile(r"\breplay|rebroadcast|\barchived?\b|playback|on[- ]demand", re.I)
UNTIL_WORDS = re.compile(r"\b(?:until|through|thru|ending|expir(?:es|ing)(?: on)?|no later than)\s+"
                         r"(?:(?:approximately\s+)?\d{1,2}(?::\d{2})?\s*[ap]\.?\s?m\.?[^;!?]{0,20}?)?$", re.I)
HELD_WORDS = re.compile(r"will be held|to be held|is scheduled|will take place|will be conducted|will hold", re.I)


def parse_date(m: re.Match, filed: date) -> date | None:
    month, day = MONTHS[m.group(1)[:3].lower()], int(m.group(2))
    years = [int(m.group(3))] if m.group(3) else [filed.year, filed.year + 1]
    for y in years:
        try:
            d = date(y, month, day)
        except ValueError:
            continue
        if m.group(3) or d >= filed - timedelta(days=3):
            return d
    return None


def parse_time(m: re.Match) -> tuple[time, str | None]:
    h, mi = int(m.group(1)) % 12, int(m.group(2) or 0)
    if m.group(3).lower().startswith("p"):
        h += 12
    z = (m.group(4) or "")[:1].lower() or None
    return time(h, mi), z


# ---- Addresses -------------------------------------------------------------------------------------------------

URL_RE = re.compile(r"(?:https?://)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?:/[^\s<>\"'()\[\]{}]*)?", re.I)
HOST_OK = re.compile(r"^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$")
FIRST_LABELS = {"www", "investor", "investors", "ir", "events", "event", "edge", "webcast", "webcasts", "app", "central",
                "meetnow", "web", "register", "viavid", "onlinexperiences", "event.choruscall", "services"}
SKIP_HOSTS = ("sec.gov", "prnewswire.com", "businesswire.com", "globenewswire.com", "xbrl.org", "fasb.org")


def safe_url(raw: str) -> str | None:
    """A filing's address as an https link to a plain host, or None. A bare "www.x.com/ir" gets https:// in front and
    http:// becomes https://, since a filing's visible text often leaves the scheme out."""
    u = raw.strip().rstrip(".,;:!?'\"")
    has_scheme = u.lower().startswith(("http://", "https://"))
    host_part = re.sub(r"^https?://", "", u, flags=re.I).split("/")[0].lower()
    if not has_scheme and host_part.split(".")[0] not in FIRST_LABELS:
        return None  # "Inc.", "a.m." and the like are not addresses
    u = "https://" + re.sub(r"^https?://", "", u, flags=re.I)
    if len(u) > 300:
        return None
    p = urlsplit(u)
    host = (p.hostname or "").lower()
    if p.username or p.password or p.port or not HOST_OK.match(host) or host != p.netloc.lower():
        return None
    if any(host == h or host.endswith("." + h) for h in SKIP_HOSTS):
        return None
    if re.search(r"[^A-Za-z0-9\-._~/?#&=%+:@!$,;*]", u):
        return None
    return u


def first_url(window: str) -> str | None:
    for m in URL_RE.finditer(window):
        u = safe_url(m.group(0))
        if u:
            return u
    return None


IR_PATH = re.compile(r"(?:^|[/._-])(?:ir|investors?|investor-relations|webcasts?|events?|earnings|results|presentations?|"
                     r"quarterly|financial-information|news-events)(?:$|[/._-])", re.I)
IR_HOSTS = {"investor", "investors", "ir", "events", "event", "edge", "webcast", "webcasts", "viavid", "onlinexperiences",
            "event.choruscall", "app", "register"}


def is_home(u: str | None) -> bool:
    """A bare company home page ("https://www.jpmorganchase.com"), which says nothing about the call."""
    if not u:
        return False
    p = urlsplit(u)
    return p.path in ("", "/") and not p.query


def url_rank(u: str) -> int:
    """2 for an investor-relations or webcast page, 1 for another page on a site, 0 for a bare home page."""
    p = urlsplit(u)
    host = (p.hostname or "").lower()
    if host.split(".")[0] in IR_HOSTS or IR_PATH.search(p.path):
        return 2
    return 0 if is_home(u) else 1


def best_url(near: str, window: str, doc: str) -> str | None:
    """The best page for the call: an investor-relations or webcast address near the mention, then one anywhere in the
    press release, then any other page near the mention. A bare home page only when nothing else is named."""
    seen: list[str] = []
    for part in (near, window):
        for m in URL_RE.finditer(part):
            u = safe_url(m.group(0))
            if u and u not in seen:
                seen.append(u)
    best = max(seen, key=url_rank, default=None)  # max keeps the first of equal rank, so nearer wins a tie
    if best and url_rank(best) == 2:
        return best
    for m in URL_RE.finditer(doc):
        u = safe_url(m.group(0))
        if u and url_rank(u) == 2:
            return u
    return best


# ---- Finding events in a document ------------------------------------------------------------------------------

def _ends_something(text: str, at: int) -> bool:
    """A date or time that closes a period ("available until October 29 at 11:59 p.m."), not one that starts an event."""
    return bool(UNTIL_WORDS.search(text[max(0, at - 60):at]))


def _sentence(text: str, a: int, b: int) -> str:
    """The sentence around text[a:b], at most a few hundred characters each way."""
    lo = text.rfind(". ", max(0, a - 300), a)
    hi = text.find(". ", b, min(len(text), b + 300))
    return text[(lo + 2 if lo >= 0 else max(0, a - 300)):(hi if hi >= 0 else min(len(text), b + 300))]


def is_replay(text: str, a: int, b: int) -> bool:
    """A mention of the call that is about its replay or archive, not the live call."""
    s = _sentence(text, a, b)
    return bool(REPLAY_WORDS.search(s)) and not re.search(r"\blive\b", s, re.I)


def _event(window: str, anchor: int, filed: date, lo: date, hi: date) -> dict | None:
    """The date (and time) nearest the anchor in a window, if it falls between lo and hi."""
    best = None
    for m in DATE_RE.finditer(window):
        d = parse_date(m, filed)
        if d and lo <= d <= hi and not _ends_something(window, m.start()):
            dist = abs(m.start() - anchor)
            if best is None or dist < best[0]:
                best = (dist, d, m)
    if best is None:
        if re.search(r"\btoday\b", window, re.I) and lo <= filed <= hi:
            best = (0, filed, None)
        else:
            return None
    _, d, m = best
    pos = m.start() if m else anchor
    t = min((x for x in TIME_RE.finditer(window) if not _ends_something(window, x.start())),
            key=lambda x: abs(x.start() - pos), default=None)
    out = {"event_date": d, "time_text": None, "starts_at": None}
    if t and abs(t.start() - pos) < 200:
        tm, z = parse_time(t)
        out["time_text"] = tm.strftime("%I:%M %p").lstrip("0") + (" " + ZONE_NAMES[z] if z else "")
        if z:
            out["starts_at"] = datetime.combine(d, tm, ZoneInfo(ZONES[z]))
    return out


def find_calls(doc: str, filed: date) -> list[dict]:
    """Earnings calls named in an 8-K or its press release: date, time and webcast page."""
    t = text_of(doc)
    found: dict[date, dict] = {}
    for k in CALL_WORDS.finditer(t):
        if is_replay(t, k.start(), k.end()):
            continue
        a, b = max(0, k.start() - 350), min(len(t), k.end() + 450)
        window = t[a:b]
        if not RESULTS_WORDS.search(window):
            continue
        ev = _event(window, k.start() - a, filed, filed - timedelta(days=3), filed + timedelta(days=120))
        if not ev:
            continue
        ev["url"] = best_url(t[k.start():min(len(t), k.end() + 700)], window, t)
        prev = found.get(ev["event_date"])
        # Keep the richest reading of the same call (with a time and a link beats one without).
        if not prev or (bool(ev["time_text"]) + bool(ev["url"])) > (bool(prev["time_text"]) + bool(prev["url"])):
            found[ev["event_date"]] = {**ev, "kind": "earnings_call"}
    return list(found.values())


VIRTUAL_HOSTS = re.compile(r"(?:www\.)?(?:virtualshareholdermeeting\.com|meetnow\.global|web\.lumiagm\.com|lumiconnect\.com|"
                           r"register\.proxypush\.com|central\.virtualshareholdermeeting\.com|meetings\.computershare\.com)"
                           r"(?:/[^\s<>\"'()\[\]{}]*)?", re.I)


def find_meeting(doc: str, filed: date) -> dict | None:
    """The annual meeting in a proxy statement: date, time and, for a virtual meeting, its address."""
    t = text_of(doc)[:120_000]
    for k in MEETING_WORDS.finditer(t):
        a, b = max(0, k.start() - 200), min(len(t), k.end() + 500)
        window = t[a:b]
        if not HELD_WORDS.search(window):
            continue
        ev = _event(window, k.start() - a, filed, filed, filed + timedelta(days=150))
        if not ev:
            continue
        v = VIRTUAL_HOSTS.search(t[a:min(len(t), a + 4000)])
        ev["url"] = safe_url(v.group(0)) if v else None
        return {**ev, "kind": "annual_meeting"}
    return None


# ---- Storing and fetching --------------------------------------------------------------------------------------

def note(c, ticker: str, cik: int, sub: dict, today: date | None = None) -> int:
    """Record a company's recent 8-Ks that may name a call, and its proxy statements, from a submissions block."""
    today = today or date.today()
    keys = ("accessionNumber", "filingDate", "form", "primaryDocument", "items")
    rows = list(zip(*(sub.get(k, []) for k in keys)))
    eights = [r for r in rows if r[2] == "8-K" and any(i in (r[4] or "").split(",") for i in ("2.02", "7.01", "8.01"))]
    proxies = [r for r in rows if r[2] == "DEF 14A"]
    n = 0
    for acc, filed, form, doc, items in sorted(eights, key=lambda r: r[1], reverse=True)[:PER_TICKER] + proxies[:2]:
        f = date.fromisoformat(filed)
        if f < today - timedelta(days=LOOKBACK_DAYS):
            continue
        n += c.execute("""INSERT INTO event_filings (accession, ticker, cik, form, filed, primary_doc, items)
                          VALUES (%s,%s,%s,%s,%s,%s,%s) ON CONFLICT (accession) DO NOTHING""",
                       (acc, ticker, cik, form, f, doc, items)).rowcount
    return n


def filing_url(cik: int, acc: str, name: str) -> str:
    return f"{ARCHIVES}{cik}/{acc.replace('-', '')}/{name}"


def exhibit_names(index: dict, primary: str) -> list[str]:
    """Press release exhibits in a filing's index, most likely first."""
    names = [i.get("name", "") for i in index.get("directory", {}).get("item", [])]
    docs = [n for n in names if n.lower().endswith((".htm", ".html", ".txt")) and n != primary and not n.lower().endswith("-index.htm")]
    score = lambda n: (0 if re.search(r"ex[-_ ]?99[-_.]?0?1|991|99-1|99_1", n, re.I) else 1 if re.search(r"99|press|release|earn", n, re.I) else 2)
    return [n for n in sorted(docs, key=score) if score(n) < 2][:2]


def save(c, ticker: str, ev: dict, f: dict) -> None:
    c.execute("""INSERT INTO company_events (ticker, kind, event_date, time_text, starts_at, url, accession, source_url, filed)
                 VALUES (%(t)s,%(kind)s,%(event_date)s,%(time_text)s,%(starts_at)s,%(url)s,%(acc)s,%(src)s,%(filed)s)
                 ON CONFLICT (ticker, kind, event_date) DO UPDATE SET
                   time_text = coalesce(EXCLUDED.time_text, company_events.time_text),
                   starts_at = coalesce(EXCLUDED.starts_at, company_events.starts_at),
                   url = coalesce(EXCLUDED.url, company_events.url),
                   accession = EXCLUDED.accession, source_url = EXCLUDED.source_url, filed = EXCLUDED.filed""",
              {**ev, "t": ticker, "acc": f["accession"], "src": f["src"], "filed": f["filed"]})


RULES_VERSION = "2"  # bump when find_calls changes, so the stored calls are read again with the new rules


def cleanup(c) -> int:
    """Once per RULES_VERSION: drop the earnings calls read with older rules (a replay's end time stored as a call, a
    bare home page as its link) and mark their filings unread, so the next sync reads them again. Annual meetings stay."""
    if kv_get(c, "calls_rules") == RULES_VERSION:
        return 0
    n = c.execute("DELETE FROM company_events WHERE kind = 'earnings_call'").rowcount
    c.execute("UPDATE event_filings SET parsed_at = NULL, found = NULL, tries = 0 WHERE form <> 'DEF 14A'")
    kv_set(c, "calls_rules", RULES_VERSION)
    return n


def sync(c, s: PoliteSession, since: date, budget: int = 300) -> dict:
    """Read the documents of noted filings, newest first, at most `budget` requests a run."""
    if not user_agent():
        return {"skipped": "no SEC_USER_AGENT"}
    out = {"filings": 0, "calls": 0, "meetings": 0, "errors": 0}
    cleared = cleanup(c)
    if cleared:
        out["cleared_for_reread"] = cleared
        c.commit()
    used = 0
    todo = c.execute("""SELECT e.* FROM event_filings e
                        LEFT JOIN (SELECT ticker, count(*) AS n FROM trades WHERE trade_date >= current_date - 730 GROUP BY ticker) p
                          ON p.ticker = e.ticker
                        WHERE e.parsed_at IS NULL AND e.tries < %s
                        ORDER BY coalesce(p.n, 0) DESC, e.filed DESC LIMIT %s""",
                     (MAX_TRIES, budget)).fetchall()
    for f in todo:
        if used >= budget:
            break
        try:
            found: list[dict] = []
            if f["form"] == "DEF 14A":
                url = filing_url(f["cik"], f["accession"], f["primary_doc"])
                r = s.get(url, headers={"Range": f"bytes=0-{PROXY_BYTES}"})
                used += 1
                r.raise_for_status()
                m = find_meeting(r.text[:PROXY_BYTES * 2], f["filed"])
                found = [m] if m else []
                src = url
            else:
                base = filing_url(f["cik"], f["accession"], "")
                r = s.get(base + "index.json")
                used += 1
                r.raise_for_status()
                src = base + f["primary_doc"]
                for name in exhibit_names(r.json(), f["primary_doc"]) + [f["primary_doc"]]:
                    if used >= budget:
                        break
                    d = s.get(base + name)
                    used += 1
                    if not d.ok:
                        continue
                    found = find_calls(d.text, f["filed"])
                    if found:
                        src = base + name
                        break
            for ev in found:
                save(c, f["ticker"], ev, {"accession": f["accession"], "src": src, "filed": f["filed"]})
                out["meetings" if ev["kind"] == "annual_meeting" else "calls"] += 1
            c.execute("UPDATE event_filings SET parsed_at = now(), found = %s WHERE accession = %s", (len(found), f["accession"]))
            out["filings"] += 1
        except Exception as e:
            out["errors"] += 1
            c.execute("UPDATE event_filings SET tries = tries + 1 WHERE accession = %s", (f["accession"],))
            log.warning("SEC filing %s for %s failed: %s", f["accession"], f["ticker"], e)
    return out
