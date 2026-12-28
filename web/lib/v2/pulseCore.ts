// Pure logic behind the pulse (app/api/v2/pulse) and the live bits of the v2 screens (components/v2/live.tsx):
// list cursors, the plain sync line, poll timing, honest price labels and count-up frames.
// No imports, so web/tests/pulse.test.mjs can load it directly with Node.

// ---- Newest-trade cursor -----------------------------------------------------------------------------------------
//
// Lists show trades newest disclosed first (disclosure_date DESC, id DESC, index trades_disclosure_idx). A cursor is the
// top of that order, "YYYY-MM-DD.id"; trades "since" a cursor are the ones that would sit above it. A sync that re-reads
// an older filing gives its trades new ids, but their old disclosure dates keep them below the cursor, so they don't
// count as new.

export interface Cursor { date: string; id: number }

export function cursorOf(date: string, id: number): string {
  return `${date}.${id}`;
}

export function parseCursor(s: string | null | undefined): Cursor | null {
  const m = /^(\d{4}-\d{2}-\d{2})\.(\d{1,15})$/.exec(String(s || "").trim());
  if (!m || isNaN(Date.parse(m[1] + "T00:00:00Z"))) return null;
  return { date: m[1], id: Number(m[2]) };
}

/** The most the pulse counts; more shows as "999+". */
export const COUNT_CAP = 999;

/** "1 new trade", "3 new trades", "999+ new trades". */
export function newTradesLabel(n: number): string {
  if (n >= COUNT_CAP) return `${COUNT_CAP}+ new trades`;
  return `${n} new trade${n === 1 ? "" : "s"}`;
}

// ---- Sync line ---------------------------------------------------------------------------------------------------

// The worker's stages (worker/floor/sync.py progress(...)), in plain words. Anything after " · " (outside steps
// running alongside) and the owner-only progress counts are left out.
const STAGES: [RegExp, string][] = [
  [/^starting/i, "starting"],
  [/^members/i, "reading member lists"],
  [/^house/i, "reading House filings"],
  [/^senate/i, "reading Senate filings"],
  [/^prices/i, "updating prices"],
  [/^paper/i, "updating paper trading"],
  [/^returns|scores/i, "working out returns and scores"],
  [/^outside/i, "reading company data"],
  [/^context/i, "checking trade timing"],
  [/^alerts/i, "checking alerts"],
];

/** "reading House filings" for the worker's "House filings · also reading Prices". */
export function stageLine(stage: string | null | undefined): string {
  const main = String(stage || "").split(" · ")[0].trim();
  if (!main) return "working";
  for (const [re, words] of STAGES) if (re.test(main)) return words;
  return "working";
}

// ---- Poll timing -------------------------------------------------------------------------------------------------

export const PULSE_MS = 60_000;
export const PULSE_SYNC_MS = 10_000;

/** How long until the next pulse: about a minute, every 10 s while a sync runs. Never while the tab is hidden. */
export function pulseDelay(visible: boolean, running: boolean): number | null {
  if (!visible) return null;
  return running ? PULSE_SYNC_MS : PULSE_MS;
}

export type Session = "pre" | "regular" | "after" | "closed";
export type Source = "alpaca_sip" | "alpaca_iex" | "yahoo";

/**
 * How often the stock page asks again for its price: the server's cache time (lib/quotes.ts ttlFor), plus a few seconds
 * so the ask lands after that cache has expired. Null when the market is closed: the price won't move.
 */
export function priceRefreshMs(session: Session, range: "1D" | "1W" = "1D"): number | null {
  if (session === "closed") return null;
  const ttl = session === "regular" ? (range === "1D" ? 60 : 5 * 60) : 5 * 60;
  return ttl * 1000 + 3000;
}

/** A small in-memory cache with a time to live and shared in-flight loads, so many tabs cost one query. */
export function ttlCache<T>(ttlMs: number, max = 200) {
  const m = new Map<string, { at: number; p: Promise<T> }>();
  return {
    get(key: string, now: number, load: () => Promise<T>): Promise<T> {
      const hit = m.get(key);
      if (hit && now - hit.at < ttlMs) return hit.p;
      const p = load();
      if (m.size >= max && !m.has(key)) m.delete(m.keys().next().value as string);
      m.set(key, { at: now, p });
      // A failed load isn't kept: the next ask tries again.
      p.catch(() => { if (m.get(key)?.p === p) m.delete(key); });
      return p;
    },
    clear() { m.clear(); },
    get size() { return m.size; },
  };
}

// ---- Price labels ------------------------------------------------------------------------------------------------

const nyDate = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });

/** How far behind a source is, in words. */
export function delayText(source: Source, delayMin: number): string {
  if (source === "yahoo") return `Up to ${delayMin || 15} min delayed`;
  if (delayMin > 0) return `${delayMin} min delayed`;
  return "Real time";
}

export interface PriceKind {
  /** What kind of price the big number is: "Real time", "15 min delayed", "At close", ... */
  label: string;
  /** True only for a real-time price in the regular session that is recent: the one case a live dot is honest. */
  live: boolean;
  /** The time to show it "as of": never later than now (the newest candle's end can still be in the future). */
  asOf: string;
}

/**
 * The label beside the big price. The price (lib/quotes.ts shape) is the latest regular-session trade, so outside the
 * regular session it is a closing price; a pre-market or after-hours price is shown on its own line (extLabel).
 */
export function priceKind(v: { source: Source; delay_min: number; session: Session; as_of: string }, now: Date): PriceKind {
  const t = Math.min(Date.parse(v.as_of), now.getTime());
  const asOf = new Date(t).toISOString();
  const today = nyDate.format(now) === nyDate.format(new Date(t));
  if (v.session !== "regular" || !today) return { label: "At close", live: false, asOf };
  const label = delayText(v.source, v.delay_min);
  // A real-time feed that hasn't traded the stock for 10 minutes isn't "live" right now, whatever the feed.
  const live = label === "Real time" && now.getTime() - t <= 10 * 60_000;
  return { label, live, asOf };
}

// ---- Changes -----------------------------------------------------------------------------------------------------

/** Ids in next that weren't in prev: the items to mark as just arrived. */
export function freshIds<K>(prev: K[], next: K[]): K[] {
  const had = new Set(prev);
  return next.filter((k) => !had.has(k));
}

/** Which way a number moved, for a brief green or red flash. */
export function moveOf(prev: number | null | undefined, next: number | null | undefined): "up" | "down" | null {
  if (prev === null || prev === undefined || next === null || next === undefined || prev === next) return null;
  return next > prev ? "up" : "down";
}

/** One frame of a count from `from` to `to` at progress p (0 to 1), eased out, rounded to `decimals`. */
export function countFrame(from: number, to: number, p: number, decimals = 0): number {
  const q = Math.max(0, Math.min(1, p));
  const e = 1 - Math.pow(1 - q, 3);
  const k = Math.pow(10, decimals);
  if (q >= 1) return to;
  return Math.round((from + (to - from) * e) * k) / k;
}
