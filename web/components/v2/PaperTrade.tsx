"use client";
// Buy and Sell on a stock page, with pretend money in the user's own paper accounts (lib/paper.ts). The confirm sheet
// shows the price the server would fill at now, its time and source, and the total; the server fetches the price
// again when it fills, and never takes one from this page. Nothing here reaches a brokerage.
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { api } from "@/lib/api";
import { forget } from "@/components/v2/data";
import { copyShares } from "@/lib/paperCore";

interface Acct { id: number; name: string; cash: number; value: number }
interface Quote {
  fill: { ok: true; price: number; as_of: string; note: string } | { ok: false; error: string };
  source: string | null; session: string | null; held: { account_id: number; shares: number }[];
  trade: { id: number; amount_low: number | null; amount_high: number | null; type: string; trade_date: string | null; full_name: string } | null;
}

export const SOURCE_NAME: Record<string, string> = {
  alpaca_sip: "Alpaca, all US exchanges, about 15 minutes behind",
  alpaca_iex: "Alpaca, IEX exchange only",
  yahoo: "Yahoo Finance, up to about 15 minutes behind",
};
export interface PaperAcct { id: number; name: string; starting_cash: number; cash: number; started_at: string; holdings_value: number; value: number; ret_pct: number; spy_ret_pct: number | null; positions: number }
export const usd = (n: number) => "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const since = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
const when = (iso: string) => new Date(iso).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) + " ET";
const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36));

export default function PaperTrade({ ticker }: { ticker: string }) {
  const [open, setOpen] = useState<null | "buy" | "sell">(null);
  const [from, setFrom] = useState<number | null>(null);
  // A "Copy trade" link from a member's trade opens the sheet prefilled: /s/MSFT?paper=buy&from=123.
  useEffect(() => {
    const u = new URL(window.location.href);
    const side = u.searchParams.get("paper");
    if (side === "buy" || side === "sell") {
      setFrom(Number(u.searchParams.get("from")) || null);
      setOpen(side);
    }
  }, []);
  return (
    <>
      <div className="v-card v-panel v-paper">
        <div className="v-panel__head"><h3>Paper trade</h3><Link href="/paper" className="v-muted">Your accounts ›</Link></div>
        <p className="v-note" style={{ margin: "0 0 10px" }}>Practice with pretend money. Nothing is sent to a broker.</p>
        <div className="v-row" style={{ marginTop: 0 }}>
          <button type="button" className="v-btn v-btn--gold" onClick={() => { setFrom(null); setOpen("buy"); }}>Buy</button>
          <button type="button" className="v-btn" onClick={() => { setFrom(null); setOpen("sell"); }}>Sell</button>
        </div>
      </div>
      {open && <Sheet ticker={ticker} side0={open} from={from} onClose={() => {
        setOpen(null);
        const u = new URL(window.location.href);
        if (u.searchParams.has("paper")) { u.searchParams.delete("paper"); u.searchParams.delete("from"); history.replaceState(null, "", u.pathname + u.search); }
      }} />}
    </>
  );
}

function Sheet({ ticker, side0, from, onClose }: { ticker: string; side0: "buy" | "sell"; from: number | null; onClose: () => void }) {
  const [side, setSide] = useState(side0);
  const [accts, setAccts] = useState<Acct[] | null>(null);
  const [acct, setAcct] = useState<number | null>(null);
  const [q, setQ] = useState<Quote | null>(null);
  const [shares, setShares] = useState("1");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState<string>("");
  const [key, setKey] = useState(newKey);
  const [cash0, setCash0] = useState("100000");

  const load = async () => {
    setErr("");
    try {
      const [a, qq] = await Promise.all([
        api<{ accounts: Acct[] }>("/api/paper"),
        api<Quote>(`/api/paper/quote?ticker=${encodeURIComponent(ticker)}${from ? `&from=${from}` : ""}`),
      ]);
      setAccts(a.accounts);
      setQ(qq);
      const first = acct ?? a.accounts[0]?.id ?? null;
      setAcct(first);
      if (qq.trade && qq.fill.ok && first) {
        const c = a.accounts.find((x) => x.id === first)?.cash ?? 0;
        setShares(String(copyShares(qq.trade.amount_low, qq.trade.amount_high, qq.fill.price, c)));
      }
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const n = Number(shares);
  const valid = Number.isInteger(n) && n >= 1 && n <= 1_000_000;
  const price = q?.fill.ok ? q.fill.price : null;
  const total = price !== null && valid ? Math.round(n * price * 100) / 100 : null;
  const a = accts?.find((x) => x.id === acct) || null;
  const held = useMemo(() => Number(q?.held.find((h) => h.account_id === acct)?.shares || 0), [q, acct]);
  const short = side === "buy" ? (a && total !== null && total > a.cash ? "That's more than the account's cash." : "") : (valid && n > held ? (held ? `The account holds ${held} shares.` : `The account holds no ${ticker}.`) : "");

  async function openAccount(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr("");
    try {
      const r = await api<{ id: number }>("/api/paper", { json: { name: "My paper account", starting_cash: cash0 } });
      forget("/api/paper");
      setAcct(r.id);
      await load();
    } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  }

  async function confirm() {
    if (!acct || busy) return;
    setBusy(true); setErr("");
    try {
      const r = await api<{ order: { shares: number; price: number; amount: number; price_at: string | null; note: string; cash: number } }>(
        `/api/paper/${acct}/orders`, { json: { ticker, side, shares: n, client_key: key, from_trade: from } });
      const o = r.order;
      setDone(`${side === "buy" ? "Bought" : "Sold"} ${o.shares} ${ticker} at ${usd(o.price)} for ${usd(o.amount)}. ${o.note} Cash left: ${usd(o.cash)}.`);
      setKey(newKey());
      forget("/api/paper");
    } catch (x) {
      setErr((x as Error).message);
      // A refused order made no change, so the same confirm can be tried again with a fresh price.
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="v-sheet" role="dialog" aria-modal="true" aria-label={`Paper ${side} ${ticker}`} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="v-sheet__panel">
        <div className="v-panel__head"><h3>Paper {side} {ticker}</h3><button type="button" className="v-btn" onClick={onClose}>Close</button></div>
        {err && <p className="v-err" role="alert">{err}</p>}
        {done ? (
          <>
            <p role="status" style={{ fontSize: 14, color: "var(--text)" }}>{done}</p>
            <div className="v-row" style={{ marginTop: 0 }}>
              <Link href={`/paper/${acct}`} className="v-btn v-btn--gold">See the account</Link>
              <button type="button" className="v-btn" onClick={() => { setDone(""); load(); }}>Another order</button>
            </div>
          </>
        ) : accts === null ? <p>Loading…</p> : !accts.length ? (
          <form className="v-form" onSubmit={openAccount} style={{ padding: 0 }}>
            <p>Open a paper account first. You can open more and rename them on the paper trading page.</p>
            <label className="v-field">Starting cash ($)
              <input className="v-input" type="number" min={1000} step={1000} value={cash0} onChange={(e) => setCash0(e.target.value)} required /></label>
            <button className="v-btn v-btn--gold" disabled={busy}>{busy ? "Opening…" : "Open account"}</button>
          </form>
        ) : (
          <>
            {q?.trade && <p>Copying {q.trade.full_name}'s {q.trade.type} ({q.trade.trade_date}). The shares are the middle of their disclosed range at today's price; change them as you like.</p>}
            <div className="v-seg" role="group" aria-label="Buy or sell">
              {(["buy", "sell"] as const).map((s) => <button key={s} type="button" className={side === s ? "is-on" : undefined} aria-pressed={side === s} onClick={() => setSide(s)}>{s === "buy" ? "Buy" : "Sell"}</button>)}
            </div>
            {accts.length > 1 && (
              <label className="v-field">Account
                <select className="v-input" value={acct ?? ""} onChange={(e) => setAcct(Number(e.target.value))}>
                  {accts.map((x) => <option key={x.id} value={x.id}>{x.name} · {usd(x.cash)} cash</option>)}
                </select></label>
            )}
            <label className="v-field">Shares
              <input className="v-input" type="number" inputMode="numeric" min={1} step={1} value={shares} onChange={(e) => setShares(e.target.value)} /></label>
            {q && !q.fill.ok ? <p className="v-err">{q.fill.error}</p> : q && q.fill.ok && (
              <div className="v-paper__sum">
                <div><span>Price</span><b>{usd(q.fill.price)}</b></div>
                <div><span>As of</span><b>{when(q.fill.as_of)}</b></div>
                <div><span>Source</span><b>{SOURCE_NAME[q.source || ""] || q.source}</b></div>
                <div><span>Total</span><b>{total !== null ? usd(total) : "–"}</b></div>
                <div><span>{side === "buy" ? "Cash" : "You hold"}</span><b>{side === "buy" ? (a ? usd(a.cash) : "–") : `${held} shares`}</b></div>
              </div>
            )}
            {q?.fill.ok && <p>{q.fill.note} The order fills at the price the server finds when you confirm, which can differ slightly from this one.</p>}
            {short && <p className="v-err">{short}</p>}
            <button type="button" className="v-btn v-btn--gold" disabled={busy || !q?.fill.ok || !valid || !!short || !acct} onClick={confirm}>
              {busy ? "Placing…" : `Confirm ${side} of ${valid ? n : "?"} ${ticker}${total !== null ? ` for ${usd(total)}` : ""}`}</button>
          </>
        )}
      </div>
    </div>
  );
}
