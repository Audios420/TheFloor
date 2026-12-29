"use client";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/lib/api";
import CandleChart, { type Candle, type CandleDot } from "@/components/v2/CandleChart";
import PaperTrade from "@/components/v2/PaperTrade";
import { optionLabel, shortDated } from "@/components/v2/TradeCard";
import { forget, useAction, useData, usePageTitle } from "@/components/v2/data";
import { ExtLine, PriceFigure, PriceTag, useRefreshWhile } from "@/components/v2/live";
import { priceRefreshMs } from "@/lib/v2/pulseCore";
import { ErrorLine, Footer, LoadError, Skeleton } from "@/components/v2/ui";
import { day, midSentence, pct, shortRange, shortMoney } from "@/lib/format";
import { safeLink, type CallItem, type Calls } from "@/lib/callsPlan";
import { bankFinanceNote, financeDashNote, offCalendarEnd } from "@/lib/v2/gapsCore";

interface StockT { id: number; type: "buy" | "sell" | "exchange"; amount_low: number | null; amount_high: number | null; trade_date: string | null; disclosure_date: string | null; option_kind: string | null; option_strike?: number | null; option_expiry?: string | null; slug: string; full_name: string; party: string | null; state: string | null; chamber: string }
interface Fin { period: string; period_end: string; cash: number | null; debt: number | null; revenue: number | null; net_income: number | null }
interface Stock { ticker: string; name: string; sector: string; industry: string | null; prices: Candle[]; trades: StockT[]; watching: boolean;
  earnings?: string[]; financials?: Fin[]; calls?: Calls;
  /** The company reports a bank's balance sheet, so missing cash or debt is explained rather than dashed. */
  finBank?: boolean;
  /** The figures were read by an older parser and are waiting to be read again, so blanks aren't final. */
  finStale?: boolean;
  /** Why a panel is empty: still loading, or the company has none (lib/v2/gapsCore.ts). */
  gaps?: { financials?: string; calls?: string; earnings?: string };
  lobbying?: { year: number; quarter: number; amount: number; filings: number; issues: string[] }[];
  contracts?: { q_start: string; amount: number }[] }

function quarterLabel(d: string): string {
  const [y, m] = d.split("-").map(Number);
  return `Q${Math.floor((m - 1) / 3) + 1} ${String(y).slice(2)}`;
}

function QuarterBars({ title, rows, note }: { title: string; rows: { label: string; amount: number }[]; note: string }) {
  const max = Math.max(1, ...rows.map((r) => r.amount));
  return (
    <div className="v-card v-panel">
      <div className="v-panel__head"><h2>{title}</h2><span className="v-muted">{shortMoney(rows[rows.length - 1].amount)} last quarter</span></div>
      <div className="v-qbars" role="img" aria-label={`${title} by quarter: ${rows.map((r) => `${r.label} ${shortMoney(r.amount)}`).join(", ")}`}>
        {rows.map((r) => (
          <div key={r.label}><i style={{ height: `${Math.max(3, (r.amount / max) * 100)}%` }} /><small>{r.label}</small></div>
        ))}
      </div>
      <p className="v-note">{note}</p>
    </div>
  );
}

// 1D and 1W come from recent prices (lib/quotes.ts); the rest from the daily prices the worker stores.
const RANGES = [["1D", 1], ["1W", 7], ["3M", 92], ["6M", 183], ["1Y", 366]] as const;

interface LiveBar { d: string; open: number; high: number; low: number; close: number; volume: number | null }
interface Live { source: "alpaca_sip" | "alpaca_iex" | "yahoo"; delay_min: number; price: number | null; as_of: string | null; prev_close: number | null;
  ext_price: number | null; ext_as_of: string | null; ext_session: "pre" | "after" | null; session: "pre" | "regular" | "after" | "closed"; bars: LiveBar[]; volume_note: string | null }

const nyDate = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
const nyTime = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
const nyDay = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" });
/** "2:41 PM ET", or "Dec 26, 4:00 PM ET" when it isn't today in New York. */
function etTime(iso: string): string {
  const d = new Date(iso);
  const today = nyDate.format(new Date()) === nyDate.format(d);
  return `${today ? "" : nyDay.format(d) + ", "}${nyTime.format(d)} ET`;
}
const SOURCE: Record<Live["source"], string> = {
  alpaca_sip: "About 15 minutes behind, all US exchanges, from Alpaca",
  alpaca_iex: "Live from one exchange (IEX) through Alpaca, so it can differ a little from the whole market",
  yahoo: "Up to about 15 minutes behind, from Yahoo Finance",
};

/**
 * The current price over the chart: it counts to each new value with a brief green or red flash, and always says what
 * kind of price it is (real time, delayed, at close), its "as of" time and its source (components/v2/live.tsx).
 */
function LivePrice({ v }: { v: Live }) {
  if (v.price === null || !v.as_of) return null;
  const chg = v.prev_close ? (v.price / v.prev_close - 1) * 100 : null;
  return (
    <div className="v-live">
      <div className="v-panel__head" style={{ marginBottom: 2 }}>
        <h2><PriceFigure value={v.price} /></h2>
        {chg !== null && <span className={chg >= 0 ? "up" : "down"}>{pct(chg)} on the day</span>}
      </div>
      <PriceTag v={v} fmt={etTime} />
      <ExtLine v={v} fmt={etTime} />
      <p className="v-note" style={{ margin: "2px 0 10px" }}>{SOURCE[v.source]}.</p>
    </div>
  );
}
const FIN_ROWS = [["revenue", "Revenue"], ["net_income", "Profit"], ["cash", "Cash"], ["debt", "Debt"]] as const;

function money(v: number | null): string {
  if (v === null || v === undefined) return "–";
  const a = Math.abs(v), sign = v < 0 ? "−" : "";
  if (a >= 1e9) return `${sign}$${(a / 1e9).toFixed(a >= 1e11 ? 0 : 1)}B`;
  return sign + shortMoney(a);
}

/** Cash, debt, revenue and profit for the last four quarters from SEC filings. A missing figure shows as a dash. */
function Financials({ rows, bank, stale }: { rows: Fin[]; bank?: boolean; stale?: boolean }) {
  const last = rows.slice(-4);
  // A row that's blank throughout is left out, unless it may still fill in (a bank's cash and debt have their own note).
  const shown = FIN_ROWS.filter(([k]) => last.some((r) => r[k] !== null) || (stale && !(bank && (k === "cash" || k === "debt"))));
  const hasBlank = shown.some(([k]) => last.some((r) => r[k] === null));
  if (!shown.length) return null;
  const has = (k: "cash" | "debt") => shown.some(([s]) => s === k);
  const bankNote = bankFinanceNote(!!bank, has("cash"), has("debt"));
  const offCalendar = last.some((r) => offCalendarEnd(r.period, r.period_end));
  return (
    <div className="v-card v-panel">
      <div className="v-panel__head"><h2>Company finances</h2><span className="v-muted">By quarter</span></div>
      <div className="v-fin" role="table" aria-label="Company finances by quarter">
        <div className="v-fin__row v-fin__head" role="row"><span role="columnheader"><span className="sr-only">Figure</span></span>{last.map((r) => {
          const end = offCalendarEnd(r.period, r.period_end);
          return <span key={r.period} role="columnheader">{r.period.slice(-2)} {r.period.slice(4, 6)}{end && <><br /><small>to {end}</small></>}</span>;
        })}</div>
        {shown.map(([k, name]) => (
          <div key={k} className="v-fin__row" role="row">
            <b role="rowheader">{name}</b>
            {last.map((r) => <span key={r.period} role="cell" className={k === "net_income" && r[k] !== null ? (r[k]! < 0 ? "down" : "up") : undefined}>{money(r[k])}</span>)}
          </div>
        ))}
      </div>
      <p className="v-note">From the company's SEC filings. Revenue and profit are for the quarter; cash and long-term debt are at its end.
        {offCalendar ? " This company's quarters don't end with the calendar's, so each column is the calendar quarter it mostly covers, with the day it ended." : ""}
        {" "}A fourth quarter is the company's full year minus its first three. {financeDashNote(!!stale, hasBlank)}</p>
      {bankNote && <p className="v-note">{bankNote}</p>}
    </div>
  );
}

const CALL_NAME: Record<CallItem["kind"], string> = { earnings_call: "Earnings call", annual_meeting: "Annual shareholder meeting" };
const longDay = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

/** One call: what, when, whether the date is confirmed, and a link out to the company's or webcast host's page. */
function CallRow({ c, past }: { c: CallItem; past?: boolean }) {
  // A past meeting's page is for that year's meeting only, so it isn't offered afterwards.
  const link = past && c.kind === "annual_meeting" ? null : safeLink(c.url);
  const action = link?.home ? "Company site" : past ? "Replay page" : c.status === "estimated" ? "Investor page" : c.kind === "annual_meeting" ? "Meeting page" : "Listen";
  const when = longDay.format(new Date(c.date + "T12:00:00Z")) + (c.time ? ` · ${c.time}` : "");
  return (
    <div className="v-call">
      <div className="v-call__main">
        <b>{CALL_NAME[c.kind]}</b>
        <small>{when}</small>
        <small className="v-muted">{c.status === "estimated" ? c.basis : past ? "Held" : "Confirmed in the company's SEC filing"}
          {c.source_url && <> · <a href={c.source_url} target="_blank" rel="noopener noreferrer nofollow">filing</a></>}</small>
      </div>
      {link && (
        <a className="v-call__link" href={link.url} target="_blank" rel="noopener noreferrer nofollow" aria-label={`${action} on ${link.host}, opens in a new tab`}>
          {action} <span>{link.host} ↗</span>
        </a>
      )}
    </div>
  );
}

/** A panel with nothing in it, saying why. */
function EmptyPanel({ title, why }: { title: string; why: string }) {
  return (
    <div className="v-card v-panel">
      <div className="v-panel__head"><h2>{title}</h2></div>
      <p className="v-note" style={{ marginTop: 0 }}>{why}</p>
    </div>
  );
}

/** Upcoming and past earnings calls and annual meetings. */
function CallsPanel({ calls }: { calls: Calls }) {
  if (!calls.upcoming.length && !calls.past.length) return null;
  return (
    <div className="v-card v-panel">
      <div className="v-panel__head"><h2>Shareholder calls</h2>{calls.upcoming.length > 0 && <span className="v-muted">Next {day(calls.upcoming[0].date)}</span>}</div>
      {calls.upcoming.map((c) => <CallRow key={c.kind + c.date} c={c} />)}
      {calls.past.length > 0 && <p className="v-call__sub">Recent</p>}
      {calls.past.map((c) => <CallRow key={c.kind + c.date} c={c} past />)}
      <p className="v-note">Dates and links come from the company's SEC filings. Links open the company's or its webcast host's own page; nothing is recorded or kept here, and not every company keeps replays. Estimated dates follow last year's pattern until the company files the real one. Voting at an annual meeting needs the control number from your proxy card; guests can usually listen.</p>
    </div>
  );
}

export default function StockPage() {
  const { ticker } = useParams<{ ticker: string }>();
  const router = useRouter();
  const stock = useData<Stock>(`/api/stocks/${ticker}`);
  const { data: s, error, reload } = stock;
  usePageTitle(s ? `${s.ticker} · ${s.name}` : decodeURIComponent(ticker).toUpperCase());
  const [range, setRange] = useState<number>(92);
  const intraday = range === 1 || range === 7;
  // Today's candles also carry the current price, so they load with the page; the week loads when it's picked.
  const { data: today, error: todayErr, reload: reloadToday } = useData<Live>(`/api/stocks/${ticker}/live?range=1D`);
  const { data: week, error: weekErr, reload: reloadWeek } = useData<Live>(range === 7 ? `/api/stocks/${ticker}/live?range=1W` : null);
  // While the tab is visible and the market is in a session, ask again at the server's cache time (never faster);
  // nothing when it's closed. Every price still comes through the server route and its cache.
  useRefreshWhile(reloadToday, today ? priceRefreshMs(today.session, "1D") : null);
  useRefreshWhile(reloadWeek, range === 7 && week ? priceRefreshMs(week.session, "1W") : null);
  const { busy, error: actErr, run } = useAction();
  const watch = () => s && run(async () => {
    await api("/api/watches", { json: s.watching ? { ticker: s.ticker, remove: true } : { ticker: s.ticker } }); forget("/api/watchlist"); await reload();
  });
  const cutoff = new Date(Date.now() - range * 864e5).toISOString().slice(0, 10);
  const liveData = range === 1 ? today : range === 7 ? week : undefined;
  const liveErr = range === 1 ? todayErr : weekErr;
  const prices: Candle[] = intraday
    ? (liveData?.bars || []).map((b) => ({ d: b.d, close: b.close, open: b.open, high: b.high, low: b.low, volume: b.volume }))
    : (s?.prices || []).filter((p) => p.d >= cutoff).map((p) => ({ ...p, close: Number(p.close) }));
  const closes = prices.map((p) => p.close);
  // Day of each candle in New York, so a trade or an earnings date lands on its own day in the 1D and 1W charts.
  const dayOf = (d: string) => (intraday ? nyDate.format(new Date(d)) : d);
  const first = prices[0] ? dayOf(prices[0].d) : undefined;
  const lastDay = prices.length ? dayOf(prices[prices.length - 1].d) : undefined;
  const rangeLabel = RANGES.find(([, d]) => d === range)?.[0] || "3M";
  // Each trade sits on the chart at its disclosure date: the day a follower could act.
  const dots: CandleDot[] = (s?.trades || []).filter((t) => t.disclosure_date && first && lastDay && t.disclosure_date >= first && t.disclosure_date <= lastDay && (t.type === "buy" || t.type === "sell")).map((t) => {
    let i = prices.findIndex((p) => dayOf(p.d) >= t.disclosure_date!);
    if (i < 0) i = prices.length - 1;
    return { i, kind: t.type as "buy" | "sell", label: `${t.full_name}: ${t.type} ${shortRange(t.amount_low, t.amount_high)}, disclosed ${day(t.disclosure_date)}` };
  });
  const earnings = (s?.earnings || []).filter((e) => first && lastDay && e >= first && e <= lastDay)
    // CandleChart places a date at the first candle on or after it; intraday candles are timestamps, so use each day's first.
    .map((e) => (intraday ? prices.find((p) => dayOf(p.d) >= e)?.d || e : e));
  const since = new Date(Date.now() - 90 * 864e5).toISOString().slice(0, 10);
  const recent = (s?.trades || []).filter((t) => (t.trade_date || "") >= since);
  const buys = recent.filter((t) => t.type === "buy" && t.option_kind !== "put");
  const sells = recent.filter((t) => t.type === "sell");
  const opts = (s?.trades || []).filter((t) => t.option_kind);
  const callsBought = opts.filter((t) => t.type === "buy" && t.option_kind === "call").length;
  const putsBought = opts.filter((t) => t.type === "buy" && t.option_kind === "put").length;
  const shortCalls = opts.filter((t) => t.type === "buy" && t.option_kind === "call" && shortDated(t)).length;
  const chg = closes.length > 1 ? (closes[closes.length - 1] / closes[0] - 1) * 100 : null;

  return (
    <>
      <div className="v-row" style={{ justifyContent: "space-between", marginTop: 0 }}>
        <button type="button" className="v-back" onClick={() => (history.length > 1 ? router.back() : router.push("/stocks"))}>‹ Back</button>
        {s && <button type="button" className={`v-btn${s.watching ? "" : " v-btn--gold"}`} onClick={watch} disabled={busy}>{s.watching ? "Watching" : "Watch"}</button>}
      </div>
      <ErrorLine error={actErr} />
      <LoadError page of={[stock]} links={[{ href: "/stocks", label: "Find a stock" }]} />
      {!s ? !error && <div className="v-stack"><Skeleton n={2} h={160} /></div> : (
        <>
          <header className="v-head">
            <p className="v-eyebrow">{s.sector}{s.industry ? " · " + s.industry : ""}</p>
            <h1 className="v-title" style={{ fontFamily: "var(--mono)", fontSize: 40 }}>{s.ticker}</h1>
            <p className="v-muted" style={{ margin: "4px 0 0" }}>{s.name}</p>
          </header>
          <div className="v-two">
          <div>
          <div className="v-card v-panel" style={{ marginTop: 0 }}>
            {today && today.price !== null ? <LivePrice v={today} /> : (
              <div className="v-panel__head">
                <h2>{s.prices.length ? `$${Number(s.prices[s.prices.length - 1].close).toFixed(2)}` : "No price"}</h2>
                {s.prices.length > 0 && <span className="v-muted">Close {day(s.prices[s.prices.length - 1].d)}</span>}
              </div>
            )}
            <div className="v-opts" role="group" aria-label="Chart range" style={{ margin: "0 0 10px" }}>
              {RANGES.map(([l, d]) => <button key={l} type="button" className={`v-opt${range === d ? " is-on" : ""}`} aria-pressed={range === d} onClick={() => setRange(d)}>{l}</button>)}
            </div>
            {!intraday && chg !== null && <p className={`v-live__chg ${chg >= 0 ? "up" : "down"}`}>{pct(chg)} in {rangeLabel}</p>}
            {intraday && !liveData && (liveErr ? <p className="v-muted v-chart__empty">Recent prices aren't available right now. The 3M, 6M and 1Y charts still work.</p> : <Skeleton n={1} h={190} />)}
            {(!intraday || liveData) && <CandleChart rows={prices} dots={dots} earnings={earnings}
              label={`${s.ticker} ${range === 1 ? "5-minute candles for the latest trading day" : range === 7 ? "30-minute candles for the last five trading days" : `daily candles over ${rangeLabel}`} with volume, earnings dates and Congress trades`} />}
            <div className="v-keys">
              <span><i className="v-key-buy" />Buys</span>
              <span><i className="v-key-sell" />Sells</span>
              {earnings.length > 0 && <span><i className="v-key-earn" />Earnings</span>}
            </div>
            <p className="v-note">{range === 1 ? "5-minute candles for the latest trading day, 9:30 AM to 4 PM New York time." : range === 7 ? "30-minute candles for the last five trading days, regular hours only." : "Daily candles from the day's open, high, low and close."}{prices.some((p) => p.volume) ? " Volume is below." : ""}{intraday && liveData?.volume_note ? " " + liveData.volume_note : ""} Each dot is a disclosed trade, placed on the day it became public.{earnings.length > 0 ? " Dashed lines are earnings reports filed with the SEC." : !intraday && s.gaps?.earnings ? " Earnings dates: " + s.gaps.earnings : ""}</p>
          </div>
          </div>
          <div>
          <PaperTrade ticker={s.ticker} />
          {s.financials?.length ? <Financials rows={s.financials} bank={s.finBank} stale={s.finStale} /> : s.gaps?.financials ? <EmptyPanel title="Company finances" why={s.gaps.financials} /> : null}
          </div>
          </div>
          <div className="v-cols">
          {s.calls && (s.calls.upcoming.length || s.calls.past.length) ? <CallsPanel calls={s.calls} />
            : s.gaps?.calls ? <EmptyPanel title="Shareholder calls" why={s.gaps.calls} /> : null}
          <div className="v-tiles">
            <div className="v-card v-tile"><b>{buys.length}</b><small>Buys by Congress, 90 days</small></div>
            <div className="v-card v-tile"><b>{sells.length}</b><small>Sells by Congress, 90 days</small></div>
          </div>
          {opts.length > 0 && (
            <div className="v-card v-panel">
              <div className="v-panel__head"><h2>Options by Congress, 12 months</h2></div>
              <div className="v-horizons" style={{ marginTop: 0 }}>
                <div><b>{callsBought}</b><small>Calls bought</small></div>
                <div><b>{putsBought}</b><small>Puts bought</small></div>
                <div><b>{shortCalls}</b><small>Short-dated calls</small></div>
              </div>
              {opts.slice(0, 5).map((t) => (
                <p key={t.id} className="v-note" style={{ margin: "8px 0 0" }}>{t.full_name}: {t.type === "buy" ? "bought" : t.type === "sell" ? "sold" : "exchanged"} {midSentence(optionLabel(t))}, traded {day(t.trade_date)}</p>
              ))}
              <p className="v-note">Short-dated means it expires within 60 days of the trade. Many filings leave out the strike or expiry.</p>
            </div>
          )}
          {!!s.lobbying?.length && <QuarterBars title="Lobbying spend" rows={s.lobbying.map((l) => ({ label: `Q${l.quarter} ${String(l.year).slice(2)}`, amount: l.amount }))}
            note={`Reported to lda.gov by the company and the firms it hires.${s.lobbying[s.lobbying.length - 1].issues.length ? " Latest issues: " + s.lobbying[s.lobbying.length - 1].issues.slice(0, 4).join(", ") + "." : ""} Matched by company name.`} />}
          {!!s.contracts?.length && <QuarterBars title="Federal contract awards" rows={s.contracts.map((c) => ({ label: quarterLabel(c.q_start), amount: c.amount }))}
            note="Money the government committed to contracts, from USAspending.gov. Matched by company name, so subsidiaries with other names are missing." />}
          </div>
          <section className="v-section">
            <header className="v-section__head"><h2>Who traded it</h2></header>
            <div className="v-list v-list--wide">
              {s.trades.length ? s.trades.slice(0, 30).map((t) => (
                <Link key={t.id} href={`/m/${t.slug}`} className="v-card v-li">
                  <span className={`v-badge v-badge--${t.type}`} style={{ width: 40, height: 40, fontSize: 9 }}>{t.type === "sell" ? "Sell" : t.type === "buy" ? "Buy" : "Swap"}</span>
                  <div className="v-li__main"><b>{t.full_name}</b><small><span className={`p-${t.party || "I"}`}>{t.party || "?"}-{t.state}</span> · {shortRange(t.amount_low, t.amount_high)}{t.option_kind ? ` · ${midSentence(optionLabel(t))}` : ""}</small></div>
                  <div className="v-li__end">Disclosed<br />{day(t.disclosure_date)}</div>
                </Link>
              )) : <p className="v-empty">No trades by Congress in the last year.</p>}
            </div>
          </section>
        </>
      )}
      <Footer />
    </>
  );
}
