"use client";
import Link from "next/link";
import { GOLD_AT, type Seat } from "@/components/v2/Chamber";
import Gallery from "@/components/v2/Gallery";
import TradeCard, { type V2Trade } from "@/components/v2/TradeCard";
import ClusterCard, { type Cluster } from "@/components/v2/ClusterCard";
import MoneyFlow from "@/components/v2/MoneyFlow";
import PaperToday from "@/components/v2/PaperToday";
import { useCountUp, useData } from "@/components/v2/data";
import { LiveBar, toTop, useMarks, usePulse } from "@/components/v2/live";
import { ErrorLine, Footer, Section, Skeleton } from "@/components/v2/ui";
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

export default function TodayPage() {
  const { data, error, reload } = useData<Today>("/api/v2/today");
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
      <ErrorLine text={error} />
      <div className="v-hero v-hero--gallery">
        {data ? <Gallery seats={data.chamber} /> : <div className="v-skel" style={{ height: 240, margin: "0 8px" }} />}
        <div className="v-legend">
          <span><i style={{ background: "var(--dem)" }} />Democrat traded</span>
          <span><i style={{ background: "var(--rep)" }} />Republican traded</span>
          <span><i style={{ background: "var(--gold)" }} />Floor Score {GOLD_AT}+</span>
        </div>
        <div className="v-stats">
          <Stat n={data?.stats.trades} label="trades disclosed" />
          <Stat n={data?.stats.members} label="members trading" />
          <Stat n={data?.stats.new_clusters} label="new cluster buys" />
        </div>
      </div>
      {tape.length > 0 && (
        <div className="v-tape" aria-label="Latest disclosed trades">
          <div className="v-tape__track">
            {[...tape, ...tape].map((t, i) => (
              <Link key={i} href={`/s/${t.ticker}`} aria-hidden={i >= tape.length ? true : undefined} tabIndex={i >= tape.length ? -1 : undefined}>
                <b>{t.ticker}</b>
                <span style={{ color: t.type === "buy" ? "var(--buy)" : "var(--sell)" }}>
                  {t.type === "buy" ? "▲ BUY" : t.type === "sell" ? "▼ SELL" : "◆ SWAP"}{t.option_kind ? " OPT" : ""} {shortMoney(t.amount_low)}–{shortMoney(t.amount_high)}
                </span>
              </Link>
            ))}
          </div>
        </div>
      )}
      <Section title="Worth a look" action="All trades ›" href="/trades?sort=score">
        <div className="v-stack">
          {!data ? <Skeleton n={3} /> : data.worth.length ? data.worth.map((t) => <TradeCard key={t.id} t={t} className={fresh.is(t.id) ? "v-new" : undefined} />)
            : <p className="v-empty">No scored buys were disclosed in the last three weeks.</p>}
        </div>
      </Section>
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
      <Footer note="Floor Score (beta) rates buys from 0 to 100 using cluster buying, the member's record when copied, size, first buys and committee sectors. The weights are a first guess." />
    </>
  );
}
