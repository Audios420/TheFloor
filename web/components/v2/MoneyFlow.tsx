"use client";
import type React from "react";
import { useState } from "react";
import { pct, shortMoney } from "@/lib/format";
import { useData } from "./data";
import { LoadError, Seg, Skeleton } from "./ui";

interface Row { sector: string; buys: number; sells: number; net: number; trades: number; members: number; ret: number | null; stocks: number | null }

/** Congress money flow by sector: net estimated buying or selling, beside each sector's average stock move. */
export default function MoneyFlow() {
  const [days, setDays] = useState<"30" | "90">("90");
  const flow = useData<{ days: number; sectors: Row[] }>(`/api/v2/flow?days=${days}`);
  const { data, error } = flow;
  const rows = data?.sectors || [];
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.net)));
  return (
    <div className="v-card v-panel" style={{ marginTop: 0 }}>
      <div className="v-panel__head">
        <h3>Net buying by sector</h3>
        <Seg label="Days" value={days} onChange={setDays} options={[{ v: "30", label: "30D" }, { v: "90", label: "90D" }]} />
      </div>
      <LoadError of={[flow]} />
      {!data ? !error && <Skeleton n={1} h={160} /> : rows.length ? (
        <div key={days} className="v-flow" role="table" aria-label={`Net buying by sector over ${days} days, and the sector's average move`}>
          <div role="row" style={{ display: "contents" }}>
          <small className="v-muted" role="columnheader">Sector</small>
          <small className="v-muted" role="columnheader" style={{ textAlign: "center" }}>Selling · Buying</small>
          <small className="v-muted v-flow__ret" role="columnheader">Stocks</small>
          </div>
          {rows.map((r, i) => (
            <div key={r.sector} role="row" style={{ display: "contents" }}>
              <span role="cell" title={`${r.trades} trades by ${r.members} members`}>{r.sector}</span>
              <span role="cell" className="v-flow__bar" aria-label={`${r.net >= 0 ? "Net buying" : "Net selling"} about ${shortMoney(Math.abs(r.net))}`}>
                <i className={r.net >= 0 ? "buy" : "sell"} style={{ width: `${Math.max(2, (Math.abs(r.net) / max) * 50)}%`, "--fi": Math.min(i, 10) } as React.CSSProperties} />
              </span>
              <span role="cell" className={`v-flow__ret ${r.ret === null ? "" : r.ret >= 0 ? "up" : "down"}`}>{pct(r.ret)}</span>
            </div>
          ))}
        </div>
      ) : <p className="v-muted">No stock trades in this window yet.</p>}
      <p className="v-note">Estimated from disclosed ranges, by trade date; the last few weeks fill in as filings arrive. The right column is the average move of that sector&apos;s stocks over the same days. Context, not a signal.</p>
    </div>
  );
}
