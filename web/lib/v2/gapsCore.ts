// Saying when data is missing, and why (no imports, so tests load it directly).
// "Still loading" means the worker hasn't read this yet; "none" means it looked and the company has none.

/** What the worker has recorded about one company's SEC data (app/api/stocks/[ticker]). */
export interface SecSeen {
  /** The SEC's ticker-to-company list has been loaded at all (it needs SEC_USER_AGENT on the server). */
  secLoaded: boolean;
  /** This ticker is in that list, so the company files with the SEC. */
  hasCik: boolean;
  /** financials_meta.status for the ticker: ok / none / error, or null when it hasn't been read. */
  finStatus: string | null;
  /** Candidate 8-Ks and proxy statements noted for the ticker, and how many have been read. */
  eventFilings: number;
  eventFilingsRead: number;
}

export interface Gaps { financials?: string; calls?: string; earnings?: string }

const LOADING = "Not loaded yet. The server reads SEC filings during each sync, a few hundred companies at a time.";
const NO_SEC = "This company doesn't file with the SEC under this ticker (funds, ETFs and foreign listings often don't).";

/** A sentence for each panel that has nothing to show. A panel with data gets none. */
export function stockGaps(seen: SecSeen, have: { financials: number; calls: number; earnings: number }): Gaps {
  const out: Gaps = {};
  const noSec = seen.secLoaded && !seen.hasCik;
  if (!have.financials) {
    out.financials = noSec ? NO_SEC
      : seen.finStatus === "none" ? "The SEC has no quarterly figures for this company. Funds and ETFs don't report them."
      : seen.finStatus === "error" ? "The last try to read this company's figures from the SEC failed. The next sync tries again."
      : seen.finStatus === "ok" ? "The SEC's figures for this company had no recent quarters."
      : LOADING;
  }
  // Calls and earnings dates both come from the company's filing list, which is read for companies members bought.
  const listRead = seen.eventFilings > 0;
  if (!have.calls) {
    out.calls = noSec ? NO_SEC
      : listRead && seen.eventFilingsRead < seen.eventFilings ? "Still reading this company's recent filings for call dates."
      : listRead ? "None of this company's recent SEC filings named an earnings call or annual meeting."
      : LOADING;
  }
  if (!have.earnings) {
    out.earnings = noSec ? NO_SEC
      : listRead ? "No earnings reports filed with the SEC in the last year."
      : LOADING;
  }
  return out;
}

/** Mirrors PARSER_VERSION in worker/floor/financials.py; change the two together. */
export const FIN_PARSER_VERSION = 2;

/** Whether a company's figures were read by an older parser, so the worker is going to read them again. */
export function financesStale(parserVersion: number | null | undefined): boolean {
  return typeof parserVersion === "number" && parserVersion < FIN_PARSER_VERSION;
}

/** What a dash in the finances table means: still being re-read, or not reported by the company. */
export function financeDashNote(stale: boolean, hasBlank: boolean): string {
  return stale && hasBlank ? "Some figures are being read again and fill in with one of the next syncs."
    : "A dash means the company doesn't report that figure in a standard way.";
}

/** For a bank whose cash or debt isn't among its SEC figures: why, in plain words, in place of a dash. Null otherwise. */
export function bankFinanceNote(bank: boolean, hasCash: boolean, hasDebt: boolean): string | null {
  if (!bank || (hasCash && hasDebt)) return null;
  if (!hasCash && !hasDebt) return "Banks report cash and debt differently, so these aren't shown.";
  return `Banks report ${hasCash ? "debt" : "cash"} differently, so it isn't shown.`;
}

/** The company's own quarter end under a column, when it isn't the calendar quarter's last day (FedEx's August 31). */
export function offCalendarEnd(period: string, periodEnd: string): string | null {
  const y = Number(period.slice(2, 6)), q = Number(period.slice(-1));
  const end = Date.parse(periodEnd + "T00:00:00Z");
  if (!y || !q || Number.isNaN(end)) return null;
  const cal = Date.UTC(y, q * 3, 0);   // day 0 of the next month: the quarter's last day
  if (Math.abs(end - cal) <= 7 * 86400000) return null;
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(end));
}

/** How one data source fared on the last sync (kv 'sources', written by worker/floor/sources.py). */
export interface SourceState { ok: boolean; at: string; since?: string; refused?: boolean; error?: string }

/** The last Senate trades file the worker loaded (kv 'senate_file', written by worker/floor/senate_file.py). */
export interface SenateFile { loaded_at: string; filename?: string | null; reports?: number; trades?: number; newest_filing?: string | null; upload_id?: number }

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "Dec 22, 2026" from a YYYY-MM-DD date. */
function day(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return y && m && d ? `${MONTHS[m - 1]} ${d}, ${y}` : iso;
}
/** The calendar day of a timestamp where the owner is (the site's syncs run on Phoenix time). */
function localDay(at: string): string {
  const t = Date.parse(at);
  if (Number.isNaN(t)) return day(at);
  return new Date(t).toLocaleDateString("en-US", { timeZone: "America/Phoenix", month: "short", day: "numeric", year: "numeric" });
}

/** When Senate trades were last loaded from a file, for Settings. */
export function senateFileLine(file: SenateFile | null | undefined): string {
  if (!file?.loaded_at) return "No Senate trades file loaded yet.";
  const bits: string[] = [];
  if (typeof file.trades === "number") bits.push(`${file.trades.toLocaleString("en-US")} ${file.trades === 1 ? "trade" : "trades"} added`);
  if (file.newest_filing) bits.push(`newest filing ${day(file.newest_filing)}`);
  return `Senate trades last loaded from a file on ${localDay(file.loaded_at)}${bits.length ? ": " + bits.join(", ") : ""}.`;
}

/** Where Senate trades come from while the Senate's site is out of reach and a file has been loaded. */
function fileNote(file: SenateFile, st: SourceState | null | undefined): string {
  const newest = file.newest_filing ? `, newest filing ${day(file.newest_filing)}` : "";
  const why = st?.refused ? ", because the Senate's disclosure site refuses this server"
    : st && !st.ok ? ", because the last try to read the Senate's disclosure site failed" : "";
  return `Senate trades come from the file uploaded on ${localDay(file.loaded_at)}${newest}. New ones arrive when a newer file is uploaded${why}.`;
}

/**
 * The plain line for a chamber with no trades, or null when there's nothing to explain. With a Senate trades file
 * loaded (and the Senate's site not working for the server), the Senate line says the trades come from that file.
 */
export function chamberNote(chamber: "House" | "Senate", count: number, st: SourceState | null | undefined, file?: SenateFile | null): string | null {
  if (chamber === "Senate" && file?.loaded_at && !st?.ok) return fileNote(file, st);
  if (count > 0 && (!st || st.ok)) return null;
  if (st && !st.ok && st.refused)
    return `${chamber} trades aren't available right now. The ${chamber}'s disclosure site is refusing this server, so ${count ? "no new ones have loaded" : "none have loaded"}.`;
  if (st && !st.ok)
    return `${chamber} trades ${count ? "may be behind" : "aren't available right now"}. The last try to read the ${chamber}'s disclosure site failed, and the next sync tries again.`;
  return count ? null : `No ${chamber} trades have loaded yet. They arrive with the next data sync.`;
}

/** Lines for every source that's failing, for the status banner and Settings > Data. */
export function sourceLines(st: Partial<Record<"House" | "Senate", SourceState>>, file?: SenateFile | null): string[] {
  const out: string[] = [];
  for (const name of ["House", "Senate"] as const) {
    const s = st[name];
    if (!s || s.ok) continue;
    if (name === "Senate" && file?.loaded_at) { out.push(fileNote(file, s)); continue; }
    const since = s.since ? ` since ${s.since.slice(0, 10)}` : "";
    out.push(s.refused
      ? `${name} trades aren't loading: the ${name}'s disclosure site is refusing this server${since}. Nothing on your side fixes this; the server asks once each sync.`
      : `${name} trades didn't load on the last sync${since}. The next sync tries again.`);
  }
  return out;
}
