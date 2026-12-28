"use client";
import Link from "next/link";
import { useState } from "react";
import { api } from "@/lib/api";
import { forget, useData } from "@/components/v2/data";
import { ErrorLine, Footer, Section, Skeleton } from "@/components/v2/ui";
import { money, pct } from "@/lib/format";

interface Alerts {
  follows: { id: number; slug: string; full_name: string; party: string | null; state: string | null; chamber: string }[];
  watches: { ticker: string; name: string; enabled: boolean }[];
  notifications: { id: number; kind: string; title: string; body: string | null; created_at: string; read_at: string | null; slug: string | null; ticker: string | null }[];
  unread: number;
}
interface Portfolio { id: number; amount: number; start_date: string; active: boolean; slug: string; full_name: string; sim: { value: number; ret: number; member_ret: number; spy_ret: number | null; copied: number } | null }

export default function YouPage() {
  const a = useData<Alerts>("/api/alerts");
  const p = useData<{ portfolios: Portfolio[] }>("/api/portfolios");
  const me = useData<{ username: string; owner: boolean }>("/api/me");
  const [busy, setBusy] = useState(false);
  const markRead = async () => { setBusy(true); try { await api("/api/notifications", { method: "POST" }); forget("/api/alerts"); a.reload(); } finally { setBusy(false); } };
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
      <Section title="Settings">
        <div className="v-list">
          <Link href="/classic" className="v-card v-li"><div className="v-li__main"><b>Alert rules, users and password</b><small>Still in the classic version for now</small></div><div className="v-li__end">›</div></Link>
          <button type="button" className="v-card v-li" onClick={signOut} style={{ textAlign: "left", width: "100%" }}><div className="v-li__main"><b>Sign out</b></div></button>
        </div>
      </Section>
      <Footer note="Portfolio figures are estimates from disclosed ranges, entering each trade on its disclosure date." />
    </>
  );
}
