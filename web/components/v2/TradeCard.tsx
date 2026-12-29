import Link from "next/link";
import { day, lagLabel, pct, shortRange } from "@/lib/format";
import { saleMove } from "@/lib/v2/tradeCore";
import { canCopy } from "@/lib/v2/copyCore";
import ScoreRing from "./ScoreRing";
import { FLAG_LABEL, OWNER_LABEL, flagText, type TradeFlag } from "./flags";

export const REASON_LABEL: Record<string, string> = {
  cluster: "Cluster buy", top_trader: "Top trader", size: "3x usual size", first_position: "First buy",
  direct: "Own account", committee: "Committee sector", fast_filer: "Filed fast", ran_up: "Already up 15%+",
};

const PAST: Record<string, string> = { buy: "Bought", sell: "Sold", exchange: "Exchanged" };
const OPTION: Record<string, string> = { call: "Call option", put: "Put option", option: "Option" };

export interface V2Trade {
  id: number; slug: string; full_name: string; party: "D" | "R" | "I" | null; state: string | null; chamber: "House" | "Senate";
  ticker: string | null; asset: string; company: string | null; type: "buy" | "sell" | "exchange";
  amount_low: number | null; amount_high: number | null; trade_date: string | null; disclosure_date: string | null;
  filing_lag_days: number | null; source?: "efile" | "ocr"; option_kind?: string | null;
  option_strike?: number | null; option_expiry?: string | null;
  chg: number | null; chg_disc?: number | null; floor_score?: number | null; reasons?: string[];
  owner?: string; flags?: TradeFlag[];
  /** Set when this card stands for a filing with many scored buys (lib/v2/rankCore.ts). */
  filing_group?: { filing_id: number; count: number };
}

/** "Call option · $120 strike · expires Feb 21", with whatever details the filing gave. */
export function optionLabel(t: Pick<V2Trade, "option_kind" | "option_strike" | "option_expiry">): string {
  const parts = [OPTION[t.option_kind || ""] || "Option"];
  if (t.option_strike) parts.push("$" + Number(t.option_strike).toLocaleString() + " strike");
  if (t.option_expiry) parts.push("expires " + day(t.option_expiry));
  return parts.join(" · ");
}

/** An option expiring within 60 days of the trade: a bet on a move soon. */
export function shortDated(t: Pick<V2Trade, "option_kind" | "option_expiry" | "trade_date">): boolean {
  if (!t.option_kind || !t.option_expiry || !t.trade_date) return false;
  const days = (Date.parse(t.option_expiry) - Date.parse(t.trade_date)) / 864e5;
  return days >= 0 && days <= 60;
}

/** `className` adds classes to the card, e.g. "v-new" for a trade that just arrived (a gold glow that fades out). */
export default function TradeCard({ t, hideMember, className }: { t: V2Trade; hideMember?: boolean; className?: string }) {
  const ret = t.chg_disc ?? t.chg;
  const retLabel = t.chg_disc !== null && t.chg_disc !== undefined ? "since disclosed" : "since trade";
  const sale = t.type === "sell" ? saleMove(t.chg, t.chg_disc) : null;
  const lag = lagLabel(t.filing_lag_days);
  const chips = (t.reasons || []).filter((r) => r !== "ran_up" || true);
  return (
    <article className={`v-card v-trade${className ? " " + className : ""}`}>
      {/* The whole card opens the trade's page; the links inside it sit above this one. */}
      <Link href={`/t/${t.id}`} className="v-trade__open" aria-label={`${hideMember ? "" : t.full_name + " "}${hideMember ? PAST[t.type] : PAST[t.type].toLowerCase()} ${t.ticker || t.company || t.asset}: open this trade`} />
      <div className="v-trade__main">
        {t.floor_score !== null && t.floor_score !== undefined
          ? <ScoreRing score={t.floor_score} />
          : <span className={`v-badge v-badge--${t.type}`}>{t.type === "sell" ? "Sell" : t.type === "buy" ? "Buy" : "Swap"}</span>}
        <div className="v-trade__who">
          {!hideMember && (
            <>
              <Link href={`/m/${t.slug}`} className="v-trade__name">{t.chamber === "Senate" ? "Sen." : "Rep."} {t.full_name}</Link>
              <span className={`v-trade__party p-${t.party || "I"}`}>{t.party || "?"} · {t.state || "?"} · {t.chamber}</span>
            </>
          )}
          <span className="v-trade__action">
            {PAST[t.type]}{" "}
            {t.ticker ? <Link href={`/s/${t.ticker}`} className="v-tick">{t.ticker}</Link> : <span>{t.company || t.asset}</span>}
            {" "}<span className="v-muted">{shortRange(t.amount_low, t.amount_high)}</span>
          </span>
          {t.ticker && t.company && <span className="v-trade__co">{t.company}</span>}
        </div>
        {sale && !t.option_kind && <div className="v-trade__ret v-sale"><b>{sale.word}</b><small>{sale.label}</small></div>}
        {t.type !== "sell" && ret !== null && ret !== undefined && !t.option_kind && (
          <div className="v-trade__ret">
            <b className={ret >= 0 ? "up" : "down"}>{pct(ret)}</b>
            <small>{retLabel}</small>
          </div>
        )}
      </div>
      <div className="v-trade__foot">
        {t.option_kind && <span className="v-chip v-chip--plain">{optionLabel(t)}</span>}
        {shortDated(t) && <span className="v-chip v-chip--plain" title="Expires within 60 days of the trade">Short-dated</span>}
        {t.owner && OWNER_LABEL[t.owner] && <span className="v-chip v-chip--plain">{OWNER_LABEL[t.owner]}</span>}
        {t.source === "ocr" && <span className="v-chip v-chip--plain" title="Read from a scanned paper filing; may contain reading errors">Scanned</span>}
        {chips.map((r) => <span key={r} className={`v-chip${r === "ran_up" ? " v-chip--plain" : ""}`}>{REASON_LABEL[r] || r}</span>)}
        {canCopy(t) && (
          <Link href={`/s/${t.ticker}?paper=buy&from=${t.id}`} className="v-chip v-chip--copy" title="Open a paper order for the same stock">Copy trade</Link>
        )}
        <span className={`v-trade__meta${lag.late ? " is-late" : ""}`}>Disclosed {day(t.disclosure_date)} · {lag.text.replace("Filed after", "filed in").replace("Filed", "filed")}</span>
      </div>
      {(t.flags || []).map((f) => (
        <p key={f.kind} className="v-flag"><b>{FLAG_LABEL[f.kind] || f.kind}</b> {flagText(f)}</p>
      ))}
      {t.filing_group && (
        <Link href={`/f/${t.filing_group.filing_id}`} className="v-trade__group">
          Best of {t.filing_group.count} scored buys in one filing · See the whole filing ›
        </Link>
      )}
    </article>
  );
}
