import { NextRequest, NextResponse } from "next/server";
import { plan, type EventRow } from "@/lib/callsPlan";
import { one, q, userId } from "@/lib/db";
import { financesStale, stockGaps } from "@/lib/v2/gapsCore";

export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ ticker: string }> }) {
  const ticker = (await params).ticker.toUpperCase();
  const uid = await userId();
  const [sec, prices, trades, watch, lobbying, contracts, earnings, financials, events, reports, seen] = await Promise.all([
    one(`SELECT name, sector, industry FROM securities WHERE ticker = $1`, [ticker]),
    // A year of daily candles; the page shows 3 months, 6 months or the year.
    q(`SELECT d, close, open, high, low, volume::float AS volume FROM prices WHERE ticker = $1 AND d >= current_date - 366 ORDER BY d`, [ticker]),
    q(`SELECT t.id, t.type, t.amount_low, t.amount_high, t.trade_date, t.disclosure_date, t.owner, t.asset, t.option_kind, t.option_strike, t.option_expiry,
              m.slug, m.full_name, m.party, m.state, m.chamber
       FROM trades t JOIN members m ON m.id = t.member_id
       WHERE t.ticker = $1 AND t.trade_date >= current_date - 365
       ORDER BY t.trade_date DESC, t.id DESC`, [ticker]),
    one(`SELECT enabled FROM ticker_watches WHERE user_id = $1 AND ticker = $2`, [uid, ticker]),
    // Lobbying (lda.gov) and federal contract awards (USAspending), last 8 quarters, where the worker has them.
    q(`SELECT year, quarter, amount::float, filings, issues FROM lobbying WHERE ticker = $1 ORDER BY year DESC, quarter DESC LIMIT 8`, [ticker]),
    q(`SELECT q_start, amount::float FROM contract_awards WHERE ticker = $1 ORDER BY q_start DESC LIMIT 8`, [ticker]),
    // Earnings report dates (SEC 8-K item 2.02) and quarterly figures (SEC company facts), where the worker has them.
    q(`SELECT d FROM earnings_dates WHERE ticker = $1 AND d >= current_date - 366 ORDER BY d`, [ticker]),
    q(`SELECT period, period_end, cash, debt, revenue, net_income FROM financials WHERE ticker = $1 ORDER BY period_end`, [ticker]),
    // Earnings calls and annual meetings found in SEC filings (worker/floor/calls.py), and report dates for estimates.
    q<EventRow>(`SELECT kind, to_char(event_date, 'YYYY-MM-DD') AS event_date, time_text, starts_at, url, source_url
                 FROM company_events WHERE ticker = $1 AND event_date >= current_date - 400 ORDER BY event_date`, [ticker]),
    q<{ d: string }>(`SELECT to_char(d, 'YYYY-MM-DD') AS d FROM earnings_dates WHERE ticker = $1 AND d >= current_date - 400 ORDER BY d`, [ticker]),
    // What the worker has read for this company so far, to tell "still loading" from "this company has none".
    one<{ sec_loaded: boolean; has_cik: boolean; fin_status: string | null; fin_bank: boolean | null; fin_parser: number | null; ev: number; ev_read: number }>(
      `SELECT EXISTS (SELECT 1 FROM sec_ciks) AS sec_loaded,
              EXISTS (SELECT 1 FROM sec_ciks WHERE ticker = replace(replace($1, '.', '-'), '/', '-')) AS has_cik,
              (SELECT status FROM financials_meta WHERE ticker = $1) AS fin_status,
              -- Banks report cash and debt their own way; the page says so instead of a dash. Read through to_jsonb so
              -- the page still works before the worker has added the column.
              (SELECT (to_jsonb(m) ->> 'bank')::boolean FROM financials_meta m WHERE m.ticker = $1) AS fin_bank,
              (SELECT (to_jsonb(m) ->> 'parser_version')::int FROM financials_meta m WHERE m.ticker = $1) AS fin_parser,
              (SELECT count(*)::int FROM event_filings WHERE ticker = $1) AS ev,
              (SELECT count(*)::int FROM event_filings WHERE ticker = $1 AND (parsed_at IS NOT NULL OR tries >= 3)) AS ev_read`, [ticker]),
  ]);
  if (!sec && trades.length === 0) {
    const any = await one(`SELECT asset FROM trades WHERE ticker = $1 LIMIT 1`, [ticker]);
    if (!any) return NextResponse.json({ error: "No disclosed trades for this ticker" }, { status: 404 });
  }
  const calls = plan(events, reports.map((r) => r.d), new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date()));
  const gaps = stockGaps(
    { secLoaded: !!seen?.sec_loaded, hasCik: !!seen?.has_cik, finStatus: seen?.fin_status || null, eventFilings: seen?.ev || 0, eventFilingsRead: seen?.ev_read || 0 },
    { financials: financials.length, calls: calls.upcoming.length + calls.past.length, earnings: earnings.length });
  const fallbackName = sec?.name || (await one(`SELECT asset FROM trades WHERE ticker = $1 ORDER BY id DESC LIMIT 1`, [ticker]))?.asset;
  return NextResponse.json({ ticker, name: fallbackName || ticker, sector: sec?.sector || "Other", industry: sec?.industry || null,
    prices, trades, watching: !!watch?.enabled, lobbying: lobbying.reverse(), contracts: contracts.reverse(),
    earnings: earnings.map((e) => e.d), financials, finBank: !!seen?.fin_bank, finStale: financesStale(seen?.fin_parser),
    // New York's date decides what counts as upcoming, since US calls are scheduled in its time.
    calls, gaps });
}
