"use client";
// One paper account: value against the S&P 500, holdings, orders, splits and dividends, and rename, reset or delete.
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { api } from "@/lib/api";
import { forget, useAction, useData, usePageTitle } from "@/components/v2/data";
import { SOURCE_NAME, since, usd, type PaperAcct } from "@/components/v2/PaperTrade";
import { ErrorLine, Footer, LoadError, Section, Skeleton } from "@/components/v2/ui";
import { money, pct } from "@/lib/format";

interface Holding { ticker: string; name: string | null; shares: number; cost: number; price: number | null; price_at: string | null; value: number | null; gain: number | null; gain_pct: number | null }
interface Order { id: number; ticker: string; side: "buy" | "sell"; shares: number; price: number; amount: number; price_at: string | null; price_source: string; session: string | null; created_at: string; copied_from: string | null; copied_slug: string | null }
interface Ev { ticker: string; kind: "split" | "dividend"; d: string; ratio: number | null; per_share: number | null; shares: number; cash: number | null }
interface Detail { account: PaperAcct & { holdings: Holding[] }; orders: Order[]; events: Ev[] }

const at = (iso: string) => new Date(iso).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) + " ET";

export default function PaperAccountPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const d = useData<Detail>(`/api/paper/${id}`);
  const { busy, error: actErr, run } = useAction();
  const act = (fn: () => Promise<unknown>) => run(async () => { await fn(); forget("/api/paper"); d.reload(); });
  const a = d.data?.account;
  usePageTitle(a?.name || "Paper account");
  const rename = () => {
    const name = window.prompt("New name for this account", a?.name || "");
    if (name !== null && name.trim()) act(() => api(`/api/paper/${id}`, { method: "PATCH", json: { name } }));
  };
  const reset = () => {
    const cash = window.prompt(`Start this account over? Its holdings, orders and dividends are cleared. Starting cash ($):`, String(a?.starting_cash || 100000));
    if (cash !== null) act(() => api(`/api/paper/${id}`, { method: "PATCH", json: { reset: true, starting_cash: cash } }));
  };
  const remove = () => {
    if (!window.confirm(`Delete ${a?.name}? Its holdings and history go too.`)) return;
    run(async () => { await api(`/api/paper/${id}`, { method: "DELETE" }); forget("/api/paper"); router.push("/paper"); });
  };
  const beat = a && a.spy_ret_pct !== null ? a.ret_pct - a.spy_ret_pct : null;
  return (
    <>
      <div className="v-row" style={{ marginTop: 0 }}><Link href="/paper" className="v-back">‹ Paper trading</Link></div>
      <ErrorLine error={actErr} />
      <LoadError page of={[d]} links={[{ href: "/paper", label: "Your accounts" }]} />
      {!a ? !d.error && <div className="v-stack"><Skeleton n={2} h={120} /></div> : (
        <>
          <header className="v-head">
            <p className="v-eyebrow">Since {since(a.started_at)} · started with {usd(a.starting_cash)}</p>
            <h1 className="v-title">{a.name}</h1>
          </header>
          <div className="v-tiles v-tiles--3">
            <div className="v-card v-tile"><b>{money(a.value)}</b><small>Value now</small></div>
            <div className="v-card v-tile"><b className={a.ret_pct >= 0 ? "up" : "down"}>{pct(a.ret_pct)}</b><small>Your return</small></div>
            <div className="v-card v-tile"><b className={(a.spy_ret_pct ?? 0) >= 0 ? "up" : "down"}>{pct(a.spy_ret_pct)}</b><small>S&P 500 (SPY)</small></div>
          </div>
          {beat !== null && <p className="v-note" style={{ margin: "8px 20px 0" }}>{Math.abs(beat) < 0.05 ? "Even with the S&P 500 since the account started." : `${beat > 0 ? "Ahead of" : "Behind"} the S&P 500 by ${Math.abs(beat).toFixed(1)} points since the account started.`} Cash: {usd(a.cash)}.</p>}
          <div className="v-two">
          <Section title="Holdings">
            <div className="v-list">
              {a.holdings.length ? a.holdings.map((h) => (
                <Link key={h.ticker} href={`/s/${h.ticker}`} className="v-card v-li">
                  <div className="v-li__main"><b style={{ fontFamily: "var(--mono)" }}>{h.ticker}</b>
                    <small>{h.shares} {h.shares === 1 ? "share" : "shares"} · paid {usd(h.cost)}{h.price !== null ? ` · ${usd(h.price)} now` : " · no price now"}</small></div>
                  <div className="v-li__end">{h.gain_pct !== null ? <><b className={h.gain_pct >= 0 ? "up" : "down"}>{pct(h.gain_pct)}</b>{usd(h.value!)}</> : usd(h.cost)}</div>
                </Link>
              )) : <p className="v-empty">Nothing held. Buy from any stock's page.</p>}
            </div>
          </Section>
          <Section title="Orders">
            <div className="v-list">
              {d.data!.orders.length ? d.data!.orders.map((o) => (
                <div key={o.id} className="v-card v-li">
                  <span className={`v-badge v-badge--${o.side}`} style={{ width: 40, height: 40, fontSize: 9 }}>{o.side === "buy" ? "Buy" : "Sell"}</span>
                  <div className="v-li__main"><b>{Number(o.shares)} {o.ticker} at {usd(Number(o.price))}</b>
                    <small>{at(o.created_at)} · price as of {o.price_at ? at(o.price_at) : "?"} · {SOURCE_NAME[o.price_source] || o.price_source}
                      {o.copied_from ? <> · copied from <Link href={`/m/${o.copied_slug}`}>{o.copied_from}</Link></> : null}</small></div>
                  <div className="v-li__end">{usd(Number(o.amount))}</div>
                </div>
              )) : <p className="v-empty">No orders yet.</p>}
            </div>
          </Section>
          </div>
          {!!d.data!.events.length && (
            <Section title="Splits and dividends">
              <div className="v-list">
                {d.data!.events.map((e) => (
                  <div key={`${e.ticker}${e.kind}${e.d}`} className="v-card v-li">
                    <div className="v-li__main"><b>{e.ticker} {e.kind === "split" ? `split ${Number(e.ratio)} for 1` : `dividend $${Number(e.per_share)} a share`}</b>
                      <small>Ex-date {e.d} · on {Number(e.shares)} shares{e.cash ? ` · ${usd(Number(e.cash))} ${e.kind === "split" ? "paid for the fraction" : "paid"}` : ""}</small></div>
                  </div>
                ))}
              </div>
            </Section>
          )}
          <Section title="Account">
            <div className="v-row" style={{ marginTop: 0, padding: "0 20px", flexWrap: "wrap" }}>
              <button type="button" className="v-btn" disabled={busy} onClick={rename}>Rename</button>
              <button type="button" className="v-btn" disabled={busy} onClick={reset}>Start over</button>
              <button type="button" className="v-btn" disabled={busy} onClick={remove}>Delete</button>
            </div>
          </Section>
        </>
      )}
      <Footer note="Pretend money. Holdings are valued at the latest price, about 15 minutes behind. Dividends are added on the ex-date and splits applied after the next data sync." />
    </>
  );
}
