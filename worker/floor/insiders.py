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
from .db import kv_get, kv_set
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


def _int(s: str | None) -> int | None:
    s = (s or "").strip()
    return int(s) if s.isdigit() else None


def read_form4(xml: str) -> dict:
    """One Form 4: its issuer (CIK and trading symbol) and the open-market purchases (code P, acquired) in it.

    A Form 4 is about the issuer's shares. The same filing is listed in every reporting owner's submissions file too, so a
    company that is a 10% owner of another company (JPMorgan Chase & Co in a fund it holds, say) has that company's Form 4s
    in its own list; the caller checks the issuer. A reporting owner that is the issuer itself isn't an insider and is left
    out."""
    root = ET.fromstring(xml)
    icik = _int(root.findtext("issuer/issuerCik"))
    symbol = (root.findtext("issuer/issuerTradingSymbol") or "").strip().upper() or None
    owners = []
    all_owners = root.findall("reportingOwner")
    for o in all_owners:
        if icik is not None and _int(o.findtext("reportingOwnerId/rptOwnerCik")) == icik:
            continue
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
    out = {"issuer_cik": icik, "issuer_symbol": symbol, "buys": []}
    if all_owners and not owners:
        return out  # the only reporting owner is the company itself
    name, role = owners[0] if owners else ("Unknown", None)
    for t in root.findall("nonDerivativeTable/nonDerivativeTransaction"):
        code = (t.findtext("transactionCoding/transactionCode") or "").strip()
        ad = _v(t, "transactionAmounts/transactionAcquiredDisposedCode")
        d = _v(t, "transactionDate")
        if code != "P" or ad not in (None, "A") or not d:
            continue
        shares = _v(t, "transactionAmounts/transactionShares")
        price = _v(t, "transactionAmounts/transactionPricePerShare")
        out["buys"].append({"insider": name.title() if name.isupper() else name, "role": role,
                            "trade_date": date.fromisoformat(d[:10]),
                            "shares": float(shares) if shares else None, "price": float(price) if price else None})
    return out


def parse_form4(xml: str) -> list[dict]:
    """Open-market purchases (code P, acquired) in one Form 4: insider, role, date, shares, price."""
    return read_form4(xml)["buys"]


def issuer_matches(f4: dict, cik: int, ticker: str) -> bool:
    """True if a Form 4 is about this company's shares: the issuer CIK, or the trading symbol where no CIK is given."""
    if f4["issuer_cik"] is not None:
        return f4["issuer_cik"] == cik
    if f4["issuer_symbol"]:
        return sec_ticker(f4["issuer_symbol"]) == sec_ticker(ticker)
    return True


def merge_blocks(blocks: list[dict]) -> dict:
    """Submissions blocks (recent and the older "files" pages) as one block of parallel lists, padded so they stay aligned."""
    keys: list[str] = []
    for b in blocks:
        keys += [k for k, v in b.items() if isinstance(v, list) and k not in keys]
    out: dict[str, list] = {k: [] for k in keys}
    for b in blocks:
        n = len(b.get("accessionNumber") or [])
        for k in keys:
            v = list(b.get(k) or [])[:n]
            out[k] += v + [""] * (n - len(v))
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

RULES_VERSION = "2"  # bump when the Form 4 reading changes, so the filings that gave purchases are read again


def cleanup(c) -> int:
    """Once per RULES_VERSION: drop the Form 4s that gave purchases (and, by cascade, the purchases), so the next reads
    store them again with the current rules. Version 2 checks the issuer: before it, a Form 4 listed in a company's file
    because that company was a reporting owner (JPMorgan Chase & Co as a 10% owner of another issuer) counted as an
    insider purchase of the company's own stock."""
    if kv_get(c, "insider_rules") == RULES_VERSION:
        return 0
    # The companies whose purchases go are read again on this run, not 20 hours later, so their real flags come back.
    c.execute("""DELETE FROM sec_reads WHERE ticker IN (SELECT DISTINCT f.ticker FROM insider_filings f
                 JOIN insider_buys b ON b.accession = f.accession)""")
    n = c.execute("DELETE FROM insider_filings WHERE accession IN (SELECT accession FROM insider_buys)").rowcount
    kv_set(c, "insider_rules", RULES_VERSION)
    return n


def _mark_read(c, ticker: str) -> None:
    c.execute("""INSERT INTO sec_reads (ticker, read_at) VALUES (%s, now())
                 ON CONFLICT (ticker) DO UPDATE SET read_at = now()""", (ticker,))


def sync(c, s: PoliteSession, since: date, budget: int = 3000) -> dict:
    """Read traded companies' SEC filing lists (earnings dates and call filings, one request each), then the Form 4s filed
    near members' stock buys, at most `budget` requests a run.

    Every due company's filing list is read before any Form 4: a big company can have hundreds of Form 4s near members'
    buys, and reading those as each company came up used the whole budget on the first few dozen companies, so the rest
    (FedEx, say) got no earnings dates or calls for many syncs. Form 4s left over when the budget runs out are read when the
    company's list is next read."""
    if not user_agent():
        return {"skipped": "no SEC_USER_AGENT"}
    out = {"tickers": 0, "forms": 0, "buys": 0, "errors": 0, "earnings": 0}
    cleared = cleanup(c)
    if cleared:
        out["cleared_for_reread"] = cleared
    c.commit()
    used = 0
    if not c.execute("SELECT 1 FROM sec_ciks WHERE updated_at > now() - interval '7 days' LIMIT 1").fetchone():
        refresh_ciks(c, s)
        used += 1
        c.commit()
    ciks: dict[str, int] = {}
    by_cik: dict[int, list[str]] = {}
    for r in c.execute("SELECT ticker, cik FROM sec_ciks ORDER BY ticker"):
        ciks[r["ticker"]] = r["cik"]
        by_cik.setdefault(r["cik"], []).append(r["ticker"])
    # The tickers as trades spell them ("BRK.B"), by their SEC spelling ("BRK-B"), so a Form 4 about another traded company
    # is stored under the ticker its trades use.
    traded = {sec_ticker(r["ticker"]): r["ticker"]
              for r in c.execute("SELECT DISTINCT ticker FROM trades WHERE ticker IS NOT NULL")}
    seen = {r["accession"] for r in c.execute("SELECT accession FROM insider_filings")}

    # Pass 1: each due company's filing list (earnings dates, call filings, the Form 4s to read).
    todo: list[tuple[dict, int, list[dict]]] = []
    for w in c.execute(WINDOWS_SQL, (since, REREAD_HOURS)).fetchall():
        if used >= budget:
            break
        cik = ciks.get(sec_ticker(w["ticker"]))
        if not cik:
            continue
        out["tickers"] += 1
        try:
            r = s.get(f"{SUBMISSIONS}CIK{cik:010d}.json")
            used += 1
            r.raise_for_status()
            filings = r.json().get("filings", {})
            blocks = [filings.get("recent", {})]
            lo = w["first"] - timedelta(days=INSIDER_DAYS)
            # Older filings live in extra files (for companies that file a lot, like banks, even last quarter's); read the
            # ones that overlap the window.
            for f in filings.get("files", []):
                if f.get("filingTo") and date.fromisoformat(f["filingTo"]) >= lo and used < budget:
                    rr = s.get(SUBMISSIONS + f["name"])
                    used += 1
                    if rr.ok:
                        blocks.append(rr.json())
            sub = merge_blocks(blocks)
            out["earnings"] += earnings.save(c, w["ticker"], earnings.earnings_list(sub))
            # 8-Ks and proxy statements that may name a call or the annual meeting (read by floor/calls.py).
            calls.note(c, w["ticker"], cik, sub)
            _mark_read(c, w["ticker"])
            c.commit()
        except Exception as e:
            c.rollback()
            out["errors"] += 1
            log.warning("SEC submissions for %s failed: %s", w["ticker"], e)
            continue
        dates = w["dates"] or []
        # Only filings that could hold a purchase within INSIDER_DAYS of one of the member buys.
        want = [f for f in form4_list(sub) if f["accession"] not in seen and any(
            d - timedelta(days=INSIDER_DAYS) <= f["filed"] <= d + timedelta(days=INSIDER_DAYS + FILE_LAG) for d in dates)]
        if want:
            todo.append((w, cik, want))

    # Pass 2: the Form 4s, most-traded companies first, with what's left of the budget.
    for w, cik, want in todo:
        for f in want:
            if used >= budget:
                break
            if f["accession"] in seen:
                continue
            ticker, buys = w["ticker"], []
            try:
                r = s.get(xml_url(cik, f["accession"], f["doc"]))
                used += 1
                r.raise_for_status()
                f4 = read_form4(r.text)
                status = "ok"
                if issuer_matches(f4, cik, w["ticker"]):
                    buys = f4["buys"]
                else:
                    # Another company's shares: this company is a reporting owner. Keep the purchases under that company's
                    # ticker if it's one the SEC lists, else none.
                    other = issuer_ticker(f4, by_cik, traded)
                    if other:
                        ticker, buys = other, f4["buys"]
                    else:
                        status = "other_issuer"
            except Exception as e:
                status = "error"
                out["errors"] += 1
                log.warning("Form 4 %s failed: %s", f["accession"], e)
            c.execute("INSERT INTO insider_filings (accession, ticker, filed, status) VALUES (%s,%s,%s,%s) ON CONFLICT DO NOTHING",
                      (f["accession"], ticker, f["filed"], status))
            for i, b in enumerate(buys):
                c.execute("""INSERT INTO insider_buys (accession, row_no, ticker, insider, role, trade_date, shares, price)
                             VALUES (%s,%s,%s,%s,%s,%s,%s,%s) ON CONFLICT DO NOTHING""",
                          (f["accession"], i, ticker, b["insider"], b["role"], b["trade_date"], b["shares"], b["price"]))
            seen.add(f["accession"])
            out["forms"] += 1
            out["buys"] += len(buys)
        c.commit()
        if used >= budget:
            break
    out["requests"] = used
    out["budget_hit"] = used >= budget
    return out


def issuer_ticker(f4: dict, by_cik: dict[int, list[str]], traded: dict[str, str]) -> str | None:
    """The ticker of a Form 4's issuer: as trades spell it where Congress traded it, else the SEC's, else None."""
    names = list(by_cik.get(f4["issuer_cik"], [])) if f4["issuer_cik"] is not None else []
    sym = sec_ticker(f4["issuer_symbol"]) if f4["issuer_symbol"] else None
    if sym and (sym in names or (not names and f4["issuer_cik"] is None)):
        names.insert(0, sym)
    for n in names:
        if n in traded:
            return traded[n]
    return names[0] if names else None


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
