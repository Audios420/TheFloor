// Why a member's result is empty, in plain words, and when the first one is due (no imports, so tests load it directly).
// The counts come from floor/track.py (member_track_record, member_own_record), which sorts every stock buy into
// measured, waiting, too old or without prices, and from trade totals counted in app/api/members/[slug].

/** One member's result at one horizon, with what isn't measured and why. */
export interface RecordRow {
  horizon: number;
  n: number;
  hits: number;
  mean_excess: number | null;
  /** Buys whose days haven't passed yet, and the date the first of them is due (YYYY-MM-DD). */
  waiting?: number;
  next_due?: string | null;
  /** The date a 10th buy is measured, which a grade needs. Null when it's reached, or too few buys are waiting. */
  grade_due?: string | null;
  unpriced?: number;
  too_old?: number;
}

/** What a member's own buys did over each horizon, counted from the day they bought. Never feeds the grade. */
export interface OwnRow extends RecordRow { mean_stock: number | null; mean_spy: number | null }

/** All of a member's trades by kind: stock_buys have a ticker and aren't options; other_buys have no ticker. */
export interface TradeCounts { trades: number; buys: number; stock_buys: number; option_buys: number; other_buys: number }

export const PRICES_FROM = "January 2024";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const num = (n: number) => n.toLocaleString("en-US");
const buys = (n: number) => `${num(n)} stock ${n === 1 ? "buy" : "buys"}`;

/** "Jan 21". Due dates are never more than 180 days out, so the year isn't needed. */
export function dueDay(iso: string): string {
  const [, m, d] = iso.slice(0, 10).split("-").map(Number);
  return `${MONTHS[m - 1]} ${d}`;
}
/** Today as YYYY-MM-DD, in the reader's time zone. */
export function todayIso(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}
/** A due date that has come: the figure appears once that day's closing prices are in (a weekend waits for Monday). */
export const isDue = (iso: string, today: string) => iso <= today;

/**
 * Why nothing can be measured, however long you wait. Null when at least one stock buy is measured or waiting.
 * `row` is any horizon of the record in question (whether a buy is too old or has no prices doesn't depend on the horizon).
 */
export function neverReason(c: TradeCounts, row: RecordRow | undefined, from: "public" | "bought"): string | null {
  if (!c.trades) return "No trades are on file for them here yet.";
  if (!c.buys && c.trades === 1) return "The one trade they reported isn't a buy, so there is nothing to measure.";
  if (!c.buys) return `None of their ${num(c.trades)} reported trades is a buy, so there is nothing to measure.`;
  if (!c.stock_buys) {
    if (c.option_buys === c.buys) return "Every buy they reported is an option. An option doesn't move with its stock's price, so options aren't measured.";
    if (!c.option_buys) return "Their buys are bonds, funds or other holdings with no stock ticker, so there is no share price to measure.";
    return "Their buys are options, or holdings with no stock ticker, so there is no share price to measure.";
  }
  if (!row) return "Not worked out yet. The next sync does it.";
  if (row.n > 0 || (row.waiting ?? 0) > 0) return null;
  const old = row.too_old ?? 0, none = row.unpriced ?? 0;
  const when = from === "public" ? "became public" : "were made";
  if (old && !none) return `Their stock buys ${when} before ${PRICES_FROM}, where the site's price history starts.`;
  if (none && !old) return "The site has no prices for the stocks they bought, so these buys can't be measured.";
  if (old && none) return `Their stock buys ${when} before ${PRICES_FROM}, where the site's price history starts, or have no prices.`;
  return "Not worked out yet. The next sync does it.";
}

/** What one 30, 90 or 180 day box shows when nothing is measured in it: a date, or a short word. */
export function boxDue(row: RecordRow, today: string): { big: string; small: string } {
  if (row.next_due && (row.waiting ?? 0) > 0)
    return isDue(row.next_due, today) ? { big: "Soon", small: "due any day" } : { big: dueDay(row.next_due), small: "first result" };
  return { big: "None", small: "no buys to measure" };
}

/** The line under the boxes while some of them wait. */
export function waitingNote(rows: RecordRow[]): string | null {
  const wait = rows.filter((r) => !r.n && (r.waiting ?? 0) > 0);
  if (!wait.length) return null;
  return wait.length === rows.length
    ? `${buys(wait[0].waiting!)} became public too recently to measure. The dates are when the first results come in.`
    : "Where a box shows a date, that many days haven't passed yet since their buys became public.";
}

export interface GradeText { title: string; text: string; /** 0 to 10 buys measured so far, for the ring. */ measured: number; due: string | null }

/** The grade card's words when there is no grade. Null when the member has one (10 or more buys measured at 90 days). */
export function gradeGap(c: TradeCounts, row: RecordRow | undefined, today: string, need = 10): GradeText | null {
  if (row && row.n >= need) return null;
  const never = neverReason(c, row, "public");
  if (never) return { title: "Nothing to grade", text: never, measured: 0, due: null };
  const r = row!;
  const grade = r.grade_due && !isDue(r.grade_due, today) ? `from ${dueDay(r.grade_due)}` : r.grade_due ? "any day now" : null;
  if (r.n > 0) {
    return { title: "", measured: r.n, due: r.grade_due ?? null,
      text: `A grade needs ${need} measured buys and they have ${r.n}. ${grade ? `It is due ${grade}.` : "They haven't bought enough stocks yet."}` };
  }
  const first = isDue(r.next_due!, today) ? "any day now" : `from ${dueDay(r.next_due!)}`;
  const same = !!r.grade_due && r.grade_due === r.next_due;
  const rest = same ? "The grade comes with it."
    : grade ? `The grade needs ${need} measured buys, due ${grade}.`
    : `A grade needs ${need} measured buys, and they haven't bought enough stocks yet.`;
  return { title: `First result ${first}`, measured: 0, due: r.next_due!,
    text: `Each buy is measured 90 days after it became public. ${buys(r.waiting!)} ${r.waiting === 1 ? "is" : "are"} still waiting. ${rest}` };
}

/** Buys left out of the member's own results, for the note under them. */
export function leftOut(row: RecordRow | undefined): string | null {
  const old = row?.too_old ?? 0, none = row?.unpriced ?? 0;
  if (!old && !none) return null;
  const bits: string[] = [];
  if (old) bits.push(`${num(old)} from before ${PRICES_FROM}, where the price history starts`);
  if (none) bits.push(`${num(none)} with no prices`);
  return `Left out: ${bits.join(", and ")}.`;
}

/** Why the portfolio chart has nothing for a period. `everHeld` is true when the All period has a return. */
export function portfolioGap(c: TradeCounts, own: RecordRow | undefined, period: string, everHeld: boolean): string {
  if (everHeld && period !== "All") return "They held none of the stocks they reported buying in this period. All shows the earlier years.";
  return neverReason(c, own, "bought") ?? "There is no estimate for this period yet. The next sync tries again.";
}

/** Why one account under "Whose account" has no result against the S&P 500. */
export function accountGap(f: { buys?: number; stock_buys?: number }): string {
  if (f.buys === undefined || f.stock_buys === undefined) return "not measured yet";
  if (!f.buys) return "no buys";
  if (!f.stock_buys) return "no stock buys, so nothing to measure";
  return "no prices for the stocks bought";
}
