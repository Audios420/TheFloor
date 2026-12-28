// Floor Score (beta): one 0-99 rating per bullish buy, from signals the worker already stores.
// Weights are a first guess, to be replaced by backtest results (see the v2 plan). Sells and bought puts get no score.
import { clusterBuys } from "../analysis";
import { topTraderIds } from "../signals";

export const SCORE_NOTE =
  "Floor Score (beta) combines cluster buying, the member's copy-from-disclosure record, unusual size, first buys, own-account trades, committee sectors and filing speed. The weights are a first guess until they are backtested. Not investment advice.";

export type ScoreReason = "cluster" | "top_trader" | "size" | "first_position" | "direct" | "committee" | "fast_filer" | "ran_up";

export interface ScoreInput {
  member_id: number;
  ticker: string | null;
  type: string;
  option_kind?: string | null;
  unusual?: string[] | null;
  committee_hit?: boolean;
  chg_disc?: number | null;
}

export interface Scored { floor_score: number | null; reasons: ScoreReason[] }

const WEIGHT: Record<ScoreReason, number> = {
  cluster: 22, top_trader: 22, size: 10, first_position: 8, direct: 8, committee: 10, fast_filer: 8, ran_up: -12,
};
const BASE = 28;

export interface ScoreContext { clusterTickers: Set<string>; topTraders: Set<number> }

export async function scoreContext(): Promise<ScoreContext> {
  const [cl, top] = await Promise.all([clusterBuys(3, 60, 300), topTraderIds()]);
  return { clusterTickers: new Set(cl.map((c: any) => c.ticker)), topTraders: top };
}

/** Score one trade. Exported for tests and for routes that already hold the context. */
export function scoreOne(t: ScoreInput, ctx: ScoreContext): Scored {
  if (t.type !== "buy" || t.option_kind === "put") return { floor_score: null, reasons: [] };
  const reasons = new Set<ScoreReason>();
  if (t.ticker && ctx.clusterTickers.has(t.ticker)) reasons.add("cluster");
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
