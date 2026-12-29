// What a trade's own page shows, worked out without the database: the price move before and after it became public,
// and a safe link to the official filing (how the score adds up is breakdown() in scoreCore.ts). No imports, so
// web/tests can load it.
export interface Close { d: string; close: number }
export interface Move { from: string; to: string; pct: number; spy_pct: number | null }

const pct = (a: number, b: number) => Math.round((b / a - 1) * 10000) / 100;

/** The first close on or after a day, if it's within a week of it (the same rule as the stored returns). */
export function closeOn(rows: Close[], day: string): Close | null {
  const r = rows.find((x) => x.d >= day);
  if (!r) return null;
  return (Date.parse(r.d) - Date.parse(day)) / 864e5 <= 7 ? r : null;
}

/** The move from the trade to its disclosure (what the member had before anyone knew) and from disclosure to now. */
export function moves(stock: Close[], spy: Close[], trade: string | null, disclosed: string | null) {
  const last = stock[stock.length - 1] || null, spyLast = spy[spy.length - 1] || null;
  const span = (a: string | null, b: Close | null): Move | null => {
    if (!a || !b) return null;
    const p0 = closeOn(stock, a);
    if (!p0 || !(p0.close > 0) || p0.d > b.d) return null;
    const s0 = closeOn(spy, a), s1 = spy.filter((x) => x.d <= b.d).pop() || null;
    return { from: p0.d, to: b.d, pct: pct(p0.close, b.close), spy_pct: s0 && s1 && s0.close > 0 ? pct(s0.close, s1.close) : null };
  };
  const atDisc = disclosed ? closeOn(stock, disclosed) : null;
  return { before: span(trade, atDisc), after: span(disclosed, last), last: last, spy_last: spyLast };
}

export interface SaleMove { pct: number; dir: "up" | "down" | "flat"; word: string; label: string }

/** How the stock moved after a member sold it, in words: a rise is a gain the seller missed, so it's never shown as one. */
export function saleMove(chg: number | null | undefined, chg_disc: number | null | undefined): SaleMove | null {
  const v = chg ?? chg_disc;
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  const s = Math.abs(v).toFixed(1);
  const dir = Number(s) === 0 ? "flat" : v > 0 ? "up" : "down";
  return { pct: v, dir, word: dir === "flat" ? "No change" : `${dir === "up" ? "Up" : "Down"} ${s}%`,
    label: chg === null || chg === undefined ? "since the sale was disclosed" : "after they sold" };
}

/** The official filing, but only on the House Clerk's or the Senate's disclosure site, over https. */
export function filingLink(url: string | null | undefined): { url: string; host: string } | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return null;
    const ok = u.hostname === "disclosures-clerk.house.gov" || u.hostname === "efdsearch.senate.gov";
    return ok ? { url: u.toString(), host: u.hostname } : null;
  } catch {
    return null;
  }
}
