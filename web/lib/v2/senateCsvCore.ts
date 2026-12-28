// Senate trades file (Settings > Data and updates, owner only): reading the CSV the owner uploads and the quick check
// shown before the worker imports it (no imports, so tests load it directly). The worker reads the same file again
// itself (worker/floor/senate_file.py); this check only tells the owner what's in it before they confirm.

export const COLUMNS = [
  "filer_name", "filing_date", "transaction_date", "ticker", "asset_name", "asset_type",
  "transaction_type", "amount_range", "owner", "source_url", "source",
] as const;

export const TYPES = new Set(["Purchase", "Sale (Full)", "Sale (Partial)", "Exchange"]);

/** RFC 4180: comma-separated, fields in double quotes may hold commas, line breaks and doubled quotes; CRLF, LF or CR end a row. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let i = 0;
  const n = text.length;
  if (text.charCodeAt(0) === 0xfeff) i = 1; // a byte-order mark from Excel
  while (i < n) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        quoted = false; i++; continue;
      }
      field += ch; i++; continue;
    }
    if (ch === '"') { quoted = true; i++; continue; }
    if (ch === ",") { row.push(field); field = ""; i++; continue; }
    if (ch === "\r" || ch === "\n") {
      row.push(field); rows.push(row); row = []; field = "";
      i += ch === "\r" && text[i + 1] === "\n" ? 2 : 1;
      continue;
    }
    field += ch; i++;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  // Blank lines (a trailing newline, an empty last line) aren't rows.
  return rows.filter((r) => !(r.length === 1 && r[0].trim() === ""));
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The report id (lower case) from an eFD report link, or null when it isn't one. */
export function reportId(url: string): string | null {
  let u: URL;
  try { u = new URL(url.trim()); } catch { return null; }
  if (u.protocol !== "https:" || u.hostname.toLowerCase() !== "efdsearch.senate.gov" || u.username || u.password || u.port) return null;
  const parts = u.pathname.split("/").filter(Boolean);
  const kind = parts.length >= 2 ? parts[parts.length - 2] : "";
  const id = parts[parts.length - 1] || "";
  if ((kind !== "ptr" && kind !== "paper") || !UUID.test(id)) return null;
  return id.toLowerCase();
}

/** MM/DD/YYYY (one-digit month or day allowed) as YYYY-MM-DD, or null when it isn't a real date. */
export function usDate(s: string): string | null {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s.trim());
  if (!m) return null;
  const mo = +m[1], d = +m[2], y = +m[3];
  if (y < 1990 || y > 2100 || mo < 1 || mo > 12 || d < 1) return null;
  if (d > new Date(Date.UTC(y, mo, 0)).getUTCDate()) return null;
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export interface Check {
  rows: number;
  readable: number;
  unreadable: number;
  reports: number;
  new_reports: number;
  new_trades: number;
  newest_filing: string | null;
  filers: number;
  missing_columns: string[];
}

/** What's in an uploaded file, against the Senate report ids already on file. */
export function check(text: string, existingIds: Set<string>): Check {
  const out: Check = { rows: 0, readable: 0, unreadable: 0, reports: 0, new_reports: 0, new_trades: 0, newest_filing: null, filers: 0, missing_columns: [] };
  const all = parseCsv(text);
  const head = (all[0] || []).map((h) => h.trim().toLowerCase());
  const col: Record<string, number> = {};
  head.forEach((h, i) => { if (!(h in col)) col[h] = i; });
  out.missing_columns = COLUMNS.filter((c) => !(c in col));
  if (out.missing_columns.length) return out;

  const have = new Set([...existingIds].map((s) => s.toLowerCase()));
  const reports = new Set<string>();
  const fresh = new Set<string>();
  const filers = new Set<string>();
  const get = (r: string[], c: string) => (r[col[c]] ?? "").trim();
  for (const r of all.slice(1)) {
    out.rows++;
    const id = reportId(get(r, "source_url"));
    const filed = usDate(get(r, "filing_date"));
    if (!id || !filed || !TYPES.has(get(r, "transaction_type"))) { out.unreadable++; continue; }
    out.readable++;
    reports.add(id);
    const name = get(r, "filer_name");
    if (name) filers.add(name.toLowerCase().replace(/\s+/g, " "));
    if (!out.newest_filing || filed > out.newest_filing) out.newest_filing = filed;
    if (!have.has(id)) { fresh.add(id); out.new_trades++; }
  }
  out.reports = reports.size;
  out.new_reports = fresh.size;
  out.filers = filers.size;
  return out;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** YYYY-MM-DD as "Dec 22, 2026". */
export function longDate(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return y && m && d ? `${MONTHS[m - 1]} ${d}, ${y}` : iso;
}

const num = (n: number) => n.toLocaleString("en-US");
const plural = (n: number, one: string, many: string) => `${num(n)} ${n === 1 ? one : many}`;

/** The check in plain words, for Settings. */
export function checkLine(c: Check): string {
  if (c.missing_columns.length)
    return `This file is missing ${c.missing_columns.length === 1 ? "a column" : "columns"}: ${c.missing_columns.join(", ")}. It needs the same header as senate_trades.csv.`;
  const parts = [`${plural(c.rows, "row", "rows")} from ${plural(c.filers, "senator", "senators")} in ${plural(c.reports, "report", "reports")}.`];
  const old = c.reports - c.new_reports;
  if (!c.new_trades) parts.push(c.reports ? `Nothing new: ${old === 1 ? "that report is" : `all ${num(old)} reports are`} already on file.` : "Nothing to add.");
  else parts.push(`Up to ${plural(c.new_trades, "trade is", "trades are")} new${old ? `; ${plural(old, "report is", "reports are")} already on file` : ""}. Amended reports that repeat earlier trades add only what's new.`);
  if (c.unreadable) parts.push(`${plural(c.unreadable, "row", "rows")} can't be read.`);
  if (c.newest_filing) parts.push(`Newest filing: ${longDate(c.newest_filing)}.`);
  return parts.join(" ");
}
