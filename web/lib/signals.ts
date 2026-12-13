// Screening signals: member track records (worker floor/track.py), and later clusters and unusual trades.
// Every figure is an estimate from disclosed ranges.
import { q } from "./db";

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

/** One member's record at every horizon. */
export async function memberTrack(memberId: number) {
  return q<{ horizon: number; n: number; hits: number; mean_excess: number | null; shrunk: number | null }>(`
    SELECT horizon, n, hits, round(mean_excess::numeric, 2)::float AS mean_excess, round(shrunk::numeric, 2)::float AS shrunk
    FROM member_track_record WHERE member_id = $1 ORDER BY horizon`, [memberId]);
}

export const SIGNALS_NOTE =
  "Screening signals from estimates of disclosed ranges. Past results don't predict future returns. Not investment advice.";
