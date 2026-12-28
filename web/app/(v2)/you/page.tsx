"use client";
import Link from "next/link";
import SyncNow from "@/components/v2/SyncNow";
import { useState } from "react";
import { api } from "@/lib/api";
import { forget, useData } from "@/components/v2/data";
import { ErrorLine, Footer, Section, Skeleton } from "@/components/v2/ui";
import { money, pct } from "@/lib/format";

interface Alerts {
  follows: { id: number; slug: string; full_name: string; party: string | null; state: string | null; chamber: string }[];
  watches: { ticker: string; name: string; enabled: boolean }[];
  rules: { rule: string; enabled: boolean; threshold: number | null }[];
  notifications: { id: number; kind: string; title: string; body: string | null; created_at: string; read_at: string | null; slug: string | null; ticker: string | null }[];
  unread: number;
}
interface Portfolio { id: number; amount: number; start_date: string; active: boolean; slug: string; full_name: string; sim: { value: number; ret: number; member_ret: number; spy_ret: number | null; copied: number } | null }

const RULES: [string, string, string][] = [
  ["high_score", "High Floor Score", "A buy scores at or above your level (beta score)"],
  ["cluster", "New cluster buy", "3 or more members buy the same stock within 30 days"],
  ["top_trader", "Top trader buys", "Members in the top 20% when copied for 90 days"],
  ["watch_exit", "Watchlist exits", "2 or more members sell a stock you watch within 30 days"],
  ["flag_hearing", "Before a hearing", "A trade before their committee's hearing that names the company"],
  ["flag_insider", "Insiders bought too", "Company insiders bought the same stock within 30 days"],
  ["flag_election", "Held past election", "Disclosed after an election they were on the ballot for"],
  ["big_trade", "Big trades", "Any trade over $100K"],
  ["committee_sector", "Committee sector", "Trades in sectors a member's committee oversees"],
  ["late_filing", "Late filings", "Filed more than 45 days after the trade"],
];
const LEVELS = [60, 70, 80, 90];

export default function YouPage() {
  const a = useData<Alerts>("/api/alerts");
  const p = useData<{ portfolios: Portfolio[] }>("/api/portfolios");
  const me = useData<{ username: string; owner: boolean }>("/api/me");
  const [busy, setBusy] = useState(false);
  const markRead = async () => { setBusy(true); try { await api("/api/notifications", { method: "POST" }); forget("/api/alerts"); a.reload(); } finally { setBusy(false); } };
  const setRule = async (rule: string, enabled: boolean, threshold?: number) => {
    await api("/api/rules", { json: { rule, enabled, threshold } }); forget("/api/alerts"); a.reload();
  };
  const signOut = async () => { await fetch("/api/logout", { method: "POST" }); location.href = "/login"; };
  return (
    <>
      <header className="v-head">
        <p className="v-eyebrow">{me.data ? `Signed in as ${me.data.username}` : "Your floor"}</p>
        <h1 className="v-title">You</h1>
      </header>
      <ErrorLine text={a.error || p.error} />
      <Section title={a.data?.unread ? `Alerts · ${a.data.unread} new` : "Alerts"}>
        {!!a.data?.unread && <div className="v-row" style={{ marginTop: 0 }}><button type="button" className="v-btn" onClick={markRead} disabled={busy}>Mark all read</button></div>}
        <div className="v-list">
          {!a.data ? <Skeleton n={3} h={60} /> : a.data.notifications.length ? a.data.notifications.slice(0, 20).map((n) => {
            const href = n.slug ? `/m/${n.slug}` : n.ticker ? `/s/${n.ticker}` : "#";
            return (
              <Link key={n.id} href={href} className="v-card v-li" style={n.read_at ? { opacity: 0.6 } : undefined}>
                {!n.read_at && <span style={{ width: 8, height: 8, borderRadius: 4, background: "var(--gold)", flex: "none" }} aria-label="New" />}
                <div className="v-li__main"><b>{n.title}</b>{n.body && <small>{n.body}</small>}</div>
                <div className="v-li__end">{new Date(n.created_at).toLocaleDateString()}</div>
              </Link>
            );
          }) : <p className="v-empty">No alerts yet. Follow members or watch stocks to get them.</p>}
        </div>
      </Section>
      <Section title="Alert rules">
        <div className="v-list">
          {!a.data ? <Skeleton n={3} h={56} /> : RULES.map(([id, label, hint]) => {
            const r = a.data!.rules.find((x) => x.rule === id);
            const on = !!r?.enabled;
            return (
              <div key={id} className="v-card v-li">
                <div className="v-li__main"><b>{label}</b><small>{hint}</small>
                  {id === "high_score" && on && (
                    <span className="v-opts" style={{ marginTop: 6 }}>
                      {LEVELS.map((lv) => (
                        <button key={lv} type="button" className={`v-opt${(r?.threshold ?? 70) === lv ? " is-on" : ""}`} aria-pressed={(r?.threshold ?? 70) === lv} onClick={() => setRule(id, true, lv)}>{lv}+</button>
                      ))}
                    </span>
                  )}
                </div>
                <button type="button" role="switch" aria-checked={on} aria-label={label} className={`v-switch${on ? " is-on" : ""}`} onClick={() => setRule(id, !on, id === "high_score" ? (r?.threshold ?? 70) : undefined)}><i /></button>
              </div>
            );
          })}
        </div>
        <p className="v-note" style={{ margin: "10px 20px 0" }}>Alerts show here in the app. Flags mark timing worth a look, not proof of inside knowledge.</p>
      </Section>
      <Section title="Paper portfolios">
        <div className="v-list">
          {!p.data ? <Skeleton n={1} h={70} /> : p.data.portfolios.length ? p.data.portfolios.map((x) => (
            <Link key={x.id} href={`/m/${x.slug}`} className="v-card v-li">
              <div className="v-li__main"><b>Copying {x.full_name}</b><small>{money(x.amount)} from {x.start_date}{x.active ? "" : " · paused"}{x.sim ? ` · them ${pct(x.sim.member_ret)} · S&P ${pct(x.sim.spy_ret)}` : ""}</small></div>
              <div className="v-li__end">{x.sim ? <><b className={x.sim.ret >= 0 ? "up" : "down"}>{pct(x.sim.ret)}</b>{money(x.sim.value)}</> : "–"}</div>
            </Link>
          )) : <p className="v-empty">No paper portfolios yet.</p>}
        </div>
      </Section>
      <Section title="Following">
        <div className="v-list">
          {a.data?.follows.length ? a.data.follows.map((f) => (
            <Link key={f.id} href={`/m/${f.slug}`} className="v-card v-li"><div className="v-li__main"><b>{f.full_name}</b><small className={`p-${f.party || "I"}`}>{f.chamber} · {f.party}-{f.state}</small></div><div className="v-li__end">›</div></Link>
          )) : a.data && <p className="v-empty">Follow a member from their page.</p>}
        </div>
      </Section>
      {me.data?.owner && <Section title="Data"><SyncNow /></Section>}
      <Section title="Settings">
        <div className="v-list">
          <Link href="/classic" className="v-card v-li"><div className="v-li__main"><b>Users and password</b><small>Still in the classic version for now</small></div><div className="v-li__end">›</div></Link>
          <button type="button" className="v-card v-li" onClick={signOut} style={{ textAlign: "left", width: "100%" }}><div className="v-li__main"><b>Sign out</b></div></button>
        </div>
      </Section>
      <Footer note="Portfolio figures are estimates from disclosed ranges, entering each trade on its disclosure date." />
    </>
  );
}
