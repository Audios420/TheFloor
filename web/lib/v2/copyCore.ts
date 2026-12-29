// Which trades offer "Copy trade" (a paper order for the same stock). No imports, so web/tests can load it.

/** A buy can be copied for this many days after the member made it. */
export const COPY_DAYS = 90;

export interface Copyable { type: string; ticker: string | null; option_kind?: string | null; trade_date: string | null }

/**
 * Recent stock buys only. A new paper account holds nothing to sell, options can't be paper traded, and a buy filed
 * years late says little about today. Goes by the trade date, not the disclosure date, so a late filing doesn't count.
 */
export function canCopy(t: Copyable, now: Date = new Date()): boolean {
  if (t.type !== "buy" || !t.ticker || t.option_kind || !t.trade_date) return false;
  const days = (Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - Date.parse(t.trade_date.slice(0, 10))) / 864e5;
  return days <= COPY_DAYS;
}
