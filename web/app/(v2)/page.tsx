"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { GOLD_AT, type Seat } from "@/components/v2/Chamber";
import Gallery from "@/components/v2/Gallery";
import TradeCard, { type V2Trade } from "@/components/v2/TradeCard";
import ClusterCard, { type Cluster } from "@/components/v2/ClusterCard";
import MoneyFlow from "@/components/v2/MoneyFlow";
import PaperToday from "@/components/v2/PaperToday";
import { useCountUp, useData, usePageTitle } from "@/components/v2/data";
import { LiveBar, toTop, useMarks, usePulse } from "@/components/v2/live";
import { Footer, LoadError, Section, Skeleton } from "@/components/v2/ui";
import { shortMoney } from "@/lib/format";
import { SITE_NAME } from "@/lib/site";

interface Today {
  chamber: Seat[];
  stats: { trades: number; members: number; new_clusters: number };
  worth: V2Trade[];
  clusters: Cluster[];
  tape: { id: number; ticker: string; type: string; amount_low: number | null; amount_high: number | null; option_kind: string | null }[];
}

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The trade cards on the screen, to mark the ones a refresh brought. */
const keys = (d: Today | undefined): number[] => (d ? d.worth.map((t) => t.id) : []);

function Stat({ n, label }: { n: number | undefined; label: string }) {
  const v = useCountUp(n);
  return <div><b>{n === undefined ? "–" : v}</b><small>{label}</small></div>;
}

/** The chamber as a list, for a keyboard or a screen reader, and for anyone who'd rather read names than tap chairs. */
function WhoTraded({ seats }: { seats: Seat[] }) {
  const rows = seats.filter((s) => s.trades7 > 0).sort((a, b) => b.trades7 - a.trades7 || a.full_name.localeCompare(b.full_name));
  return (
    <details className="v-who">
      <summary>See the {rows.length === 1 ? "member" : `${rows.length} members`} by name</summary>
      <ul>
        {rows.map((s) => (
          <li key={s.slug}><Link href={`/m/${s.slug}`}><span>{s.full_name} <small className={`p-${s.party || "I"}`}>{s.party || "?"}-{s.state || "?"}</small></span><small>{s.trades7} {s.trades7 === 1 ? "trade" : "trades"}</small></Link></li>
        ))}
      </ul>
    </details>
  );
}

export default function TodayPage() {
  usePageTitle("Today");
  const day = useData<Today>("/api/v2/today");
  const { data, reload } = day;
  // The tape and the chamber move by themselves, so there's a button that stops them, remembered on this device.
  const [still, setStill] = useState(false);
  useEffect(() => { try { setStill(localStorage.getItem("still") === "1"); } catch { /* storage is off */ } }, []);
  const toggleStill = () => { setStill(!still); try { localStorage.setItem("still", still ? "0" : "1"); } catch { /* storage is off */ } };
  const live = usePulse();
  const fresh = useMarks<number>();
  // New trades are offered by a pill, never slid in on their own; tapping it reloads the screen and marks what arrived.
  const showNew = async () => {
    const before = keys(data), floor = live.baseId ?? Infinity;
    const d = await reload();
    // Only trades newer than what was on screen: an older one moving into the top three isn't new.
    if (d) { fresh.mark(before, keys(d).filter((id) => id > floor)); toTop(); }
  };
  const { data: status } = useData<{ issues?: string[] }>("/api/status");
  const now = new Date();
  const tape = data?.tape || [];
  return (
    <>
      {/* A fixed-height rail above the title, so what it shows never moves the list. */}
      <LiveBar live={live} onShow={showNew} />
      <header className="v-head">
        <p className="v-eyebrow">{DAYS[now.getDay()]}, {MONTHS[now.getMonth()]} {now.getDate()} · {SITE_NAME}</p>
        <h1 className="v-title">This week on the <em>floor</em></h1>
      </header>
      {!!status?.issues?.length && (
        <div className="v-health" role="status"><b>Data health</b>{status.issues.map((t) => <div key={t}>{t}</div>)}</div>
      )}
      <LoadError of={[day]} links={[{ href: "/trades", label: "All trades" }, { href: "/members", label: "Members" }]} />
      {(data || !day.error) && <div className={`v-hero v-hero--gallery${still ? " is-still" : ""}`}>
        <div className="v-hero__room">
        {data ? <Gallery seats={data.chamber} still={still} /> : <div className="v-skel" style={{ height: 240, margin: "0 8px" }} />}
        <div className="v-legend">
          <span><i style={{ background: "var(--dem)" }} />Democrat traded</span>
          <span><i style={{ background: "var(--rep)" }} />Republican traded</span>
          <span><i style={{ background: "var(--gold)" }} />Floor Score {GOLD_AT}+</span>
        </div>
        </div>
        <div className="v-hero__side">
        <div className="v-stats">
          <Stat n={data?.stats.trades} label="trades disclosed" />
          <Stat n={data?.stats.members} label="members trading" />
          <Stat n={data?.stats.new_clusters} label="new cluster buys" />
        </div>
        {!!data?.stats.members && <WhoTraded seats={data.chamber} />}
        </div>
      </div>}
      {tape.length > 0 && (
        <div className={`v-tape${still ? " is-still" : ""}`} role="group" aria-label="Latest disclosed trades">
          <button type="button" className="v-tape__stop" onClick={toggleStill} aria-label={still ? "Start the moving parts of this page" : "Stop the moving parts of this page"}>
            <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">{still ? <path d="M7 4l13 8-13 8z" /> : <path d="M6 4h4v16H6zM14 4h4v16h-4z" />}</svg>
          </button>
          <div className="v-tape__view"><div className="v-tape__track">
            {[...tape, ...tape].map((t, i) => (
              <Link key={i} href={`/s/${t.ticker}`} aria-hidden={i >= tape.length ? true : undefined} tabIndex={i >= tape.length ? -1 : undefined}>
                <b>{t.ticker}</b>
                <span style={{ color: t.type === "buy" ? "var(--buy)" : "var(--sell)" }}>
                  {t.type === "buy" ? "▲ BUY" : t.type === "sell" ? "▼ SELL" : "◆ SWAP"}{t.option_kind ? " OPT" : ""} {shortMoney(t.amount_low)}–{shortMoney(t.amount_high)}
                </span>
              </Link>
            ))}
          </div></div>
        </div>
      )}
      {(data || !day.error) && <div className="v-two">
      <div>
      <Section title="Worth a look" action="All trades ›" href="/trades?sort=score">
        <div className="v-stack">
          {!data ? <Skeleton n={3} /> : data.worth.length ? data.worth.map((t) => <TradeCard key={t.id} t={t} className={fresh.is(t.id) ? "v-new" : undefined} />)
            : <p className="v-empty">No scored buys were disclosed in the last three weeks.</p>}
        </div>
      </Section>
      </div>
      <div>
      <PaperToday />
      <Section title="Cluster buys" action="Stocks ›" href="/stocks">
        <div className="v-stack">
          {!data ? <Skeleton n={1} h={130} /> : data.clusters.length ? data.clusters.map((c) => <ClusterCard key={c.ticker} c={c} />)
            : <p className="v-empty">No stock has 3 or more members buying it right now.</p>}
        </div>
      </Section>
      <Section title="Money flow">
        <MoneyFlow />
      </Section>
      </div>
      </div>}
      <Footer note="Floor Score (beta) rates buys from 0 to 100 using cluster buying, the member's record when copied, size, first buys and committee sectors. The weights are a first guess." />
    </>
  );
}
