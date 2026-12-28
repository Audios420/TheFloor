// Floor Score (beta): one 0-99 rating per bullish buy, from signals the worker already stores.
// Weights are a first guess, to be replaced by backtest results (see the v2 plan). Sells and bought puts get no score.
// The rules alone, with no imports, so web/tests can load this file directly with Node. score.ts adds the context.

export const SCORE_NOTE =
  "Floor Score (beta) combines cluster buying, the member's copy-from-disclosure record, unusual size, first buys, own-account trades, committee sectors and filing speed. Buys filed more than 90 days after the trade get no score: they show as late filings. The weights are a first guess until they are backtested. Not investment advice.";

export type ScoreReason = "cluster" | "top_trader" | "size" | "first_position" | "direct" | "committee" | "fast_filer" | "ran_up";

export interface ScoreInput {
  member_id: number;
  ticker: string | null;
  type: string;
  option_kind?: string | null;
  unusual?: string[] | null;
  committee_hit?: boolean;
  chg_disc?: number | null;
  trade_date?: string | null;
  disclosure_date?: string | null;
}

export interface Scored { floor_score: number | null; reasons: ScoreReason[] }

export const WEIGHT: Record<ScoreReason, number> = {
  cluster: 22, top_trader: 22, size: 10, first_position: 8, direct: 8, committee: 10, fast_filer: 8, ran_up: -12,
};
export const BASE = 28;

/** For each ticker with a current cluster, the trade dates the cluster spans (first and last buy in its 30-day window). */
export interface ScoreContext { clusters: Map<string, { first: string; last: string }>; topTraders: Set<number> }

/**
 * A buy filed more than this many days after the trade gets no Floor Score: it is too old to act on, so it never ranks
 * or alerts as a recent buy. It still shows in every list, as a late filing. 90 days is twice the STOCK Act's 45.
 */
export const MAX_LAG_DAYS = 90;
/** A buy counts as part of a cluster only when traded within this many days of the cluster's own buys. */
export const CLUSTER_SLACK_DAYS = 30;

const day = (d: unknown) => (d instanceof Date ? d.toISOString() : String(d)).slice(0, 10);
const days = (a: string, b: string) => (Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 864e5;

/** Days from trade to disclosure, or null when either date is missing. */
export function filingLag(t: Pick<ScoreInput, "trade_date" | "disclosure_date">): number | null {
  return t.trade_date && t.disclosure_date ? days(day(t.trade_date), day(t.disclosure_date)) : null;
}

function inCluster(t: ScoreInput, ctx: ScoreContext): boolean {
  const c = t.ticker ? ctx.clusters.get(t.ticker) : undefined;
  if (!c) return false;
  if (!t.trade_date) return true; // no date to compare: keep the old ticker-level behavior
  const d = day(t.trade_date);
  return days(c.first, d) >= -CLUSTER_SLACK_DAYS && days(c.last, d) <= CLUSTER_SLACK_DAYS;
}

/** Score one trade. Exported for tests and for routes that already hold the context. */
export function scoreOne(t: ScoreInput, ctx: ScoreContext): Scored {
  if (t.type !== "buy" || t.option_kind === "put") return { floor_score: null, reasons: [] };
  const lag = filingLag(t);
  if (lag !== null && lag > MAX_LAG_DAYS) return { floor_score: null, reasons: [] };
  const reasons = new Set<ScoreReason>();
  if (inCluster(t, ctx)) reasons.add("cluster");
  if (ctx.topTraders.has(t.member_id)) reasons.add("top_trader");
  for (const u of t.unusual || []) {
    if (u === "top_trader") reasons.add("top_trader");
    else if (u in WEIGHT) reasons.add(u as ScoreReason);
  }
  if (t.committee_hit) reasons.add("committee");
  // Most of the move may already be gone by the time a follower can act.
  if (t.chg_disc !== null && t.chg_disc !== undefined && t.chg_disc > 15) reasons.add("ran_up");
  let s = BASE;
  for (const r of reasons) s += WEIGHT[r];
  return { floor_score: Math.max(1, Math.min(99, Math.round(s))), reasons: [...reasons] };
}

export function scoreAll<T extends ScoreInput>(rows: T[], ctx: ScoreContext): (Omit<T, "member_id"> & Scored)[] {
  return rows.map(({ member_id, ...r }) => ({ ...(r as any), ...scoreOne({ member_id, ...r } as ScoreInput, ctx) }));
}

/** How a trade's Floor Score adds up, for its own page: the base, each signal's points, and why there's none. */
export interface ScorePart { reason: ScoreReason | "base"; points: number }
export interface ScoreBreakdown { parts: ScorePart[]; total: number | null; none?: string }

/** Each signal's points, the base first, and the total as shown (kept within 1 to 99). */
export function breakdown(t: { type: string; option_kind?: string | null; trade_date?: string | null; disclosure_date?: string | null }, reasons: ScoreReason[], score: number | null): ScoreBreakdown {
  if (t.type !== "buy") return { parts: [], total: null, none: "Only buys get a Floor Score. A sale says less about what a member expects." };
  if (t.option_kind === "put") return { parts: [], total: null, none: "A bought put is a bet against the stock, so it gets no Floor Score." };
  const lag = filingLag(t);
  if (lag !== null && lag > MAX_LAG_DAYS)
    return { parts: [], total: null, none: `Filed ${Math.round(lag)} days after the trade, more than ${MAX_LAG_DAYS}, so it gets no Floor Score: it's too old to act on.` };
  const parts: ScorePart[] = [{ reason: "base", points: BASE }, ...reasons.map((r) => ({ reason: r, points: WEIGHT[r] }))];
  return { parts, total: score };
}

