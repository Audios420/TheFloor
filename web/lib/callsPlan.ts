// Earnings calls and annual shareholder meetings for a stock page, from what the worker found in SEC filings
// (worker/floor/calls.py), plus an estimate for the next one when no filing names it yet.
// No "@/" imports here, so web/tests can load this file directly with Node.

export type CallKind = "earnings_call" | "annual_meeting";
export interface EventRow { kind: CallKind; event_date: string; time_text: string | null; starts_at: string | null; url: string | null; source_url: string | null }
export interface CallItem {
  kind: CallKind;
  date: string;                 // YYYY-MM-DD
  time: string | null;          // "8:30 AM ET"
  starts_at: string | null;     // ISO, when the filing gave a time zone
  status: "confirmed" | "estimated";
  basis: string;                // where the date comes from, in a few words
  url: string | null;           // the company's or webcast host's page, https only
  host: string | null;          // shown beside the link so the reader sees where it goes
  source_url: string | null;    // the SEC filing
}
export interface Calls { upcoming: CallItem[]; past: CallItem[] }

const DAY = 864e5;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const at = (d: string) => Date.parse(d + "T12:00:00Z");

/** An https address with a plain host name, or null. Filing addresses are untrusted, so check again before showing. */
export function safeLink(u: string | null | undefined): { url: string; host: string; home: boolean } | null {
  if (!u || u.length > 300 || !u.startsWith("https://")) return null;
  try {
    const p = new URL(u);
    if (p.protocol !== "https:" || p.username || p.password || p.port) return null;
    if (!/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(p.hostname)) return null;
    // A bare home page says nothing about the call, so the page offers it as the company's site, not as "Listen".
    return { url: p.href, host: p.hostname.replace(/^www\./, ""), home: (p.pathname === "/" || p.pathname === "") && !p.search };
  } catch {
    return null;
  }
}

function item(r: EventRow, status: CallItem["status"], basis: string): CallItem {
  const link = safeLink(r.url), src = r.source_url && r.source_url.startsWith("https://www.sec.gov/") ? r.source_url : null;
  return { kind: r.kind, date: r.event_date, time: r.time_text, starts_at: r.starts_at, status, basis, url: link?.url || null, host: link?.host || null, source_url: src };
}

/**
 * Confirmed calls from filings, and estimates:
 * - next earnings call: 52 weeks (same weekday) after the matching report last year, or 13 weeks after the latest one,
 *   from report dates (SEC 8-K item 2.02) and past call dates; it links to the investor page the last call used.
 * - next annual meeting: 52 weeks after last year's. Its link isn't reused, since each year's meeting has its own.
 * An estimate is shown only when no filing names an upcoming event of that kind. Past calls: the last four.
 */
export function plan(events: EventRow[], reportDates: string[], today: string): Calls {
  const t0 = at(today);
  const sorted = [...events].sort((a, b) => a.event_date.localeCompare(b.event_date));
  const upcoming = sorted.filter((e) => e.event_date >= today).map((e) => item(e, "confirmed", "From the company's SEC filing"));
  const past = sorted.filter((e) => e.event_date < today).reverse();

  if (!upcoming.some((u) => u.kind === "earnings_call")) {
    const calls = past.filter((e) => e.kind === "earnings_call");
    const history = [...new Set([...reportDates, ...calls.map((e) => e.event_date)])].sort();
    let est: string | null = null, basis = "";
    for (const d of history) {
      const next = at(d) + 364 * DAY;
      if (next >= t0 && next <= t0 + 120 * DAY && (!est || next < at(est))) { est = iso(next); basis = "Estimated from the same quarter last year"; }
    }
    const last = history[history.length - 1];
    if (!est && last) {
      // Step 13 weeks at a time from the latest report until it's ahead (a missed quarter shouldn't land in the past).
      let next = at(last) + 91 * DAY;
      while (next < t0) next += 91 * DAY;
      if (next <= t0 + 120 * DAY) { est = iso(next); basis = "Estimated, about three months after the last report"; }
    }
    if (est) {
      const page = calls.find((e) => safeLink(e.url));
      upcoming.push({ ...item({ kind: "earnings_call", event_date: est, time_text: null, starts_at: null, url: page?.url || null, source_url: null }, "estimated", basis) });
    }
  }
  if (!upcoming.some((u) => u.kind === "annual_meeting")) {
    const m = past.find((e) => e.kind === "annual_meeting");
    if (m) {
      let next = at(m.event_date) + 364 * DAY;
      while (next < t0) next += 364 * DAY;
      if (next <= t0 + 400 * DAY) upcoming.push(item({ kind: "annual_meeting", event_date: iso(next), time_text: null, starts_at: null, url: null, source_url: null }, "estimated", "Estimated from last year's meeting"));
    }
  }
  upcoming.sort((a, b) => a.date.localeCompare(b.date));
  const pastItems = [
    ...past.filter((e) => e.kind === "earnings_call").slice(0, 4),
    ...past.filter((e) => e.kind === "annual_meeting").slice(0, 1),
  ].sort((a, b) => b.event_date.localeCompare(a.event_date)).map((e) => item(e, "confirmed", "From the company's SEC filing"));
  return { upcoming, past: pastItems };
}
