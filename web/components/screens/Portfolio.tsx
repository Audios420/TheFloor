"use client";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import type { MemberLite } from "@/lib/types";
import { day, fullName, lastName, money, pct } from "@/lib/format";
import { counts, stag } from "@/lib/motion";
import { Avatar, Footer, PartyTag, Skeleton, Switch, TopBar, partyAttr, useScrolled } from "../ui";
import { useNav, useOnShow } from "../nav";

type P = MemberLite & {
  id: number; member_id: number; amount: number; start_date: string; active: boolean; paused_at: string | null;
  sim: { value: number; ret: number; member_ret: number; spy_ret: number | null; copied: number; as_of: string } | null; error?: string;
};

const yearAgo = () => { const d = new Date(); d.setFullYear(d.getFullYear() - 1); return d.toISOString().slice(0, 10); };

export default function Portfolio() {
  const nav = useNav();
  const [list, setList] = useState<P[] | null>(null);
  const [err, setErr] = useState("");
  const [pick, setPick] = useState<{ slug: string; name: string } | null>(null);
  const [mq, setMq] = useState("");
  const [mres, setMres] = useState<(MemberLite & { trades: number })[]>([]);
  const [amount, setAmount] = useState("10000");
  const [start, setStart] = useState(yearAgo());
  const [busy, setBusy] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const loaded = useRef(false);
  useScrolled("paper");

  const load = () => api<{ portfolios: P[] }>("/api/portfolios").then((d) => { setList(d.portfolios); setErr(""); }).catch((e) => setErr(e.message));
  useOnShow("paper", () => {
    if (!loaded.current) { loaded.current = true; load(); }
    else if (root.current) { stag(root.current.querySelectorAll(".x-body > *")); counts(root.current); }
  });
  useEffect(() => {
    if (nav.mirrorDraft) { setPick(nav.mirrorDraft); setMq(""); nav.setMirrorDraft(null); }
  }, [nav.mirrorDraft]); // eslint-disable-line
  useEffect(() => { if (list && root.current) { stag(root.current.querySelectorAll("#mirrors > *")); counts(root.current); } }, [list]);
  useEffect(() => {
    if (mq.trim().length < 2) { setMres([]); return; }
    const t = setTimeout(() => api(`/api/members?q=${encodeURIComponent(mq.trim())}`).then((x) => setMres(x.members)).catch(() => {}), 200);
    return () => clearTimeout(t);
  }, [mq]);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    if (!pick) return;
    setBusy(true);
    try {
      await api("/api/portfolios", { json: { slug: pick.slug, amount: Number(amount), start_date: start } });
      setPick(null); setMq("");
      await load();
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function toggle(p: P, on: boolean) {
    await api(`/api/portfolios/${p.id}`, { method: "PATCH", json: { active: on } }).catch(() => {});
    load();
  }
  async function remove(p: P) {
    if (!confirm(`Delete the mirror of ${fullName(p)}?`)) return;
    await api(`/api/portfolios/${p.id}`, { method: "DELETE" }).catch(() => {});
    load();
  }

  const best = list?.find((p) => p.sim);
  return (
    <section className="x-screen" id="paper" data-title="Portfolio" aria-label="Paper portfolio">
      <TopBar title="Portfolio" />
      <div className="x-body" ref={root}>
        <div className="x-h"><h2 className="x-title">Your mirrored portfolios</h2><p>Simulated with virtual money</p></div>
        {err && <p className="x-err" role="alert">{err}</p>}

        <form className="x-card" onSubmit={create}>
          <p className="x-h3">{pick ? `Mirror ${pick.name}` : "Start a new mirror"}</p>
          {!pick ? (
            <>
              <input className="x-search" type="search" placeholder="Search a member to mirror" aria-label="Search a member to mirror" value={mq} onChange={(e) => setMq(e.target.value)} />
              {mres.length > 0 && (
                <ul className="x-results">
                  {mres.map((m) => (
                    <li key={m.slug} data-party={partyAttr(m.party)}>
                      <button type="button" className="x-tap x-rowbtn" onClick={() => setPick({ slug: m.slug, name: fullName(m) })}>
                        <Avatar m={m} /><span className="x-grow" style={{ minWidth: 0 }}><span className="x-name" style={{ display: "block" }}>{fullName(m)}</span>
                          <span className="x-meta"><PartyTag party={m.party} state={m.state} /> {m.trades} trades</span></span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          ) : (
            <>
              <div className="x-form-row">
                <div className="x-field"><label htmlFor="pm-amt">Virtual amount ($)</label>
                  <input id="pm-amt" className="x-input" type="number" min={1} step={1} inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} required /></div>
                <div className="x-field"><label htmlFor="pm-start">Start copying from</label>
                  <input id="pm-start" className="x-input" type="date" min="2024-01-01" max={new Date().toISOString().slice(0, 10)} value={start} onChange={(e) => setStart(e.target.value)} required /></div>
              </div>
              <p className="x-muted">Each trade they disclose after this date is copied at the closing price on its disclosure date.</p>
              <div className="x-row">
                <button type="button" className="x-btn" onClick={() => setPick(null)}>Cancel</button>
                <button className="x-btn x-btn--solid x-grow" disabled={busy}>{busy ? "Simulating…" : "Start mirror"}</button>
              </div>
            </>
          )}
        </form>

        <div id="mirrors" className="x-h" style={{ gap: 10 }}>
          {list === null ? <Skeleton kind="card" n={2} /> : list.map((p) => (
            <article key={p.id} className={"x-card" + (p.active ? "" : " x-paused")} data-party={partyAttr(p.party)}>
              <div className="x-row">
                <button type="button" style={{ all: "unset", cursor: "pointer", display: "flex", alignItems: "center", gap: 10, flex: 1, minWidth: 0 }} onClick={() => nav.openMember(p.slug)}>
                  <Avatar m={p} /><span className="x-grow" style={{ minWidth: 0 }}><span className="x-meta" style={{ display: "block" }}>Mirroring</span>
                    <span className="x-name" style={{ display: "block" }}>{fullName(p)} <PartyTag party={p.party} state={p.state} /></span></span>
                </button>
                <Switch on={p.active} label={`Mirror ${fullName(p)}`} onChange={(v) => toggle(p, v)} />
              </div>
              {p.sim ? (
                <>
                  <div className="x-row" style={{ alignItems: "baseline", flexWrap: "wrap" }}>
                    <span className="x-big">{money(p.sim.value)}</span>
                    <b className={(p.sim.ret >= 0 ? "x-up" : "x-down") + " x-grow"}>{pct(p.sim.ret)}</b>
                    <span className="x-meta">from {money(p.amount)} virtual</span>
                  </div>
                  <div className="x-vs">
                    <div className="x-row"><span className="x-meta x-grow">{lastName(p)}, from trade dates</span><b>{pct(p.sim.member_ret)}</b></div>
                    <div className={"x-bar x-bar--member" + (p.sim.member_ret < 0 ? " x-bar--neg" : "")}><i style={{ width: barW(p.sim.member_ret, p.sim.ret, true) }} /></div>
                    <div className="x-row"><span className="x-meta x-grow">You, from disclosure dates</span><b className={p.sim.ret >= 0 ? "x-up" : "x-down"}>{pct(p.sim.ret)}</b></div>
                    <div className={"x-bar x-bar--you" + (p.sim.ret < 0 ? " x-bar--neg" : "")}><i style={{ width: barW(p.sim.member_ret, p.sim.ret, false) }} /></div>
                    {p.sim.spy_ret !== null && <p className="x-meta">S&amp;P 500 over the same period: {pct(p.sim.spy_ret)}</p>}
                  </div>
                </>
              ) : <p className="x-err">Couldn&apos;t simulate this mirror right now.</p>}
              <div className="x-row">
                <p className="x-meta x-grow">{p.active ? "Active · copies each new disclosure" : `Paused ${day(p.paused_at)} · tracking stopped`} · since {day(p.start_date)}{p.sim ? ` · ${p.sim.copied} trades copied` : ""}</p>
                <button type="button" className="x-btn" style={{ padding: "0 12px" }} onClick={() => remove(p)}>Delete</button>
              </div>
            </article>
          ))}
          {list && list.length === 0 && <p className="x-empty">No mirrors yet. Open a member and tap “Mirror this portfolio”, or search above.</p>}
        </div>

        <div className="x-card">
          <p className="x-h3">Why your return is lower</p>
          <p style={{ font: "var(--type-small)" }}>Because trades are disclosed late, mirrored results start from the disclosure date, not the trade date.</p>
          {best?.sim && <p className="x-muted">Your return from disclosure dates: {pct(best.sim.ret)} vs {lastName(best)}&apos;s {pct(best.sim.member_ret)} from trade dates.</p>}
        </div>
        <button type="button" className="x-btn x-btn--wide" onClick={() => nav.switchTab("leaders")}>Find another member to mirror</button>
        <Footer note="Paper trading only, no real money. Estimates from disclosed ranges: each trade is sized by its amount-range midpoint." />
      </div>
    </section>
  );
}

function barW(member: number, you: number, isMember: boolean): string {
  const m = Math.max(Math.abs(member), Math.abs(you), 0.0001);
  return ((Math.abs(isMember ? member : you) / m) * 100).toFixed(1) + "%";
}
