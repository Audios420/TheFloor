"use client";
// Buy and Sell on a stock page, with pretend money in the user's own paper accounts (lib/paper.ts). The confirm sheet
// shows the price the server would fill at now, its time and source, and the total; the server fetches the price
// again when it fills, and never takes one from this page. Nothing here reaches a brokerage.
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/lib/api";
import { ApiError } from "@/lib/errorsCore";
import { forget } from "@/components/v2/data";
import { Sheet } from "@/components/v2/ui";
import { copyShares, partShares } from "@/lib/paperCore";

interface Acct { id: number; name: string; cash: number }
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
/** A share price: four decimals under $1, where paper orders fill in hundredths of a cent. */
export const usdPrice = (n: number) => (n < 1 ? "$" + n.toFixed(4) : usd(n));
export const since = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
const when = (iso: string) => new Date(iso).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) + " ET";
const BUY_PARTS = [[0.1, "10% of cash"], [0.25, "25%"], [0.5, "50%"], [1, "Max"]] as const;
const SELL_PARTS = [[0.25, "25%"], [0.5, "50%"], [1, "All"]] as const;
const REFRESH_MS = 60_000;
/** No answer, or the site failing midway: the order may or may not have filled. */
const unsure = (x: unknown) => x instanceof ApiError && (!x.status || x.status >= 500);
const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36));

export default function PaperTrade({ ticker }: { ticker: string }) {
  const [open, setOpen] = useState<null | "buy" | "sell">(null);
  const [from, setFrom] = useState<number | null>(null);
  const [acct, setAcct] = useState<number | null>(null);
  // A "Copy trade" link from a member's trade opens the sheet prefilled: /s/MSFT?paper=buy&from=123.
  // Buy and Sell on an account's holding add the account: /s/MSFT?paper=sell&acct=4.
  useEffect(() => {
    const u = new URL(window.location.href);
    const side = u.searchParams.get("paper");
    if (side === "buy" || side === "sell") {
      setFrom(Number(u.searchParams.get("from")) || null);
      setAcct(Number(u.searchParams.get("acct")) || null);
      setOpen(side);
    }
  }, []);
  return (
    <>
      <div className="v-card v-panel v-paper">
        <div className="v-panel__head"><h2>Paper trade</h2><Link href="/paper" className="v-muted">Your accounts ›</Link></div>
        <p className="v-note" style={{ margin: "0 0 10px" }}>Practice with pretend money. Nothing is sent to a broker.</p>
        <div className="v-row" style={{ marginTop: 0 }}>
          <button type="button" className="v-btn v-btn--gold" onClick={() => { setFrom(null); setOpen("buy"); }}>Buy</button>
          <button type="button" className="v-btn" onClick={() => { setFrom(null); setOpen("sell"); }}>Sell</button>
        </div>
      </div>
      {open && <OrderSheet ticker={ticker} side0={open} from0={from} acct0={acct} onClose={() => {
        setOpen(null);
        const u = new URL(window.location.href);
        if (u.searchParams.has("paper")) { u.searchParams.delete("paper"); u.searchParams.delete("from"); u.searchParams.delete("acct"); history.replaceState(null, "", u.pathname + u.search); }
      }} />}
    </>
  );
}

function OrderSheet({ ticker, side0, from0, acct0, onClose }: { ticker: string; side0: "buy" | "sell"; from0: number | null; acct0: number | null; onClose: () => void }) {
  const [side, setSide] = useState(side0);
  const [accts, setAccts] = useState<Acct[] | null>(null);
  const [acct, setAcct] = useState<number | null>(acct0);
  const [from, setFrom] = useState(from0);
  const typed = useRef(false); // the person set the shares, so a suggestion no longer replaces them
  const [q, setQ] = useState<Quote | null>(null);
  const [shares, setShares] = useState("1");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState<string>("");
  const [key, setKey] = useState(newKey);
  const [cash0, setCash0] = useState("100000");

  const quote = (f: number | null) => api<Quote>(`/api/paper/quote?ticker=${encodeURIComponent(ticker)}${f ? `&from=${f}` : ""}`);
  const suggest = (qq: Quote | null, list: Acct[], id: number | null) => {
    if (typed.current || !qq?.trade || !qq.fill.ok || !id) return;
    setShares(String(copyShares(qq.trade.amount_low, qq.trade.amount_high, qq.fill.price, list.find((x) => x.id === id)?.cash ?? 0)));
  };
  const load = async (f = from) => {
    setErr("");
    try {
      const [a, qq] = await Promise.all([
        api<{ accounts: Acct[] }>("/api/paper?brief=1"),
        quote(f),
      ]);
      setAccts(a.accounts);
      setQ(qq);
      const first = a.accounts.find((x) => x.id === acct)?.id ?? a.accounts[0]?.id ?? null;
      setAcct(first);
      suggest(qq, a.accounts, first);
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // While the sheet is open its price keeps up; a failed refresh leaves the last one, and the order checks its own anyway.
  const refresh = () => quote(from).then(setQ).catch(() => {});
  useEffect(() => {
    if (done) return;
    const t = setInterval(() => { if (!document.hidden) refresh(); }, REFRESH_MS);
    return () => clearInterval(t);
  }, [from, done]); // eslint-disable-line react-hooks/exhaustive-deps

  const n = Number(shares);
  const valid = Number.isInteger(n) && n >= 1 && n <= 1_000_000;
  const price = q?.fill.ok ? q.fill.price : null;
  const total = price !== null && valid ? Math.round(n * price * 100) / 100 : null;
  const a = accts?.find((x) => x.id === acct) || null;
  const held = useMemo(() => Number(q?.held.find((h) => h.account_id === acct)?.shares || 0), [q, acct]);
  const parts = side === "buy" ? BUY_PARTS : SELL_PARTS;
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
      const send = () => api<{ order: { shares: number; price: number; amount: number; price_at: string | null; side: string; note: string; cash: number; gain: number | null } }>(
        `/api/paper/${acct}/orders`, { json: { ticker, side, shares: n, client_key: key, from_trade: side === q?.trade?.type ? from : null } });
      // No answer at all (a phone losing signal): the order may have filled, so ask again. The key keeps it to one fill.
      const r = await send().catch(async (x) => {
        if (!unsure(x)) throw x;
        await new Promise((ok) => setTimeout(ok, 1500));
        return send();
      });
      const o = r.order;
      const made = o.gain === null ? "" : o.gain >= 0 ? ` That sale made ${usd(o.gain)}.` : ` That sale lost ${usd(-o.gain)}.`;
      setDone(`${o.side === "buy" ? "Bought" : "Sold"} ${o.shares} ${ticker} at ${usdPrice(o.price)} for ${usd(o.amount)}.${made} ${o.note} Cash left: ${usd(o.cash)}.`);
      setKey(newKey());
      forget("/api/paper");
    } catch (x) {
      // Refused by the site: nothing changed, so show the price it would get now. No answer: leave the sheet as it is,
      // since tapping Confirm again tells whether the order went through and never fills it twice.
      if (!unsure(x)) { setErr((x as Error).message); refresh(); }
      else setErr(`${(x as Error).message} The order may have gone through. Tap Confirm again to check; it won't be placed twice.`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet label={`Paper ${side} ${ticker}`} onClose={onClose}>
        <div className="v-panel__head"><h2>Paper {side} {ticker}</h2><button type="button" className="v-btn" onClick={onClose}>Close</button></div>
        {err && <p className="v-err" role="alert">{err}</p>}
        {done ? (
          <>
            <p role="status" style={{ fontSize: 14, color: "var(--text)" }}>{done}</p>
            <div className="v-row" style={{ marginTop: 0 }}>
              <Link href={`/paper/${acct}`} className="v-btn v-btn--gold">See the account</Link>
              <button type="button" className="v-btn" onClick={() => { setDone(""); setAccts(null); setQ(null); setFrom(null); typed.current = false; setShares("1"); load(null); }}>Another order</button>
            </div>
          </>
        ) : accts === null ? (err ? <button type="button" className="v-btn" onClick={() => load()}>Try again</button> : <p>Loading…</p>) : !accts.length ? (
          <form className="v-form" onSubmit={openAccount} style={{ padding: 0 }}>
            <p>Open a paper account first. You can open more and rename them on the paper trading page.</p>
            <label className="v-field">Starting cash ($)
              <input className="v-input" type="number" min={1000} step={1000} value={cash0} onChange={(e) => setCash0(e.target.value)} required /></label>
            <button className="v-btn v-btn--gold" disabled={busy}>{busy ? "Opening…" : "Open account"}</button>
          </form>
        ) : (
          <>
            {q?.trade && side === q.trade.type && <p>Copying {q.trade.full_name}'s {q.trade.type} ({q.trade.trade_date}). The shares are the middle of their disclosed range at today's price; change them as you like.</p>}
            <div className="v-seg" role="group" aria-label="Buy or sell">
              {(["buy", "sell"] as const).map((s) => <button key={s} type="button" className={side === s ? "is-on" : undefined} aria-pressed={side === s} onClick={() => setSide(s)}>{s === "buy" ? "Buy" : "Sell"}</button>)}
            </div>
            {accts.length > 1 && (
              <label className="v-field">Account
                <select className="v-input" value={acct ?? ""} onChange={(e) => { const id = Number(e.target.value); setAcct(id); suggest(q, accts, id); }}>
                  {accts.map((x) => <option key={x.id} value={x.id}>{x.name} · {usd(x.cash)} cash</option>)}
                </select></label>
            )}
            <label className="v-field">Shares
              <input className="v-input" type="number" inputMode="numeric" min={1} step={1} value={shares} onChange={(e) => { typed.current = true; setShares(e.target.value); }} /></label>
            <div className="v-row v-paper__parts" role="group" aria-label={side === "buy" ? "Shares for a part of the cash" : "A part of the shares held"}>
              {parts.map(([part, label]) => {
                const k = partShares(side, part, price, a?.cash ?? 0, held);
                return <button key={label} type="button" className="v-btn" disabled={!k} onClick={() => { typed.current = true; setShares(String(k)); }}>{label}</button>;
              })}
            </div>
            {q && !q.fill.ok ? <p className="v-err">{q.fill.error}</p> : q && q.fill.ok && (
              <div className="v-paper__sum">
                <div><span>Price</span><b>{usdPrice(q.fill.price)}</b></div>
                <div><span>As of</span><b>{when(q.fill.as_of)}</b></div>
                <div><span>Source</span><b>{SOURCE_NAME[q.source || ""] || q.source}</b></div>
                <div><span>Total</span><b>{total !== null ? usd(total) : "–"}</b></div>
                <div><span>{side === "buy" ? "Cash" : "You hold"}</span><b>{side === "buy" ? (a ? usd(a.cash) : "–") : `${held} shares`}</b></div>
              </div>
            )}
            {q?.fill.ok && <p>{q.session === "regular" ? "This is the latest price." : "The market is closed, so the order fills now at the last price from before the close."} The server checks the price again when you confirm, so it can differ slightly.</p>}
            {short && <p className="v-err">{short}</p>}
            <button type="button" className="v-btn v-btn--gold" disabled={busy || !q?.fill.ok || !valid || !!short || !acct} onClick={confirm}>
              {busy ? "Placing…" : `Confirm ${side} of ${valid ? n : "?"} ${ticker}${total !== null ? ` for ${usd(total)}` : ""}`}</button>
          </>
        )}
    </Sheet>
  );
}
