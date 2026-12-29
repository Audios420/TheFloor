"use client";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { api } from "@/lib/api";
import { fromFailure, type ApiError } from "@/lib/errorsCore";
import { usePageTitle } from "@/components/v2/data";
import TradeCard, { type V2Trade } from "@/components/v2/TradeCard";
import { Footer, LoadError, Sheet, Skeleton } from "@/components/v2/ui";
import { FLAGS_NOTE } from "@/components/v2/flags";
import { LiveBar, toTop, useMarks, usePulse } from "@/components/v2/live";

const FILTERS = [
  { v: "all", label: "All" }, { v: "buy", label: "Buys" }, { v: "sell", label: "Sells" }, { v: "senate", label: "Senate" },
  { v: "house", label: "House" }, { v: "big", label: "Over $50K" }, { v: "committee", label: "Committee sector" },
  { v: "family", label: "Spouse or family" }, { v: "flagged", label: "Flagged timing" },
];
const SORTS = [
  { v: "new", label: "Newest disclosed" }, { v: "score", label: "Highest Floor Score" }, { v: "gain", label: "Best since disclosed" },
  { v: "loss", label: "Worst since disclosed" }, { v: "size", label: "Largest" }, { v: "traded", label: "Newest trade date" }, { v: "late", label: "Slowest to disclose" },
];
const label = (list: { v: string; label: string }[], v: string) => list.find((o) => o.v === v)?.label || v;

function Trades() {
  usePageTitle("Trades");
  const sp = useSearchParams();
  const [f, setF] = useState(sp.get("f") || "all");
  const [sort, setSort] = useState(sp.get("sort") || "new");
  const [query, setQuery] = useState(sp.get("q") || "");
  const [rows, setRows] = useState<V2Trade[] | null>(null);
  const [more, setMore] = useState(false);
  const [next, setNext] = useState(0);
  const [err, setErr] = useState<ApiError | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [sheet, setSheet] = useState(false);
  const req = useRef(0);
  const choices = (
    <>
      <h2>Show</h2>
      <div className="v-opts" role="group" aria-label="Show">{FILTERS.map((o) => <button key={o.v} type="button" className={`v-opt${f === o.v ? " is-on" : ""}`} aria-pressed={f === o.v} onClick={() => setF(o.v)}>{o.label}</button>)}</div>
      <h2>Sort by</h2>
      <div className="v-opts" role="group" aria-label="Sort by">{SORTS.map((o) => <button key={o.v} type="button" className={`v-opt${sort === o.v ? " is-on" : ""}`} aria-pressed={sort === o.v} onClick={() => setSort(o.v)}>{o.label}</button>)}</div>
      <p>&quot;Since disclosed&quot; is what you could have earned buying on the day the trade became public. Estimates from disclosed ranges.</p>
    </>
  );

  const load = useCallback(async (offset: number): Promise<V2Trade[] | null> => {
    const id = ++req.current;
    try {
      const qs = new URLSearchParams({ f, sort, q: query.trim(), offset: String(offset) });
      const d = await api<{ trades: V2Trade[]; more: boolean; next: number; note?: string | null }>("/api/v2/trades?" + qs);
      if (id !== req.current) return null;
      if (!offset) setNote(d.note || null);
      setRows((prev) => (offset ? [...(prev || []), ...d.trades] : d.trades));
      setMore(d.more); setNext(d.next); setErr(null);
      return d.trades;
    } catch (e) { if (id === req.current) setErr(fromFailure(e)); return null; }
  }, [f, sort, query]);

  // New trades wait behind a pill; the list changes only when it's tapped, then the new cards are marked.
  const live = usePulse();
  const fresh = useMarks<number>();
  const showNew = async () => {
    const before = (rows || []).map((t) => t.id), floor = live.baseId ?? Infinity;
    const got = await load(0);
    if (got) { fresh.mark(before, got.map((t) => t.id).filter((id) => id > floor)); toTop(); }
  };

  useEffect(() => {
    const t = setTimeout(() => { setRows(null); load(0); }, query ? 250 : 0);
    // Keep the address in step so a refresh or a shared link shows the same list.
    const qs = new URLSearchParams();
    if (f !== "all") qs.set("f", f);
    if (sort !== "new") qs.set("sort", sort);
    if (query.trim()) qs.set("q", query.trim());
    window.history.replaceState(null, "", "/trades" + (qs.toString() ? "?" + qs : ""));
    return () => clearTimeout(t);
  }, [f, sort, query, load]);

  return (
    <>
      {/* A fixed-height rail above the title, so what it shows never moves the list. */}
      <LiveBar live={live} onShow={showNew} />
      <header className="v-head">
        <p className="v-eyebrow">Every disclosure</p>
        <h1 className="v-title">Trades</h1>
      </header>
      <div className="v-side">
      {/* On a computer the choices stay open beside the list; on a phone they're behind "Filter and sort". */}
      <aside className="v-card v-filters v-broad" aria-label="Filter and sort">{choices}</aside>
      <div>
      <input className="v-search" type="search" placeholder="Search member, ticker or company" aria-label="Search member, ticker or company"
        value={query} onChange={(e) => setQuery(e.target.value)} />
      <div className="v-row">
        <button type="button" className="v-btn v-narrow" onClick={() => setSheet(true)} aria-haspopup="dialog">Filter and sort</button>
        <span className="v-chip v-chip--plain v-narrow">{label(FILTERS, f)}</span>
        <span className="v-chip v-chip--plain v-narrow">{label(SORTS, sort)}</span>
        {/* The same list as a spreadsheet (up to 5,000 rows). Highest Floor Score isn't a CSV order, so that one downloads newest first. */}
        <a className="v-btn" style={{ marginLeft: "auto" }} download aria-label="Download this list as CSV"
          href={"/api/feed/export?" + new URLSearchParams({ f, sort: sort === "score" ? "new" : sort, q: query.trim() })}>CSV</a>
      </div>
      <LoadError of={[{ data: rows, error: err, reload: () => load(rows ? next : 0) }]} old="Couldn't load more trades." />
      <p className="sr-only" role="status">{rows === null ? "" : `${rows.length}${more ? " or more" : ""} ${rows.length === 1 ? "trade" : "trades"}, sorted by ${label(SORTS, sort).toLowerCase()}`}</p>
      {note && rows !== null && <p className="v-card v-gap" role="status">{note}</p>}
      <div className="v-stack">
        {rows === null ? !err && <Skeleton n={4} /> : rows.length ? rows.map((t) => <TradeCard key={t.id} t={t} className={fresh.is(t.id) ? "v-new" : undefined} />) : !note && (
          <div className="v-empty">
            <p>No trades match{query.trim() ? ` "${query.trim()}"` : ""}{f === "all" ? "" : ` under ${label(FILTERS, f)}`}.</p>
            {(f !== "all" || query) && <div className="v-fail__acts" style={{ justifyContent: "center" }}><button type="button" className="v-btn" onClick={() => { setF("all"); setQuery(""); }}>Show all trades</button></div>}
          </div>
        )}
      </div>
      {more && <div className="v-row" style={{ justifyContent: "center" }}><button type="button" className="v-btn" onClick={() => load(next)}>Load more</button></div>}
      </div>
      </div>
      <Footer note={sort === "score" ? "Highest Floor Score lists buys disclosed in the last 60 days." : f === "flagged" ? FLAGS_NOTE : undefined} />
      {sheet && (
        <Sheet label="Filter and sort" onClose={() => setSheet(false)}>
          {choices}
          <button type="button" className="v-btn v-btn--gold" onClick={() => setSheet(false)}>Done</button>
        </Sheet>
      )}
    </>
  );
}

export default function TradesPage() {
  return <Suspense fallback={<div className="v-stack"><Skeleton n={4} /></div>}><Trades /></Suspense>;
}
