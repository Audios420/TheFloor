"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/lib/api";
import type { MemberDetail } from "@/lib/types";
import { day, fullName, lagLabel, lastName, monthLabel, pct, range, shortMoney, verb } from "@/lib/format";
import { counts, stag } from "@/lib/motion";
import { LineVsSpy } from "../charts";
import Donut from "../Donut";
import { Avatar, BellIcon, Footer, PartyTag, Seg, Skeleton, TopBar, partyAttr, useScrolled } from "../ui";
import { setBackTitle, useNav } from "../nav";

type R = "1M" | "3M" | "1Y" | "All";

export default function Member() {
  const nav = useNav();
  const slug = nav.memberSlug;
  const [m, setM] = useState<MemberDetail | null>(null);
  const [err, setErr] = useState("");
  const [rng, setRng] = useState<R>("1Y");
  const body = useRef<HTMLDivElement>(null);
  useScrolled("member");

  useEffect(() => {
    if (!slug) return;
    let live = true;
    setM(null); setErr("");
    api<MemberDetail>(`/api/members/${slug}`)
      .then((d) => {
        if (!live) return;
        setM(d);
        setBackTitle("member", lastName(d));
        const p = d.profile;
        setRng(p && p.ret["1Y"] === null && p.ret["All"] !== null ? "All" : "1Y");
      })
      .catch((e) => live && setErr(e.message));
    return () => { live = false; };
  }, [slug]);

  useEffect(() => {
    if (!m || !body.current) return;
    counts(body.current);
    stag(body.current.querySelectorAll("#history > li"));
  }, [m]);

  const p = m?.profile || null;
  const sectors = useMemo(() => (p?.sectors || []) as [string, number][], [p]);
  const series = p?.chart?.[rng];
  const last = m ? lastName(m) : "";

  async function follow(next: { follow?: boolean; bell?: boolean }) {
    if (!m) return;
    const f = next.follow ?? m.following;
    const b = next.bell ?? (f && !m.following ? true : m.bell);
    setM({ ...m, following: f, bell: f ? b : false });
    await api("/api/follows", { json: { member_id: m.id, follow: f, bell: b } }).catch(() => {});
  }

  const r1 = p?.ret["1Y"] ?? null, s1 = p?.spy["1Y"] ?? null;
  return (
    <section className="x-screen" id="member" data-title="Member" aria-label={m ? fullName(m) + " profile" : "Member profile"}>
      <TopBar title={m ? fullName(m) : ""} back />
      <div className="x-body" ref={body}>
        {err && <p className="x-err" role="alert">{err}</p>}
        {!m && !err && <><Skeleton kind="row" n={1} /><div className="x-tiles"><Skeleton kind="tile" n={4} /></div><Skeleton kind="card" n={2} /></>}
        {m && (
          <>
            <div className="x-row" data-party={partyAttr(m.party)}>
              <Avatar m={m} lg />
              <div className="x-grow x-h">
                <h2>{fullName(m)}</h2>
                <p><PartyTag party={m.party} state={m.state} /> {m.chamber}{m.district ? ` · District ${m.district}` : ""}{!m.in_office ? " · Former member" : ""}</p>
              </div>
            </div>
            <p className="x-muted">{m.committees.length ? "Committees: " + m.committees.map((c) => c.name + (c.role ? ` (${c.role})` : "")).join("; ") : "No current committee assignments on record."}</p>
            <div className="x-row">
              <button type="button" className="x-btn x-btn--solid x-follow x-grow" aria-pressed={m.following} onClick={() => follow({ follow: !m.following })}>
                {m.following ? "Following" : "Follow"}
              </button>
              <button type="button" className="x-btn x-icon" aria-pressed={m.bell} aria-label={`Alerts for every ${last} trade`}
                onClick={() => follow({ follow: true, bell: !m.bell })}><BellIcon /></button>
            </div>
            <AskClaude slug={m.slug} name={fullName(m)} />
            {m.profile_error && <p className="x-err">Estimates are unavailable right now ({m.profile_error.slice(0, 120)}).</p>}
            {p && (
              <>
                <div className="x-tiles">
                  <div className="x-tile"><span>Est. portfolio</span><b>{p.est_low !== null ? `${shortMoney(p.est_low)}–${shortMoney(p.est_high)}` : "—"}</b>
                    <small>From disclosed buys still held</small></div>
                  <div className="x-tile"><span>Trades (12 mo)</span><b>{p.trades_12m}</b><small>{p.trades_total} since 2024</small></div>
                  <div className="x-tile"><span>Avg filing lag</span><b>{p.avg_lag !== null ? `${p.avg_lag} days` : "—"}</b>
                    <small>{p.late_12m ? <span className="x-down">{p.late_12m} late (over 45 days)</span> : "None late in 12 mo"}</small></div>
                  <div className="x-tile"><span>Est. 1-yr return</span><b className={(r1 ?? 0) >= 0 ? "x-up" : "x-down"}>{pct(r1)}</b>
                    <small>S&amp;P 500 {pct(s1)}</small></div>
                </div>
                <div className="x-card">
                  <div className="x-row"><p className="x-h3 x-grow">Est. portfolio vs S&amp;P 500</p>
                    <span className="x-legend"><span><i style={{ background: "#f5f5f7" }} />{last}</span><span><i style={{ background: "rgba(245,245,247,.5)" }} />S&amp;P</span></span></div>
                  <Seg label="Chart range" value={rng} onChange={setRng} options={[{ v: "1M", label: "1M" }, { v: "3M", label: "3M" }, { v: "1Y", label: "1Y" }, { v: "All", label: "All" }]} />
                  {series && series.d.length > 1 ? (
                    <>
                      <LineVsSpy drawKey={`${m.slug}-${rng}`} aLabel={`${last} (est.)`}
                        labels={series.d.map((d) => monthLabel(d, rng === "1Y" || rng === "All"))} a={series.m} b={series.s}
                        ariaLabel={`Over ${rng} ${last}'s estimated portfolio moved ${pct(series.m[series.m.length - 1] - 100)} against ${pct(series.s[series.s.length - 1] - 100)} for the S&P 500`} />
                      <p className="x-muted">Growth of 100 over {rng}: {last} {series.m[series.m.length - 1].toFixed(1)}, S&amp;P 500 {series.s[series.s.length - 1].toFixed(1)}.{p.ret[rng] === null ? " Nothing was held in this window, so the line is flat." : ""}</p>
                    </>
                  ) : <p className="x-empty">No priced stock trades to chart.</p>}
                </div>
                <div className="x-card">
                  <p className="x-h3">Top holdings</p>
                  {p.holdings.length ? (
                    <ul className="x-list">
                      {p.holdings.map((h) => (
                        <li key={h.ticker} className="x-li-btn">
                          <button type="button" className="x-tap x-rowbtn" onClick={() => nav.openStock(h.ticker)} aria-label={`Open ${h.ticker} stock page`}>
                            <span className="x-grow"><span className="x-name" style={{ display: "block" }}>{h.ticker} <span className="x-meta">{h.name}</span></span>
                              <span className="x-bar" style={{ display: "block", marginTop: 6 }}><i style={{ width: `${(h.pct / p.holdings[0].pct) * 100}%` }} /></span></span>
                            <b className="x-amt">{h.pct.toFixed(0)}%</b>
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : <p className="x-empty">No open positions from disclosed stock buys.</p>}
                </div>
                {sectors.length > 0 && (
                  <div className="x-card">
                    <p className="x-h3">Sectors</p>
                    <Donut list={sectors} uid={"sec-" + m.slug} />
                    <p className="x-muted">{p.sector_basis === "holdings" ? "By estimated value of current holdings." : "By disclosed trade volume."}</p>
                  </div>
                )}
                {m.track?.some((t) => t.n > 0) && (
                  <div className="x-card">
                    <p className="x-h3">If you copied their buys</p>
                    <ul className="x-list">
                      {m.track.filter((t) => t.n > 0).map((t) => (
                        <li key={t.horizon}>
                          <span className="x-grow"><span className="x-name" style={{ display: "block" }}>{t.horizon} days after disclosure</span>
                            <span className="x-meta">{t.n} stock buys · beat the S&amp;P {Math.round((100 * t.hits) / t.n)}% of the time</span></span>
                          <b className={"x-amt " + ((t.mean_excess ?? 0) >= 0 ? "x-up" : "x-down")}>{pct(t.mean_excess)}</b>
                        </li>
                      ))}
                    </ul>
                    <p className="x-muted">Average return vs the S&amp;P 500 for each stock buy, entering at the first close on or after the
                      disclosure date. Estimates from disclosed ranges; options aren't included.</p>
                  </div>
                )}
                {p.overlap && (
                  <div className="x-flag">
                    <p>Committee overlap</p>
                    <p>{p.overlap.pct}% of stock trades are in sectors their committees oversee ({p.overlap.sectors.join(", ")}).</p>
                  </div>
                )}
                <div className="x-card">
                  <p className="x-h3">Trade history</p>
                  {p.history.length ? (
                    <ul className="x-list" id="history">
                      {p.history.map((h) => {
                        const l = lagLabel(h.lag);
                        return (
                          <li key={h.id}>
                            <span className={"x-act x-act--" + (h.type === "buy" ? "buy" : "sell")}>{verb(h.type)}</span>
                            <span className="x-grow">
                              {h.ticker ? (
                                <button type="button" className="x-name" style={{ all: "unset", cursor: "pointer", display: "block", font: "var(--type-label)" }} onClick={() => nav.openStock(h.ticker!)}>
                                  {h.ticker} <span className="x-meta">{h.name || ""}</span></button>
                              ) : <span className="x-name" style={{ display: "block" }}>{h.asset}</span>}
                              <span className="x-meta">Traded {day(h.traded)} · disclosed {day(h.disclosed)}{l.late ? <> · <span className="x-down">{l.text}</span></> : ""}{h.option ? ` · ${h.option === "option" ? "option" : h.option + " option"}` : ""}{h.source === "ocr" ? " · scanned filing" : ""}</span>
                            </span>
                            <span className="x-hist-amt">
                              <span className="x-meta">{range(h.low, h.high)}</span>
                              {h.chg !== null && <span className={"x-meta " + (h.chg >= 0 ? "x-up" : "x-down")} title="Since the trade date">{pct(h.chg)}</span>}
                              {h.chg_disc != null && <span className={"x-meta " + (h.chg_disc >= 0 ? "x-up" : "x-down")} title="Since the disclosure date">{pct(h.chg_disc)} disc.</span>}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  ) : <p className="x-empty">No disclosed trades since 2024.</p>}
                </div>
              </>
            )}
            <div className="x-h" style={{ gap: 8 }}>
              <button type="button" className="x-btn x-btn--solid x-btn--wide"
                onClick={() => { nav.setMirrorDraft({ slug: m.slug, name: fullName(m) }); nav.switchTab("paper"); }}>
                Mirror this portfolio (paper trading)
              </button>
              <p className="x-muted" style={{ textAlign: "center" }}>Simulated only. Copies trades from the disclosure date.</p>
            </div>
            <Footer note={`All figures are estimates from disclosed ranges${p?.as_of ? `, priced as of ${day(p.as_of)}` : ""}. Returns simulate the disclosed buys and sells at range midpoints.`} />
          </>
        )}
      </div>
    </section>
  );
}

/** Opens Claude with a prompt that runs the analysis through the Floor Report MCP connector (no API key in the app). */
function AskClaude({ slug, name }: { slug: string; name: string }) {
  const [copied, setCopied] = useState(false);
  const prompt = `Use the Floor Report connector's analyze_member tool with member "${slug}" to analyze ${name} and their trades. ` +
    "Give me a summary, trading style, track record vs the S&P 500, notable signals (committee overlap, cluster buys, late filings) " +
    "and potential opportunities to research, with why, risks and conviction for each.";
  const href = "https://claude.ai/new?q=" + encodeURIComponent(prompt);
  async function copy() {
    try { await navigator.clipboard.writeText(prompt); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* ignore */ }
  }
  return (
    <div className="x-h" style={{ gap: 8 }}>
      <div className="x-row" style={{ gap: 8 }}>
        <a className="x-btn x-btn--solid x-grow" href={href} target="_blank" rel="noopener noreferrer" style={{ textAlign: "center", textDecoration: "none" }}>
          Analyze with Claude</a>
        <button type="button" className="x-btn" onClick={copy}>{copied ? "Copied" : "Copy prompt"}</button>
      </div>
      <p className="x-muted">Opens Claude with a ready prompt. Claude reads this member&apos;s trades through the Floor Report connector. AI-generated, not investment advice.</p>
    </div>
  );
}
