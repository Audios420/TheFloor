"""Senate eFD (efdsearch.senate.gov): accept terms, list PTRs, parse electronic PTR tables."""
from __future__ import annotations

import logging
import re
from dataclasses import dataclass
from datetime import date

from bs4 import BeautifulSoup

from .net import PoliteSession
from .parse_common import normalize_owner, normalize_ticker, parse_amount, parse_date

log = logging.getLogger(__name__)

BASE = "https://efdsearch.senate.gov"
HOME = BASE + "/search/home/"
SEARCH = BASE + "/search/"
DATA = BASE + "/search/report/data/"
PTR_REPORT_TYPE = "[11]"


class Refused(RuntimeError):
    """The Senate's site turned this server away (for example a 403 from its Akamai front end). Not retried: the next
    sync asks once more, and nothing tries to get past the block."""


def refused(r) -> bool:
    return r.status_code in (401, 403) or (r.status_code >= 400 and "Access Denied" in (r.text or "")[:2000])


@dataclass
class SenateFiling:
    uid: str
    first: str
    last: str
    office: str
    url: str
    filed: date | None
    is_paper: bool
    title: str


class SenateClient:
    def __init__(self, session: PoliteSession):
        self.s = session
        self._agreed = False

    def agree(self) -> None:
        """The site makes you tick 'I understand the prohibitions' once per session (CSRF-protected form)."""
        r = self.s.get(HOME)
        if refused(r):
            raise Refused(f"the Senate's site answered {r.status_code} (access denied)")
        m = re.search(r'name="csrfmiddlewaretoken" value="([^"]+)"', r.text)
        if not m:
            raise RuntimeError("Senate eFD: no CSRF token on the home page")
        r = self.s.post(HOME, data={"prohibition_agreement": "1", "csrfmiddlewaretoken": m.group(1)},
                        headers={"Referer": HOME})
        if "/search/home" in r.url:
            raise RuntimeError("Senate eFD: agreement was not accepted")
        self._agreed = True

    def _csrf(self) -> str:
        return self.s.session.cookies.get("csrftoken", domain="efdsearch.senate.gov") or self.s.session.cookies.get("csrftoken") or ""

    def list_ptrs(self, start: date, end: date | None = None, page_size: int = 100) -> list[SenateFiling]:
        if not self._agreed:
            self.agree()
        out: list[SenateFiling] = []
        offset = 0
        while True:
            data = {
                "start": str(offset), "length": str(page_size), "report_types": PTR_REPORT_TYPE,
                "filer_types": "[]", "submitted_start_date": start.strftime("%m/%d/%Y 00:00:00"),
                "submitted_end_date": end.strftime("%m/%d/%Y 23:59:59") if end else "",
                "candidate_state": "", "senator_state": "", "office_id": "", "first_name": "", "last_name": "",
                "csrfmiddlewaretoken": self._csrf(),
                # DataTables ordering: newest first
                "order[0][column]": "4", "order[0][dir]": "desc",
            }
            r = self.s.post(DATA, data=data, headers={"Referer": SEARCH, "X-CSRFToken": self._csrf()})
            if r.status_code == 403 or "json" not in r.headers.get("Content-Type", ""):
                # Session expired: agree again once, then retry this page.
                self.agree()
                r = self.s.post(DATA, data=data, headers={"Referer": SEARCH, "X-CSRFToken": self._csrf()})
            j = r.json()
            rows = j.get("data", [])
            out.extend(f for f in (parse_search_row(row) for row in rows) if f)
            offset += len(rows)
            if not rows or offset >= int(j.get("recordsFiltered", 0)):
                break
        return out

    def fetch_paper_images(self, url: str) -> list[bytes]:
        """A paper filing's page shows each scanned page as an image on efd-media-public.senate.gov."""
        html = self.fetch_ptr_html(url)
        srcs = re.findall(r'<img[^>]+src="(https://efd-media-public\.senate\.gov/[^"]+\.(?:gif|png|jpe?g))"', html, re.I)
        out = []
        for src in srcs[:40]:
            r = self.s.get(src, headers={"Referer": url})
            r.raise_for_status()
            out.append(r.content)
        return out

    def fetch_ptr_html(self, url: str) -> str:
        if not self._agreed:
            self.agree()
        r = self.s.get(url, headers={"Referer": SEARCH})
        if "/search/home" in r.url:  # bounced to the agreement page
            self.agree()
            r = self.s.get(url, headers={"Referer": SEARCH})
        r.raise_for_status()
        return r.text


def parse_search_row(row: list) -> SenateFiling | None:
    first, last, office, link_html, filed = (row + [None] * 5)[:5]
    m = re.search(r'href="([^"]+)"', link_html or "")
    if not m:
        return None
    href = m.group(1)
    title = re.sub(r"<[^>]+>", "", link_html or "").strip()
    uid = href.rstrip("/").split("/")[-1]
    return SenateFiling(
        uid=uid, first=(first or "").strip(), last=(last or "").strip(), office=(office or "").strip(),
        url=BASE + href if href.startswith("/") else href, filed=parse_date(filed or ""),
        is_paper="/paper/" in href, title=title,
    )


TYPE_MAP = {"purchase": "buy", "sale": "sell", "exchange": "exchange"}
ASSET_TYPE_MAP = {
    "stock": "Stock", "stock option": "Option", "etf": "ETF", "exchange traded fund": "ETF",
    "mutual fund": "Mutual Fund", "municipal security": "Municipal Bond", "corporate bond": "Corporate Bond",
    "government security": "Government Security", "other securities": "Other", "cryptocurrency": "Crypto",
}


def _txt(el) -> str:
    return re.sub(r"\s+", " ", el.get_text(" ", strip=True)).strip() if el else ""


# Labels of the details line under an asset's name on an eFD page (bonds, options, private companies, crypto). The
# uploaded Senate trades file glues that line onto the name ("...Revenue BondRate/Coupon:5.0%Matures:2035-07-01").
DETAIL_LABELS = ("Rate/Coupon", "Matures", "Option Type", "Strike price", "Expires", "Exchange/Platform", "Company",
                 "Description")
# Plain words that a real name could hold before a colon: they start the details only when glued to the name.
_PLAIN_LABELS = {"Company", "Description"}
_LABEL_RE = re.compile(r"(" + "|".join(re.escape(x) for x in DETAIL_LABELS) + r")\s*:")
DETAIL_SEP = " · "


def _ws(text: str) -> str:
    return re.sub(r"\s+", " ", text or "").strip()


def _pairs(text: str, hits: list) -> list[str]:
    out = []
    for i, m in enumerate(hits):
        end = hits[i + 1].start() if i + 1 < len(hits) else len(text)
        value = _ws(text[m.end():end]).strip(" ·").strip()
        if value:
            out.append(f"{m.group(1)}: {value}")
    return out


def split_details(asset: str) -> tuple[str, str]:
    """(name, details) from an asset name with the details line glued on; details is "" when there's none.
    "X Revenue BondRate/Coupon:5.0%Matures:2035-07-01" -> ("X Revenue Bond", "Rate/Coupon: 5.0% · Matures: 2035-07-01").
    A name is left whole when nothing comes before the first label, or when that label is a plain word (Company,
    Description) that isn't glued to the word before it."""
    asset = _ws(asset)
    hits = list(_LABEL_RE.finditer(asset))
    if not hits:
        return asset, ""
    first = hits[0]
    name = asset[:first.start()].strip()
    if not name or (first.group(1) in _PLAIN_LABELS and asset[first.start() - 1].isspace()):
        return asset, ""
    return name, DETAIL_SEP.join(_pairs(asset, hits))


def format_details(text: str) -> str:
    """A details line in one form: "Rate/Coupon: 5.0% Matures: 2043-01-01" -> "Rate/Coupon: 5.0% · Matures: 2043-01-01".
    Text before the first label is kept in front; text with no labels comes back as it was (spaces tidied)."""
    text = _ws(text)
    hits = list(_LABEL_RE.finditer(text))
    if not hits:
        return text
    lead = text[:hits[0].start()].strip(" ·").strip()
    return DETAIL_SEP.join(([lead] if lead else []) + _pairs(text, hits))


def join_description(*parts: str | None) -> str | None:
    return DETAIL_SEP.join(p for p in (x.strip() if x else "" for x in parts) if p) or None


def normalize_row(*, owner: str, asset: str, asset_type: str, ticker: str, type_: str, trade_date: str, amount: str,
                  comment: str = "", extra: str = "") -> dict | None:
    """One PTR transaction from its cells' text, in insert_trades' shape; None if its type can't be read.
    Shared by the eFD page parser below and the uploaded Senate trades file (floor/senate_file.py)."""
    asset, details = split_details(asset)
    raw_type = (type_ or "").strip().lower()
    ttype = next((v for k, v in TYPE_MAP.items() if raw_type.startswith(k)), None)
    if ttype is None:
        return None
    raw_asset_type = (asset_type or "").strip()
    asset_type = ASSET_TYPE_MAP.get(raw_asset_type.lower(), raw_asset_type or "Other")
    ticker = normalize_ticker(ticker)
    lead = re.match(r"^([A-Z]{1,5}(?:\.[A-Z]{1,2})?)\s+-\s+(.+)$", asset)
    if lead and asset_type in ("Stock", "ETF", "Option"):
        # Some filers put "AAPL - Apple Inc." in the name and leave the ticker cell as "--".
        ticker = ticker or normalize_ticker(lead.group(1))
        asset = lead.group(2)
    if asset_type == "Option" and not ticker:
        m = re.search(r"\(([A-Z.]{1,6})\)", asset)
        ticker = normalize_ticker(m.group(1)) if m else None
    low, high = parse_amount(amount)
    comment = (comment or "").strip()
    return {
        "owner": normalize_owner(owner),
        "asset": asset,
        "asset_type": asset_type,
        "ticker": ticker,
        "type": ttype,
        "trade_date": parse_date(trade_date),
        "amount_low": low,
        "amount_high": high,
        "description": join_description(details, format_details(extra), comment if comment != "--" else ""),
    }


def parse_ptr_html(html: str) -> list[dict]:
    """Parse the transactions table on an electronic Senate PTR page."""
    soup = BeautifulSoup(html, "html.parser")
    table = None
    for t in soup.find_all("table"):
        heads = [_txt(th).lower() for th in t.find_all("th")]
        if "transaction date" in heads and "amount" in heads:
            table = t
            break
    if table is None:
        return []
    heads = [_txt(th).lower() for th in table.find("thead").find_all("th")]
    idx = {h: i for i, h in enumerate(heads)}
    out = []
    for tr in table.find("tbody").find_all("tr"):
        tds = tr.find_all("td")
        if len(tds) < len(heads):
            continue
        cell = lambda name: tds[idx[name]] if name in idx else None
        asset_td = cell("asset name")
        extra = asset_td.find("div") if asset_td else None
        extra_txt = _txt(extra)
        if extra:
            extra.extract()
        row = normalize_row(owner=_txt(cell("owner")), asset=_txt(asset_td), asset_type=_txt(cell("asset type")),
                            ticker=_txt(cell("ticker")), type_=_txt(cell("type")), trade_date=_txt(cell("transaction date")),
                            amount=_txt(cell("amount")), comment=_txt(cell("comment")), extra=extra_txt)
        if row:
            out.append(row)
    return out
