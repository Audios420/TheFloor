"""SEC EDGAR Form 4: company insiders' open-market purchases, and the insider_buy context flag.

The same submissions files also give earnings release dates (floor/earnings.py) and the filings that name earnings
calls and annual meetings (floor/calls.py).

The SEC asks every automated client to identify itself, so this step runs only when SEC_USER_AGENT is set to a name and
contact email, e.g. "TheFloor you@example.com". It stays under the SEC's 10 requests a second.

insider_buy: a member bought a stock, and an officer, director or 10% owner of that company bought shares on the open
market (transaction code P) within INSIDER_DAYS before or after. It counts purchases only: grants, option exercises and
sales are ignored, and insiders often buy for their own reasons (a planned purchase, a show of confidence after a drop).
"""
from __future__ import annotations

import logging
import os
import xml.etree.ElementTree as ET
from datetime import date, timedelta

from . import calls, earnings
from .flagstore import replace_flags
from .net import PoliteSession

log = logging.getLogger(__name__)

INSIDER_DAYS = 30
FILE_LAG = 7          # Form 4 is due within 2 business days; leave room
TICKERS_URL = "https://www.sec.gov/files/company_tickers.json"
SUBMISSIONS = "https://data.sec.gov/submissions/"
ARCHIVES = "https://www.sec.gov/Archives/edgar/data/"


def user_agent() -> str | None:
    return (os.environ.get("SEC_USER_AGENT") or "").strip() or None


def sec_ticker(t: str) -> str:
    return t.upper().replace(".", "-").replace("/", "-")


def refresh_ciks(c, s: PoliteSession) -> int:
    r = s.get(TICKERS_URL)
    r.raise_for_status()
    n = 0
    for row in r.json().values():
        c.execute("""INSERT INTO sec_ciks (ticker, cik, title, updated_at) VALUES (%s, %s, %s, now())
                     ON CONFLICT (ticker) DO UPDATE SET cik = EXCLUDED.cik, title = EXCLUDED.title, updated_at = now()""",
                  (row["ticker"].upper(), int(row["cik_str"]), row.get("title")))
        n += 1
    return n


def form4_list(sub: dict) -> list[dict]:
    """Form 4 filings from one submissions JSON block ({accessionNumber: [...], form: [...], ...})."""
    out = []
    keys = ("accessionNumber", "filingDate", "form", "primaryDocument")
    for acc, filed, form, doc in zip(*(sub.get(k, []) for k in keys)):
        if form == "4":
            out.append({"accession": acc, "filed": date.fromisoformat(filed), "doc": doc})
    return out


def xml_url(cik: int, accession: str, doc: str) -> str:
    """primaryDocument is often the rendered page (xslF345X05/form4.xml); the raw XML has the same name without the folder."""
    return f"{ARCHIVES}{cik}/{accession.replace('-', '')}/{doc.split('/')[-1]}"


def _v(el, path: str) -> str | None:
    x = el.find(path)
    if x is None:
        return None
    v = x.find("value")
    t = (v.text if v is not None else x.text) or ""
    return t.strip() or None


def _yes(s: str | None) -> bool:
    return (s or "").strip().lower() in ("1", "true")


def parse_form4(xml: str) -> list[dict]:
    """Open-market purchases (code P, acquired) in one Form 4: insider, role, date, shares, price."""
    root = ET.fromstring(xml)
    owners = []
    for o in root.findall("reportingOwner"):
        rel = o.find("reportingOwnerRelationship")
        roles = []
        if rel is not None:
            if _yes(_v(rel, "isOfficer")) or rel.findtext("officerTitle"):
                roles.append((rel.findtext("officerTitle") or "Officer").strip())
            if _yes(_v(rel, "isDirector")):
                roles.append("Director")
            if _yes(_v(rel, "isTenPercentOwner")):
                roles.append("10% owner")
        owners.append(((o.findtext("reportingOwnerId/rptOwnerName") or "").strip(), ", ".join(roles) or None))
    name, role = owners[0] if owners else ("Unknown", None)
    out = []
    for t in root.findall("nonDerivativeTable/nonDerivativeTransaction"):
        code = (t.findtext("transactionCoding/transactionCode") or "").strip()
        ad = _v(t, "transactionAmounts/transactionAcquiredDisposedCode")
        d = _v(t, "transactionDate")
        if code != "P" or ad not in (None, "A") or not d:
            continue
        shares = _v(t, "transactionAmounts/transactionShares")
        price = _v(t, "transactionAmounts/transactionPricePerShare")
        out.append({"insider": name.title() if name.isupper() else name, "role": role, "trade_date": date.fromisoformat(d[:10]),
                    "shares": float(shares) if shares else None, "price": float(price) if price else None})
    return out


# Every traded ticker (buys and sells, for earnings dates); `dates` holds stock-buy dates only (for Form 4s).
WINDOWS_SQL = """
SELECT t.ticker, min(t.trade_date) AS first, max(t.trade_date) AS last,
       array_agg(DISTINCT t.trade_date) FILTER (WHERE t.type = 'buy' AND t.option_kind IS NULL
                                                AND coalesce(t.asset_type, 'Stock') = 'Stock') AS dates
FROM trades t
LEFT JOIN sec_reads r ON r.ticker = t.ticker
WHERE t.type IN ('buy', 'sell') AND t.ticker IS NOT NULL AND t.trade_date >= %s
  AND (r.read_at IS NULL OR r.read_at < now() - make_interval(hours => %s))
GROUP BY t.ticker
ORDER BY bool_or(r.ticker IS NULL) DESC, count(*) DESC, max(t.trade_date) DESC
"""
REREAD_HOURS = 20   # a company's filing list is read again after this, for new 8-Ks, earnings reports and Form 4s


def sync(c, s: PoliteSession, since: date, budget: int = 3000) -> dict:
    """Read Form 4s filed near members' stock buys since `since`, at most `budget` requests a run."""
    if not user_agent():
        return {"skipped": "no SEC_USER_AGENT"}
    out = {"tickers": 0, "forms": 0, "buys": 0, "errors": 0}
    used = 0
    if not c.execute("SELECT 1 FROM sec_ciks WHERE updated_at > now() - interval '7 days' LIMIT 1").fetchone():
        refresh_ciks(c, s)
        used += 1
        c.commit()
    ciks = {r["ticker"]: r["cik"] for r in c.execute("SELECT ticker, cik FROM sec_ciks")}
    seen = {r["accession"] for r in c.execute("SELECT accession FROM insider_filings")}
    for w in c.execute(WINDOWS_SQL, (since, REREAD_HOURS)).fetchall():
        cik = ciks.get(sec_ticker(w["ticker"]))
        if not cik or used >= budget:
            continue
        out["tickers"] += 1
        try:
            r = s.get(f"{SUBMISSIONS}CIK{cik:010d}.json")
            used += 1
            r.raise_for_status()
            j = r.json()
            recent = j.get("filings", {}).get("recent", {})
            forms = form4_list(recent)
            out["earnings"] = out.get("earnings", 0) + earnings.save(c, w["ticker"], earnings.earnings_list(recent))
            # Recent 8-Ks and proxy statements that may name a call or the annual meeting (read by floor/calls.py).
            calls.note(c, w["ticker"], cik, recent)
            c.execute("""INSERT INTO sec_reads (ticker, read_at) VALUES (%s, now())
                         ON CONFLICT (ticker) DO UPDATE SET read_at = now()""", (w["ticker"],))
            lo = w["first"] - timedelta(days=INSIDER_DAYS)
            # Older filings live in extra files; read the ones that overlap the window.
            for f in j.get("filings", {}).get("files", []):
                if f.get("filingTo") and date.fromisoformat(f["filingTo"]) >= lo and used < budget:
                    rr = s.get(SUBMISSIONS + f["name"])
                    used += 1
                    if rr.ok:
                        forms += form4_list(rr.json())
                        earnings.save(c, w["ticker"], earnings.earnings_list(rr.json()))
        except Exception as e:
            out["errors"] += 1
            log.warning("SEC submissions for %s failed: %s", w["ticker"], e)
            continue
        dates = w["dates"] or []
        for f in forms:
            if f["accession"] in seen or used >= budget:
                continue
            # Only filings that could hold a purchase within INSIDER_DAYS of one of the member buys.
            if not any(d - timedelta(days=INSIDER_DAYS) <= f["filed"] <= d + timedelta(days=INSIDER_DAYS + FILE_LAG) for d in dates):
                continue
            try:
                r = s.get(xml_url(cik, f["accession"], f["doc"]))
                used += 1
                r.raise_for_status()
                buys = parse_form4(r.text)
                status = "ok"
            except Exception as e:
                buys, status = [], "error"
                out["errors"] += 1
                log.warning("Form 4 %s failed: %s", f["accession"], e)
            c.execute("INSERT INTO insider_filings (accession, ticker, filed, status) VALUES (%s,%s,%s,%s) ON CONFLICT DO NOTHING",
                      (f["accession"], w["ticker"], f["filed"], status))
            for i, b in enumerate(buys):
                c.execute("""INSERT INTO insider_buys (accession, row_no, ticker, insider, role, trade_date, shares, price)
                             VALUES (%s,%s,%s,%s,%s,%s,%s,%s) ON CONFLICT DO NOTHING""",
                          (f["accession"], i, w["ticker"], b["insider"], b["role"], b["trade_date"], b["shares"], b["price"]))
            seen.add(f["accession"])
            out["forms"] += 1
            out["buys"] += len(buys)
        c.commit()
    out["requests"] = used
    out["budget_hit"] = used >= budget
    return out


FLAGS_SQL = """
SELECT t.id, t.trade_date,
       json_agg(json_build_object('insider', b.insider, 'role', b.role, 'date', b.trade_date,
                                  'value', b.shares * b.price) ORDER BY b.trade_date) AS buys
FROM trades t
JOIN insider_buys b ON b.ticker = t.ticker AND b.trade_date BETWEEN t.trade_date - %(days)s AND t.trade_date + %(days)s
WHERE t.type = 'buy' AND t.option_kind IS NULL
GROUP BY t.id, t.trade_date
"""


def compute_flags(c) -> int:
    """Rebuild insider_buy flags from stored purchases. Returns how many trades are flagged."""
    found: dict[int, dict] = {}
    for r in c.execute(FLAGS_SQL, {"days": INSIDER_DAYS}).fetchall():
        names: list[str] = []
        for b in r["buys"]:
            label = b["insider"] + (f" ({b['role']})" if b["role"] else "")
            if label not in names:
                names.append(label)
        total = sum(b["value"] or 0 for b in r["buys"])
        detail = {"count": len(r["buys"]), "people": len(names), "names": names[:3], "first": r["buys"][0]["date"],
                  "last": r["buys"][-1]["date"], "value": round(total) if total else None}
        found[r["id"]] = detail
    return replace_flags(c, "insider_buy", found)
