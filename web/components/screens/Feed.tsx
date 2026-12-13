"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import type { Trade } from "@/lib/types";
import { day } from "@/lib/format";
import { G, ScrollTrigger, revealOnScroll, stag } from "@/lib/motion";
import { Chips, Footer, Skeleton, TopBar, TradeCard, useScrolled } from "../ui";
import { useNav, useOnShow } from "../nav";

const FILTERS = [
  { v: "all", label: "All" }, { v: "buy", label: "Buys" }, { v: "sell", label: "Sells" },
  { v: "senate", label: "Senate" }, { v: "house", label: "House" }, { v: "big", label: "Over $50K" },
] as const;
type F = (typeof FILTERS)[number]["v"];

export default function Feed() {
  const nav = useNav();
  const [f, setF] = useState<F>("all");
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<Trade[] | null>(null);
  const [more, setMore] = useState(false);
  const [next, setNext] = useState(0);
  const [err, setErr] = useState("");
  const [status, setStatus] = useState<any>(null);
  const list = useRef<HTMLDivElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const loading = useRef(false);
  const appendedFrom = useRef(0);
  const reqId = useRef(0);
  useScrolled("feed");

  const load = useCallback(async (reset: boolean, offset: number) => {
    if (loading.current && !reset) return;
    loading.current = true;
    const id = ++reqId.current;
    try {
      const qs = new URLSearchParams({ f, q: query, offset: String(offset) });
      const d = await api<{ trades: Trade[]; more: boolean; next: number }>("/api/feed?" + qs);
      if (id !== reqId.current) return;
      setErr("");
      setRows((prev) => {
        appendedFrom.current = reset ? 0 : (prev?.length || 0);
        return reset ? d.trades : [...(prev || []), ...d.trades];
      });
      setMore(d.more);
      setNext(d.next);
    } catch (e) {
      if (id === reqId.current) setErr(String((e as Error).message));
    } finally {
      if (id === reqId.current) loading.current = false;
    }
  }, [f, query]);

  // Debounced reload when the filter or search changes.
  useEffect(() => {
    const t = setTimeout(() => load(true, 0), query ? 250 : 0);
    return () => clearTimeout(t);
  }, [load, query]);

  useEffect(() => { api("/api/status").then(setStatus).catch(() => {}); }, []);

  // First page rises in with a stagger (after the splash); later pages reveal as they scroll into view.
  useEffect(() => {
    if (!rows || !list.current) return;
    const kids = Array.from(list.current.children);
    if (appendedFrom.current === 0) {
      if (nav.ready) stag(kids.slice(0, 8));
      return;
    }
    return revealOnScroll(kids.slice(appendedFrom.current), document.getElementById("feed"));
  }, [rows]); // eslint-disable-line

  // Infinite scroll: ScrollTrigger watches a sentinel at the end of the list.
  useEffect(() => {
    if (!more || !sentinel.current) return;
    const scroller = document.getElementById("feed");
    G(); // registers the plugin
    const st = ScrollTrigger.create({ trigger: sentinel.current, scroller, start: "top bottom+=300", onEnter: () => load(false, next) });
    return () => st.kill();
  }, [more, next, load]);

  useOnShow("feed", () => { if (list.current) stag(Array.from(list.current.children).slice(0, 8)); });

  return (
    <section className="x-screen is-active" id="feed" data-title="Feed" aria-label="Feed">
      <TopBar title="Floor Report" brand />
      <div className="x-body">
        <div className="x-h">
          <div className="x-row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: "8px 12px" }}>
            <h1 className="x-title">Latest disclosures</h1>
            {status?.latest && <span className="x-note" role="note">Updated {day(status.latest)}</span>}
          </div>
          <p>Public STOCK Act disclosures. Members must report within 45 days, so every trade shows both the trade date and the disclosure date.</p>
        </div>
        <input className="x-search" type="search" placeholder="Search member or ticker" aria-label="Search member or ticker"
          value={query} onChange={(e) => setQuery(e.target.value)} />
        <Chips options={FILTERS as any} value={f} onChange={(v) => setF(v as F)} label="Filter trades" />
        {err && <p className="x-err" role="alert">{err}</p>}
        <div className="x-h" style={{ gap: 10 }} ref={list}>
          {rows === null ? <Skeleton kind="card" n={4} /> :
            rows.length ? rows.map((r) => <TradeCard key={r.id} r={r} />) :
            <p className="x-empty">{status && !status.trades ? "No disclosures yet. The first sync is still running." : "No trades match."}</p>}
        </div>
        {more && <div ref={sentinel} className="x-more"><button className="x-btn" onClick={() => load(false, next)}>Load more</button></div>}
        <Footer note={status ? `${(status.trades || 0).toLocaleString()} trades from ${(status.filings || 0).toLocaleString()} filings. ${status.scanned_trades ? `${status.scanned_trades.toLocaleString()} trades read by OCR from ${status.scanned} scanned paper filings (tagged "Scanned"); ` : ""}${status.paper || 0} scanned filings unreadable or empty. "% since trade" uses adjusted daily closes.` : undefined} />
      </div>
    </section>
  );
}
