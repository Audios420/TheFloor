"""House Clerk: yearly index zip -> Periodic Transaction Report PDFs -> trades."""
from __future__ import annotations

import io
import logging
import re
import zipfile
from dataclasses import dataclass, field
from datetime import date

import pdfplumber

from .parse_common import normalize_owner, normalize_ticker, parse_amount, parse_date

log = logging.getLogger(__name__)

INDEX_URL = "https://disclosures-clerk.house.gov/public_disc/financial-pdfs/{year}FD.zip"
PTR_URL = "https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/{year}/{doc_id}.pdf"


@dataclass
class HouseFiling:
    doc_id: str
    year: int
    prefix: str
    last: str
    first: str
    suffix: str
    state_dst: str
    filing_date: date | None

    @property
    def url(self) -> str:
        return PTR_URL.format(year=self.year, doc_id=self.doc_id)

    @property
    def state(self) -> str:
        return self.state_dst[:2]

    @property
    def district(self) -> int | None:
        d = self.state_dst[2:]
        return int(d) if d.isdigit() else None

    @property
    def likely_paper(self) -> bool:
        # Electronic e-filed PTRs get 2xxxxxxx IDs; scanned paper filings get 8/9xxxxxxx.
        return not self.doc_id.startswith("2")


def parse_index(zip_bytes: bytes, year: int) -> list[HouseFiling]:
    """Read <YEAR>FD.txt from the index zip and keep FilingType P (PTRs)."""
    z = zipfile.ZipFile(io.BytesIO(zip_bytes))
    name = next(n for n in z.namelist() if n.lower().endswith(".txt"))
    text = z.read(name).decode("utf-8-sig", errors="replace")
    out: list[HouseFiling] = []
    lines = text.splitlines()
    header = [h.strip() for h in lines[0].split("\t")]
    col = {h: i for i, h in enumerate(header)}
    for line in lines[1:]:
        parts = [p.strip() for p in line.split("\t")]
        if len(parts) < len(header):
            continue
        if parts[col["FilingType"]] != "P":
            continue
        out.append(HouseFiling(
            doc_id=parts[col["DocID"]],
            year=int(parts[col["Year"]] or year),
            prefix=parts[col["Prefix"]],
            last=parts[col["Last"]],
            first=parts[col["First"]],
            suffix=parts[col["Suffix"]],
            state_dst=parts[col["StateDst"]],
            filing_date=parse_date(parts[col["FilingDate"]]),
        ))
    return out


# ---------- PDF transaction table ----------

START_RE = re.compile(
    r"^(?:(?P<owner>SP|JT|DC)\s+)?(?P<asset>.*?)\s*"
    r"(?<!\S)(?P<type>P|S \(partial\)|S|E)\s+"
    r"(?P<td>\d{2}/\d{2}/\d{4})\s+(?P<nd>\d{2}/\d{2}/\d{4})\s*(?P<amt>.*)$"
)
# Field labels print with glyphs pdfplumber can't map ("F      S     : New" = "Filing Status: New").
LABEL_RE = re.compile(r"^(?P<k>[A-Z](?:\s+[A-Z])?)\s+:\s?(?P<v>.*)$")
HEADER_LINES = ("ID Owner Asset Transaction", "Type Date Gains >", "$200?")
END_MARK = "* For the complete list of asset type"
TRAIL_AMOUNT_RE = re.compile(r"^(?P<rest>.*?)\s*(?P<amt>\$[\d,]+)$")
ASSET_TYPE_RE = re.compile(r"\[([A-Z]{2})\]")
TICKER_IN_ASSET_RE = re.compile(r"\(([A-Za-z0-9.\-/ ]{1,10})\)(?=[^()]*(?:\[[A-Z]{2}\])?\s*$)")

ASSET_TYPES = {
    "ST": "Stock", "OP": "Option", "EF": "ETF", "MF": "Mutual Fund", "GS": "Government Security",
    "CS": "Corporate Bond", "OT": "Other", "CT": "Crypto", "PS": "Stock", "RS": "Restricted Stock",
    "SA": "Stock Appreciation Right", "AB": "Asset-Backed Security", "OI": "Other", "HN": "Hedge Fund",
    "PE": "Private Equity", "RE": "Real Estate", "FN": "Fund", "BA": "Bank Account", "CO": "Commodity",
    "DS": "Other", "EQ": "Other", "FA": "Farm", "IC": "Investment Club", "OL": "Other", "VA": "Annuity",
    "WU": "Whole Life", "TR": "Trust", "PM": "Precious Metal", "IH": "Other", "MA": "Managed Account",
    "DO": "Debt", "IR": "Retirement Account", "CE": "Cash", "BK": "Brokerage", "CD": "CD",
}
# Types where "(XYZ)" is a market ticker rather than a CUSIP or account name.
TICKER_TYPES = {"ST", "OP", "EF", "PS", "RS"}

TYPE_MAP = {"P": "buy", "S": "sell", "S (partial)": "sell", "E": "exchange"}


@dataclass
class _Row:
    owner: str | None
    asset_parts: list[str]
    type_code: str
    trade_date: str
    notification_date: str
    amount_text: str
    labels: dict[str, str] = field(default_factory=dict)
    in_labels: bool = False
    last_label: str | None = None


def extract_text(pdf_bytes: bytes) -> str:
    with pdfplumber.open(io.BytesIO(pdf_bytes)) as pdf:
        return "\n".join((p.extract_text() or "") for p in pdf.pages)


def is_scanned(text: str) -> bool:
    """A scanned paper filing has no text layer (or only a few stray characters)."""
    return len(re.sub(r"\s", "", text)) < 40 or "ID Owner Asset" not in text and "Transaction" not in text


def parse_ptr_text(text: str) -> list[dict]:
    """Turn the text of an electronic House PTR into transaction dicts."""
    lines = [l.replace("\x00", " ").rstrip() for l in text.splitlines()]
    try:
        start = next(i for i, l in enumerate(lines) if l.startswith(HEADER_LINES[0]))
    except StopIteration:
        return []
    rows: list[_Row] = []
    cur: _Row | None = None
    for line in lines[start:]:
        s = line.strip()
        if not s:
            continue
        if s.startswith(END_MARK):
            break
        if any(s.startswith(h) for h in HEADER_LINES):
            continue
        m = START_RE.match(s)
        if m:
            cur = _Row(
                owner=m.group("owner"),
                asset_parts=[m.group("asset").strip()] if m.group("asset").strip() else [],
                type_code=m.group("type"),
                trade_date=m.group("td"),
                notification_date=m.group("nd"),
                amount_text=m.group("amt").strip(),
            )
            rows.append(cur)
            continue
        if cur is None:
            continue
        lm = LABEL_RE.match(s)
        if lm:
            key = {"F S": "status", "S O": "subholding", "D": "description", "C": "comments", "L": "location"}.get(
                re.sub(r"\s+", " ", lm.group("k")), lm.group("k"))
            cur.labels[key] = lm.group("v").strip()
            cur.in_labels = True
            cur.last_label = key
            continue
        if cur.in_labels:
            if cur.last_label:
                cur.labels[cur.last_label] = (cur.labels[cur.last_label] + " " + s).strip()
            continue
        # Still inside the Asset cell; the amount's upper bound may share the line.
        if _amount_open(cur.amount_text):
            tm = TRAIL_AMOUNT_RE.match(s)
            if tm:
                cur.amount_text = (cur.amount_text + " " + tm.group("amt")).strip()
                s = tm.group("rest").strip()
        if s:
            cur.asset_parts.append(s)
    return [_finish(r) for r in rows]


def _amount_open(t: str) -> bool:
    t = t.strip()
    return t.endswith("-") or t == "" or (t.count("$") == 1 and "over" not in t.lower() and "-" in t)


def _finish(r: _Row) -> dict:
    asset_raw = re.sub(r"\s+", " ", " ".join(r.asset_parts)).strip()
    at = ASSET_TYPE_RE.findall(asset_raw)
    type_code = at[-1] if at else None
    ticker = None
    tm = TICKER_IN_ASSET_RE.search(asset_raw)
    if tm and (type_code in TICKER_TYPES or type_code is None):
        ticker = normalize_ticker(tm.group(1))
    asset = ASSET_TYPE_RE.sub("", asset_raw)
    if tm:
        asset = asset.replace(tm.group(0), "")
    asset = re.sub(r"\s+", " ", asset).strip(" -")
    low, high = parse_amount(r.amount_text)
    return {
        "owner": normalize_owner(r.owner),
        "asset": asset or asset_raw,
        "asset_type": ASSET_TYPES.get(type_code or "", "Other") if type_code else "Stock" if ticker else "Other",
        "ticker": ticker,
        "type": TYPE_MAP[r.type_code],
        "trade_date": parse_date(r.trade_date),
        "notification_date": parse_date(r.notification_date),
        "amount_low": low,
        "amount_high": high,
        "description": r.labels.get("description"),
    }


def parse_ptr_pdf(pdf_bytes: bytes) -> tuple[str, list[dict]]:
    """Returns (status, trades). status is 'parsed', 'paper' (scanned, skipped) or 'empty'."""
    text = extract_text(pdf_bytes)
    if is_scanned(text):
        return "paper", []
    trades = parse_ptr_text(text)
    return ("parsed" if trades else "empty"), trades
