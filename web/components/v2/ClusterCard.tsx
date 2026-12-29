import Link from "next/link";
import type React from "react";
import { pct, shortMoney } from "@/lib/format";

export interface Cluster {
  ticker: string; company: string | null; members: number; dem: number; rep: number; ind: number; bipartisan: boolean;
  amount_low: number | null; amount_high: number | null; latest_disclosure: string; pct_since_latest_disclosure: number | null;
}

export default function ClusterCard({ c }: { c: Cluster }) {
  const parties = [...Array(c.dem).fill("D"), ...Array(c.ind).fill("I"), ...Array(c.rep).fill("R")];
  return (
    <Link href={`/s/${c.ticker}`} className="v-card v-cluster">
      <div className="v-cluster__top">
        <div>
          <div className="v-cluster__tick">{c.ticker}</div>
          <small className="v-muted">{c.company ? c.company + " · " : ""}{c.members} members bought within 30 days</small>
        </div>
        {c.pct_since_latest_disclosure !== null && (
          <div style={{ textAlign: "right" }}>
            <div className={`v-big ${c.pct_since_latest_disclosure >= 0 ? "up" : "down"}`}>{pct(c.pct_since_latest_disclosure)}</div>
            <small className="v-muted">since latest disclosure</small>
          </div>
        )}
      </div>
      <div className="v-split" role="img" aria-label={`${c.dem} Democrats, ${c.rep} Republicans, ${c.ind} Independents`}>{parties.map((p, i) => <i key={i} className={`p-${p}`} style={{ "--si": Math.min(i, 16) } as React.CSSProperties} />)}</div>
      <div className="v-trade__foot">
        {c.bipartisan && <span className="v-chip">Bipartisan</span>}
        <small className="v-muted">{c.dem} D · {c.rep} R{c.ind ? ` · ${c.ind} I` : ""} · {shortMoney(c.amount_low)}–{shortMoney(c.amount_high)} combined</small>
      </div>
    </Link>
  );
}

