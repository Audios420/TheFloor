"use client";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import type { MemberLite } from "@/lib/types";
import { day, fullName, pct, shortRange, title } from "@/lib/format";
import { stag } from "@/lib/motion";
import { Chev, Chips, Footer, PartyTag, Seg, Skeleton, TopBar, partyAttr, useScrolled } from "../ui";
import { useNav, useOnShow } from "../nav";

type Tab = "ret" | "active" | "latest" | "big";
type Row = MemberLite & {
  est_return: number | null; spy_return: number | null; trades: number; last_filed: string | null;
  biggest_low: number | null; biggest_high: number | null;
};
const HEAD: Record<Tab, string> = { ret: "Est. return", active: "Trades", latest: "Last filed", big: "Biggest trade" };

export default function Leaderboard() {
  const nav = useNav();
  const [tab, setTab] = useState<Tab>("ret");
  const [p, setP] = useState<"3M" | "1Y">("1Y");
  const [entry, setEntry] = useState<"trade" | "disc">("trade");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [err, setErr] = useState("");
  const list = useRef<HTMLOListElement>(null);
  const loaded = useRef(false);
  useScrolled("leaders");

  const load = () => {
    api<{ rows: Row[] }>(`/api/leaderboard?tab=${tab}&p=${p}&entry=${entry}`)
      .then((d) => { setRows(d.rows); setErr(""); })
      .catch((e) => setErr(e.message));
  };
  useEffect(() => { if (loaded.current) load(); }, [tab, p, entry]); // eslint-disable-line
  useEffect(() => { if (rows && list.current) stag(Array.from(list.current.children).slice(0, 14)); }, [rows]);
  useOnShow("leaders", () => {
    if (!loaded.current) { loaded.current = true; load(); }
    else if (list.current) stag(Array.from(list.current.children).slice(0, 14));
  });

  const ret = (r: Row) => <b className={"x-amt " + ((r.est_return ?? 0) >= 0 ? "x-up" : "x-down")}>{pct(r.est_return)}</b>;
  return (
    <section className="x-screen" id="leaders" data-title="Leaderboard" aria-label="Leaderboard">
      <TopBar title="Leaderboard" />
      <div className="x-body">
        <div className="x-h"><h2 className="x-title">Leaderboard</h2></div>
        <Chips label="Ranking" value={tab} onChange={(v) => setTab(v as Tab)} options={[
          { v: "ret", label: "Best returns" }, { v: "active", label: "Most active" },
          { v: "latest", label: "Latest filers" }, { v: "big", label: "Biggest trades" }]} />
        <Seg label="Period" value={p} onChange={setP} options={[{ v: "3M", label: "3M" }, { v: "1Y", label: "1Y" }]} />
        {tab !== "latest" && tab !== "big" && (
          <Seg label="Returns from" value={entry} onChange={setEntry}
            options={[{ v: "trade", label: "Trade date" }, { v: "disc", label: "Disclosure date" }]} />
        )}
        {err && <p className="x-err" role="alert">{err}</p>}
        <div className="x-lb">
          <div className="x-lb-head" aria-hidden="true">
            <span>Rank</span><span>Member</span><span>Party</span><span className="x-r">{HEAD[tab]}</span>
            <span className="x-r">{tab === "active" ? "Return" : "Trades"}</span><span />
          </div>
          <ol className="x-lb-list" ref={list} aria-label="Ranked members">
            {rows === null ? <li><Skeleton kind="row" n={8} /></li> : rows.length === 0 ? <li className="x-empty">No data for this period yet.</li> :
              rows.map((r, i) => {
                const main = { ret: ret(r), active: <b className="x-amt">{r.trades}</b>, latest: <b className="x-amt">{day(r.last_filed)}</b>,
                  big: <b className="x-amt">{shortRange(r.biggest_low, r.biggest_high).replace("–", "–​")}</b> }[tab];
                const last = tab === "active" ? ret(r) : <b className="x-amt">{r.trades}</b>;
                const label = `Rank ${i + 1}, ${fullName(r)}, ${r.party || "?"}-${r.state || ""}, ${{
                  ret: "est. return " + pct(r.est_return), active: r.trades + " trades", latest: "last filed " + day(r.last_filed),
                  big: "biggest trade " + shortRange(r.biggest_low, r.biggest_high) }[tab]}. Open profile`;
                return (
                  <li key={r.slug} className={i < 3 ? "x-top" : ""}>
                    <button type="button" className="x-lbrow" data-party={partyAttr(r.party)} aria-label={label} onClick={() => nav.openMember(r.slug)}>
                      <span className="x-rank">{i + 1}</span>
                      <span style={{ minWidth: 0 }}><span className="x-name">{r.full_name}</span><span className="x-meta" style={{ display: "block" }}>{title(r)} · {r.chamber}</span></span>
                      <PartyTag party={r.party} state={r.state} />
                      <span className="x-r">{main}</span><span className="x-r">{last}</span><Chev />
                    </button>
                  </li>
                );
              })}
          </ol>
        </div>
        <Footer note={`Returns are estimates from disclosed ranges: a simulated portfolio built from each member's disclosed buys and sells (amount-range midpoints), over the last ${p === "3M" ? "3 months" : "year"}, entering each trade on its ${entry === "disc" ? "disclosure date, the earliest a follower could copy it" : "trade date, as the member did"}. Best returns ranks members with at least 5 trades in the window who held something in it.`} />
      </div>
    </section>
  );
}
