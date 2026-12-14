"use client";
// Signals: screening ideas from what Congress discloses. Clusters | Top traders | Unusual trades.
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import type { MemberLite, Trade } from "@/lib/types";
import { day, fullName, pct, range, title } from "@/lib/format";
import { stag } from "@/lib/motion";
import { Chev, Chips, Footer, PartyTag, Seg, Skeleton, TopBar, TradeCard, partyAttr, useScrolled } from "../ui";
import { useNav, useOnShow } from "../nav";

type View = "clusters" | "top" | "unusual";
type H = "30" | "90" | "180";
type Reason = "size" | "first_position" | "direct" | "fast_filer" | "top_trader" | "committee";

interface Cluster {
  ticker: string; company: string | null; sector: string | null; members: number; dem: number; rep: number; ind: number;
  bipartisan: boolean; who: string[]; amount_low: number | null; amount_high: number | null; first_trade: string; last_trade: string;
  latest_disclosure: string; includes_ocr: boolean; pct_since_latest_disclosure: number | null; top_traders: number; strength: number;
}
type TopRow = MemberLite & { n: number; hits: number; hit_rate: number | null; mean_excess: number | null; latest_buy: string | null; ranked: boolean };
type Flagged = Omit<Trade, "unusual"> & { unusual: Reason[]; in_cluster: boolean; strength: number };

const REASON_LABEL: Record<Reason, string> = {
  size: "3x usual size", first_position: "First buy", direct: "Own account, single stock", fast_filer: "Filed fast", top_trader: "Top trader",
  committee: "Committee sector",
};
const REASON_HELP: Record<Reason, string> = {
  size: "At least 3 times the member's median trade over the prior 24 months",
  first_position: "The member's first buy of this ticker in our data (since 2024)",
  direct: "Held by the member, not a spouse or dependent, in a single stock",
  fast_filer: "Disclosed within 10 days of the trade",
  top_trader: "Member is in the top 20% by 90-day record when copied",
  committee: "The stock's sector is one a committee the member sits on oversees",
};
const NOTE = "Screening signals from estimates of disclosed ranges. Past results don't predict future returns. Not investment advice.";

/** 1-3 dots: +1 in a cluster, +1 by a top trader, +1 unusual. */
function Strength({ n }: { n: number }) {
  return (
    <span className="x-dots" role="img" aria-label={`Signal strength ${n} of 3`} title="Signal strength: +1 in a cluster, +1 by a top trader, +1 unusual">
      {[1, 2, 3].map((i) => <i key={i} className={i <= n ? "on" : ""} />)}
    </span>
  );
}

export default function Signals() {
  const nav = useNav();
  const [view, setView] = useState<View>("clusters");
  const [h, setH] = useState<H>("90");
  const [reason, setReason] = useState<"all" | Reason>("all");
  const [clusters, setClusters] = useState<Cluster[] | null>(null);
  const [top, setTop] = useState<TopRow[] | null>(null);
  const [flagged, setFlagged] = useState<Flagged[] | null>(null);
  const [err, setErr] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const loaded = useRef(false);
  useScrolled("signals");

  const fail = (e: Error) => setErr(e.message);
  const load = () => {
    setErr("");
    if (view === "clusters") api<{ clusters: Cluster[] }>("/api/signals/clusters").then((d) => setClusters(d.clusters)).catch(fail);
    if (view === "top") { setTop(null); api<{ rows: TopRow[] }>(`/api/signals/track-records?h=${h}`).then((d) => setTop(d.rows)).catch(fail); }
    if (view === "unusual") {
      setFlagged(null);
      api<{ trades: Flagged[] }>(`/api/signals/unusual${reason === "all" ? "" : "?reason=" + reason}`).then((d) => setFlagged(d.trades)).catch(fail);
    }
  };
  useEffect(() => { if (loaded.current) load(); }, [view, h, reason]); // eslint-disable-line
  useOnShow("signals", () => { if (!loaded.current) { loaded.current = true; load(); } });
  useEffect(() => { if (list.current) stag(Array.from(list.current.querySelectorAll(":scope > *, :scope li")).slice(0, 12)); }, [clusters, top, flagged, view]);

  return (
    <section className="x-screen" id="signals" data-title="Signals" aria-label="Signals">
      <TopBar title="Signals" />
      <div className="x-body">
        <div className="x-h"><h2 className="x-title">Signals</h2><p>{NOTE}</p></div>
        <Seg label="Signal" value={view} onChange={setView}
          options={[{ v: "clusters", label: "Clusters" }, { v: "top", label: "Top traders" }, { v: "unusual", label: "Unusual" }]} />
        {err && <p className="x-err" role="alert">{err}</p>}

        {view === "clusters" && (
          <div className="x-sig" ref={list}>
            {clusters === null ? <Skeleton kind="card" n={3} /> : clusters.length === 0 ? <p className="x-empty">No cluster buys right now.</p> :
              clusters.map((c) => (
                <article key={c.ticker} className="x-card x-sigcard">
                  <div className="x-row">
                    <button type="button" className="x-grow" style={{ all: "unset", cursor: "pointer", flex: 1, minHeight: 44, display: "flex", alignItems: "center" }}
                      onClick={() => nav.openStock(c.ticker)} aria-label={`Open ${c.ticker} stock page`}>
                      <span><span className="x-tk">{c.ticker}</span> <span className="x-meta">{c.company || ""}</span></span>
                    </button>
                    <Strength n={c.strength} />
                  </div>
                  <div className="x-row">
                    <p className="x-grow"><b className="x-amt">{c.members} members</b> <span className="x-meta">
                      {[c.dem && `${c.dem} D`, c.rep && `${c.rep} R`, c.ind && `${c.ind} I`].filter(Boolean).join(" · ")}</span></p>
                    {c.bipartisan && <span className="x-lag">Bipartisan</span>}
                    {c.top_traders > 0 && <span className="x-lag">{c.top_traders === 1 ? "Top trader" : `${c.top_traders} top traders`}</span>}
                  </div>
                  <p className="x-meta">{c.who.join(", ")}</p>
                  <div className="x-dates">
                    <span>Combined <b>{range(c.amount_low, c.amount_high)}</b></span>
                    <span>Traded <b>{day(c.first_trade)}–{day(c.last_trade)}</b></span>
                    <span>Latest disclosure <b>{day(c.latest_disclosure)}</b></span>
                    {c.includes_ocr && <span className="x-lag" title="Includes trades read by OCR from scanned filings">Scanned</span>}
                  </div>
                  {c.pct_since_latest_disclosure !== null && (
                    <p className={"x-meta " + (c.pct_since_latest_disclosure >= 0 ? "x-up" : "x-down")}>{pct(c.pct_since_latest_disclosure)} since latest disclosure</p>
                  )}
                </article>
              ))}
          </div>
        )}

        {view === "top" && (
          <>
            <Seg label="Days after disclosure" value={h} onChange={setH} options={[{ v: "30", label: "30D" }, { v: "90", label: "90D" }, { v: "180", label: "180D" }]} />
            <div className="x-card" ref={list}>
              {top === null ? <Skeleton kind="row" n={8} /> : top.length === 0 ? <p className="x-empty">No track records yet.</p> : (
                <ol className="x-list" aria-label="Members ranked by record when copied">
                  {top.map((r, i) => (
                    <li key={r.slug} className={"x-li-btn" + (r.ranked ? "" : " x-dim")} data-party={partyAttr(r.party)}>
                      <button type="button" className="x-tap x-rowbtn" onClick={() => nav.openMember(r.slug)}
                        aria-label={`${r.ranked ? "Rank " + (i + 1) + ", " : ""}${fullName(r)}, average ${pct(r.mean_excess)} vs S&P, beat it ${r.hit_rate ?? 0}% of ${r.n} buys. Open profile`}>
                        <span className="x-rank">{r.ranked ? i + 1 : "–"}</span>
                        <span className="x-grow" style={{ minWidth: 0 }}>
                          <span className="x-name" style={{ display: "block" }}>{r.full_name}</span>
                          <span className="x-meta"><PartyTag party={r.party} state={r.state} /> {title(r)} · {r.n} buys · beat S&amp;P {r.hit_rate ?? 0}%
                            {r.latest_buy ? ` · last buy ${day(r.latest_buy)}` : ""}{r.ranked ? "" : " · not enough trades"}</span>
                        </span>
                        <b className={"x-amt " + ((r.mean_excess ?? 0) >= 0 ? "x-up" : "x-down")}>{pct(r.mean_excess)}</b><Chev />
                      </button>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </>
        )}

        {view === "unusual" && (
          <>
            <Chips label="Reason" value={reason} onChange={(v) => setReason(v as "all" | Reason)}
              options={[{ v: "all", label: "All" }, ...(Object.keys(REASON_LABEL) as Reason[]).map((k) => ({ v: k, label: REASON_LABEL[k] }))]} />
            <div className="x-sig" ref={list}>
              {flagged === null ? <Skeleton kind="card" n={3} /> : flagged.length === 0 ? <p className="x-empty">No flagged buys disclosed in the last 60 days.</p> :
                flagged.map((t) => (
                  <div key={t.id} className="x-sigtrade">
                    <TradeCard r={t} />
                    <div className="x-reasons">
                      {t.unusual.map((k) => <span key={k} className="x-lag" title={REASON_HELP[k]}>{REASON_LABEL[k] || k}</span>)}
                      {t.in_cluster && <span className="x-lag" title="Part of a cluster buy">In a cluster</span>}
                      <Strength n={t.strength} />
                    </div>
                  </div>
                ))}
            </div>
          </>
        )}

        <Footer note={view === "top"
          ? `Each stock buy measured from the first close on or after its disclosure date, ${h} days on, minus the S&P 500 over the same days. Ranked by that average shrunk toward zero for small samples (members need 10+ buys). Options aren't included. Estimates from disclosed ranges.`
          : view === "clusters"
            ? "3 or more members bought the same stock within 30 days, with at least one buy disclosed in the last 60 days. Bought puts don't count. Estimates from disclosed ranges."
            : "Buys disclosed in the last 60 days that meet at least one test. Strength: +1 unusual, +1 by a top trader, +1 part of a cluster."} />
      </div>
    </section>
  );
}
