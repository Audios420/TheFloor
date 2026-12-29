"use client";
// One trade: should I follow this one? How its Floor Score adds up, the move before and after it became public, its
// context flags, the official filing, and a paper trade.
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import LineChart, { type Dot } from "@/components/v2/LineChart";
import { canCopy } from "@/lib/v2/copyCore";
import ScoreRing from "@/components/v2/ScoreRing";
import { REASON_LABEL, optionLabel, type V2Trade } from "@/components/v2/TradeCard";
import { useData, usePageTitle } from "@/components/v2/data";
import { FLAG_LABEL, flagText } from "@/components/v2/flags";
import { Footer, LoadError, Skeleton } from "@/components/v2/ui";
import { day, lagLabel, midSentence, pct, range } from "@/lib/format";
import { saleMove } from "@/lib/v2/tradeCore";

interface Move { from: string; to: string; pct: number; spy_pct: number | null }
interface Detail {
  trade: V2Trade & { description: string | null; asset_type: string | null; amended_on?: string | null };
  score: { parts: { reason: string; points: number }[]; total: number | null; none?: string };
  moves: { before: Move | null; after: Move | null };
  chart: { stock: { d: string; close: number }[]; spy: { d: string; close: number }[] };
  filing: { id: number; trades: number; filed: string | null; chamber: string | null; link: { url: string; host: string } | null };
}

const PAST: Record<string, string> = { buy: "Bought", sell: "Sold", exchange: "Exchanged" };
const PART_LABEL: Record<string, string> = { base: "Starting point", ...REASON_LABEL };
const PART_HINT: Record<string, string> = {
  base: "Every scored buy starts here.",
  cluster: "Three or more members bought it within 30 days.",
  top_trader: "This member's buys beat the S&P 500 when copied from disclosure.",
  size: "At least three times this member's usual trade.",
  first_position: "Their first buy of this stock.",
  direct: "In their own account, not a spouse's or a child's.",
  committee: "In a sector one of their committees oversees.",
  fast_filer: "Disclosed within a week of the trade.",
  ran_up: "Already up more than 15% since it became public, so most of the move may be gone.",
};

/** `sale` shows the move in words with no price colour: a rise after a sale is not a gain for the seller. */
function MoveRow({ label, m, empty, sale }: { label: string; m: Move | null; empty: string; sale: boolean }) {
  return (
    <div className="v-li__row v-tmove">
      <div className="v-li__main"><b>{label}</b><small>{m ? `${day(m.from)} to ${day(m.to)}` : empty}</small></div>
      {m && <div className="v-li__end">{sale ? <b>{saleMove(m.pct, null)?.word}</b> : <b className={m.pct >= 0 ? "up" : "down"}>{pct(m.pct)}</b>}{m.spy_pct !== null ? `S&P 500 ${pct(m.spy_pct)}` : ""}</div>}
    </div>
  );
}

export default function TradePage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const trade = useData<Detail>(`/api/v2/trades/${id}`);
  const { data: d, error } = trade;
  const t = d?.trade;
  usePageTitle(t ? `${t.full_name} ${PAST[t.type].toLowerCase()} ${t.ticker || t.company || t.asset}` : "Trade");
  const lag = t ? lagLabel(t.filing_lag_days) : null;
  const series = d?.chart.stock || [];
  const spy = d?.chart.spy || [];
  // SPY scaled to start where the stock starts, so both lines share one axis.
  const spyScaled = series.length && spy.length ? (() => {
    const by = new Map(spy.map((x) => [x.d, x.close]));
    let lastSpy = spy[0].close;
    const s0 = by.get(series[0].d) ?? spy[0].close;
    return series.map((p) => { lastSpy = by.get(p.d) ?? lastSpy; return (lastSpy / s0) * series[0].close; });
  })() : undefined;
  const at = (dd: string | null | undefined) => (dd ? series.findIndex((p) => p.d >= dd) : -1);
  const dots: Dot[] = t ? [
    ...(t.trade_date && at(t.trade_date) >= 0 ? [{ i: at(t.trade_date), kind: t.type === "sell" ? "sell" as const : "buy" as const, label: `Traded ${day(t.trade_date)}` }] : []),
    ...(t.disclosure_date && at(t.disclosure_date) >= 0 ? [{ i: at(t.disclosure_date), kind: t.type === "sell" ? "sell" as const : "buy" as const, label: `Disclosed ${day(t.disclosure_date)}` }] : []),
  ] : [];
  return (
    <>
      <div className="v-row" style={{ marginTop: 0 }}>
        <button type="button" className="v-back" onClick={() => (history.length > 1 ? router.back() : router.push("/trades"))}>‹ Back</button>
      </div>
      <LoadError page of={[trade]} links={[{ href: "/trades", label: "All trades" }]} />
      {!t || !d ? !error && <div className="v-stack"><Skeleton n={3} h={120} /></div> : (
        <>
          <header className="v-head">
            <p className="v-eyebrow"><Link href={`/m/${t.slug}`}>{t.chamber === "Senate" ? "Sen." : "Rep."} {t.full_name}</Link> · <span className={`p-${t.party || "I"}`}>{t.party || "?"}-{t.state}</span></p>
            <h1 className="v-title">{PAST[t.type]} {t.ticker ? <Link href={`/s/${t.ticker}`} className="v-tick">{t.ticker}</Link> : (t.company || t.asset)}</h1>
            <p className="v-muted" style={{ margin: "4px 0 0" }}>{range(t.amount_low, t.amount_high)}{t.option_kind ? ` · ${midSentence(optionLabel(t))}` : ""}{t.company && t.ticker ? ` · ${t.company}` : ""}</p>
          </header>
          <div className="v-tiles">
            <div className="v-card v-tile"><b>{day(t.trade_date)}</b><small>Traded</small></div>
            <div className="v-card v-tile"><b>{day(t.disclosure_date)}</b><small className={lag?.late ? "is-late" : undefined}>Disclosed · {lag?.text.replace("Filed after", "after").replace("Filed", "filed")}</small></div>
          </div>

          <div className="v-cols">
          <div className="v-card v-panel">
            <div className="v-panel__head"><h2>Floor Score</h2>{d.score.total !== null && <ScoreRing score={d.score.total} />}</div>
            {d.score.none ? <p className="v-note" style={{ margin: 0 }}>{d.score.none}</p> : (
              <div className="v-score-parts">
                {d.score.parts.map((p) => (
                  <div key={p.reason} className="v-score-part">
                    <div><b>{PART_LABEL[p.reason] || p.reason}</b><small>{PART_HINT[p.reason]}</small></div>
                    <span>{p.reason === "base" ? p.points : (p.points > 0 ? "+" : "−") + Math.abs(p.points)}</span>
                  </div>
                ))}
                <div className="v-score-part v-score-total"><div><b>Floor Score</b><small>Kept between 1 and 99</small></div><span>{d.score.total}</span></div>
              </div>
            )}
            <p className="v-note">Floor Score is a beta: the weights are a first guess until they're backtested. It isn't advice to buy.</p>
          </div>

          {t.ticker && !t.option_kind && (
            <div className="v-card v-panel">
              <div className="v-panel__head"><h2>The price around it</h2></div>
              <LineChart a={series.map((p) => p.close)} b={spyScaled} dots={dots} dates={series.map((p) => p.d)} unit="usd" bName="S&P 500" label={`${t.ticker} daily closes from before the trade to now, with the S&P 500 dashed`} />
              <div className="v-list" style={{ marginTop: 8 }}>
                <MoveRow label="Before it became public" m={d.moves.before} sale={t.type === "sell"} empty="No price from the trade date (it may be older than the stored prices)." />
                <MoveRow label="Since it became public" m={d.moves.after} sale={t.type === "sell"} empty="No price from the disclosure date yet." />
              </div>
              <p className="v-note">{t.type === "sell" ? `"Before" is the stock's move between the sale and its disclosure, while nobody else knew; "since" is its move from the first close after the disclosure. A rise after a sale is a gain the seller missed, and a fall is a loss they avoided.` : `"Before" is what the member had and nobody else could act on; "since" is what a follower could have had, buying at the first close after the disclosure.`} Dashed line: the S&P 500 (SPY) over the same days.</p>
            </div>
          )}

          {!!t.flags?.length && (
            <div className="v-card v-panel">
              <div className="v-panel__head"><h2>Worth a look</h2></div>
              {t.flags.map((f) => <p key={f.kind} className="v-flag"><b>{FLAG_LABEL[f.kind] || f.kind}</b> {flagText(f)}</p>)}
              <p className="v-note">Timing worth a look, not proof of inside knowledge. Flags don't change the score.</p>
            </div>
          )}

          <div className="v-card v-panel">
            <div className="v-panel__head"><h2>The filing</h2></div>
            <p className="v-note" style={{ margin: "0 0 10px" }}>
              Filed {day(d.filing.filed)} with the {d.filing.chamber === "Senate" ? "Senate" : "House Clerk"}{d.filing.trades > 1 ? `, with ${d.filing.trades} trades in it` : ""}.{t.source === "ocr" ? " Read from a scanned paper filing, so check the original." : ""}{t.amended_on ? ` This is an amended report: it corrected this trade, which an earlier report first disclosed on ${day(t.disclosure_date)}.` : ""}
              {t.owner ? ` Owner: ${t.owner}.` : ""}{t.description ? ` Note on the filing: ${t.description}` : ""}
            </p>
            <div className="v-row" style={{ marginTop: 0, flexWrap: "wrap" }}>
              {d.filing.link && <a className="v-btn" href={d.filing.link.url} target="_blank" rel="noopener noreferrer nofollow">Official filing ↗</a>}
              {d.filing.trades > 1 && <Link className="v-btn" href={`/f/${d.filing.id}`}>All {d.filing.trades} trades</Link>}
            </div>
            <p className="v-note">{d.filing.link ? `Opens ${d.filing.link.host}.` : "There's no link to the official filing for this one, so search the member's name on the House Clerk's or the Senate's disclosure site."}</p>
          </div>

          {canCopy(t) && (
            <div className="v-card v-panel">
              <div className="v-panel__head"><h2>Paper trade</h2></div>
              <p className="v-note" style={{ margin: "0 0 10px" }}>Try the same trade with pretend money. You confirm the shares and price first.</p>
              <Link className="v-btn v-btn--gold" href={`/s/${t.ticker}?paper=buy&from=${t.id}`}>Paper buy {t.ticker}</Link>
            </div>
          )}
          </div>
        </>
      )}
      <Footer />
    </>
  );
}
