"use client";
// Paper trading in one place: the user's own accounts (buy and sell from any stock page) and the portfolios that
// copy a member's disclosed trades automatically. Pretend money only.
import Link from "next/link";
import { useState } from "react";
import { api } from "@/lib/api";
import { NewPortfolio } from "@/components/v2/Settings";
import { since, usd, type PaperAcct } from "@/components/v2/PaperTrade";
import { forget, useAction, useData, usePageTitle } from "@/components/v2/data";
import { ErrorLine, Footer, LoadError, Section, Skeleton } from "@/components/v2/ui";
import { money, pct } from "@/lib/format";

interface Portfolio { id: number; amount: number; start_date: string; active: boolean; slug: string; full_name: string; sim: { value: number; ret: number; member_ret: number; spy_ret: number | null; copied: number } | null }


function NewAccount({ onDone }: { onDone: () => void }) {
  const [name, setName] = useState("");
  const [cash, setCash] = useState("100000");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setMsg(null);
    try {
      await api("/api/paper", { json: { name: name || "Paper account", starting_cash: cash } });
      setName(""); setMsg({ ok: true, text: "Account opened. Buy from any stock's page." }); onDone();
    } catch (x) { setMsg({ ok: false, text: (x as Error).message }); } finally { setBusy(false); }
  }
  return (
    <form className="v-card v-form" onSubmit={create}>
      <h3>Open a paper account</h3>
      <div className="v-form__pair">
        <label className="v-field">Name
          <input className="v-input" placeholder="Paper account" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label className="v-field">Starting cash ($)
          <input className="v-input" type="number" min={1000} max={100000000} step={1000} value={cash} onChange={(e) => setCash(e.target.value)} required /></label>
      </div>
      <button className="v-btn v-btn--gold" disabled={busy}>{busy ? "Opening…" : "Open account"}</button>
      {msg && <p className={msg.ok ? "v-note" : "v-err"} role="status" style={{ margin: 0 }}>{msg.text}</p>}
    </form>
  );
}

export default function PaperPage() {
  const a = useData<{ accounts: PaperAcct[] }>("/api/paper");
  const p = useData<{ portfolios: Portfolio[] }>("/api/portfolios");
  usePageTitle("Paper trading");
  const { error: actErr, run } = useAction();
  const pause = (x: Portfolio) => run(async () => { await api(`/api/portfolios/${x.id}`, { method: "PATCH", json: { active: !x.active } }); forget("/api/portfolios"); p.reload(); });
  const drop = (x: Portfolio) => {
    if (!window.confirm(`Delete the paper portfolio copying ${x.full_name}?`)) return;
    run(async () => { await api(`/api/portfolios/${x.id}`, { method: "DELETE" }); forget("/api/portfolios"); p.reload(); });
  };
  return (
    <>
      <header className="v-head">
        <p className="v-eyebrow">Pretend money · nothing goes to a broker</p>
        <h1 className="v-title">Paper trading</h1>
      </header>
      <ErrorLine error={actErr} />
      <LoadError of={[a, p]} />
      <div className="v-two">
      <Section title="Your accounts">
        <div className="v-list">
          {!a.data ? !a.error && <Skeleton n={1} h={70} /> : a.data.accounts.map((x) => (
            <Link key={x.id} href={`/paper/${x.id}`} className="v-card v-li">
              <div className="v-li__main"><b>{x.name}</b>
                <small>{usd(x.cash)} cash · {x.positions} {x.positions === 1 ? "stock" : "stocks"} · since {since(x.started_at)}{x.spy_ret_pct !== null ? ` · S&P 500 ${pct(x.spy_ret_pct)}` : ""}</small></div>
              <div className="v-li__end"><b className={x.ret_pct >= 0 ? "up" : "down"}>{pct(x.ret_pct)}</b>{money(x.value)}</div>
            </Link>
          ))}
          {a.data && !a.data.accounts.length && <p className="v-empty">No paper accounts yet. Open one, then buy from any stock's page.</p>}
          <NewAccount onDone={() => { forget("/api/paper"); a.reload(); }} />
        </div>
      </Section>
      <Section title="Copying a member">
        <div className="v-list">
          {!p.data ? !p.error && <Skeleton n={1} h={70} /> : p.data.portfolios.map((x) => (
            <div key={x.id} className="v-card v-li v-li--stack">
              <Link href={`/m/${x.slug}`} className="v-li__row">
                <div className="v-li__main"><b>Copying {x.full_name}</b><small>{money(x.amount)} from {x.start_date}{x.active ? "" : " · paused"}{x.sim ? ` · them ${pct(x.sim.member_ret)} · S&P ${pct(x.sim.spy_ret)}` : ""}</small></div>
                <div className="v-li__end">{x.sim ? <><b className={x.sim.ret >= 0 ? "up" : "down"}>{pct(x.sim.ret)}</b>{money(x.sim.value)}</> : "–"}</div>
              </Link>
              <div className="v-li__acts">
                <button type="button" className="v-btn" onClick={() => pause(x)} aria-label={`${x.active ? "Pause" : "Resume"} copying ${x.full_name}`}>{x.active ? "Pause" : "Resume"}</button>
                <button type="button" className="v-btn" onClick={() => drop(x)} aria-label={`Delete the portfolio copying ${x.full_name}`}>Delete</button>
              </div>
            </div>
          ))}
          {p.data && !p.data.portfolios.length && <p className="v-empty">No member portfolios yet.</p>}
          <NewPortfolio onDone={() => { forget("/api/portfolios"); p.reload(); }} />
        </div>
        <p className="v-note" style={{ margin: "10px 20px 0" }}>These follow every trade the member discloses, entering each on its disclosure date. Pausing stops copying new trades and keeps what the portfolio already holds.</p>
      </Section>
      </div>
      <Footer note="Your accounts fill at the latest price when the market is open, or the last close when it's closed. The S&P 500 figure is SPY's price change since the account started." />
    </>
  );
}
