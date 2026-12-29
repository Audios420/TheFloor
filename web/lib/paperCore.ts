// Paper trading rules that need no database: when an order may fill and at what price, and input checks.
// No "@/" imports here, so web/tests can load this file directly with Node.

export type Session = "pre" | "regular" | "after" | "closed";
export interface Quote { price: number | null; as_of: string | null; session: Session; source: string;
  /** Minutes since today's open, while the market is open. */
  open_min?: number | null;
  /** The price is from the end of its session, not from some minutes before. */
  at_close?: boolean }
export type Fill = { ok: true; price: number; as_of: string; note: string } | { ok: false; error: string };

/** During market hours a price older than this is refused (the free full-market feed runs about 15 minutes behind). */
export const MAX_AGE_OPEN_MIN = 30;
/** Outside market hours an order fills at the last close, unless that close is older than this (a feed problem). */
export const MAX_AGE_CLOSED_DAYS = 5;

/**
 * Whether an order fills now, and at what price. The price is always one the server fetched.
 * - Market open: the latest price, if it is at most 30 minutes old.
 * - Pre-market, after hours, weekends and holidays: the last regular-session close. Orders don't wait for the open.
 */
export function decideFill(q: Quote | null, now: Date): Fill {
  if (q && q.price !== null) q = { ...q, price: roundPrice(q.price) };
  if (!q || q.price === null || !q.as_of || !(q.price > 0)) return { ok: false, error: "There's no recent price for this stock right now, so the order wasn't placed." };
  const age = now.getTime() - Date.parse(q.as_of);
  if (q.session === "regular") {
    const old = age > MAX_AGE_OPEN_MIN * 60e3;
    if (old && q.open_min != null && q.open_min < MAX_AGE_OPEN_MIN) return { ok: false, error: "The market just opened and there's no price from today yet, so the order wasn't placed. Prices can run about 15 minutes behind; try again around 9:50 AM ET." };
    if (old) return { ok: false, error: `The latest price is more than ${MAX_AGE_OPEN_MIN} minutes old, so the order wasn't placed. This happens when a stock is halted or hardly trades, or when the price source is slow.` };
    return { ok: true, price: q.price, as_of: q.as_of, note: "Filled at the latest price." };
  }
  if (age > MAX_AGE_CLOSED_DAYS * 864e5) return { ok: false, error: "The last close for this stock is more than five days old, so the order wasn't placed." };
  return { ok: true, price: q.price, as_of: q.as_of, note: q.at_close === false
    ? "The market is closed, so it filled at the last price before the close." : "The market is closed, so it filled at the last close." };
}

/** Stocks trade in cents from $1 up and in hundredths of a cent below. */
export function roundPrice(p: number): number {
  const k = p >= 1 ? 100 : 10000;
  return Math.round(p * k) / k;
}

/** Whole shares, 1 to 1,000,000. */
export function parseShares(v: unknown): number | null {
  const n = typeof v === "string" ? Number(v.trim()) : typeof v === "number" ? v : NaN;
  return Number.isInteger(n) && n >= 1 && n <= 1_000_000 ? n : null;
}

/** An account id from an address: a positive whole number Postgres can hold, or 0 (matches nothing). */
export function parseId(v: unknown): number {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n <= 2_147_483_647 ? n : 0;
}

/** Shares for a "25%" or "Max" button: that part of the cash at this price, or of the shares held. 0 when none fit. */
export function partShares(side: "buy" | "sell", part: number, price: number | null, cash: number, held: number): number {
  if (side === "sell") return held > 0 ? Math.min(1_000_000, part >= 1 ? held : Math.max(1, Math.floor(held * part))) : 0;
  if (!price || !(price > 0)) return 0;
  let n = Math.min(1_000_000, Math.floor((cash * part) / price + 1e-9));
  while (n > 0 && cents(n * price) > cents(cash * part)) n--;
  return n;
}

/** Starting cash in whole dollars, $1,000 to $100,000,000. Returned as a string for NUMERIC. */
export function parseCash(v: unknown): string | null {
  const n = typeof v === "string" ? Number(v.replace(/[$,\s]/g, "")) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) && n >= 1000 && n <= 100_000_000 ? Math.round(n).toFixed(2) : null;
}

/** An account name: trimmed, 1 to 40 characters. */
export function parseName(v: unknown, fallback: string): string {
  const s = typeof v === "string" ? v.trim().replace(/\s+/g, " ").slice(0, 40) : "";
  return s || fallback;
}

/** Shares to prefill when copying a member's trade: the middle of its disclosed range at today's price, within cash. */
export function copyShares(low: number | null, high: number | null, price: number, cash: number): number {
  if (!(price > 0)) return 1;
  const mid = low && high ? (low + high) / 2 : low || high || 0;
  const want = Math.floor(mid / price), afford = Math.floor(cash / price);
  return Math.max(1, Math.min(want || 1, afford || 1));
}

/** Dollars and cents from a number, exactly, for comparisons in tests and display. */
export const cents = (n: number) => Math.round(n * 100);
