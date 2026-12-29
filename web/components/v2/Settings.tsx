"use client";
// Account settings on the Settings screen: password, users (owner only), alert delivery, and starting a paper portfolio.
// These were in the classic screens before; they use the same API routes.
import { useEffect, useState } from "react";
import { api } from "@/lib/api";

type Msg = { ok: boolean; text: string } | null;
const Note = ({ msg }: { msg: Msg }) => (msg ? <p className={msg.ok ? "v-note" : "v-err"} role="status" style={{ margin: 0 }}>{msg.text}</p> : null);

export function ChangePassword() {
  const [cur, setCur] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (next !== again) { setMsg({ ok: false, text: "The new passwords don't match." }); return; }
    setBusy(true); setMsg(null);
    try {
      await api("/api/password", { json: { current: cur, next } });
      setCur(""); setNext(""); setAgain("");
      setMsg({ ok: true, text: "Password changed. Other devices are signed out; this one stays signed in." });
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="v-card v-form" onSubmit={submit}>
      <h3>Change password</h3>
      <label className="v-field">Current password
        <input className="v-input" type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} required /></label>
      <label className="v-field">New password (at least 12 characters)
        <input className="v-input" type="password" autoComplete="new-password" minLength={12} value={next} onChange={(e) => setNext(e.target.value)} required /></label>
      <label className="v-field">New password again
        <input className="v-input" type="password" autoComplete="new-password" minLength={12} value={again} onChange={(e) => setAgain(e.target.value)} required /></label>
      <button className="v-btn v-btn--gold" disabled={busy}>{busy ? "Saving…" : "Change password"}</button>
      <Note msg={msg} />
    </form>
  );
}

type UserRow = { id: number; username: string; created_at: string; owner: boolean };

/** Owner only: other people who can sign in, each with their own follows, alerts and portfolios. */
export function Users() {
  const [users, setUsers] = useState<UserRow[] | null>(null);
  const [name, setName] = useState("");
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const load = () => api<{ users: UserRow[] }>("/api/users").then((x) => setUsers(x.users)).catch((e) => setMsg({ ok: false, text: e.message }));
  useEffect(() => { load(); }, []);
  async function add(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setMsg(null);
    try {
      await api("/api/users", { json: { username: name.trim(), password: pw } });
      setMsg({ ok: true, text: `Added ${name.trim()}. They can sign in now.` });
      setName(""); setPw(""); load();
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }
  async function reset(u: UserRow) {
    const next = window.prompt(`New password for ${u.username} (at least 12 characters)`);
    if (!next) return;
    try { await api("/api/users", { method: "PATCH", json: { id: u.id, password: next } }); setMsg({ ok: true, text: `Changed ${u.username}'s password.` }); }
    catch (err) { setMsg({ ok: false, text: (err as Error).message }); }
  }
  async function remove(u: UserRow) {
    if (!window.confirm(`Remove ${u.username}? Their follows, alerts and portfolios are deleted, and they're signed out.`)) return;
    try { await api(`/api/users?id=${u.id}`, { method: "DELETE" }); setMsg({ ok: true, text: `Removed ${u.username}.` }); load(); }
    catch (err) { setMsg({ ok: false, text: (err as Error).message }); }
  }
  return (
    <form className="v-card v-form" onSubmit={add}>
      <h3>Users</h3>
      <p className="v-note" style={{ margin: 0 }}>People you add sign in with their own password and get their own follows, alerts and portfolios. They can&apos;t see or change yours, add users or connect Claude.</p>
      <div>
        {(users || []).map((u) => (
          <div key={u.id} className="v-form__row">
            <span>{u.username}{u.owner && <span className="v-muted"> · you, owner</span>}</span>
            {!u.owner && <span className="v-form__acts">
              <button type="button" className="v-btn" onClick={() => reset(u)}>Reset password</button>
              <button type="button" className="v-btn" onClick={() => remove(u)}>Remove</button>
            </span>}
          </div>
        ))}
      </div>
      <label className="v-field">Username
        <input className="v-input" autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} required /></label>
      <label className="v-field">Password (at least 12 characters)
        <input className="v-input" type="password" autoComplete="new-password" minLength={12} value={pw} onChange={(e) => setPw(e.target.value)} required /></label>
      <button className="v-btn v-btn--gold" disabled={busy}>{busy ? "Adding…" : "Add user"}</button>
      <Note msg={msg} />
    </form>
  );
}

/** How alerts reach you, and a test alert. Email needs the SMTP settings on the server. */
export function Delivery({ settings, smtp, onChange }: { settings: { in_app: boolean; email: boolean } | null; smtp: boolean; onChange: () => void }) {
  const s = settings || { in_app: true, email: false };
  const [msg, setMsg] = useState<Msg>(null);
  const set = async (json: Record<string, boolean>) => { try { await api("/api/settings", { json }); onChange(); } catch (e) { setMsg({ ok: false, text: (e as Error).message }); } };
  const test = async () => {
    try {
      const r = await api<{ email?: { sent: boolean; reason?: string } }>("/api/alerts/test", { method: "POST" });
      setMsg({ ok: true, text: r.email?.sent ? "Test alert sent in the app and by email." : `Test alert sent in the app.${s.email ? " Email: " + (r.email?.reason || "not sent") : ""}` });
      onChange();
    } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  };
  return (
    <div className="v-card v-form">
      <h3>Deliver alerts by</h3>
      <div className="v-opts" role="group" aria-label="Deliver alerts by">
        <button type="button" className={`v-opt${s.in_app ? " is-on" : ""}`} aria-pressed={s.in_app} onClick={() => set({ in_app: !s.in_app })}>In the app</button>
        <button type="button" className={`v-opt${s.email ? " is-on" : ""}`} aria-pressed={s.email} disabled={!smtp && !s.email} onClick={() => set({ email: !s.email })}>Email</button>
      </div>
      {!smtp && <p className="v-note" style={{ margin: 0 }}>Email needs the SMTP settings on the server (see DEPLOY.md).</p>}
      <div><button type="button" className="v-btn" onClick={test}>Send a test alert</button></div>
      <Note msg={msg} />
    </div>
  );
}

const yearAgo = () => new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10);
type MemberHit = { id: number; slug: string; full_name: string; party: string | null; state: string | null; trades?: number };

/** Start a paper portfolio that copies one member's disclosed trades. */
export function NewPortfolio({ onDone }: { onDone: () => void }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<MemberHit[]>([]);
  const [pick, setPick] = useState<MemberHit | null>(null);
  const [amount, setAmount] = useState("10000");
  const [start, setStart] = useState(yearAgo());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  useEffect(() => {
    if (q.trim().length < 2) { setHits([]); return; }
    let live = true;
    const t = setTimeout(() => api<{ members: MemberHit[] }>(`/api/members?q=${encodeURIComponent(q.trim())}`).then((x) => { if (live) setHits(x.members.slice(0, 6)); }).catch((e) => { if (live) setMsg({ ok: false, text: (e as Error).message }); }), 200);
    return () => { live = false; clearTimeout(t); };
  }, [q]);
  async function create(e: React.FormEvent) {
    e.preventDefault();
    if (!pick) { setMsg({ ok: false, text: "Pick a member first." }); return; }
    setBusy(true); setMsg(null);
    try {
      await api("/api/portfolios", { json: { slug: pick.slug, amount: Number(amount), start_date: start } });
      setPick(null); setQ(""); setMsg({ ok: true, text: `Started copying ${pick.full_name}.` }); onDone();
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="v-card v-form" onSubmit={create}>
      <h3>Start a paper portfolio</h3>
      {pick ? (
        <div className="v-form__row"><span>Copying <b>{pick.full_name}</b></span><button type="button" className="v-btn" onClick={() => setPick(null)}>Change</button></div>
      ) : (
        <label className="v-field">Member
          <input className="v-input" placeholder="Search by name" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" /></label>
      )}
      {!pick && hits.map((m) => (
        <button key={m.id} type="button" className="v-form__hit" onClick={() => { setPick(m); setHits([]); }}>
          {m.full_name} <span className={`p-${m.party || "I"}`}>{m.party || "?"}-{m.state}</span>
        </button>
      ))}
      <div className="v-form__pair">
        <label className="v-field">Amount ($)
          <input className="v-input" type="number" min={100} step={100} value={amount} onChange={(e) => setAmount(e.target.value)} required /></label>
        <label className="v-field">Start date
          <input className="v-input" type="date" value={start} onChange={(e) => setStart(e.target.value)} required /></label>
      </div>
      <button className="v-btn v-btn--gold" disabled={busy}>{busy ? "Starting…" : "Start portfolio"}</button>
      <Note msg={msg} />
    </form>
  );
}
