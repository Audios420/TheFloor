"use client";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import type { MemberLite } from "@/lib/types";
import { fullName } from "@/lib/format";
import { stag } from "@/lib/motion";
import { Avatar, Footer, PartyTag, Skeleton, Switch, TopBar, partyAttr, useScrolled } from "../ui";
import { useNav, useOnShow } from "../nav";

type Follow = MemberLite & { id: number; bell: boolean };
interface Data {
  follows: Follow[];
  watches: { ticker: string; name: string; enabled: boolean }[];
  rules: { rule: string; enabled: boolean; threshold: number | null }[];
  settings: { in_app: boolean; email: boolean };
  notifications: { id: number; kind: string; title: string; body: string; created_at: string; read_at: string | null; slug: string | null; ticker: string | null }[];
  unread: number;
  smtp: boolean;
}
const RULES: [string, string][] = [
  ["big_trade", "Any trade over $100K"],
  ["committee_sector", "Trades in sectors a member's committee oversees"],
  ["late_filing", "Late filings (over 45 days)"],
];

function ago(ts: string): string {
  const s = (Date.now() - new Date(ts).getTime()) / 1000;
  if (s < 60) return "now";
  if (s < 3600) return Math.floor(s / 60) + "m";
  if (s < 86400) return Math.floor(s / 3600) + "h";
  return Math.floor(s / 86400) + "d";
}

export default function Alerts() {
  const nav = useNav();
  const [d, setD] = useState<Data | null>(null);
  const [err, setErr] = useState("");
  const [mq, setMq] = useState("");
  const [mres, setMres] = useState<(MemberLite & { id: number; trades: number })[]>([]);
  const [tk, setTk] = useState("");
  const [testMsg, setTestMsg] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const notif = useRef<HTMLDivElement>(null);
  useScrolled("alerts");

  const load = () => api<Data>("/api/alerts").then((x) => { setD(x); nav.setUnread(x.unread); }).catch((e) => setErr(e.message));
  useEffect(() => { load(); const t = setInterval(load, 5 * 60 * 1000); return () => clearInterval(t); }, []); // eslint-disable-line
  useOnShow("alerts", () => { load(); if (root.current) stag(root.current.querySelectorAll(".x-body > *")); });
  useEffect(() => {
    if (mq.trim().length < 2) { setMres([]); return; }
    const t = setTimeout(() => api(`/api/members?q=${encodeURIComponent(mq.trim())}`).then((x) => setMres(x.members)).catch(() => {}), 200);
    return () => clearTimeout(t);
  }, [mq]);

  const post = async (url: string, json: unknown) => { await api(url, { json }).catch((e) => setErr(e.message)); load(); };
  const on = d ? d.follows.filter((f) => f.bell).length + d.watches.filter((w) => w.enabled).length + d.rules.filter((r) => r.enabled).length : 0;
  const channels = d ? [d.settings.in_app && "In-app", d.settings.email && "Email"].filter(Boolean) : [];

  async function test() {
    const r = await api("/api/alerts/test", { method: "POST" }).catch((e) => ({ error: e.message }));
    setTestMsg(r.error ? r.error : r.email?.sent ? "Test sent in-app and by email." : `Test sent in-app.${d?.settings.email ? " Email: " + (r.email?.reason || "not sent") : ""}`);
    await load();
    const n = notif.current?.firstElementChild;
    if (n) { n.classList.remove("x-pulse"); void (n as HTMLElement).offsetWidth; n.classList.add("x-pulse"); }
  }

  return (
    <section className="x-screen" id="alerts" data-title="Alerts" aria-label="Alerts and watchlist">
      <TopBar title="Alerts" />
      <div className="x-body" ref={root}>
        <div className="x-h"><h2 className="x-title">Alerts &amp; watchlist</h2>
          <p>{d ? `${on} alerts on · ${channels.length ? channels.join(", ") : "no delivery set"}` : ""}</p></div>
        {err && <p className="x-err" role="alert">{err}</p>}
        {!d && !err && <Skeleton kind="card" n={3} />}
        {d && (
          <>
            <div className="x-card">
              <div className="x-row"><p className="x-h3 x-grow">Notifications</p>
                {d.unread > 0 && <button className="x-btn" onClick={() => post("/api/notifications", {})}>Mark all read</button>}</div>
              <div className="x-notif-list" ref={notif}>
                {d.notifications.length ? d.notifications.slice(0, 25).map((n) => (
                  <button key={n.id} type="button" className={"x-notif x-tap" + (n.read_at ? "" : " is-unread")} style={{ textAlign: "left" }}
                    onClick={() => n.slug ? nav.openMember(n.slug) : undefined} aria-label={n.title}>
                    <span className="x-notif__icon">FR</span>
                    <span className="x-row"><b className="x-grow" style={{ font: "var(--type-label)" }}>{n.title}</b><span className="x-meta">{ago(n.created_at)}</span></span>
                    <p className="x-meta">{n.body}</p>
                  </button>
                )) : <p className="x-empty">No alerts yet. New matches appear here after each sync (every 6 hours).</p>}
              </div>
            </div>
            <div className="x-card">
              <p className="x-h3">Followed members</p>
              <input className="x-search" type="search" placeholder="Add a member to follow" aria-label="Search members to follow" value={mq} onChange={(e) => setMq(e.target.value)} />
              {mres.length > 0 && (
                <ul className="x-results">
                  {mres.map((m) => (
                    <li key={m.slug} data-party={partyAttr(m.party)}>
                      <button type="button" className="x-tap x-rowbtn" onClick={() => { setMq(""); post("/api/follows", { member_id: m.id, follow: true, bell: true }); }}>
                        <Avatar m={m} /><span className="x-grow" style={{ minWidth: 0 }}><span className="x-name" style={{ display: "block" }}>{fullName(m)}</span>
                          <span className="x-meta"><PartyTag party={m.party} state={m.state} /> {m.trades} trades</span></span><span className="x-meta">Follow</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <ul className="x-list">
                {d.follows.length ? d.follows.map((f) => (
                  <li key={f.slug} data-party={partyAttr(f.party)}>
                    <button type="button" className="x-who" style={{ all: "unset", cursor: "pointer", display: "flex", alignItems: "center", gap: 10, flex: 1, minWidth: 0, minHeight: 44 }}
                      onClick={() => nav.openMember(f.slug)} aria-label={`Open ${fullName(f)} profile`}>
                      <Avatar m={f} /><span className="x-grow" style={{ minWidth: 0 }}><span className="x-name" style={{ display: "block" }}>{fullName(f)}</span>
                        <span className="x-meta"><PartyTag party={f.party} state={f.state} /> {f.chamber}</span></span>
                    </button>
                    <button type="button" className="x-btn" style={{ padding: "0 12px" }} onClick={() => post("/api/follows", { member_id: f.id, follow: false })} aria-label={`Unfollow ${fullName(f)}`}>Unfollow</button>
                    <Switch on={f.bell} label={`Alerts for ${fullName(f)}`} onChange={(v) => post("/api/follows", { member_id: f.id, follow: true, bell: v })} />
                  </li>
                )) : <li className="x-meta">Follow members from their profile or search above.</li>}
              </ul>
            </div>
            <div className="x-card">
              <p className="x-h3">Watched tickers</p>
              <form className="x-row" onSubmit={(e) => { e.preventDefault(); if (tk.trim()) { post("/api/watches", { ticker: tk.trim(), enabled: true }); setTk(""); } }}>
                <input className="x-search x-grow" placeholder="Add ticker, e.g. NVDA" aria-label="Ticker to watch" value={tk} onChange={(e) => setTk(e.target.value.toUpperCase())} maxLength={8} />
                <button className="x-btn" type="submit">Add</button>
              </form>
              <ul className="x-list">
                {d.watches.length ? d.watches.map((w) => (
                  <li key={w.ticker}>
                    <button type="button" style={{ all: "unset", cursor: "pointer", flex: 1, minWidth: 0, minHeight: 44, display: "flex", alignItems: "center" }} onClick={() => nav.openStock(w.ticker)}>
                      <span className="x-grow"><span className="x-name" style={{ display: "block" }}>{w.ticker}</span><span className="x-meta">{w.name}</span></span>
                    </button>
                    <button type="button" className="x-btn" style={{ padding: "0 12px" }} onClick={() => post("/api/watches", { ticker: w.ticker, remove: true })} aria-label={`Remove ${w.ticker}`}>Remove</button>
                    <Switch on={w.enabled} label={`Alerts for ${w.ticker}`} onChange={(v) => post("/api/watches", { ticker: w.ticker, enabled: v })} />
                  </li>
                )) : <li className="x-meta">No tickers yet.</li>}
              </ul>
            </div>
            <div className="x-card">
              <p className="x-h3">Alert rules</p>
              <ul className="x-list">
                {RULES.map(([k, label]) => {
                  const r = d.rules.find((x) => x.rule === k);
                  return (
                    <li key={k}><span className="x-grow" style={{ font: "var(--type-small)" }}>{label}</span>
                      <Switch on={!!r?.enabled} label={label} onChange={(v) => post("/api/rules", { rule: k, enabled: v })} /></li>
                  );
                })}
              </ul>
            </div>
            <div className="x-h" style={{ gap: 8 }}>
              <p className="x-h3">Deliver by</p>
              <div className="x-chips" role="group" aria-label="Delivery">
                <button className="x-chip" type="button" aria-pressed={d.settings.in_app} onClick={() => post("/api/settings", { in_app: !d.settings.in_app })}>In-app</button>
                <button className="x-chip" type="button" aria-pressed={d.settings.email} disabled={!d.smtp && !d.settings.email}
                  onClick={() => post("/api/settings", { email: !d.settings.email })}>Email</button>
              </div>
              {!d.smtp && <p className="x-muted">Email needs SMTP settings in .env (see README).</p>}
            </div>
            <div className="x-h" style={{ gap: 8 }}>
              <div className="x-row"><p className="x-h3 x-grow">Test an alert</p><button type="button" className="x-btn" onClick={test}>Send test</button></div>
              {testMsg && <p className="x-muted" role="status">{testMsg}</p>}
            </div>
          </>
        )}
        <AiKey />
        <ChangePassword />
        <Footer />
      </div>
    </section>
  );
}

function ChangePassword() {
  const [cur, setCur] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (next !== again) { setMsg({ ok: false, text: "The new passwords don't match." }); return; }
    setBusy(true);
    setMsg(null);
    try {
      await api("/api/password", { json: { current: cur, next } });
      setCur(""); setNext(""); setAgain("");
      setMsg({ ok: true, text: "Password changed. Use it next time you sign in." });
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="x-card x-h" style={{ gap: 12 }} onSubmit={submit}>
      <p className="x-h3">Change password</p>
      <div className="x-field"><label htmlFor="pw-cur">Current password</label>
        <input id="pw-cur" className="x-input" type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} required /></div>
      <div className="x-field"><label htmlFor="pw-new">New password (at least 12 characters)</label>
        <input id="pw-new" className="x-input" type="password" autoComplete="new-password" minLength={12} value={next} onChange={(e) => setNext(e.target.value)} required /></div>
      <div className="x-field"><label htmlFor="pw-again">New password again</label>
        <input id="pw-again" className="x-input" type="password" autoComplete="new-password" minLength={12} value={again} onChange={(e) => setAgain(e.target.value)} required /></div>
      <button className="x-btn x-btn--solid" disabled={busy}>{busy ? "Saving…" : "Change password"}</button>
      {msg && <p className={msg.ok ? "x-muted" : "x-err"} role="status">{msg.text}</p>}
    </form>
  );
}

function AiKey() {
  const [st, setSt] = useState<{ configured: boolean; source: "app" | "env" | null; last4: string | null; model: string } | null>(null);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => { api("/api/ai-key").then(setSt).catch(() => {}); }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setMsg(null);
    try {
      setSt(await api("/api/ai-key", { json: { key } }));
      setKey("");
      setMsg({ ok: true, text: "Key checked and saved. Open any member and tap Analyze." });
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true); setMsg(null);
    try {
      setSt(await api("/api/ai-key", { method: "DELETE" }));
      setMsg({ ok: true, text: "Key removed." });
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="x-card x-h" style={{ gap: 12 }} onSubmit={save}>
      <p className="x-h3">AI analysis</p>
      <p className="x-muted">
        Member pages have an Analyze button that asks Claude for a summary and ideas to research. It uses your own Anthropic API key
        (console.anthropic.com → API keys) and is billed to that account, usually well under $1 per analysis. Results are saved, so reopening one is free.
      </p>
      {st && (
        <p className="x-muted" role="status">
          {st.configured
            ? st.source === "app" ? `Key saved (ending in ${st.last4}).` : `Using ANTHROPIC_API_KEY from the server (ending in ${st.last4}).`
            : "No key saved yet."}
        </p>
      )}
      <div className="x-field"><label htmlFor="ai-key">{st?.source === "app" ? "Replace API key" : "Anthropic API key"}</label>
        <input id="ai-key" className="x-input" type="password" autoComplete="off" spellCheck={false} placeholder="sk-ant-…"
          value={key} onChange={(e) => setKey(e.target.value)} required /></div>
      <div className="x-row" style={{ gap: 8 }}>
        <button className="x-btn x-btn--solid" disabled={busy || !key}>{busy ? "Checking…" : "Save key"}</button>
        {st?.source === "app" && <button type="button" className="x-btn" disabled={busy} onClick={remove}>Remove key</button>}
      </div>
      {msg && <p className={msg.ok ? "x-muted" : "x-err"} role="status">{msg.text}</p>}
      <p className="x-meta">Stored encrypted in the app's database and never shown again.</p>
    </form>
  );
}
