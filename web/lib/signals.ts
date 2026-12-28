// Screening signals: member track records (worker floor/track.py), and later clusters and unusual trades.
// Every figure is an estimate from disclosed ranges.
import { q } from "./db";
import { clusterBuys } from "./analysis";
import { CHG_SQL, TRADE_COLS } from "./sql";
import type { OwnRow, RecordRow } from "./v2/trackCore";

export const HORIZONS = [30, 90, 180] as const;
export type Horizon = (typeof HORIZONS)[number];
/** Members need this many measured buys (at the chosen horizon) to be ranked. Matches MIN_RANKED in floor/track.py. */
export const MIN_RANKED = 10;

export const parseHorizon = (v: unknown): Horizon => (HORIZONS.includes(Number(v) as Horizon) ? (Number(v) as Horizon) : 90);

export interface TrackRow {
  slug: string; full_name: string; party: "D" | "R" | "I" | null; state: string | null; chamber: "House" | "Senate";
  n: number; hits: number; hit_rate: number | null; mean_excess: number | null; shrunk: number | null;
  latest_buy: string | null; ranked: boolean;
}

export interface WaitingRow {
  slug: string; full_name: string; party: "D" | "R" | "I" | null; state: string | null; chamber: "House" | "Senate";
  waiting: number; next_due: string;
}

/** Members ranked by shrunk excess return vs SPY at `horizon` days, then (greyed) those with too few buys. */
export async function trackRecords(horizon: Horizon, limit = 100): Promise<TrackRow[]> {
  return q<TrackRow>(`
    SELECT m.slug, m.full_name, m.party, m.state, m.chamber, r.n, r.hits,
           CASE WHEN r.n > 0 THEN round(100.0 * r.hits / r.n, 1)::float END AS hit_rate,
           round(r.mean_excess::numeric, 2)::float AS mean_excess, round(r.shrunk::numeric, 2)::float AS shrunk,
           r.latest_buy, r.n >= $2 AS ranked
    FROM member_track_record r JOIN members m ON m.id = r.member_id
    WHERE r.horizon = $1 AND r.n > 0
    ORDER BY (r.n >= $2) DESC, r.shrunk DESC NULLS LAST, r.n DESC
    LIMIT $3`, [horizon, MIN_RANKED, limit]);
}

/** Right after an update the web app can be up a moment before the worker has added new columns; then use `old`. */
async function orBefore<T>(now: Promise<T>, old: () => Promise<T>): Promise<T> {
  try { return await now; } catch (e: any) {
    if (e?.code === "42P01" || e?.code === "42703") return old();   // no such table, no such column
    throw e;
  }
}

/** Members with no measured buy at `horizon` yet, soonest first result first. The Members page lists them under the ranking. */
export async function waitingRecords(horizon: Horizon, limit = 100): Promise<WaitingRow[]> {
  return orBefore(q<WaitingRow>(`
    SELECT m.slug, m.full_name, m.party, m.state, m.chamber, r.waiting, r.next_due
    FROM member_track_record r JOIN members m ON m.id = r.member_id
    WHERE r.horizon = $1 AND r.n = 0 AND r.waiting > 0 AND r.next_due IS NOT NULL
    ORDER BY r.next_due, r.waiting DESC, m.full_name LIMIT $2`, [horizon, limit]), async () => []);
}

/** One member's record at every horizon, with what isn't measured and why. */
export async function memberTrack(memberId: number): Promise<(RecordRow & { shrunk: number | null })[]> {
  const cols = `horizon, n, hits, round(mean_excess::numeric, 2)::float AS mean_excess, round(shrunk::numeric, 2)::float AS shrunk`;
  const from = `FROM member_track_record WHERE member_id = $1 ORDER BY horizon`;
  return orBefore(q(`SELECT ${cols}, waiting, next_due, grade_due, unpriced, too_old ${from}`, [memberId]),
    () => q(`SELECT ${cols} ${from}`, [memberId]));
}

/**
 * How the member's own buys did, from the day they bought. For the member page only: nobody could have copied these
 * results, so never use them for the grade, the ranking, top traders or the Floor Score.
 */
export async function memberOwn(memberId: number): Promise<OwnRow[]> {
  return orBefore(q<OwnRow>(`
    SELECT horizon, n, hits, round(mean_excess::numeric, 2)::float AS mean_excess, round(mean_stock::numeric, 2)::float AS mean_stock,
           round(mean_spy::numeric, 2)::float AS mean_spy, waiting, next_due, unpriced, too_old
    FROM member_own_record WHERE member_id = $1 ORDER BY horizon`, [memberId]), async () => []);
}

/** Top 20% of ranked members by shrunk 90-day score. Same rule as TOP_TRADERS_SQL in floor/signals.py. */
export async function topTraderIds(): Promise<Set<number>> {
  const rows = await q<{ member_id: number }>(`
    SELECT member_id FROM (
      SELECT member_id, percent_rank() OVER (ORDER BY shrunk) AS pr
      FROM member_track_record WHERE horizon = 90 AND n >= $1 AND shrunk IS NOT NULL
    ) x WHERE pr >= 0.8`, [MIN_RANKED]);
  return new Set(rows.map((r) => r.member_id));
}

export const REASONS = ["size", "first_position", "direct", "fast_filer", "top_trader", "committee"] as const;
export type Reason = (typeof REASONS)[number];

/** Clusters: 3+ members bought the same ticker within 30 days, one disclosed in the last 60. Strength 1-3. */
export async function clusters(limit = 50) {
  const [rows, top] = await Promise.all([clusterBuys(3, 60, limit), topTraderIds()]);
  return rows.map(({ member_ids, any_unusual, ...r }: any) => {
    const top_traders = (member_ids as number[]).filter((id) => top.has(id)).length;
    return { ...r, top_traders, strength: 1 + (top_traders > 0 ? 1 : 0) + (any_unusual ? 1 : 0) };
  });
}

/** Buys flagged unusual (trades.unusual) and disclosed in the last 60 days, newest first. Strength 1-3. */
export async function unusualTrades(reason: Reason | null, limit = 100) {
  const params: unknown[] = [limit];
  if (reason) params.push(reason);
  const [rows, cl] = await Promise.all([
    q(`SELECT ${TRADE_COLS}, ${CHG_SQL}, t.member_id
       FROM trades t JOIN members m ON m.id = t.member_id LEFT JOIN securities s ON s.ticker = t.ticker
       WHERE t.unusual IS NOT NULL AND t.disclosure_date >= current_date - 60 ${reason ? "AND $2 = ANY(t.unusual)" : ""}
       ORDER BY t.disclosure_date DESC, t.id DESC LIMIT $1`, params),
    clusterBuys(3, 60, 200),
  ]);
  const inCluster = new Set(cl.map((c: any) => c.ticker));
  return rows.map(({ member_id, ...r }: any) => {
    const other = (r.unusual as string[]).some((x) => x !== "top_trader");
    const top = (r.unusual as string[]).includes("top_trader");
    const cluster = !!r.ticker && inCluster.has(r.ticker);
    return { ...r, in_cluster: cluster, strength: (other ? 1 : 0) + (top ? 1 : 0) + (cluster ? 1 : 0) };
  });
}

export const SIGNALS_NOTE =
  "Screening signals from estimates of disclosed ranges. Past results don't predict future returns. Not investment advice.";
