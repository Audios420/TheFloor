"use client";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import type { Trade } from "@/lib/types";
import { day, fullName, pct, verb } from "@/lib/format";
import { counts, stag } from "@/lib/motion";
import { Chev, Footer, Skeleton, TopBar, partyAttr, useScrolled } from "../ui";
import { useNav, useOnShow } from "../nav";

interface Featured { ticker: string; name: string | null; buys: number; sells: number; price: number | null }
interface Watch {
  ticker: string; name: string | null; enabled: boolean; buys_90: number; sells_90: number; price: number | null; chg_30: number | null;
  last_type: Trade["type"] | null; last_disclosed: string | null; last_member: string | null; last_chamber: string | null;
  last_option: string | null; in_cluster: boolean;
}

export default function Stocks() {
  const nav = useNav();
  const [data, setData] = useState<{ featured: Featured | null; latest: Trade[] } | null>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<{ ticker: string; name: string; trades: number }[] | null>(null);
  const [err, setErr] = useState("");
  const [watch, setWatch] = useState<Watch[] | null>(null);
  const loaded = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  useScrolled("stocks");

  useOnShow("stocks", () => {
    // The watchlist changes from the Stock page and Alerts, so refresh it on every visit.
    api<{ rows: Watch[] }>("/api/watchlist").then((d) => setWatch(d.rows)).catch(() => {});
    if (!loaded.current) {
      loaded.current = true;
      api("/api/stocks").then(setData).catch((e) => setErr(e.message));
    } else if (root.current) {
      stag(root.current.querySelectorAll(".x-body > *"));
      counts(root.current);
    }
  });
  useEffect(() => { if (data && root.current) { stag(root.current.querySelectorAll("#sk-list > li")); counts(root.current); } }, [data]);
  useEffect(() => {
    if (!query.trim()) { setResults(null); return; }
    const t = setTimeout(() => api(`/api/stocks?q=${encodeURIComponent(query.trim())}`).then((d) => setResults(d.results)).catch(() => {}), 200);
    return () => clearTimeout(t);
  }, [query]);

  const f = data?.featured;
  return (
    <section className="x-screen" id="stocks" data-title="Stocks" aria-label="Stocks">
      <TopBar title="Stocks" />
      <div className="x-body" ref={root}>
        <div className="x-h"><h2 className="x-title">Stocks</h2><p>What Congress is trading</p></div>
        <input className="x-search" type="search" placeholder="Search ticker or company" aria-label="Search ticker or company"
          value={query} onChange={(e) => setQuery(e.target.value)} />
        {results && (
          <div className="x-card">
            <p className="x-h3">Results</p>
            {results.length ? (
              <ul className="x-list">
                {results.map((r) => (
                  <li key={r.ticker} className="x-li-btn">
                    <button type="button" className="x-tap x-rowbtn" onClick={() => nav.openStock(r.ticker)}>
                      <span className="x-grow" style={{ minWidth: 0 }}><span className="x-name" style={{ display: "block" }}>{r.ticker} <span className="x-meta">{r.name}</span></span>
                        <span className="x-meta">{r.trades} disclosed trade{r.trades === 1 ? "" : "s"}</span></span><Chev />
                    </button>
                  </li>
                ))}
              </ul>
            ) : <p className="x-empty">No traded tickers match.</p>}
          </div>
        )}
        {err && <p className="x-err" role="alert">{err}</p>}
        {watch && watch.length > 0 && (
          <div className="x-card">
            <p className="x-h3">Your watchlist</p>
            <ul className="x-list">
              {watch.map((w) => (
                <li key={w.ticker} className="x-li-btn">
                  <button type="button" className="x-tap x-rowbtn" onClick={() => nav.openStock(w.ticker)} aria-label={`Open ${w.ticker} stock page`}>
                    <span className="x-grow" style={{ minWidth: 0 }}>
                      <span className="x-name" style={{ display: "block" }}>{w.ticker} <span className="x-meta">{w.name || ""}</span>
                        {w.in_cluster && <span className="x-lag" style={{ marginLeft: 6 }}>Cluster buy</span>}</span>
                      <span className="x-meta">
                        {w.last_disclosed
                          ? `${w.last_chamber === "Senate" ? "Sen." : "Rep."} ${w.last_member} ${w.last_type === "buy" ? (w.last_option === "put" ? "bought puts" : "bought") : w.last_type === "sell" ? "sold" : "exchanged"} · disclosed ${day(w.last_disclosed)}`
                          : "No disclosed trades yet"}
                        {` · 90 days: ${w.buys_90} buys, ${w.sells_90} sells`}
                      </span>
                    </span>
                    <span style={{ textAlign: "right" }}>
                      <span className="x-amt" style={{ display: "block" }}>{w.price !== null ? "$" + Number(w.price).toFixed(2) : "—"}</span>
                      {w.chg_30 !== null && <span className={"x-meta " + (w.chg_30 >= 0 ? "x-up" : "x-down")}>{pct(w.chg_30)} 30d</span>}
                    </span>
                    <Chev />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {!data && !err && <Skeleton kind="card" n={2} />}
        {f && (
          <button type="button" className="x-card x-tap" onClick={() => nav.openStock(f.ticker)} aria-label={`Open ${f.name || f.ticker}, ${f.ticker}, stock page`}>
            <span className="x-row"><span className="x-grow"><span className="x-meta" style={{ display: "block" }}>Most bought by Congress · last 90 days</span>
              <span className="x-tk">{f.ticker}</span> <span className="x-meta">{f.name}</span></span><Chev /></span>
            <span className="x-row" style={{ alignItems: "baseline" }}>
              <span className="x-big x-grow">{f.price !== null ? "$" + f.price.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "—"}</span>
              <span className="x-meta"><b className="x-up">{f.buys}</b> buys · <b className="x-down">{f.sells}</b> sells</span>
            </span>
          </button>
        )}
        {data && (
          <div className="x-card">
            <p className="x-h3">Latest trade per ticker</p>
            <ul className="x-list" id="sk-list">
              {data.latest.map((r) => {
                const buy = r.type === "buy";
                return (
                  <li key={r.ticker} className="x-li-btn" data-party={partyAttr(r.party)}>
                    <button type="button" className="x-tap x-rowbtn" onClick={() => nav.openStock(r.ticker!)}
                      aria-label={`${r.ticker}, ${fullName(r)} ${buy ? "bought" : "sold"}. Open ${r.ticker} stock page`}>
                      <span className="x-grow" style={{ minWidth: 0 }}>
                        <span className="x-name" style={{ display: "block" }}>{r.ticker} <span className="x-meta">{r.company || r.asset}</span></span>
                        <span className="x-meta">{fullName(r)} {buy ? "bought" : r.type === "sell" ? "sold" : "exchanged"} · disclosed {day(r.disclosure_date)}</span>
                      </span>
                      <span style={{ textAlign: "right" }}>
                        <span className={"x-act x-act--" + (buy ? "buy" : "sell")}>{verb(r.type)}</span>
                        {r.chg !== null && <span className={"x-meta " + (r.chg >= 0 ? "x-up" : "x-down")} style={{ display: "block", marginTop: 4 }}>{pct(r.chg)}</span>}
                      </span>
                      <Chev />
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        <Footer note="% is the stock's price change since the trade date (adjusted daily closes). Watch a ticker with the bell on its Stock page." />
      </div>
    </section>
  );
}
