"use client";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/lib/api";
import Chamber, { type Seat } from "@/components/v2/Chamber";
import LineChart from "@/components/v2/LineChart";
import ScoreRing from "@/components/v2/ScoreRing";
import { forget, useAction, useData, usePageTitle } from "@/components/v2/data";
import { grade } from "@/components/v2/grade";
import { ErrorLine, Footer, LoadError, Seg, Skeleton, partyName } from "@/components/v2/ui";
import type { MemberDetail } from "@/lib/types";
import { day, pct, shortMoney, shortRange } from "@/lib/format";
import TradeCard, { type V2Trade } from "@/components/v2/TradeCard";
import { saleMove } from "@/lib/v2/tradeCore";
import { accountGap, boxDue, dueDay, gradeGap, isDue, leftOut, neverReason, portfolioGap, todayIso, waitingNote } from "@/lib/v2/trackCore";
import { FLAG_CAVEAT, FLAGS_NOTE, OWNER_LABEL } from "@/components/v2/flags";

type P = "1M" | "3M" | "1Y" | "All";
const PAST: Record<string, string> = { buy: "Bought", sell: "Sold", exchange: "Exchanged" };
const pts = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(1)}`;
const tone = (v: number | null) => (v === null || Math.abs(v) < 0.05 ? undefined : v > 0 ? "up" : "down");
const WHOSE: Record<string, string> = { Self: "Their own", Spouse: "Spouse", Joint: "Joint", Dependent: "Child" };

export default function MemberPage() {
  const { slug } = useParams<{ slug: string }>();
  const router = useRouter();
  const member = useData<MemberDetail>(`/api/members/${slug}`);
  const { data: m, error, reload } = member;
  usePageTitle(m?.full_name || "Member");
  const { data: ch } = useData<{ seats: Seat[] }>("/api/v2/chamber");
  const [period, setPeriod] = useState<P>("1Y");
  const { busy, error: actErr, run } = useAction();

  const follow = () => m && run(async () => {
    await api("/api/follows", { json: { member_id: m.id, follow: !m.following } }); forget("/api/alerts"); await reload();
  });

  const t90 = m?.track.find((t) => t.horizon === 90);
  const ranked = !!t90 && t90.n >= 10;
  const g = grade(t90?.shrunk ?? null, ranked);
  const prof = m?.profile;
  const series = prof?.chart?.[period];
  const today = todayIso();
  const gap = m ? gradeGap(m.counts, t90, today) : null;
  const waitDay = gap?.due && !gap.measured && !isDue(gap.due, today) ? dueDay(gap.due).split(" ") : null;
  const never = m ? neverReason(m.counts, m.track[0], "public") : null;
  const ownNever = m ? neverReason(m.counts, m.own[0], "bought") : null;
  const own90 = m?.own.find((o) => o.horizon === 90);
  const noEstimate = !!prof && prof.ret[period] === null;
  const norm = (arr: number[]) => (arr.length ? arr.map((v) => (v / arr[0] - 1) * 100) : arr);

  return (
    <>
      <div className="v-row" style={{ justifyContent: "space-between", marginTop: 0 }}>
        <button type="button" className="v-back" onClick={() => (history.length > 1 ? router.back() : router.push("/members"))}>‹ Back</button>
        {m && <button type="button" className={`v-btn${m.following ? "" : " v-btn--gold"}`} onClick={follow} disabled={busy}>{m.following ? "Following" : "Follow"}</button>}
      </div>
      <ErrorLine error={actErr} />
      <LoadError page of={[member]} links={[{ href: "/members", label: "Find a member" }]} />
      {!m ? !error && <div className="v-stack"><Skeleton n={3} h={140} /></div> : (
        <>
          <div className="v-profile">
            {ch && <div style={{ maxWidth: 230, margin: "0 auto" }}><Chamber seats={ch.seats} highlight={m.slug} interactive={false} /></div>}
            <h1>{m.full_name}</h1>
            <p className={`p-${m.party || "I"}`}>{m.chamber === "Senate" ? "Senator" : "Representative"} · {partyName(m.party)} · {m.state}{m.district ? `-${m.district}` : ""}{m.in_office ? "" : " · former member"}</p>
            {m.committees.length > 0 && <p className="v-muted">{m.committees.slice(0, 4).map((c) => c.name.replace(/^(House|Senate) (Committee on )?/, "")).join(" · ")}</p>}
          </div>

          <div className="v-two">
          <div>
          <div className="v-gradecard">
            {ranked ? <ScoreRing score={Math.max(5, Math.min(100, 50 + (t90!.shrunk ?? 0) * 10))} label={g} size={96} title={`Grade ${g}`} />
              : gap?.measured ? <ScoreRing score={gap.measured * 10} label={`${gap.measured}/10`} size={96} title={`${gap.measured} of the 10 measured buys a grade needs`} />
              : waitDay ? <ScoreRing score={0} small={waitDay[0]} label={waitDay[1]} size={96} title={`First result due ${waitDay.join(" ")}`} /> : null}
            <div>
              <p className="v-eyebrow" style={{ fontSize: 10 }}>If you copied their buys</p>
              {t90 && t90.n > 0 ? (
                <>
                  <h2>Beat the S&amp;P 500 on {Math.round((100 * t90.hits) / t90.n)}% of {t90.n} {t90.n === 1 ? "buy" : "buys"}</h2>
                  <p>{t90.mean_excess === null ? "" : `${pts(t90.mean_excess)} points on average, 90 days after each disclosure.`}{gap ? ` ${gap.text}` : ""}</p>
                </>
              ) : gap && <><h2>{gap.title}</h2><p>{gap.text}</p></>}
            </div>
          </div>

          {/* When none of their buys can ever be measured, the card above has said why; a second box would only repeat it. */}
          {!never && (
            <div className="v-card v-panel">
              <div className="v-panel__head"><h2>Copied on disclosure</h2></div>
              <div className="v-horizons" style={{ marginTop: 0 }}>
                {m.track.map((t) => {
                  const due = t.n ? null : boxDue(t, today);
                  return due ? (
                    <div key={t.horizon} className="is-due"><b>{due.big}</b><small>{t.horizon} days<br />{due.small}</small></div>
                  ) : (
                    <div key={t.horizon}><b className={tone(t.mean_excess)}>{t.mean_excess === null ? "" : pts(t.mean_excess)}</b><small>{t.horizon} days<br />{Math.round((100 * t.hits) / t.n)}% of {t.n.toLocaleString("en-US")}</small></div>
                  );
                })}
              </div>
              {waitingNote(m.track) && <p className="v-note">{waitingNote(m.track)}</p>}
              {m.track.some((t) => t.n > 0) && <p className="v-note">Average points ahead of (or behind) the S&amp;P 500, and how often each buy beat it.</p>}
            </div>
          )}

          {!(never && ownNever) && (
            <div className="v-card v-panel">
              <div className="v-panel__head"><h2>From the day they bought</h2></div>
              {ownNever ? <p className="v-muted">{ownNever}</p> : (
                <>
                  <div className="v-own">
                    {m.own.map((o) => {
                      const due = o.n ? null : boxDue(o, today);
                      return (
                        <div key={o.horizon} className="v-own__row">
                          <span className="v-own__days">{o.horizon} days</span>
                          {due ? <><small>{due.small === "first result" ? "First result due" : due.small === "due any day" ? "Due any day" : "No buys to measure"}</small><b className="is-due">{due.big}</b></> : (
                            <>
                              <small>Their buys {pct(o.mean_stock)}<br />S&amp;P 500 {pct(o.mean_spy)}<br />Beat it on {Math.round((100 * o.hits) / o.n)}% of {o.n.toLocaleString("en-US")} {o.n === 1 ? "buy" : "buys"}</small>
                              <b className={tone(o.mean_excess)}>{o.mean_excess === null ? "" : pts(o.mean_excess)}<i>pts</i></b>
                            </>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  <p className="v-note">What their stock buys did over that many days, on average, if they kept them. You couldn&apos;t have copied this, because the trades weren&apos;t public yet, so it never counts toward the grade.{leftOut(own90) ? ` ${leftOut(own90)}` : ""}</p>
                </>
              )}
            </div>
          )}

          <div className="v-card v-panel">
            <div className="v-panel__head">
              <h2>Their portfolio</h2>
              <Seg label="Period" value={period} onChange={setPeriod} options={(["1M", "3M", "1Y", "All"] as P[]).map((v) => ({ v, label: v }))} />
            </div>
            {prof && noEstimate ? <p className="v-muted">{portfolioGap(m.counts, m.own[0], period, prof.ret.All !== null)}</p> : prof && series ? (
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

          </div>
          <div>
          {prof && (
            <div className="v-tiles">
              <div className="v-card v-tile">{prof.est_low !== null ? <b>{shortMoney(prof.est_low)}–{shortMoney(prof.est_high)}</b> : <b className="is-word">{prof.ret.All !== null ? "All sold" : "No estimate"}</b>}<small>Est. portfolio</small></div>
              <div className="v-card v-tile"><b>{prof.trades_12m}</b><small>Trades in 12 months</small></div>
              <div className="v-card v-tile">{prof.avg_lag !== null ? <b>{Math.round(prof.avg_lag)} {Math.round(prof.avg_lag) === 1 ? "day" : "days"}</b> : <b className="is-word">{prof.trades_12m ? "Not dated" : "No trades"}</b>}<small>Average filing lag{prof.avg_lag === null && !prof.trades_12m ? ", 12 months" : ""}</small></div>
              <div className="v-card v-tile"><b>{prof.late_12m}</b><small className={prof.late_12m ? "is-late" : undefined}>Late filings in 12 months</small></div>
            </div>
          )}

          {m.family && m.family.length > 0 && (m.family.length > 1 || m.family[0].owner !== "Self") && (() => {
            const total = m.family.reduce((n, f) => n + (f.volume || 0), 0) || 1;
            return (
              <div className="v-card v-panel">
                <div className="v-panel__head"><h2>Whose account</h2></div>
                {m.family.map((f) => (
                  <div key={f.owner} style={{ padding: "8px 0" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                      <b>{WHOSE[f.owner] || f.owner}</b><small className="v-muted">{f.trades} trade{f.trades === 1 ? "" : "s"}</small>
                    </div>
                    <div className="v-bar"><i style={{ width: `${Math.max(2, Math.round(((f.volume || 0) / total) * 100))}%` }} /></div>
                    <small className="v-muted">
                      {f.volume ? `About ${shortMoney(f.volume)}` : "Amount unknown"}
                      {f.measured > 0 && f.vs_spy !== null
                        ? <> · <b className={f.vs_spy >= 0 ? "up" : "down"}>{f.vs_spy > 0 ? "+" : ""}{f.vs_spy.toFixed(1)} points</b> vs the S&amp;P 500 so far on {f.measured} buy{f.measured === 1 ? "" : "s"}</>
                        : ` · ${accountGap(f)}`}
                    </small>
                  </div>
                ))}
                <p className="v-note">The STOCK Act covers a spouse&apos;s and dependent children&apos;s trades too. A filing doesn&apos;t say who made the decision. Points ahead of the S&amp;P 500 run from each disclosure date to the latest price.</p>
                {m.family.some((f) => f.owner !== "Self") && <Link className="v-note" style={{ display: "block", color: "var(--gold)" }} href={`/trades?f=family&q=${encodeURIComponent(m.full_name)}`}>See their spouse and family trades ›</Link>}
              </div>
            );
          })()}

          {m.flagged && m.flagged.length > 0 && (
            <section className="v-section">
              <header className="v-section__head"><h2>Flagged timing</h2></header>
              <div className="v-stack">{m.flagged.map((t: V2Trade) => <TradeCard key={t.id} t={t} hideMember />)}
                <p className="v-note" style={{ margin: 0 }}>{FLAGS_NOTE}{" "}
                  {[...new Set(m.flagged.flatMap((t: V2Trade) => (t.flags || []).map((f) => f.kind)))].map((k) => FLAG_CAVEAT[k]).filter(Boolean).join(" ")}</p>
              </div>
            </section>
          )}

          {prof && prof.holdings.length > 0 && (
            <div className="v-card v-panel">
              <div className="v-panel__head"><h2>Top holdings</h2></div>
              {prof.holdings.slice(0, 6).map((hh) => (
                <Link key={hh.ticker} href={`/s/${hh.ticker}`} style={{ display: "block", padding: "8px 0" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                    <span><span className="v-tick">{hh.ticker}</span> <small className="v-muted">{hh.name}</small></span><b>{hh.pct > 0 && hh.pct < 0.5 ? "<1" : hh.pct.toFixed(0)}%</b>
                  </div>
                  <div className="v-bar"><i style={{ width: `${Math.min(100, hh.pct)}%` }} /></div>
                </Link>
              ))}
              <p className="v-note">Estimated from disclosed buys and sells.</p>
            </div>
          )}

          </div>
          </div>

          {prof && prof.history.length > 0 && (
            <section className="v-section">
              <header className="v-section__head"><h2>Trades</h2><Link href={`/trades?q=${encodeURIComponent(m.full_name)}`}>All {prof.trades_total} ›</Link></header>
              <div className="v-list v-list--wide">
                {prof.history.slice(0, 15).map((t) => {
                  const sale = t.type === "sell" && !t.option ? saleMove(t.chg, t.chg_disc) : null;
                  return (
                  <div key={t.id} className="v-card v-li">
                    <div className="v-li__main">
                      {/* A bond's long name wraps; the amount never breaks or gets cut. */}
                      <b className="v-li__wrap">{PAST[t.type]} {t.ticker ? <Link href={`/s/${t.ticker}`} className="v-tick">{t.ticker}</Link> : (t.name || t.asset)} <span className="v-muted">{shortRange(t.low, t.high)}</span></b>
                      <small>Disclosed {day(t.disclosed)} · traded {day(t.traded)}{OWNER_LABEL[t.owner] ? ` · ${OWNER_LABEL[t.owner]}` : ""}{t.option ? ` · ${t.option} option` : ""}{t.source === "ocr" ? " · Scanned" : ""}</small>
                    </div>
                    {sale && <div className="v-li__end v-sale"><b>{sale.word}</b>{sale.label}</div>}
                    {t.type !== "sell" && t.chg_disc !== null && t.chg_disc !== undefined && !t.option && <div className="v-li__end"><b className={t.chg_disc >= 0 ? "up" : "down"}>{pct(t.chg_disc)}</b>since disclosed</div>}
                  </div>
                  );
                })}
              </div>
            </section>
          )}
        </>
      )}
      <Footer />
    </>
  );
}
