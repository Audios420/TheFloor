"use client";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/lib/api";
import LineChart, { type Dot } from "@/components/v2/LineChart";
import { forget, useData } from "@/components/v2/data";
import { ErrorLine, Footer, Skeleton } from "@/components/v2/ui";
import { day, pct, shortRange } from "@/lib/format";

interface StockT { id: number; type: "buy" | "sell" | "exchange"; amount_low: number | null; amount_high: number | null; trade_date: string | null; disclosure_date: string | null; option_kind: string | null; slug: string; full_name: string; party: string | null; state: string | null; chamber: string }
interface Stock { ticker: string; name: string; sector: string; industry: string | null; prices: { d: string; close: number }[]; trades: StockT[]; watching: boolean }

export default function StockPage() {
  const { ticker } = useParams<{ ticker: string }>();
  const router = useRouter();
  const { data: s, error, reload } = useData<Stock>(`/api/stocks/${ticker}`);
  const [busy, setBusy] = useState(false);
  const watch = async () => {
    if (!s) return;
    setBusy(true);
    try { await api("/api/watches", { json: s.watching ? { ticker: s.ticker, remove: true } : { ticker: s.ticker } }); forget("/api/watchlist"); reload(); } finally { setBusy(false); }
  };
  const prices = s?.prices || [];
  const closes = prices.map((p) => Number(p.close));
  const first = prices[0]?.d;
  // Each trade sits on the price line at its disclosure date: the day a follower could act.
  const dots: Dot[] = (s?.trades || []).filter((t) => t.disclosure_date && first && t.disclosure_date >= first && (t.type === "buy" || t.type === "sell")).map((t) => {
    let i = prices.findIndex((p) => p.d >= t.disclosure_date!);
    if (i < 0) i = prices.length - 1;
    return { i, kind: t.type as "buy" | "sell", label: `${t.full_name}: ${t.type} ${shortRange(t.amount_low, t.amount_high)}, disclosed ${day(t.disclosure_date)}` };
  });
  const since = new Date(Date.now() - 90 * 864e5).toISOString().slice(0, 10);
  const recent = (s?.trades || []).filter((t) => (t.trade_date || "") >= since);
  const buys = recent.filter((t) => t.type === "buy" && t.option_kind !== "put");
  const sells = recent.filter((t) => t.type === "sell");
  const chg = closes.length > 1 ? (closes[closes.length - 1] / closes[0] - 1) * 100 : null;

  return (
    <>
      <div className="v-row" style={{ justifyContent: "space-between", marginTop: 0 }}>
        <button type="button" className="v-back" onClick={() => (history.length > 1 ? router.back() : router.push("/stocks"))}>‹ Back</button>
        {s && <button type="button" className={`v-btn${s.watching ? "" : " v-btn--gold"}`} onClick={watch} disabled={busy}>{s.watching ? "Watching" : "Watch"}</button>}
      </div>
      <ErrorLine text={error} />
      {!s ? <div className="v-stack"><Skeleton n={2} h={160} /></div> : (
        <>
          <header className="v-head">
            <p className="v-eyebrow">{s.sector}{s.industry ? " · " + s.industry : ""}</p>
            <h1 className="v-title" style={{ fontFamily: "var(--mono)", fontSize: 40 }}>{s.ticker}</h1>
            <p className="v-muted" style={{ margin: "4px 0 0" }}>{s.name}</p>
          </header>
          <div className="v-card v-panel" style={{ marginTop: 0 }}>
            <div className="v-panel__head">
              <h3>{closes.length ? `$${closes[closes.length - 1].toFixed(2)}` : "No price"}</h3>
              {chg !== null && <span className={chg >= 0 ? "up" : "down"}>{pct(chg)} in 90 days</span>}
            </div>
            <LineChart a={closes} dots={dots} label={`${s.ticker} price over 90 days with Congress trades`} />
            <div className="v-keys">
              <span><i style={{ background: "var(--up)", height: 7, width: 7, borderRadius: 4 }} />Buys</span>
              <span><i style={{ background: "var(--down)", height: 7, width: 7, borderRadius: 4 }} />Sells</span>
            </div>
            <p className="v-note">Each dot is a disclosed trade, placed on the day it became public.</p>
          </div>
          <div className="v-tiles">
            <div className="v-card v-tile"><b className="up">{buys.length}</b><small>Buys by Congress, 90 days</small></div>
            <div className="v-card v-tile"><b className="down">{sells.length}</b><small>Sells by Congress, 90 days</small></div>
          </div>
          <section className="v-section">
            <header className="v-section__head"><h2>Who traded it</h2></header>
            <div className="v-list">
              {s.trades.length ? s.trades.slice(0, 30).map((t) => (
                <Link key={t.id} href={`/m/${t.slug}`} className="v-card v-li">
                  <span className={`v-badge v-badge--${t.type}`} style={{ width: 40, height: 40, fontSize: 9 }}>{t.type === "sell" ? "Sell" : t.type === "buy" ? "Buy" : "Swap"}</span>
                  <div className="v-li__main"><b>{t.full_name}</b><small><span className={`p-${t.party || "I"}`}>{t.party || "?"}-{t.state}</span> · {shortRange(t.amount_low, t.amount_high)}{t.option_kind ? ` · ${t.option_kind} option` : ""}</small></div>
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
