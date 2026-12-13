"""Read trades from scanned (paper) PTRs with Tesseract OCR and OpenCV.

Paper filings are photocopies of a printed grid: asset name, purchase/sale/exchange tick boxes, dates,
and one tick in an amount column. OCR reads the words; the ticks are found by measuring ink inside each
grid cell, which is far more reliable than asking OCR what a tick "says".

Steps for each page:
 1. Turn it upright (Tesseract's orientation detection) and straighten small skews.
 2. Find the grid's vertical lines and the rows that contain a transaction date.
 3. Work out which column is which: asset, type boxes, dates, amount boxes.
 4. Read the asset and dates with OCR, and find the ticked boxes by ink.
 5. Keep a row only if everything checks out: a real date, exactly one type, exactly one amount.

Handwriting is mostly beyond Tesseract, so handwritten filings usually yield nothing and stay "paper".
Every trade read this way is stored with source 'ocr' so the app can say it came from a scan.
"""
from __future__ import annotations

import io
import logging
import os
import re
from dataclasses import dataclass, field
from datetime import date

import cv2
import numpy as np
import pytesseract
from PIL import Image

from .parse_common import normalize_owner, normalize_ticker

log = logging.getLogger(__name__)

# One thread per Tesseract call: this server is shared, and OpenMP threads fight each other under load.
os.environ.setdefault("OMP_THREAD_LIMIT", "1")
TIMEOUT = 20  # seconds; a call that runs longer is on a garbage image (e.g. a photo or a sideways page)


def _tess(fn, *a, **kw):
    try:
        return fn(*a, timeout=TIMEOUT, **kw)
    except RuntimeError as e:  # pytesseract raises RuntimeError on timeout
        if "timeout" in str(e).lower():
            log.debug("Tesseract timed out")
            return None
        raise

VERSION = 2  # bump when the reader improves
# Filings read by a version below this are all re-read. Version 2 only lifted the 40-page cap, so it re-reads
# just the version-1 filings that hit that cap (see sync.ocr_pending). Set this to VERSION to re-read everything.
FULL_REREAD_BELOW = 1
MAX_PAGES = 150  # longest filings seen are 40+ pages of broker statements
DPI = 300

# Amount columns, left to right. House form: A–J, then K (spouse/child asset over $1M, not a range of its own).
HOUSE_AMOUNTS = [(1001, 15000), (15001, 50000), (50001, 100000), (100001, 250000), (250001, 500000),
                 (500001, 1000000), (1000001, 5000000), (5000001, 25000000), (25000001, 50000000), (50000001, None)]
# Senate form: the same, with "Over $1,000,000 (spouse/child)" between $1M and $1M–$5M.
SENATE_AMOUNTS = HOUSE_AMOUNTS[:6] + [(1000001, None)] + HOUSE_AMOUNTS[6:]

DATE_CFG = "--psm 7 -c tessedit_char_whitelist=0123456789/"
DATE_TOKEN = re.compile(r"^\(?\d{1,2}[/\-.]\d{1,2}[/\-.]\d{2,4}\)?$")
SKIP_ASSET = re.compile(r"example|mega\s*corp|nothing to report|please see|see attached|no transactions", re.I)


@dataclass
class OcrResult:
    trades: list[dict] = field(default_factory=list)
    pages: int = 0
    pages_read: int = 0  # pages where a transaction grid was found
    rows_seen: int = 0  # rows with a date
    rows_dropped: int = 0  # rows that failed a check
    notes: list[str] = field(default_factory=list)
    debug: list[str] = field(default_factory=list)  # per-row diagnostics (why a row was dropped)

    def summary(self) -> str:
        s = f"OCR: {len(self.trades)} trades from {self.pages_read}/{self.pages} pages"
        if self.rows_dropped:
            s += f", {self.rows_dropped} of {self.rows_seen} dated rows unreadable"
        return s


# ---------------------------------------------------------------- images

def pdf_pages(pdf_bytes: bytes, max_pages: int = MAX_PAGES) -> list[np.ndarray]:
    from pdf2image import convert_from_bytes
    imgs = convert_from_bytes(pdf_bytes, dpi=DPI, grayscale=True, last_page=max_pages)
    return [np.array(i.convert("L")) for i in imgs]


def image_page(data: bytes) -> np.ndarray:
    im = Image.open(io.BytesIO(data)).convert("L")
    # Senate scans are ~400 dpi; keep that (thin slashes in dates get lost when shrunk). Shrink only huge ones.
    if im.width > 4000:
        im = im.resize((3400, round(im.height * 3400 / im.width)), Image.LANCZOS)
    return np.array(im)


ROTATIONS = {90: cv2.ROTATE_90_CLOCKWISE, 180: cv2.ROTATE_180, 270: cv2.ROTATE_90_COUNTERCLOCKWISE}


def orientations(img: np.ndarray) -> list[np.ndarray]:
    """The page turned upright, best guess first. Tesseract's guess when it's sure; otherwise every way it
    could plausibly be (forms full of boxes often leave it unsure), and the table finder decides."""
    guess = None
    try:
        osd = _tess(pytesseract.image_to_osd, img, config="--psm 0 -c min_characters_to_try=20",
                    output_type=pytesseract.Output.DICT)
        if osd:
            guess = (int(osd.get("rotate", 0)), float(osd.get("orientation_conf", 0)))
    except pytesseract.TesseractError:
        pass
    order = [0, 90, 270, 180]
    if guess and guess[1] >= 1.5:
        order = [guess[0]]
    elif guess:
        order.remove(guess[0])
        order.insert(0, guess[0])
    return [img if r == 0 else cv2.rotate(img, ROTATIONS[r]) for r in order]


def binarize(img: np.ndarray) -> np.ndarray:
    """Ink = 255, paper = 0."""
    blur = cv2.GaussianBlur(img, (3, 3), 0)
    return cv2.threshold(blur, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)[1]


def deskew(img: np.ndarray) -> np.ndarray:
    """Straighten by the angle that makes the long horizontal rules most horizontal (±3°)."""
    bw = binarize(img)
    small = cv2.resize(bw, (bw.shape[1] // 4, bw.shape[0] // 4), interpolation=cv2.INTER_AREA)
    best, best_score = 0.0, -1.0
    h, w = small.shape
    for a in np.arange(-3, 3.01, 0.25):
        m = cv2.getRotationMatrix2D((w / 2, h / 2), a, 1)
        r = cv2.warpAffine(small, m, (w, h))
        score = float(np.var(r.sum(axis=1)))
        if score > best_score:
            best, best_score = a, score
    if abs(best) < 0.2:
        return img
    h, w = img.shape
    m = cv2.getRotationMatrix2D((w / 2, h / 2), best, 1)
    return cv2.warpAffine(img, m, (w, h), borderValue=255)


def line_masks(bw: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    h, w = bw.shape
    v = cv2.morphologyEx(bw, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (1, max(15, h // 90))))
    hz = cv2.morphologyEx(bw, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (max(15, w // 60), 1)))
    return v, hz


def peaks(profile: np.ndarray, thresh: float, merge: int) -> list[int]:
    """Centres of runs where profile >= thresh, merging runs closer than `merge` px."""
    idx = np.where(profile >= thresh)[0]
    if not len(idx):
        return []
    out, start, prev = [], idx[0], idx[0]
    for i in idx[1:]:
        if i - prev > merge:
            out.append((start + prev) // 2)
            start = i
        prev = i
    out.append((start + prev) // 2)
    return out


# ---------------------------------------------------------------- OCR helpers

def ocr_cell(img: np.ndarray, x0: int, y0: int, x1: int, y1: int, cfg: str, scale: float = 1.0) -> str:
    pad = 4
    crop = img[max(0, y0 + pad):y1 - pad, max(0, x0 + pad):x1 - pad]
    if crop.size == 0:
        return ""
    if scale != 1.0:
        crop = cv2.resize(crop, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)
    crop = cv2.copyMakeBorder(crop, 12, 12, 12, 12, cv2.BORDER_CONSTANT, value=255)
    return (_tess(pytesseract.image_to_string, crop, config=cfg) or "").strip()


DIGIT_FIX = str.maketrans({"O": "0", "o": "0", "D": "0", "Q": "0", "l": "1", "I": "1", "i": "1", "|": "1", "!": "1",
                           "S": "5", "s": "5", "B": "8", "Z": "2", "z": "2", "g": "9", "\\": "/", "-": "/", ".": "/"})


def read_date(text: str, filed: date | None) -> date | None:
    """'11/06/26', '6/30/2026', '11/9/26' -> date. Rejects anything outside 2020..filing date."""
    t = re.sub(r"\s+", "", text.translate(DIGIT_FIX))
    m = re.search(r"(\d{1,2})/(\d{1,2})/(\d{4}|\d{2})(?!\d)", t)
    if not m:
        return None
    mo, d, y = int(m.group(1)), int(m.group(2)), int(m.group(3))
    if y < 100:
        y += 2000
    try:
        out = date(y, mo, d)
    except ValueError:
        return None
    if out.year < 2020 or (filed and (out - filed).days > 1):
        return None
    return out


def read_date_cell(img: np.ndarray, x0: int, y0: int, x1: int, y1: int, filed: date | None) -> date | None:
    """Read a date cell several ways (sizes, thinned strokes) and take the answer most readings agree on.
    Bold print fuses the slashes into the digits, so a single reading is often wrong."""
    pad = 4
    crop = img[max(0, y0 + pad):y1 - pad, max(0, x0 + pad):x1 - pad]
    if crop.size == 0:
        return None
    seen: dict[date, int] = {}
    for scale, thin in ((2.0, 0), (2.0, 1), (3.0, 1), (1.0, 0), (3.0, 2)):
        im = cv2.resize(crop, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC) if scale != 1 else crop
        if thin:
            im = cv2.dilate(im, np.ones((2, 2), np.uint8), iterations=thin)  # white grows = black strokes thin
        im = cv2.copyMakeBorder(im, 20, 20, 20, 20, cv2.BORDER_CONSTANT, value=255)
        d = read_date(_tess(pytesseract.image_to_string, im, config=DATE_CFG) or "", filed)
        if d:
            seen[d] = seen.get(d, 0) + 1
            if seen[d] >= 2:
                return d
    return max(seen, key=seen.get) if len(seen) == 1 else None


def clean_asset(text: str) -> str:
    t = re.sub(r"\s+", " ", text.replace("\n", " ")).strip(" |_—-.,;:‘'\"`")
    t = re.sub(r"^\d{1,2}\s+(?=\S)", "", t)  # Senate forms number their rows
    t = re.sub(r"[|_]{1,}", " ", t)
    return re.sub(r"\s+", " ", t).strip()


# Spreadsheet section titles ("... Trust FBO Khanna Children") that sit in the first row of a block.
TRUST_HEADER = re.compile(r"^.*?(?:FBO\b.*?\bChildren|Grandchildren|Declaration of Trust)\b\W*", re.I)
OWNER_PREFIX = re.compile(r"^\W*[\(\[{]\s*(S|SP|J|JT|DC)\s*[\)\]}]\s*", re.I)
OWNER_FIX = {"JT": "JT", "IT": "JT", "JI": "JT", "J1": "JT", "JL": "JT", "SP": "SP", "5P": "SP", "SF": "SP", "SR": "SP",
             "DC": "DC", "OC": "DC", "DO": "DC", "0C": "DC"}
TICKER_PAREN = re.compile(r"[\(\[{]\s*([A-Z]{1,5}(?:[.\-/][A-Z]{1,2})?)\s*[\)\]}]|\b([A-Z]{2,5})\s*[\)\]}]\s*$")
NOT_TICKERS = {"STOCK", "ETF", "LLC", "LP", "INC", "CORP", "S", "J", "JT", "SP", "DC", "NYSE", "OTC", "ADR", "CMN", "USD", "FBO",
               "NEW", "DE", "DEL", "CL", "CLA", "CLB", "PFD", "REIT", "FUND", "BOND", "NOTE", "BILL", "CALL", "PUT"}


# ---------------------------------------------------------------- the grid

@dataclass
class Grid:
    cols: list[int]  # x of vertical rules, left to right
    rows: list[tuple[int, int]]  # (top, bottom) of each table row
    trade_col: int
    notified_col: int | None
    asset_col: int
    owner_col: int | None
    type_cols: list[int]
    amount_cols: list[int]
    dated: dict[int, dict[int, str]]  # row index -> {column: date text} found by the row scan


def strip_boxes(bw: np.ndarray, top: int, bot: int, vk: float = 0.45, hk: float = 0.45) -> np.ndarray:
    """Ink in one table row with rules and printed tick-box outlines removed (text and ticks stay).
    vk/hk: shortest stroke removed, as a share of the row height. Text cells use a gentler vk so tall
    letters survive."""
    band = bw[top:bot]
    kv, kh = max(9, int((bot - top) * vk)), max(9, int((bot - top) * hk))
    v = cv2.morphologyEx(band, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (1, kv)))
    hz = cv2.morphologyEx(band, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (kh, 1)))
    lines = cv2.dilate(cv2.bitwise_or(v, hz), np.ones((3, 3), np.uint8))
    return cv2.bitwise_and(band, cv2.bitwise_not(lines))


def find_grid(img: np.ndarray, bw: np.ndarray) -> Grid | None:
    # Strict first (solid rules, so tick-box sides aren't mistaken for columns); then allow dashed rules.
    return _find_grid(img, bw, 0.9) or _find_grid(img, bw, 0.65)


def _find_grid(img: np.ndarray, bw: np.ndarray, rule_cover: float) -> Grid | None:
    h, w = bw.shape
    vmask, hmask = line_masks(bw)
    # Table rules run most of the table's width; tick-box edges and underlines don't.
    hprof = hmask.sum(axis=1) / 255
    hl = peaks(hprof, max(w * 0.25, float(hprof.max()) * 0.6), 4)
    # Candidate rows: the gaps between long horizontal rules, with the column rules that cross them.
    bands = []
    for top, bot in zip(hl, hl[1:]):
        gap = bot - top
        if not (h * 0.012 < gap < h * 0.12):
            continue
        # Nearly rule to rule: real column rules touch both horizontal rules, tick-box sides stop just short.
        inner = vmask[top + 3:bot - 3]
        seps = peaks((inner.sum(axis=0) / 255) >= inner.shape[0] * rule_cover, 1, max(4, w // 500))
        if len(seps) >= 14:
            bands.append((top, bot, seps))
    if not bands:
        return None
    # Column rules are the separators most table rows share. Header rows count too: tick-box sides can look
    # like rules inside data rows, but they never run through the headers.
    tol = max(10, w // 250)
    allx = sorted(x for _, _, sp in bands for x in sp)
    clusters: list[list[int]] = []
    for x in allx:
        if clusters and x - clusters[-1][-1] <= tol:
            clusters[-1].append(x)
        else:
            clusters.append([x])
    need = max(2, int(len(bands) * 0.75 + 0.5)) if len(bands) > 2 else len(bands)
    cols = []
    for cl in clusters:
        rows_with = sum(any(abs(x - int(np.median(cl))) <= tol for x in sp) for _, _, sp in bands)
        if rows_with >= need:
            cols.append(int(np.median(cl)))
    if len(cols) < 12:
        return None
    rows = [(t, b) for t, b, sp in bands
            if sum(any(abs(x - cx) <= tol for x in sp) for cx in cols) >= len(cols) * 0.85]

    def col_of(xc: float) -> int | None:
        for i in range(len(cols) - 1):
            if cols[i] <= xc < cols[i + 1]:
                return i
        return None

    # Scan each row once with OCR to find where the dates are.
    votes: dict[int, int] = {}
    dated: dict[int, dict[int, str]] = {}
    for ri, (top, bot) in enumerate(rows):
        strip = cv2.bitwise_not(strip_boxes(bw, top, bot))
        strip = cv2.copyMakeBorder(strip, 10, 10, 10, 10, cv2.BORDER_CONSTANT, value=255)
        d = _tess(pytesseract.image_to_data, strip, config="--psm 6", output_type=pytesseract.Output.DICT)
        for i, t in enumerate(d["text"] if d else []):
            t = (t or "").strip()
            if t and DATE_TOKEN.match(t.translate(DIGIT_FIX)):
                ci = col_of(d["left"][i] - 10 + d["width"][i] / 2)
                if ci is not None:
                    votes[ci] = votes.get(ci, 0) + 1
                    dated.setdefault(ri, {}).setdefault(ci, t)
    if not votes:
        # Faint slashes (common on Senate scans) defeat the row scan: read candidate cells one by one instead.
        inked = [ri for ri, (t, b) in enumerate(rows) if strip_boxes(bw, t, b).mean() > 2][:4]
        for ri in inked:
            top, bot = rows[ri]
            for ci in range(1, len(cols) - 1):
                if not (w * 0.03 < cols[ci + 1] - cols[ci] < w * 0.15):
                    continue
                t = ocr_cell(img, cols[ci], top, cols[ci + 1], bot, DATE_CFG, scale=2.0)
                if read_date(t, None):
                    votes[ci] = votes.get(ci, 0) + 1
        if not votes:
            return None
        for ri, (t, b) in enumerate(rows):
            if strip_boxes(bw, t, b).mean() > 2:
                dated.setdefault(ri, {})
    date_cols = sorted(i for i, n in votes.items() if n >= max(1, max(votes.values()) * 0.15))
    trade_col = date_cols[0]
    notified_col = trade_col + 1 if trade_col + 1 in date_cols else None
    last_date = notified_col if notified_col is not None else trade_col

    widths = [cols[i + 1] - cols[i] for i in range(len(cols) - 1)]
    if trade_col == 0:
        return None
    asset_col = max(range(trade_col), key=lambda i: widths[i])
    type_cols = list(range(asset_col + 1, trade_col))
    owner_col = asset_col - 1 if asset_col >= 1 and widths[asset_col - 1] < widths[asset_col] * 0.4 else None
    amount_cols = list(range(last_date + 1, len(cols) - 1))
    # Every row with ink in the trade-date cell is a candidate, even if the quick scan missed its date.
    for ri, (top, bot) in enumerate(rows):
        cell = strip_boxes(bw, top, bot)[:, cols[trade_col] + 4:cols[trade_col + 1] - 4]
        if cell.size and cell.mean() > 2:
            dated.setdefault(ri, {})
    if not (3 <= len(type_cols) <= 5) or not (10 <= len(amount_cols) <= 12):
        log.debug("OCR grid rejected: %d type, %d amount columns", len(type_cols), len(amount_cols))
        return None
    return Grid(cols, rows, trade_col, notified_col, asset_col, owner_col, type_cols, amount_cols, dated)


def text_lines(cell: np.ndarray) -> int:
    """How many separate lines of text are in a cell (ink runs down the cell, ignoring specks)."""
    if cell.size == 0:
        return 0
    cell = cell[:, int(cell.shape[1] * 0.06):int(cell.shape[1] * 0.94)]
    rows = (cell.sum(axis=1) / 255) > 2
    runs, n, gap = 0, 0, 99
    for on in rows:
        if on:
            if gap > 4 and n == 0:
                pass
            n += 1
            gap = 0
        else:
            gap += 1
            if n and gap > 4:
                runs += n >= 8
                n = 0
    runs += n >= 8
    return runs


def ink(clean: np.ndarray, x0: int, y0: int, x1: int, y1: int) -> float:
    """Ink share inside a cell, rules and box outlines already removed. A thin margin is left out so
    stray rule edges don't count; small ticks sitting low in a cell still do."""
    w, h = x1 - x0, y1 - y0
    crop = clean[y0 + int(h * 0.08):y1 - int(h * 0.08), x0 + int(w * 0.12):x1 - int(w * 0.12)]
    return float(crop.mean() / 255) if crop.size else 0.0


def marked(values: list[float]) -> list[int]:
    """Indexes of ticked cells: clearly inkier than the row's empty cells."""
    if not values:
        return []
    base = float(np.median(values))
    top = max(values)
    floor_ = max(0.006, base * 3 + 0.004)
    if top < floor_:
        return []
    cut = max(floor_, top * 0.4)
    return [i for i, v in enumerate(values) if v >= cut]


TYPE_LAYOUTS = {
    3: ["buy", "sell", "exchange"],
    4: ["buy", "sell", "sell", "exchange"],  # Purchase, Sale, Partial Sale, Exchange
    5: ["buy", "sell", "exchange", None, None],  # + Capital gains > $200, Partial transaction (custom sheets)
}


def read_page(page: np.ndarray, chamber: str, filed: date | None, res: OcrResult) -> None:
    g = None
    for img in orientations(page):
        img = deskew(img)
        bw = binarize(img)
        g = find_grid(img, bw)
        if g:
            break
    if not g:
        res.debug.append("no grid")
        return
    res.debug.append(f"grid: {len(g.cols)} rules, rows={len(g.rows)} dated={len(g.dated)} asset={g.asset_col} "
                     f"type={g.type_cols} trade={g.trade_col} notified={g.notified_col} amounts={len(g.amount_cols)} owner={g.owner_col}")
    res.pages_read += 1
    layout = TYPE_LAYOUTS[len(g.type_cols)]
    amounts = SENATE_AMOUNTS if chamber == "Senate" and len(g.amount_cols) >= 11 else HOUSE_AMOUNTS
    c = g.cols
    page_owner: list[str | None] = []
    first = len(res.trades)
    heights = [b - t for i, (t, b) in enumerate(g.rows) if i in g.dated]
    tall = float(np.median(heights)) * 1.6 if len(heights) >= 3 else float("inf")
    for ri, (top, bot) in enumerate(g.rows):
        if ri not in g.dated:
            continue  # header rows, section titles, empty rows
        if bot - top > tall and not SKIP_ASSET.search(ocr_cell(img, c[g.asset_col], top, c[g.asset_col + 1], bot, "--psm 6")):
            # Two or more rows whose dividing rule didn't scan: reading them as one would mix them up.
            res.rows_seen += 1
            res.rows_dropped += 1
            res.debug.append(f"merged rows at y={top}")
            continue
        clean = np.zeros_like(bw)
        clean[top:bot] = strip_boxes(bw, top, bot)
        text_img = img.copy()
        text_img[top:bot] = cv2.bitwise_not(strip_boxes(bw, top, bot, vk=0.8, hk=0.6))  # rules gone, tall letters kept
        asset = clean_asset(ocr_cell(text_img, c[g.asset_col], top, c[g.asset_col + 1], bot, "--psm 6"))
        scan = g.dated[ri]
        if text_lines(clean[top:bot, c[g.trade_col]:c[g.trade_col + 1]]) > 1:
            # Two dates stacked in one cell: the rule between two rows didn't scan, so don't guess which is which.
            res.rows_seen += 1
            res.rows_dropped += 1
            res.debug.append(f"merged rows: {asset[:40]!r}")
            continue
        # The cell read on its own is the more careful one; the row scan is the fallback.
        td = read_date_cell(text_img, c[g.trade_col], top, c[g.trade_col + 1], bot, filed) \
            or read_date(scan.get(g.trade_col, ""), filed)
        asset = TRUST_HEADER.sub("", asset)
        if SKIP_ASSET.search(asset):
            continue  # the printed example row, "nothing to report", "see attached"
        res.rows_seen += 1
        if not td or len(re.sub(r"[^A-Za-z]", "", asset)) < 3:
            res.rows_dropped += 1
            res.debug.append(f"no date/asset: {asset[:40]!r} scan={g.dated[ri]!r}")
            continue
        t_ink = [ink(clean, c[i], top, c[i + 1], bot) for i in g.type_cols]
        a_ink = [ink(clean, c[i], top, c[i + 1], bot) for i in g.amount_cols[:len(amounts)]]
        types = {layout[i] for i in marked(t_ink) if layout[i]}
        amt = marked(a_ink)
        # The Senate "over $1M (spouse)" column may be ticked alongside a range: prefer the range.
        if chamber == "Senate" and len(amt) == 2 and 6 in amt:
            amt = [i for i in amt if i != 6]
        if len(types) != 1 or len(amt) != 1:
            res.rows_dropped += 1
            res.debug.append(f"ticks: {asset[:30]!r} type={[round(x, 3) for x in t_ink]} amount={[round(x, 3) for x in a_ink]}")
            continue
        owner_raw, owner_inked = None, False
        if g.owner_col is not None:
            owner_inked = ink(clean, c[g.owner_col], top, c[g.owner_col + 1], bot) > 0.006
            owner_raw = None
            for cfg, scale in (("--psm 7", 1.5), ("--psm 7", 2.5), ("--psm 8", 2.0), ("--psm 7", 1.0)):
                raw = ocr_cell(text_img, c[g.owner_col], top, c[g.owner_col + 1], bot, cfg, scale=scale)
                owner_raw = OWNER_FIX.get(re.sub(r"[^A-Z0-9]", "", raw.upper()))
                if owner_raw:
                    break
        m = OWNER_PREFIX.match(asset)
        asset = asset if m else re.sub(r"^\W+", "", asset)
        if m:
            owner_raw = {"S": "SP", "J": "JT"}.get(m.group(1).upper(), m.group(1).upper())
            asset = asset[m.end():]
        ticker = None
        for tm in TICKER_PAREN.finditer(asset):
            cand = tm.group(1) or tm.group(2)
            if cand not in NOT_TICKERS and len(cand) >= 2:
                ticker = normalize_ticker(cand)
        notified = None
        if g.notified_col is not None:
            notified = read_date_cell(text_img, c[g.notified_col], top, c[g.notified_col + 1], bot, filed) \
                or read_date(scan.get(g.notified_col, ""), filed)
            if notified and notified < td:
                res.rows_dropped += 1
                res.debug.append(f"trade date {td} after notified {notified}: {asset[:30]!r}")
                continue
        low, high = amounts[amt[0]]
        page_owner.append(owner_raw)
        res.trades.append({
            "_owner_unread": owner_inked and not owner_raw,
            "owner": normalize_owner(owner_raw),
            "asset": asset[:500],
            "asset_type": "Stock" if ticker else None,
            "ticker": ticker,
            "type": types.pop(),
            "trade_date": td,
            "notification_date": notified,
            "amount_low": low,
            "amount_high": high,
            "description": None,
        })
    _fill_owners(res.trades[first:], page_owner)


def _fill_owners(trades: list[dict], codes: list[str | None]) -> None:
    """An owner code that's there but unreadable takes the page's usual code (pages are usually one account)."""
    known = [x for x in codes if x]
    usual = max(set(known), key=known.count) if known else None
    for t in trades:
        if t.pop("_owner_unread", False) and usual:
            t["owner"] = normalize_owner(usual)


def read_pages(pages: list[np.ndarray], chamber: str, filed: date | None) -> OcrResult:
    res = OcrResult(pages=len(pages))
    for i, p in enumerate(pages):
        try:
            read_page(p, chamber, filed, res)
        except Exception as e:  # one bad page shouldn't lose the rest
            res.notes.append(f"page {i + 1}: {e}")
            log.warning("OCR page %d failed: %s", i + 1, e)
    return res


def read_pdf(pdf_bytes: bytes, chamber: str, filed: date | None) -> OcrResult:
    return read_pages(pdf_pages(pdf_bytes), chamber, filed)


def read_images(images: list[bytes], chamber: str, filed: date | None) -> OcrResult:
    return read_pages([image_page(b) for b in images], chamber, filed)
