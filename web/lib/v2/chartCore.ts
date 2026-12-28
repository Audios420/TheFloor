// Pure helpers for the v2 charts: which point a finger or the arrow keys are on, and the words in the little readout.
// No imports, so tests can load this file directly.

export type Unit = "usd" | "pct" | "num";

/** The point nearest a pointer at fraction fx (0 = left edge, 1 = right edge) of the chart's width. Lines put points
 * at both edges; candles ("band") sit in the middle of equal slots. */
export function nearestIndex(fx: number, n: number, band = false): number {
  if (n <= 0) return -1;
  const f = Number.isFinite(fx) ? Math.min(1, Math.max(0, fx)) : 0;
  const i = band ? Math.floor(f * n) : Math.round(f * (n - 1));
  return Math.min(n - 1, Math.max(0, i));
}

/** The index in a series of length m that lines up with index i of a series of length n (both span the full width). */
export function alignIndex(i: number, n: number, m: number): number {
  if (m <= 0) return -1;
  if (n <= 1 || m === 1) return Math.min(m - 1, Math.max(0, i));
  return Math.min(m - 1, Math.max(0, Math.round((i / (n - 1)) * (m - 1))));
}

/** Where a point sits across the chart, 0 to 1, matching how each chart lays its points out. */
export function pointFraction(i: number, n: number, band = false): number {
  if (n <= 1) return 0.5;
  return band ? (i + 0.5) / n : i / (n - 1);
}

/** Left and right arrows (Shift for bigger steps), Page Up/Down, Home and End: the next point, or null when the key
 * isn't one the chart uses (up and down are left alone so the page still scrolls). With nothing picked yet, any move
 * starts at the latest point (Home at the first). */
export function stepIndex(cur: number, key: string, n: number, shift = false): number | null {
  if (n <= 0) return null;
  const big = Math.max(1, Math.round(n / 10));
  const none = cur < 0 || cur >= n;
  switch (key) {
    case "ArrowLeft": return none ? n - 1 : Math.max(0, cur - (shift ? big : 1));
    case "ArrowRight": return none ? n - 1 : Math.min(n - 1, cur + (shift ? big : 1));
    case "PageDown": return none ? n - 1 : Math.max(0, cur - big);
    case "PageUp": return none ? n - 1 : Math.min(n - 1, cur + big);
    case "Home": return 0;
    case "End": return n - 1;
    default: return null;
  }
}

/** A short signature of a series, so a chart can tell that its data changed and draw in again. */
export function seriesSig(a: readonly number[], extra = ""): string {
  if (!a.length) return "0" + extra;
  let h = 0;
  for (let k = 0; k < a.length; k += Math.max(1, Math.floor(a.length / 24))) h = (h * 31 + Math.round(a[k] * 100)) | 0;
  return `${a.length}:${a[0]}:${a[a.length - 1]}:${h}${extra}`;
}

const MINUS = "\u2212";

/** A signed percent: +4.2%, −1.0%, 0.0%. */
export function fmtPct(p: number | null | undefined): string {
  if (p === null || p === undefined || !Number.isFinite(p)) return "–";
  const r = Math.round(p * 10) / 10;
  const s = Math.abs(r).toFixed(1);
  return (r > 0 ? "+" : r < 0 ? MINUS : "") + s + "%";
}

/** A value in the chart's unit. Prices keep cents (four places under a dollar). */
export function fmtValue(v: number | null | undefined, unit: Unit = "num"): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "–";
  if (unit === "pct") return fmtPct(v);
  const abs = Math.abs(v);
  const digits = abs > 0 && abs < 1 ? 4 : 2;
  const s = abs.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return (v < 0 ? MINUS : "") + (unit === "usd" ? "$" : "") + s;
}

/** Share volume in short form: 950, 12.4K, 3.1M, 1.2B. */
export function fmtVolume(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v) || v <= 0) return "";
  const units: [number, string][] = [[1e9, "B"], [1e6, "M"], [1e3, "K"]];
  for (const [d, u] of units) if (v >= d) return (v / d).toFixed(v / d >= 100 ? 0 : 1).replace(/\.0$/, "") + u;
  return String(Math.round(v));
}

/** Percent change from v0 to v, or null when it can't be worked out. */
export function changeSince(v: number, v0: number): number | null {
  if (!Number.isFinite(v) || !Number.isFinite(v0) || v0 <= 0) return null;
  return (v / v0 - 1) * 100;
}

const DAY = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
const SHORT_DAY = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
const NY_STAMP = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** A date for the readout. Plain days (2026-12-12) read "Dec 12, 2026"; timestamps (intraday candles) read in New York
 * time, "Dec 12, 10:35 AM ET". Anything else is shown as given. */
export function fmtWhen(d: string | null | undefined, short = false): string {
  if (!d) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(d)) {
    const t = new Date(d + "T00:00:00Z");
    return Number.isNaN(t.getTime()) ? d : (short ? SHORT_DAY : DAY).format(t);
  }
  if (/^\d{4}-\d{2}-\d{2}T/.test(d)) {
    const t = new Date(d);
    return Number.isNaN(t.getTime()) ? d : NY_STAMP.format(t).replace(/\u202f/g, " ") + " ET";
  }
  return d;
}

/** What the readout shows: the date, the value in large type, smaller rows of figures, and event notes (trades). */
export interface Readout { when: string; main: string; rows: string[]; notes: string[]; speech: string }

export interface LineReadOpts {
  unit?: Unit;
  /** Name for the main series in the readout, e.g. "Portfolio". */
  aName?: string;
  /** Name for the dashed comparison series, e.g. "S&P 500". */
  bName?: string;
  /** Formats the main value; overrides unit for it. */
  format?: (v: number) => string;
  /** Labels of event dots on this point (already picked out by the chart). */
  notes?: string[];
}

function noteRows(notes: string[] | undefined): string[] {
  if (!notes || !notes.length) return [];
  return notes.length === 1 ? [notes[0]] : [notes[0], `+${notes.length - 1} more`];
}

/** The readout for point i of a two-line chart. With unit "pct" the values are already percent changes (the member
 * portfolio chart); otherwise each line also shows its change since the first point on the chart. */
export function lineReadout(a: readonly number[], b: readonly number[] | undefined, i: number, dates: readonly string[] | undefined, opts: LineReadOpts = {}): Readout {
  const unit = opts.unit || "num";
  const v = a[i];
  const when = fmtWhen(dates?.[i]);
  const named = (name: string | undefined, s: string) => (name ? `${name} ${s}` : s);
  const valueText = opts.format ? opts.format(v) : fmtValue(v, unit);
  const main = unit === "pct" ? named(opts.aName, valueText) : valueText;
  const rows: string[] = [];
  const speech: string[] = [];
  if (unit !== "pct") {
    const ch = changeSince(v, a[0]);
    if (ch !== null && i > 0) {
      const from = dates?.[0] ? `since ${fmtWhen(dates[0], true)}` : "from the start";
      rows.push(`${fmtPct(ch)} ${from}`);
    }
  }
  speech.push(named(opts.aName, valueText));
  if (rows[0]) speech.push(rows[0]);
  if (b && b.length > 1) {
    const j = alignIndex(i, a.length, b.length);
    const bv = b[j];
    let s: string;
    if (unit === "pct") s = fmtPct(bv);
    else {
      const ch = changeSince(bv, b[0]);
      s = ch !== null ? fmtPct(ch) : fmtValue(bv, unit);
    }
    const line = `${opts.bName || "Dashed line"} ${s}`;
    rows.push(line);
    speech.push(line);
  }
  if (opts.notes?.length) speech.push(...opts.notes);
  return { when, main, rows, notes: noteRows(opts.notes), speech: (when ? when + ": " : "") + speech.join(", ") };
}

export interface CandleLike { d: string; close: number; open: number | null; high: number | null; low: number | null; volume: number | null }

/** The readout for one candle: close in large type, then open, high and low, and volume. */
export function candleReadout(r: CandleLike, notes?: string[]): Readout {
  const when = fmtWhen(r.d);
  const p = (v: number) => fmtValue(v, "num");
  const main = fmtValue(r.close, "usd");
  const rows: string[] = [];
  const speech: string[] = [];
  if (r.open !== null && r.high !== null && r.low !== null) {
    rows.push(`O ${p(r.open)}  H ${p(r.high)}  L ${p(r.low)}`);
    speech.push(`open ${p(r.open)}`, `high ${p(r.high)}`, `low ${p(r.low)}`, `close ${p(r.close)}`);
  } else {
    rows.push("Close only");
    speech.push(`close ${p(r.close)}`);
  }
  const vol = fmtVolume(r.volume);
  if (vol) { rows.push(`Vol ${vol}`); speech.push(`volume ${vol}`); }
  if (notes?.length) speech.push(...notes);
  return { when, main, rows, notes: noteRows(notes), speech: (when ? when + ": " : "") + speech.join(", ") };
}
