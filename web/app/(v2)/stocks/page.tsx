"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import ClusterCard, { type Cluster } from "@/components/v2/ClusterCard";
import { useData } from "@/components/v2/data";
import { ErrorLine, Footer, Section, Skeleton } from "@/components/v2/ui";
import { day, pct } from "@/lib/format";

interface Watch { ticker: string; name: string | null; buys_90: number; sells_90: number; price: number | null; chg_30: number | null; last_type: string | null; last_disclosed: string | null; last_member: string | null; in_cluster: boolean }

export default function StocksPage() {
  const [q, setQ] = useState("");
  const [found, setFound] = useState<any[] | null>(null);
  const watch = useData<{ rows: Watch[] }>("/api/watchlist");
  const cl = useData<{ clusters: Cluster[] }>("/api/signals/clusters");
  useEffect(() => {
    if (!q.trim()) { setFound(null); return; }
    const t = setTimeout(() => api<{ results: any[] }>("/api/stocks?q=" + encodeURIComponent(q.trim())).then((d) => setFound(d.results)).catch(() => setFound([])), 200);
    return () => clearTimeout(t);
  }, [q]);
  return (
    <>
      <header className="v-head">
        <p className="v-eyebrow">What Congress buys</p>
        <h1 className="v-title">Stocks</h1>
      </header>
      <input className="v-search" type="search" placeholder="Search ticker or company" aria-label="Search ticker or company" value={q} onChange={(e) => setQ(e.target.value)} />
      {found ? (
        <div className="v-list" style={{ marginTop: 12 }}>
          {found.length ? found.map((r) => (
            <Link key={r.ticker} href={`/s/${r.ticker}`} className="v-card v-li">
              <div className="v-li__main"><b><span className="v-tick">{r.ticker}</span> {r.name}</b><small>Last disclosed {day(r.last)}</small></div>
              <div className="v-li__end"><b>{r.trades}</b>trades</div>
            </Link>
          )) : <p className="v-empty">No disclosed trades match.</p>}
        </div>
      ) : (
        <>
          <Section title="Your watchlist">
            <ErrorLine text={watch.error} />
            <div className="v-list">
              {!watch.data ? <Skeleton n={2} h={60} /> : watch.data.rows.length ? watch.data.rows.map((w) => (
                <Link key={w.ticker} href={`/s/${w.ticker}`} className="v-card v-li">
                  <div className="v-li__main">
                    <b><span className="v-tick">{w.ticker}</span> {w.name}</b>
                    <small>{w.buys_90} buys · {w.sells_90} sells in 90 days{w.last_member ? ` · last: ${w.last_member}, ${day(w.last_disclosed)}` : ""}</small>
                  </div>
                  <div className="v-li__end">{w.in_cluster && <span className="v-chip" style={{ marginBottom: 4 }}>Cluster buy</span>}<b className={(w.chg_30 ?? 0) >= 0 ? "up" : "down"}>{pct(w.chg_30)}</b>30 days</div>
                </Link>
              )) : <p className="v-empty">Watch a stock from its page to see what Congress does in it here.</p>}
            </div>
          </Section>
          <Section title="Cluster buys">
            <ErrorLine text={cl.error} />
            <div className="v-stack">
              {!cl.data ? <Skeleton n={2} h={130} /> : cl.data.clusters.length ? cl.data.clusters.slice(0, 10).map((c) => <ClusterCard key={c.ticker} c={c} />)
                : <p className="v-empty">No stock has 3 or more members buying it right now.</p>}
            </div>
          </Section>
        </>
      )}
      <Footer />
    </>
  );
}
