"use client";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/lib/api";
import Chamber, { type Seat } from "@/components/v2/Chamber";
import LineChart from "@/components/v2/LineChart";
import ScoreRing from "@/components/v2/ScoreRing";
import { forget, useData } from "@/components/v2/data";
import { grade } from "@/components/v2/grade";
import { ErrorLine, Footer, Seg, Skeleton, partyName } from "@/components/v2/ui";
import type { MemberDetail } from "@/lib/types";
import { day, pct, shortMoney, shortRange } from "@/lib/format";
import TradeCard, { type V2Trade } from "@/components/v2/TradeCard";
import { FLAG_CAVEAT, FLAGS_NOTE, OWNER_LABEL } from "@/components/v2/flags";

type P = "1M" | "3M" | "1Y" | "All";
const PAST: Record<string, string> = { buy: "Bought", sell: "Sold", exchange: "Exchanged" };
const WHOSE: Record<string, string> = { Self: "Their own", Spouse: "Spouse", Joint: "Joint", Dependent: "Child" };

export default function MemberPage() {
  const { slug } = useParams<{ slug: string }>();
  const router = useRouter();
  const { data: m, error, reload } = useData<MemberDetail>(`/api/members/${slug}`);
  const { data: ch } = useData<{ seats: Seat[] }>("/api/v2/chamber");
  const [period, setPeriod] = useState<P>("1Y");
  const [busy, setBusy] = useState(false);

  const follow = async () => {
    if (!m) return;
    setBusy(true);
    try { await api("/api/follows", { json: { member_id: m.id, follow: !m.following } }); forget("/api/alerts"); reload(); } finally { setBusy(false); }
  };

  const t90 = m?.track.find((t) => t.horizon === 90);
  const ranked = !!t90 && t90.n >= 10;
  const g = grade(t90?.shrunk ?? null, ranked);
  const prof = m?.profile;
  const series = prof?.chart?.[period];
  const norm = (arr: number[]) => (arr.length ? arr.map((v) => (v / arr[0] - 1) * 100) : arr);

  return (
    <>
      <div className="v-row" style={{ justifyContent: "space-between", marginTop: 0 }}>
        <button type="button" className="v-back" onClick={() => (history.length > 1 ? router.back() : router.push("/members"))}>‹ Back</button>
        {m && <button type="button" className={`v-btn${m.following ? "" : " v-btn--gold"}`} onClick={follow} disabled={busy}>{m.following ? "Following" : "Follow"}</button>}
      </div>
      <ErrorLine text={error} />
      {!m ? <div className="v-stack"><Skeleton n={3} h={140} /></div> : (
        <>
          <div className="v-profile">
            {ch && <div style={{ maxWidth: 230, margin: "0 auto" }}><Chamber seats={ch.seats} highlight={m.slug} interactive={false} /></div>}
            <h1>{m.full_name}</h1>
            <p className={`p-${m.party || "I"}`}>{m.chamber === "Senate" ? "Senator" : "Representative"} · {partyName(m.party)} · {m.state}{m.district ? `-${m.district}` : ""}{m.in_office ? "" : " · former member"}</p>
            {m.committees.length > 0 && <p className="v-muted">{m.committees.slice(0, 4).map((c) => c.name.replace(/^(House|Senate) (Committee on )?/, "")).join(" · ")}</p>}
          </div>

          <div className="v-gradecard">
            <ScoreRing score={ranked ? Math.max(5, Math.min(100, 50 + (t90!.shrunk ?? 0) * 10)) : 0} label={g} size={96} title={`Grade ${g}`} />
            <div>
              <p className="v-eyebrow" style={{ fontSize: 10 }}>If you copied their buys</p>
              {t90 && t90.n > 0 ? (
                <>
                  <h3>Beat the S&amp;P 500 on {Math.round((100 * t90.hits) / t90.n)}% of {t90.n} buys</h3>
                  <p>{t90.mean_excess === null ? "" : `${t90.mean_excess > 0 ? "+" : ""}${t90.mean_excess.toFixed(1)} points on average, 90 days after each disclosure.`}{ranked ? "" : " Fewer than 10 measured buys, so no grade yet."}</p>
                </>
              ) : <><h3>No measured buys yet</h3><p>Buys are measured 90 days after they are disclosed.</p></>}
            </div>
          </div>

          {m.track.length > 0 && (
            <div className="v-card v-panel">
              <div className="v-panel__head"><h3>Copied on disclosure</h3></div>
              <div className="v-horizons" style={{ marginTop: 0 }}>
                {m.track.map((t) => (
                  <div key={t.horizon}>
                    <b className={(t.mean_excess ?? 0) >= 0 ? "up" : "down"}>{t.mean_excess === null ? "–" : (t.mean_excess > 0 ? "+" : "") + t.mean_excess.toFixed(1)}</b>
                    <small>{t.horizon} days · {t.n ? Math.round((100 * t.hits) / t.n) : 0}% of {t.n}</small>
                  </div>
                ))}
              </div>
              <p className="v-note">Average points ahead of (or behind) the S&amp;P 500, and how often each buy beat it.</p>
            </div>
          )}

          <div className="v-card v-panel">
            <div className="v-panel__head">
              <h3>Their portfolio</h3>
              <Seg label="Period" value={period} onChange={setPeriod} options={(["1M", "3M", "1Y", "All"] as P[]).map((v) => ({ v, label: v }))} />
            </div>
            {prof && series ? (
              <>
                <LineChart a={norm(series.m)} b={norm(series.s)} dates={series.d} unit="pct" aName="Portfolio" bName="S&P 500" label={`Estimated portfolio against the S&P 500, ${period}`} />
                <div className="v-keys">
                  <span><i style={{ background: "var(--gold)" }} />Estimated portfolio <b className={(prof.ret[period] ?? 0) >= 0 ? "up" : "down"}>{pct(prof.ret[period])}</b></span>
                  <span><i style={{ background: "var(--sec)" }} />S&amp;P 500 <b>{pct(prof.spy[period])}</b></span>
                </div>
                <p className="v-note">Simulated from their disclosed trades on the trade dates. Estimates from disclosed ranges.</p>
              </>
            ) : <p className="v-muted">{m.profile_error ? "The estimates service didn't answer, so this chart is missing." : "No estimate for this period."}</p>}
          </div>

          {prof && (
            <div className="v-tiles">
              <div className="v-card v-tile"><b>{prof.est_low !== null ? `${shortMoney(prof.est_low)}–${shortMoney(prof.est_high)}` : "–"}</b><small>Est. portfolio</small></div>
              <div className="v-card v-tile"><b>{prof.trades_12m}</b><small>Trades in 12 months</small></div>
              <div className="v-card v-tile"><b>{prof.avg_lag !== null ? `${Math.round(prof.avg_lag)} days` : "–"}</b><small>Average filing lag</small></div>
              <div className="v-card v-tile"><b className={prof.late_12m ? "down" : undefined}>{prof.late_12m}</b><small>Late filings in 12 months</small></div>
            </div>
          )}

          {m.family && m.family.length > 0 && (m.family.length > 1 || m.family[0].owner !== "Self") && (() => {
            const total = m.family.reduce((n, f) => n + (f.volume || 0), 0) || 1;
            return (
              <div className="v-card v-panel">
                <div className="v-panel__head"><h3>Whose account</h3></div>
                {m.family.map((f) => (
                  <div key={f.owner} style={{ padding: "8px 0" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                      <b>{WHOSE[f.owner] || f.owner}</b><small className="v-muted">{f.trades} trade{f.trades === 1 ? "" : "s"}</small>
                    </div>
                    <div className="v-bar"><i style={{ width: `${Math.max(2, Math.round(((f.volume || 0) / total) * 100))}%` }} /></div>
                    <small className="v-muted">
                      {f.volume ? `About ${shortMoney(f.volume)}` : "Amount unknown"}
                      {f.measured > 0 && f.vs_spy !== null
                        ? <> · <b className={f.vs_spy >= 0 ? "up" : "down"}>{f.vs_spy > 0 ? "+" : ""}{f.vs_spy.toFixed(1)} points</b> vs the S&amp;P 500 on {f.measured} buy{f.measured === 1 ? "" : "s"}</>
                        : " · no measured buys yet"}
                    </small>
                  </div>
                ))}
                <p className="v-note">The STOCK Act covers a spouse&apos;s and dependent children&apos;s trades too. A filing doesn&apos;t say who made the decision. Points ahead of the S&amp;P 500 are measured from each disclosure date.</p>
                {m.family.some((f) => f.owner !== "Self") && <Link className="v-note" style={{ display: "block", color: "var(--gold)" }} href={`/trades?f=family&q=${encodeURIComponent(m.full_name)}`}>See their spouse and family trades ›</Link>}
              </div>
            );
          })()}

          {m.flagged && m.flagged.length > 0 && (
            <section className="v-section">
              <header className="v-section__head"><h2>Flagged timing</h2></header>
              <div className="v-stack">{m.flagged.map((t: V2Trade) => <TradeCard key={t.id} t={t} hideMember />)}</div>
              <p className="v-note">{FLAGS_NOTE}{" "}
                {[...new Set(m.flagged.flatMap((t: V2Trade) => (t.flags || []).map((f) => f.kind)))].map((k) => FLAG_CAVEAT[k]).filter(Boolean).join(" ")}</p>
            </section>
          )}

          {prof && prof.holdings.length > 0 && (
            <div className="v-card v-panel">
              <div className="v-panel__head"><h3>Top holdings</h3></div>
              {prof.holdings.slice(0, 6).map((hh) => (
                <Link key={hh.ticker} href={`/s/${hh.ticker}`} style={{ display: "block", padding: "8px 0" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                    <span><span className="v-tick">{hh.ticker}</span> <small className="v-muted">{hh.name}</small></span><b>{hh.pct.toFixed(0)}%</b>
                  </div>
                  <div className="v-bar"><i style={{ width: `${Math.min(100, hh.pct)}%` }} /></div>
                </Link>
              ))}
              <p className="v-note">Estimated from disclosed buys and sells.</p>
            </div>
          )}

          {prof && prof.history.length > 0 && (
            <section className="v-section">
              <header className="v-section__head"><h2>Trades</h2><Link href={`/trades?q=${encodeURIComponent(m.full_name)}`}>All {prof.trades_total} ›</Link></header>
              <div className="v-list">
                {prof.history.slice(0, 15).map((t) => (
                  <div key={t.id} className="v-card v-li">
                    <div className="v-li__main">
                      <b>{PAST[t.type]} {t.ticker ? <Link href={`/s/${t.ticker}`} className="v-tick">{t.ticker}</Link> : (t.name || t.asset)} <span className="v-muted">{shortRange(t.low, t.high)}</span></b>
                      <small>Disclosed {day(t.disclosed)} · traded {day(t.traded)}{OWNER_LABEL[t.owner] ? ` · ${OWNER_LABEL[t.owner]}` : ""}{t.option ? ` · ${t.option} option` : ""}{t.source === "ocr" ? " · Scanned" : ""}</small>
                    </div>
                    {t.chg_disc !== null && t.chg_disc !== undefined && !t.option && <div className="v-li__end"><b className={t.chg_disc >= 0 ? "up" : "down"}>{pct(t.chg_disc)}</b>since disclosed</div>}
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      )}
      <Footer />
    </>
  );
}
