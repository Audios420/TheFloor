import type { MemberLite, Party } from "./types";

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function parseDay(s: string): Date {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}

/** "Nov 30" this year, "Nov 30, 2024" otherwise. */
export function day(s: string | null | undefined): string {
  if (!s) return "—";
  const d = parseDay(s);
  const now = new Date();
  return MON[d.getMonth()] + " " + d.getDate() + (d.getFullYear() === now.getFullYear() ? "" : ", " + d.getFullYear());
}

export function monthLabel(s: string, withYear = false): string {
  const d = parseDay(s);
  return MON[d.getMonth()] + (withYear ? " '" + String(d.getFullYear()).slice(2) : " " + d.getDate());
}

export const MONTHS = MON;

export function pct(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "—";
  // The sign goes by what's shown: a value that rounds to zero is "0.0%", not "−0.0%".
  const s = Math.abs(v).toFixed(digits);
  return (Number(s) === 0 ? "" : v > 0 ? "+" : "−") + s + "%";
}

/** A label used mid-sentence: only its first letter loses the capital, so "expires Dec 18" keeps its own. */
export function midSentence(label: string): string {
  return label.charAt(0).toLowerCase() + label.slice(1);
}

export function money(n: number | null | undefined): string {
  if (n === null || n === undefined) return "?";
  return "$" + Math.round(n).toLocaleString("en-US");
}

export function shortMoney(n: number | null | undefined): string {
  if (n === null || n === undefined) return "?";
  if (n >= 999.5e6) { // from here the M form would round to $1000M
    const v = Number((n / 1e9).toFixed(1));
    return "$" + (v >= 10 || Number.isInteger(v) ? Math.round(n / 1e9) : v.toFixed(1)) + "B";
  }
  if (n >= 1e6) {
    const v = n / 1e6;
    return "$" + (v >= 10 || Number.isInteger(v) ? Math.round(v) : v.toFixed(1)) + "M";
  }
  if (n >= 1000) return "$" + Math.round(n / 1000) + "K";
  return "$" + Math.round(n);
}

/** "$50,001–$100,000" */
export function range(low: number | null, high: number | null): string {
  if (low === null) return "Amount not given";
  if (!high) return "Over " + money(low - 1);
  return money(low) + "–" + money(high);
}

export function shortRange(low: number | null, high: number | null): string {
  if (low === null) return "?";
  if (!high) return ">" + shortMoney(low - 1);
  return shortMoney(Math.floor(low / 1000) * 1000) + "–" + shortMoney(high);
}

export function title(m: Pick<MemberLite, "chamber">): string {
  return m.chamber === "Senate" ? "Sen." : "Rep.";
}

export function fullName(m: Pick<MemberLite, "chamber" | "full_name">): string {
  return title(m) + " " + m.full_name;
}

export function lastName(m: Pick<MemberLite, "full_name">): string {
  const parts = m.full_name.replace(/,? (Jr\.|Sr\.|II|III|IV)$/, "").split(" ");
  return parts[parts.length - 1];
}

export function initials(m: Pick<MemberLite, "full_name">): string {
  const parts = m.full_name.replace(/["“”].*?["“”]/g, "").replace(/,? (Jr\.|Sr\.|II|III|IV)$/, "").split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] || "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

export function partyTag(p: Party, state: string | null): string {
  return (p || "?") + (state ? "-" + state : "");
}

export function lagLabel(lag: number | null): { text: string; late: boolean } {
  if (lag === null || lag === undefined) return { text: "Lag unknown", late: false };
  if (lag > 45) return { text: `Filed ${lag - 45} days late`, late: true };
  return { text: `Filed after ${lag} day${lag === 1 ? "" : "s"}`, late: false };
}

export function verb(t: "buy" | "sell" | "exchange"): string {
  return t === "buy" ? "Buy" : t === "sell" ? "Sell" : "Exchange";
}

export const ESTIMATE_NOTE = "Estimates from disclosed ranges.";
