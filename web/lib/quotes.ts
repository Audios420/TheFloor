// Recent prices for the stock page: a current price with its "as of" time, and 5-minute (today) or 30-minute (this week)
// candles. Read on view, cached in memory for a short time, never stored.
//
// Source order:
//  1. Alpaca's free market data, when ALPACA_KEY_ID and ALPACA_SECRET_KEY are set. The full-market (SIP) feed is free
//     only for data at least 15 minutes old. An account without that right (Alpaca says paper-only accounts get IEX
//     data only) is answered with 403, and then the IEX feed is used: live, but trades on one exchange only, so its
//     volume is not the market's and is left out.
//  2. Yahoo's chart endpoint, when Alpaca isn't set up, fails, or its IEX data for the stock is stale.
//
// The keys are read here on the server only. They are never sent to the page and never logged.
// No "@/" imports here, so web/tests can load this file directly with Node.

export type Source = "alpaca_sip" | "alpaca_iex" | "yahoo";
export type Range = "1D" | "1W";
export type Session = "pre" | "regular" | "after" | "closed";

export interface Bar { d: string; open: number; high: number; low: number; close: number; volume: number | null }
export interface Live {
  ticker: string;
  range: Range;
  source: Source;
  /** Minutes behind real time by design: 15 for Alpaca's free full-market feed, 0 for IEX, about 15 at most for Yahoo. */
  delay_min: number;
  /** Latest regular-session price and when it was traded (ISO). */
  price: number | null;
  as_of: string | null;
  prev_close: number | null;
  /** A later pre-market or after-hours price, when there is one. */
  ext_price: number | null;
  ext_as_of: string | null;
  ext_session: "pre" | "after" | null;
  /** The session the market is in now (New York time). */
  session: Session;
  /** Regular-session candles: the latest trading day for 1D, the last five for 1W. */
  bars: Bar[];
  volume_note: string | null;
}

const ALPACA = "https://data.alpaca.markets/v2/stocks/bars";
const YAHOO = "https://query1.finance.yahoo.com/v8/finance/chart/";
const SIP_DELAY_MS = 15 * 60 * 1000 + 30 * 1000; // the free full-market feed needs an end at least 15 minutes back
const STALE_MS = 30 * 60 * 1000;

// ---- NYSE calendar ---------------------------------------------------------------------------------------------
//
// Market holidays and early closes, so a weekday holiday reads as closed. 2027 to 2029 are from the exchange's own
// page (nyse.com, "Holidays & Trading Hours"), read Dec 27, 2026. That page no longer lists 2026, so the 2026 dates
// are the ones NYSE published for that year; none is left after Dec 28, 2026. Add the next year when NYSE publishes
// it (it lists three years ahead). Past the last listed year the site falls back to weekdays only.

/** Days the market is closed (New York dates). */
export const HOLIDAYS = new Set([
  // 2026
  "2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25", "2026-06-19", "2026-07-03", "2026-09-07",
  "2026-11-26", "2026-12-25",
  // 2027 (New Year's Day Fri Jan 1; Juneteenth observed Fri Jun 18; Independence Day observed Mon Jul 5; Christmas observed Fri Dec 24)
  "2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31", "2027-06-18", "2027-07-05", "2027-09-06",
  "2027-11-25", "2027-12-24",
  // 2028 (no New Year's Day holiday: Jan 1 is a Saturday)
  "2028-01-17", "2028-02-21", "2028-04-14", "2028-05-29", "2028-06-19", "2028-07-04", "2028-09-04", "2028-11-23",
  "2028-12-25",
  // 2029
  "2029-01-01", "2029-01-15", "2029-02-19", "2029-03-30", "2029-05-28", "2029-06-19", "2029-07-04", "2029-09-03",
  "2029-11-22", "2029-12-25",
]);

/** Days the market closes early, at 1:00 PM New York time; the late sessions end at 5:00 PM. */
export const EARLY_CLOSES = new Set([
  "2026-11-27", "2026-12-24",
  "2027-11-26",
  "2028-07-03", "2028-11-24",
  "2029-07-03", "2029-11-23", "2029-12-24",
]);

/** The last year this calendar covers. */
export const LAST_YEAR = 2029;

const MIN = (h: number, m = 0) => h * 60 + m;

/**
 * The market's hours on a New York date, in minutes after midnight, or null when it's closed all day (weekend or
 * holiday). dow is the weekday, 0 = Sunday.
 */
export function hoursOn(date: string, dow: number): { open: number; close: number; pre: number; after: number } | null {
  if (dow === 0 || dow === 6 || HOLIDAYS.has(date)) return null;
  const early = EARLY_CLOSES.has(date);
  return { pre: MIN(4), open: MIN(9, 30), close: early ? MIN(13) : MIN(16), after: early ? MIN(17) : MIN(20) };
}

// ---- New York time ---------------------------------------------------------------------------------------------

const nyFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", hourCycle: "h23", weekday: "short", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});

/** The New York calendar date (YYYY-MM-DD), weekday (0 = Sunday) and minute of the day for a moment. */
export function nyParts(t: Date | string): { date: string; dow: number; min: number } {
  const p: Record<string, string> = {};
  for (const x of nyFmt.formatToParts(typeof t === "string" ? new Date(t) : t)) p[x.type] = x.value;
  const dow = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday);
  return { date: `${p.year}-${p.month}-${p.day}`, dow, min: Number(p.hour) * 60 + Number(p.minute) };
}

/** The session a moment falls in, by the clock and the NYSE calendar (holidays and 1 PM early closes, lib/marketCalendar.ts). */
export function sessionAt(t: Date | string): Session {
  const { date, dow, min } = nyParts(t);
  const h = hoursOn(date, dow);
  if (!h) return "closed";
  if (min >= h.open && min < h.close) return "regular";
  if (min >= h.pre && min < h.open) return "pre";
  if (min >= h.close && min < h.after) return "after";
  return "closed";
}

/** True for a bar that starts inside the regular session (9:30 to 16:00 New York, or to 13:00 on an early close). */
export function inRegular(t: string): boolean {
  const { date, dow, min } = nyParts(t);
  const h = hoursOn(date, dow);
  return !!h && min >= h.open && min < h.close;
}

// ---- Shaping ---------------------------------------------------------------------------------------------------

/**
 * Turn bars from any source (oldest first, extended hours included) into the page's answer: the chart keeps the
 * regular session of the latest trading day (1D) or the last five (1W); the price is the latest regular-session
 * close, the previous close the last regular close of the day before, and a later extended-hours trade is reported
 * on its own.
 */
export function shape(ticker: string, range: Range, source: Source, all: Bar[], now: Date): Live {
  const regular = all.filter((b) => inRegular(b.d));
  const days = [...new Set(regular.map((b) => nyParts(b.d).date))];
  const keep = new Set(days.slice(range === "1D" ? -1 : -5));
  const bars = regular.filter((b) => keep.has(nyParts(b.d).date));
  const lastDay = days[days.length - 1];
  const before = regular.filter((b) => nyParts(b.d).date !== lastDay);
  const last = regular[regular.length - 1];
  const tail = all[all.length - 1];
  const tailSession = tail ? sessionAt(tail.d) : "closed";
  const ext = tail && last && tail.d > last.d && (tailSession === "pre" || tailSession === "after") ? tail : null;
  return {
    ticker, range, source,
    delay_min: source === "alpaca_sip" ? 15 : source === "alpaca_iex" ? 0 : 15,
    price: last ? last.close : null,
    // A bar still being built ends in the future: its price is as of now.
    as_of: last ? new Date(Math.min(Date.parse(barEnd(last.d, range === "1D" ? 5 : 30)), Math.max(now.getTime(), Date.parse(last.d)))).toISOString() : null,
    prev_close: before.length ? before[before.length - 1].close : null,
    ext_price: ext ? ext.close : null,
    ext_as_of: ext ? ext.d : null,
    ext_session: ext ? (tailSession as "pre" | "after") : null,
    session: sessionAt(now),
    bars: source === "alpaca_iex" ? bars.map((b) => ({ ...b, volume: null })) : bars,
    volume_note: source === "alpaca_iex" ? "Volume left out: this price comes from one exchange (IEX), not the whole market." : null,
  };
}

/** A bar's timestamp is its start; the price it shows is as of its end, capped at the close (4 PM, or 1 PM early). */
export function barEnd(start: string, stepMin: number): string {
  let end = Date.parse(start) + stepMin * 60 * 1000;
  const p = nyParts(new Date(start));
  const over = nyParts(new Date(end)).min - (hoursOn(p.date, p.dow)?.close ?? 16 * 60);
  if (over > 0) end -= over * 60 * 1000;
  return new Date(end).toISOString();
}

// ---- Alpaca ----------------------------------------------------------------------------------------------------

export function alpacaKeys(env: Record<string, string | undefined> = process.env): { id: string; secret: string } | null {
  const id = (env.ALPACA_KEY_ID || "").trim(), secret = (env.ALPACA_SECRET_KEY || "").trim();
  return id && secret ? { id, secret } : null;
}

interface AlpacaBar { t: string; o: number; h: number; l: number; c: number; v: number }

export function parseAlpaca(payload: unknown, ticker: string): Bar[] {
  const rows = ((payload as { bars?: Record<string, AlpacaBar[]> })?.bars || {})[ticker] || [];
  return rows.filter((b) => [b.o, b.h, b.l, b.c].every((x) => typeof x === "number" && isFinite(x)))
    .map((b) => ({ d: new Date(b.t).toISOString(), open: b.o, high: b.h, low: b.l, close: b.c, volume: typeof b.v === "number" ? b.v : null }));
}

/** Set once an account is refused the full-market feed, so later views go straight to IEX. Rechecked hourly. */
let sipRefusedAt = 0;

export class AlpacaError extends Error {
  status: number;
  constructor(status: number) { super(`Alpaca answered ${status}`); this.status = status; }
}

async function alpacaBars(keys: { id: string; secret: string }, ticker: string, range: Range, feed: "sip" | "iex", now: Date, f: typeof fetch): Promise<Bar[]> {
  const back = range === "1D" ? 5 : 10; // calendar days: covers weekends and a holiday for the previous close
  const u = new URL(ALPACA);
  u.searchParams.set("symbols", ticker);
  u.searchParams.set("timeframe", range === "1D" ? "5Min" : "30Min");
  u.searchParams.set("start", new Date(now.getTime() - back * 864e5).toISOString());
  if (feed === "sip") u.searchParams.set("end", new Date(now.getTime() - SIP_DELAY_MS).toISOString());
  u.searchParams.set("feed", feed);
  u.searchParams.set("adjustment", "raw");
  u.searchParams.set("limit", "10000");
  const r = await f(u, { headers: { "APCA-API-KEY-ID": keys.id, "APCA-API-SECRET-KEY": keys.secret, Accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new AlpacaError(r.status);
  return parseAlpaca(await r.json(), ticker);
}

// ---- Yahoo -----------------------------------------------------------------------------------------------------

export function parseYahoo(payload: unknown): Bar[] {
  const res = (payload as { chart?: { result?: { timestamp?: number[]; indicators?: { quote?: { open?: (number | null)[]; high?: (number | null)[]; low?: (number | null)[]; close?: (number | null)[]; volume?: (number | null)[] }[] } }[] } })?.chart?.result?.[0];
  const ts = res?.timestamp || [], q = res?.indicators?.quote?.[0] || {};
  const out: Bar[] = [];
  ts.forEach((t, i) => {
    const o = q.open?.[i], h = q.high?.[i], l = q.low?.[i], c = q.close?.[i];
    if ([o, h, l, c].some((x) => typeof x !== "number" || !isFinite(x))) return;
    out.push({ d: new Date(t * 1000).toISOString(), open: o!, high: h!, low: l!, close: c!, volume: q.volume?.[i] ?? null });
  });
  return out;
}

async function yahooBars(ticker: string, range: Range, f: typeof fetch): Promise<Bar[]> {
  const u = new URL(YAHOO + encodeURIComponent(ticker.replace(".", "-")));
  u.searchParams.set("interval", range === "1D" ? "5m" : "30m");
  u.searchParams.set("range", range === "1D" ? "5d" : "1mo");
  u.searchParams.set("includePrePost", "true");
  const r = await f(u, { headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`Yahoo answered ${r.status}`);
  return parseYahoo(await r.json());
}

// ---- Entry point -----------------------------------------------------------------------------------------------

const cache = new Map<string, { at: number; ttl: number; v: Live }>();
/** Questions being asked right now, so several views of one stock at once ask the source once. */
const asking = new Map<string, Promise<Live | null>>();

/** Seconds an answer stays fresh: a minute while the market trades, longer when nothing moves. */
export function ttlFor(range: Range, s: Session): number {
  if (s === "closed") return 15 * 60;
  if (s !== "regular") return 5 * 60;
  return range === "1D" ? 60 : 5 * 60;
}

/**
 * Recent prices for one stock. useAlpaca is false for anyone but the owner (see the route), so Alpaca's data, which is
 * licensed to the account holder, is shown only to them. Returns null when no source has data.
 */
export async function live(ticker: string, range: Range, useAlpaca: boolean, opts: { now?: Date; fetch?: typeof fetch; env?: Record<string, string | undefined> } = {}): Promise<Live | null> {
  const now = opts.now || new Date(), f = opts.fetch || fetch;
  const keys = useAlpaca ? alpacaKeys(opts.env) : null;
  const key = `${keys ? "a" : "y"}:${ticker}:${range}`;
  const hit = cache.get(key);
  // An answer from before the open or the close is out of date the moment the session changes.
  if (hit && now.getTime() - hit.at < hit.ttl * 1000 && hit.v.session === sessionAt(now)) return hit.v;
  const going = asking.get(key);
  if (going) return going;
  const p = ask(ticker, range, keys, key, now, f).finally(() => asking.delete(key));
  asking.set(key, p);
  return p;
}

/** Trading is on, but this price is old: the full-market feed just after the open, or a stock quiet on one exchange. */
const stale = (v: Live, now: Date) => !v.as_of || (v.session === "regular" && now.getTime() - Date.parse(v.as_of) > STALE_MS);
const newer = (a: Live | null, b: Live | null) => (!a ? b : !b ? a : (b.as_of || "") > (a.as_of || "") ? b : a);

async function ask(ticker: string, range: Range, keys: { id: string; secret: string } | null, key: string, now: Date, f: typeof fetch): Promise<Live | null> {
  let v: Live | null = null;
  if (keys) {
    try {
      if (now.getTime() - sipRefusedAt > 3600e3) {
        try {
          const b = await alpacaBars(keys, ticker, range, "sip", now, f);
          if (b.length) v = shape(ticker, range, "alpaca_sip", b, now);
        } catch (e) {
          if (!(e instanceof AlpacaError) || e.status !== 403) throw e;
          sipRefusedAt = now.getTime();
        }
      }
      // For the first 15 minutes after the open the full-market feed still ends at the day before; IEX is live.
      if (!v || (range === "1D" && stale(v, now))) {
        const b = await alpacaBars(keys, ticker, range, "iex", now, f);
        const lv = b.length ? shape(ticker, range, "alpaca_iex", b, now) : null;
        // One exchange can go quiet on a thinly traded stock: then Yahoo's whole-market price is the better one.
        if (lv && !stale(lv, now)) v = lv;
      }
    } catch (e) {
      console.warn(`recent prices: Alpaca failed for ${ticker} (${e instanceof AlpacaError ? e.status : "network"}), using Yahoo`);
    }
  }
  if (!v || (range === "1D" && stale(v, now))) {
    try {
      const b = await yahooBars(ticker, range, f);
      if (b.length) v = newer(v, shape(ticker, range, "yahoo", b, now));
    } catch (e) {
      console.warn(`recent prices: Yahoo failed for ${ticker}: ${(e as Error).message}`);
    }
  }
  if (v) {
    if (cache.size > 500) cache.delete(cache.keys().next().value as string);
    cache.set(key, { at: now.getTime(), ttl: ttlFor(range, v.session), v });
  }
  return v;
}

/** For tests: forget cached answers and the full-market refusal. */
export function resetQuotes(): void { cache.clear(); asking.clear(); sipRefusedAt = 0; }
