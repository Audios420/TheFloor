"use client";
import Link from "next/link";
import { useState } from "react";
import { api } from "@/lib/api";
import { forget, useAction, useData, usePageTitle } from "@/components/v2/data";
import { ErrorLine, Footer, LoadError, Section, Skeleton } from "@/components/v2/ui";

interface Alerts {
  follows: { id: number; slug: string; full_name: string; party: string | null; state: string | null; chamber: string; bell: boolean }[];
  watches: { ticker: string; name: string; enabled: boolean }[];
  rules: { rule: string; enabled: boolean; threshold: number | null }[];
  notifications: { id: number; kind: string; title: string; body: string | null; created_at: string; read_at: string | null; slug: string | null; ticker: string | null }[];
  unread: number;
  settings: { in_app: boolean; email: boolean } | null;
  smtp: boolean;
}

export default function YouPage() {
  const a = useData<Alerts>("/api/alerts");
  const p = useData<{ portfolios: unknown[] }>("/api/portfolios");
  const pa = useData<{ accounts: unknown[] }>("/api/paper");
  const me = useData<{ username: string; owner: boolean }>("/api/me");
  usePageTitle("You");
  const { busy, error: actErr, run } = useAction();
  const markRead = () => run(async () => { await api("/api/notifications", { method: "POST" }); forget("/api/alerts"); a.reload(); });
  const refresh = () => { forget("/api/alerts"); forget("/api/watchlist"); a.reload(); };
  const follow = (member_id: number, json: { follow: boolean; bell?: boolean }) => run(async () => { await api("/api/follows", { json: { member_id, ...json } }); refresh(); });
  const watch = (ticker: string, json: { enabled?: boolean; remove?: boolean }) => run(async () => { await api("/api/watches", { json: { ticker, ...json } }); refresh(); });
  const [all, setAll] = useState(false);
  const SHOWN = 8;
  return (
    <>
      <header className="v-head v-head--row">
        <div>
          <p className="v-eyebrow">{me.data ? `Signed in as ${me.data.username}` : "Your floor"}</p>
          <h1 className="v-title">You</h1>
        </div>
        {/* Settings: alert rules, delivery, data and sync, the site's version, password, users and sign out. */}
        <Link href="/settings" className="v-gear" aria-label="Settings">
          <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
          </svg>
        </Link>
      </header>
      <ErrorLine error={actErr} />
      <LoadError of={[a, p, pa]} />
      <div className="v-two">
      <div>
      <Section title={a.data?.unread ? `Alerts · ${a.data.unread} new` : "Alerts"}>
        {!!a.data?.unread && <div className="v-row" style={{ marginTop: 0 }}><button type="button" className="v-btn" onClick={markRead} disabled={busy}>Mark all read</button></div>}
        <div className="v-list">
          {!a.data ? !a.error && <Skeleton n={3} h={60} /> : a.data.notifications.length ? a.data.notifications.slice(0, all ? 20 : SHOWN).map((n) => {
            const href = n.slug ? `/m/${n.slug}` : n.ticker ? `/s/${n.ticker}` : "#";
            return (
              <Link key={n.id} href={href} className="v-card v-li" data-read={n.read_at ? "" : undefined}>
                {!n.read_at && <span style={{ width: 8, height: 8, borderRadius: 4, background: "var(--gold)", flex: "none" }} role="img" aria-label="New" />}
                <div className="v-li__main"><b>{n.title}</b>{n.body && <small>{n.body}</small>}</div>
                <div className="v-li__end">{new Date(n.created_at).toLocaleDateString()}</div>
              </Link>
            );
          }) : <p className="v-empty">No alerts yet. Follow members or watch stocks to get them.</p>}
        </div>
      </Section>
      {!!a.data && a.data.notifications.length > SHOWN && !all && (
        <div className="v-row" style={{ justifyContent: "center" }}><button type="button" className="v-btn" onClick={() => setAll(true)}>Show {Math.min(20, a.data.notifications.length) - SHOWN} more</button></div>
      )}
      <Link href="/settings#alerts" className="v-note v-more">Alert rules and how alerts reach you are in Settings ›</Link>
      </div>
      <div>
      <Section title="Paper trading">
        <div className="v-list"><Link href="/paper" className="v-card v-li">
          <div className="v-li__main"><b>Your paper accounts and member portfolios</b>
            <small>{pa.data ? `${pa.data.accounts.length} ${pa.data.accounts.length === 1 ? "account" : "accounts"}` : "Accounts"}{p.data ? ` · copying ${p.data.portfolios.length} ${p.data.portfolios.length === 1 ? "member" : "members"}` : ""} · pretend money</small></div>
          <div className="v-li__end">›</div>
        </Link></div>
      </Section>
      <Section title="Following">
        <div className="v-list">
          {a.data?.follows.length ? a.data.follows.map((f) => (
            <div key={f.id} className="v-card v-li">
              <Link href={`/m/${f.slug}`} className="v-li__main"><b>{f.full_name}</b><small className={`p-${f.party || "I"}`}>{f.chamber} · {f.party}-{f.state}</small></Link>
              <button type="button" className="v-btn" onClick={() => follow(f.id, { follow: false })} aria-label={`Unfollow ${f.full_name}`}>Unfollow</button>
              <button type="button" role="switch" aria-checked={f.bell} aria-label={`Alerts for ${f.full_name}`} className={`v-switch${f.bell ? " is-on" : ""}`} onClick={() => follow(f.id, { follow: true, bell: !f.bell })}><i /></button>
            </div>
          )) : a.data && <p className="v-empty">Follow a member from their page.</p>}
        </div>
        {!!a.data?.follows.length && <p className="v-note" style={{ margin: "10px 20px 0" }}>The switch turns alerts for that member on or off.</p>}
      </Section>
      <Section title="Watching">
        <div className="v-list">
          {a.data?.watches.length ? a.data.watches.map((w) => (
            <div key={w.ticker} className="v-card v-li">
              <Link href={`/s/${w.ticker}`} className="v-li__main"><b style={{ fontFamily: "var(--mono)" }}>{w.ticker}</b><small>{w.name}</small></Link>
              <button type="button" className="v-btn" onClick={() => watch(w.ticker, { remove: true })} aria-label={`Stop watching ${w.ticker}`}>Remove</button>
              <button type="button" role="switch" aria-checked={w.enabled} aria-label={`Alerts for ${w.ticker}`} className={`v-switch${w.enabled ? " is-on" : ""}`} onClick={() => watch(w.ticker, { enabled: !w.enabled })}><i /></button>
            </div>
          )) : a.data && <p className="v-empty">Watch a stock from its page.</p>}
        </div>
      </Section>
      </div>
      </div>
      <Footer />
    </>
  );
}
