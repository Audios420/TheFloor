"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import type { Trade } from "@/lib/types";
import { day, pct } from "@/lib/format";
import { G, ScrollTrigger, revealOnScroll, stag } from "@/lib/motion";
import { Chips, Footer, Skeleton, TopBar, TradeCard, useScrolled } from "../ui";
import { useNav, useOnShow } from "../nav";

const FILTERS = [
  { v: "all", label: "All" }, { v: "buy", label: "Buys" }, { v: "sell", label: "Sells" },
  { v: "senate", label: "Senate" }, { v: "house", label: "House" }, { v: "big", label: "Over $50K" },
  { v: "committee", label: "Committee sector" },
] as const;
type F = (typeof FILTERS)[number]["v"];

const SORTS = [
  { v: "new", label: "Newest disclosed" },
  { v: "traded", label: "Newest trade date" },
  { v: "size", label: "Largest trade" },
  { v: "gain", label: "Best % since disclosed" },
  { v: "loss", label: "Worst % since disclosed" },
  { v: "gain_trade", label: "Best % since trade" },
  { v: "loss_trade", label: "Worst % since trade" },
  { v: "active", label: "Member's number of trades" },
  { v: "roi", label: "Member's 1Y return (est.)" },
  { v: "late", label: "Slowest to disclose" },
] as const;
type S = (typeof SORTS)[number]["v"];
const SORT_KEY = "feed-sort";

/** The extra line a card shows for sorts whose stat isn't already on the card. */
function sortNote(sort: S, r: Trade): string | undefined {
  if (sort === "active") return r.member_trades ? `${r.member_trades.toLocaleString()} disclosed trades by this member` : undefined;
  if (sort === "roi") return r.member_ret !== null && r.member_ret !== undefined
    ? `Member's 1-year return ${pct(r.member_ret)} (estimate from disclosed ranges)`
    : "No 1-year return estimate for this member";
  return undefined;
}

export default function Feed() {
  const nav = useNav();
  const [f, setF] = useState<F>("all");
  const [sort, setSort] = useState<S>("new");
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

  // Remember the chosen sort on this device.
  useEffect(() => {
    const saved = localStorage.getItem(SORT_KEY);
    if (saved && SORTS.some((o) => o.v === saved)) setSort(saved as S);
  }, []);
  const changeSort = (v: S) => { setSort(v); try { localStorage.setItem(SORT_KEY, v); } catch {} };

  const load = useCallback(async (reset: boolean, offset: number) => {
    if (loading.current && !reset) return;
    loading.current = true;
    const id = ++reqId.current;
    try {
      const qs = new URLSearchParams({ f, sort, q: query, offset: String(offset) });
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
  }, [f, sort, query]);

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
          {status?.issues?.length > 0 && (
            <div className="x-flag" role="status" style={{ marginTop: 12 }}>
              <p>Data health</p>
              {status.issues.map((t: string) => <p key={t}>{t}</p>)}
            </div>
          )}
        </div>
        <input className="x-search" type="search" placeholder="Search member or ticker" aria-label="Search member or ticker"
          value={query} onChange={(e) => setQuery(e.target.value)} />
        <Chips options={FILTERS as any} value={f} onChange={(v) => setF(v as F)} label="Filter trades" />
        <div className="x-row" style={{ gap: 10, flexWrap: "wrap" }}>
          <label className="x-sort x-grow">
            <span>Sort by</span>
            <select value={sort} onChange={(e) => changeSort(e.target.value as S)}>
              {SORTS.map((o) => <option key={o.v} value={o.v}>{o.label}</option>)}
            </select>
          </label>
          <a className="x-btn" style={{ textDecoration: "none", display: "inline-flex", alignItems: "center" }} href={`/api/feed/export?f=${f}&sort=${sort}&q=${encodeURIComponent(query.trim())}`} download
            aria-label="Export these trades as a CSV file (up to 5,000)">Export CSV</a>
        </div>
        {err && <p className="x-err" role="alert">{err}</p>}
        <div className="x-h" style={{ gap: 10 }} ref={list}>
          {rows === null ? <Skeleton kind="card" n={4} /> :
            rows.length ? rows.map((r) => <TradeCard key={r.id} r={r} note={sortNote(sort, r)} />) :
            <p className="x-empty">{status && !status.trades ? "No disclosures yet. The first sync is still running." : "No trades match."}</p>}
        </div>
        {more && <div ref={sentinel} className="x-more"><button className="x-btn" onClick={() => load(false, next)}>Load more</button></div>}
        <Footer note={status ? `${(status.trades || 0).toLocaleString()} trades from ${(status.filings || 0).toLocaleString()} filings. ${status.scanned_trades ? `${status.scanned_trades.toLocaleString()} trades read by OCR from ${status.scanned} scanned paper filings (tagged "Scanned"); ` : ""}${status.paper || 0} scanned filings unreadable or empty. "% since trade" and "% since disclosed" use adjusted daily closes.${status.last_ok ? ` Last sync ${new Date(status.last_ok).toLocaleString()}.` : ""}${status.backup ? ` Last backup ${new Date(status.backup.at).toLocaleDateString()}.` : ""}${status.version ? ` Version ${status.version}.` : ""}` : undefined} />
      </div>
    </section>
  );
}
