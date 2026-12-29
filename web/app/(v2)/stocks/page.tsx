"use client";
import Link from "next/link";
import ClusterCard, { type Cluster } from "@/components/v2/ClusterCard";
import { useData, usePageTitle, useSearch } from "@/components/v2/data";
import SearchBox from "@/components/v2/SearchBox";
import { Footer, LoadError, Section, Skeleton } from "@/components/v2/ui";
import { day, pct } from "@/lib/format";

interface Found { ticker: string; name: string | null; trades: number; last: string | null }
interface Watch { ticker: string; name: string | null; buys_90: number; sells_90: number; price: number | null; chg_30: number | null; last_type: string | null; last_disclosed: string | null; last_member: string | null; in_cluster: boolean }

export default function StocksPage() {
  usePageTitle("Stocks");
  const s = useSearch<{ results: Found[]; close: boolean }>((q) => "/api/stocks?q=" + q);
  const watch = useData<{ rows: Watch[] }>("/api/watchlist");
  const cl = useData<{ clusters: Cluster[] }>("/api/signals/clusters");
  return (
    <>
      <header className="v-head">
        <p className="v-eyebrow">What Congress buys</p>
        <h1 className="v-title">Stocks</h1>
      </header>
      <SearchBox s={s} label="Search ticker or company" count={s.found?.results.length} close={s.found?.close}
        empty="No stock Congress has traded matches that." elsewhere="members" />
      {s.active ? (
        <div className="v-list v-list--wide" style={{ marginTop: 12 }}>
          {!s.found && s.busy && <Skeleton n={3} h={60} />}
          {s.found?.results.map((r) => (
            <Link key={r.ticker} href={`/s/${r.ticker}`} className="v-card v-li">
              <div className="v-li__main"><b><span className="v-tick">{r.ticker}</span> {r.name}</b><small>Last disclosed {day(r.last)}</small></div>
              <div className="v-li__end"><b>{r.trades}</b>{r.trades === 1 ? "trade" : "trades"}</div>
            </Link>
          ))}
        </div>
      ) : (
        <div className="v-two">
          <Section title="Your watchlist">
            <LoadError of={[watch]} />
            <div className="v-list">
              {!watch.data ? !watch.error && <Skeleton n={2} h={60} /> : watch.data.rows.length ? watch.data.rows.map((w) => (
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
            <LoadError of={[cl]} />
            <div className="v-stack">
              {!cl.data ? !cl.error && <Skeleton n={2} h={130} /> : cl.data.clusters.length ? cl.data.clusters.slice(0, 10).map((c) => <ClusterCard key={c.ticker} c={c} />)
                : <p className="v-empty">No stock has 3 or more members buying it right now.</p>}
            </div>
          </Section>
        </div>
      )}
      <Footer />
    </>
  );
}
