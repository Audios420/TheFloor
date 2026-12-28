"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/lib/api";
import type { MemberLite } from "@/lib/types";
import { MONTHS, day, fullName, parseDay, pct, shortRange } from "@/lib/format";
import { counts, countUp, stag } from "@/lib/motion";
import { BuySellBars, Spark } from "../charts";
import { Avatar, BellIcon, Chev, Footer, PartyTag, Seg, Skeleton, TopBar, partyAttr, useScrolled } from "../ui";
import { setBackTitle, useNav } from "../nav";

type T = MemberLite & { id: number; type: "buy" | "sell" | "exchange"; amount_low: number | null; amount_high: number | null; trade_date: string; disclosure_date: string | null; owner: string; option_kind?: string | null };
/** Shares or calls bought; a bought put is a bet against the stock, so it never counts as buying. */
const isBuy = (t: T) => t.type === "buy" && t.option_kind !== "put";
interface StockData { ticker: string; name: string; sector: string; industry: string | null; prices: { d: string; close: number }[]; trades: T[]; watching: boolean }
type C = "all" | "Senate" | "House";

export default function Stock() {
  const nav = useNav();
  const ticker = nav.stockTicker;
  const [s, setS] = useState<StockData | null>(null);
  const [err, setErr] = useState("");
  const [c, setC] = useState<C>("all");
  const body = useRef<HTMLDivElement>(null);
  useScrolled("stock");

  useEffect(() => {
    if (!ticker) return;
    let live = true;
    setS(null); setErr(""); setC("all");
    api<StockData>(`/api/stocks/${encodeURIComponent(ticker)}`)
      .then((d) => { if (live) { setS(d); setBackTitle("stock", d.ticker); } })
      .catch((e) => live && setErr(e.message));
    return () => { live = false; };
  }, [ticker]);

  const view = useMemo(() => {
    if (!s) return null;
    const since90 = new Date(); since90.setDate(since90.getDate() - 90);
    const tr = s.trades.filter((t) => c === "all" || t.chamber === c);
    const recent = tr.filter((t) => parseDay(t.trade_date) >= since90);
    const buys = recent.filter(isBuy).length, sells = recent.filter((t) => t.type === "sell").length;
    // Monthly buys vs sells over the last 12 months.
    const now = new Date(), labels: string[] = [], b: number[] = [], se: number[] = [];
    for (let i = 11; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      labels.push(MONTHS[d.getMonth()]);
      const inMonth = tr.filter((t) => { const x = parseDay(t.trade_date); return x.getFullYear() === d.getFullYear() && x.getMonth() === d.getMonth(); });
      b.push(inMonth.filter(isBuy).length);
      se.push(inMonth.filter((t) => t.type === "sell").length);
    }
    // Members buying: latest buy per member, last 90 days (or last 12 months if none).
    const pool = (recent.some(isBuy) ? recent : tr).filter(isBuy);
    const seen = new Set<string>(), buyers: T[] = [];
    for (const t of pool) if (!seen.has(t.slug)) { seen.add(t.slug); buyers.push(t); }
    return { buys, sells, labels, b, se, buyers, buyersRecent: recent.some(isBuy) };
  }, [s, c]);

  useEffect(() => { if (s && body.current) counts(body.current); }, [s]);
  useEffect(() => {
    if (!body.current) return;
    countUp(body.current.querySelector("#st-buys")); countUp(body.current.querySelector("#st-sells"));
    stag(body.current.querySelectorAll("#buyers > li"));
  }, [c]);

  async function watch() {
    if (!s) return;
    const next = !s.watching;
    setS({ ...s, watching: next });
    await api("/api/watches", { json: next ? { ticker: s.ticker, enabled: true } : { ticker: s.ticker, remove: true } }).catch(() => {});
  }

  // The API returns a year; the classic screen shows the last three months.
  const cutoff = new Date(Date.now() - 92 * 864e5).toISOString().slice(0, 10);
  const recentP = s?.prices.filter((p) => p.d >= cutoff) || [];
  const prices = recentP.map((p) => p.close);
  const last = prices[prices.length - 1];
  const first = prices[0];
  return (
    <section className="x-screen" id="stock" data-title={ticker || "Stock"} aria-label={s ? `${s.name} stock page` : "Stock page"}>
      <TopBar title={ticker || ""} back />
      <div className="x-body" ref={body}>
        {err && <p className="x-err" role="alert">{err}</p>}
        {!s && !err && <><Skeleton kind="row" n={2} /><Skeleton kind="card" n={2} /></>}
        {s && view && (
          <>
            <div className="x-row">
              <div className="x-h x-grow"><p>{s.ticker} · {s.sector}{s.industry ? ` · ${s.industry}` : ""}</p><h2>{s.name}</h2></div>
              <button type="button" className="x-btn x-icon" aria-pressed={s.watching} aria-label={`Alerts for ${s.ticker} trades`} onClick={watch}><BellIcon /></button>
            </div>
            <div className="x-h" style={{ gap: 2 }}>
              <p className="x-price">{last !== undefined ? "$" + last.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "No price"}</p>
              <p className="x-muted">{last !== undefined && first ? <><span className={last >= first ? "x-up" : "x-down"}>{pct((last / first - 1) * 100)}</span> over 3 months · close {day(recentP[recentP.length - 1].d)}</> : "Price data unavailable for this symbol"}</p>
            </div>
            {prices.length > 1 && <Spark data={prices} drawKey={s.ticker} ariaLabel={`${s.ticker} price over the last three months, ending at $${last?.toFixed(2)}`} />}
            <div className="x-card">
              <p className="x-h3">Congress activity, last 90 days</p>
              <Seg label="Chamber" value={c} onChange={setC} options={[{ v: "all", label: "All" }, { v: "Senate", label: "Senate" }, { v: "House", label: "House" }]} />
              <div className="x-tiles" style={{ gridTemplateColumns: "repeat(3, 1fr)" }}>
                <div className="x-tile" style={{ background: "var(--fill-primary-on)" }}><span>Buys</span><b className="x-up" id="st-buys">{view.buys}</b></div>
                <div className="x-tile" style={{ background: "var(--fill-primary-on)" }}><span>Sells</span><b className="x-down" id="st-sells">{view.sells}</b></div>
                <div className="x-tile" style={{ background: "var(--fill-primary-on)" }}><span>Signal</span>
                  <b style={{ fontSize: "var(--size-body)" }}>{view.buys > view.sells ? "Net buying" : view.buys < view.sells ? "Net selling" : view.buys ? "Even" : "Quiet"}</b></div>
              </div>
              <p className="x-meta">Monthly buys and sells, last 12 months</p>
              <BuySellBars labels={view.labels} buys={view.b} sells={view.se}
                ariaLabel={`Monthly disclosed buys and sells of ${s.ticker} over 12 months: ${view.b.reduce((a, x) => a + x, 0)} buys, ${view.se.reduce((a, x) => a + x, 0)} sells`} />
            </div>
            <div className="x-card">
              <p className="x-h3">Members buying{view.buyersRecent ? "" : " (last 12 months)"}</p>
              {view.buyers.length ? (
                <ul className="x-list" id="buyers">
                  {view.buyers.map((t) => (
                    <li key={t.slug} className="x-li-btn" data-party={partyAttr(t.party)}>
                      <button type="button" className="x-tap x-rowbtn" onClick={() => nav.openMember(t.slug)} aria-label={`Open ${fullName(t)} profile`}>
                        <Avatar m={t} />
                        <span className="x-grow" style={{ minWidth: 0 }}><span className="x-name" style={{ display: "block" }}>{fullName(t)}</span>
                          <span className="x-meta"><PartyTag party={t.party} state={t.state} /> Disclosed {day(t.disclosure_date)}</span></span>
                        <span className="x-amt x-up">{shortRange(t.amount_low, t.amount_high)}</span><Chev />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : <p className="x-empty">No disclosed buys in the last year.</p>}
            </div>
            <Footer />
          </>
        )}
      </div>
    </section>
  );
}
