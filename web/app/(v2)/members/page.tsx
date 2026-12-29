"use client";
import Link from "next/link";
import { useState } from "react";
import { useData, usePageTitle, useSearch } from "@/components/v2/data";
import SearchBox from "@/components/v2/SearchBox";
import { Footer, LoadError, Seg, Skeleton } from "@/components/v2/ui";
import { pct, shortMoney } from "@/lib/format";
import { dueDay, isDue, todayIso } from "@/lib/v2/trackCore";
import { grade } from "@/components/v2/grade";

type View = "record" | "returns" | "active";
type H = "30" | "90" | "180";
interface TrackRow { slug: string; full_name: string; party: string | null; state: string | null; chamber: string; n: number; hits: number; hit_rate: number | null; mean_excess: number | null; shrunk: number | null; ranked: boolean }
interface LbRow { slug: string; full_name: string; party: string | null; state: string | null; chamber: string; est_return: number | null; spy_return: number | null; trades: number; biggest_low: number | null; biggest_high: number | null }
interface Found { slug: string; full_name: string; party: string | null; state: string | null; chamber: string; trades: number }
interface WaitRow { slug: string; full_name: string; party: string | null; state: string | null; chamber: string; waiting: number; next_due: string }

const who = (r: { chamber: string; party: string | null; state: string | null }) => `${r.chamber === "Senate" ? "Senator" : "Representative"} · ${r.party || "?"}-${r.state || "?"}`;

export default function MembersPage() {
  const [view, setView] = useState<View>("record");
  const [h, setH] = useState<H>("90");
  usePageTitle("Members");
  const s = useSearch<{ members: Found[]; close: boolean }>((q) => "/api/members?q=" + q, 2);
  const track = useData<{ rows: TrackRow[]; waiting?: WaitRow[] }>(view === "record" ? `/api/signals/track-records?h=${h}` : null);
  const lb = useData<{ rows: LbRow[] }>(view === "returns" ? "/api/leaderboard?tab=ret&p=1Y&entry=disc" : view === "active" ? "/api/leaderboard?tab=active&p=1Y" : null);

  const today = todayIso();

  return (
    <>
      <header className="v-head">
        <p className="v-eyebrow">Report cards</p>
        <h1 className="v-title">Members</h1>
      </header>
      <SearchBox s={s} label="Find a member" count={s.found?.members.length} close={s.found?.close}
        empty="No member by that name." elsewhere="stocks" />
      {s.active ? (
        <div className="v-list v-list--wide" style={{ marginTop: 12 }}>
          {!s.found && s.busy && <Skeleton n={3} h={60} />}
          {s.found?.members.map((m) => (
            <Link key={m.slug} href={`/m/${m.slug}`} className="v-card v-li">
              <div className="v-li__main"><b>{m.full_name}</b><small className={`p-${m.party || "I"}`}>{who(m)}</small></div>
              <div className="v-li__end">{m.trades} {m.trades === 1 ? "trade" : "trades"}</div>
            </Link>
          ))}
        </div>
      ) : (
        <>
          <div className="v-row">
            <Seg label="Rank by" value={view} onChange={setView} options={[{ v: "record", label: "Copy record" }, { v: "returns", label: "Returns" }, { v: "active", label: "Most active" }]} />
            {view === "record" && <Seg label="Days after disclosure" value={h} onChange={setH} options={[{ v: "30", label: "30D" }, { v: "90", label: "90D" }, { v: "180", label: "180D" }]} />}
          </div>
          <p className="v-note v-pad" style={{ marginTop: 0, marginBottom: 12 }}>
            {view === "record" ? `Each member's stock buys, as if copied on the disclosure date, against the S&P 500 ${h} days later. Members with under 10 measured buys are greyed. The grade (beta) comes from the average beat, shrunk for small samples.`
              : view === "returns" ? "Estimated 1-year return of each member's portfolio, entering trades on their disclosure dates. Needs 5+ trades."
              : "Most trades disclosed in the last year."}
          </p>
          <LoadError of={view === "record" ? [track] : [lb]} />
          <div className="v-list v-list--wide">
            {view === "record" && (!track.data ? !track.error && <Skeleton n={6} h={64} /> : track.data.rows.map((r, i) => (
              <Link key={r.slug} href={`/m/${r.slug}`} className={`v-card v-li${r.ranked ? "" : " is-grey"}`}>
                <span className="v-rank">{r.ranked ? i + 1 : ""}</span>
                <span className={`v-grade${r.ranked ? "" : " v-grade--n"}`} title={r.ranked ? undefined : `${r.n} of the 10 measured buys a grade needs`}>{r.ranked ? grade(r.shrunk, true) : `${r.n}/10`}</span>
                <div className="v-li__main"><b>{r.full_name}</b><small className={`p-${r.party || "I"}`}>{who(r)}</small></div>
                <div className="v-li__end"><b className={(r.mean_excess ?? 0) >= 0 ? "up" : "down"}>{r.mean_excess === null ? "–" : (r.mean_excess > 0 ? "+" : "") + r.mean_excess.toFixed(1)}</b>pts · {r.hit_rate ?? "–"}% of {r.n}</div>
              </Link>
            )))}
            {view !== "record" && (!lb.data ? !lb.error && <Skeleton n={6} h={64} /> : lb.data.rows.map((r, i) => (
              <Link key={r.slug} href={`/m/${r.slug}`} className="v-card v-li">
                <span className="v-rank">{i + 1}</span>
                <div className="v-li__main"><b>{r.full_name}</b><small className={`p-${r.party || "I"}`}>{who(r)}</small></div>
                <div className="v-li__end">
                  {view === "returns"
                    ? <><b className={(r.est_return ?? 0) >= 0 ? "up" : "down"}>{pct(r.est_return)}</b>S&amp;P {pct(r.spy_return)}</>
                    : <><b>{r.trades}</b>{r.trades === 1 ? "trade" : "trades"}{r.biggest_high ? ` · up to ${shortMoney(r.biggest_high)}` : r.biggest_low ? ` · over ${shortMoney(r.biggest_low - 1)}` : ""}</>}
                </div>
              </Link>
            )))}
          </div>
          {view === "record" && track.data && !track.data.rows.length && <p className="v-empty">No member has a buy measured {h} days after disclosure yet.</p>}
          {view !== "record" && lb.data && !lb.data.rows.length && <p className="v-empty">{view === "returns" ? "No member has 5 trades and an estimate in the last year." : "No trades in the last year."}</p>}
          {view === "record" && !!track.data?.waiting?.length && (
            <section className="v-section">
              <header className="v-section__head"><h2>Not measured yet</h2></header>
              <p className="v-note v-pad" style={{ marginTop: 0, marginBottom: 12 }}>Their stock buys became public less than {h} days ago. The date is when the first result is due.</p>
              <div className="v-list v-list--wide">
                {track.data.waiting.map((r) => (
                  <Link key={r.slug} href={`/m/${r.slug}`} className="v-card v-li">
                    <div className="v-li__main"><b>{r.full_name}</b><small className={`p-${r.party || "I"}`}>{who(r)}</small></div>
                    <div className="v-li__end"><b className="is-due">{isDue(r.next_due, today) ? "Soon" : dueDay(r.next_due)}</b>{r.waiting.toLocaleString("en-US")} {r.waiting === 1 ? "buy" : "buys"} waiting</div>
                  </Link>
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
