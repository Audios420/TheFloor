// Ranking scored buys for the top Floor Scores lists. No "@/" imports here, so web/tests can load this file with Node.
//
// Every buy disclosed in the window is ranked, not only the newest few hundred, and a filing with many scored buys (one
// member's report of hundreds of trades, say) shows as a single card for its best buy, which opens the whole filing.
// Without that, one big filing filled every top spot.

/** A filing with more scored buys than this in the list shows as one card. */
export const FOLD_AT = 3;

export interface FilingGroup { filing_id: number; count: number }
export interface RankRow { id: number; filing_id?: number | null; floor_score: number | null; disclosure_date?: string | null }

const day = (d: unknown) => (d instanceof Date ? d.toISOString() : String(d ?? "")).slice(0, 10);

/** Scored rows, best first (ties: newer disclosure, then newer id), with big filings folded into their best buy. */
export function rankScored<T extends RankRow>(rows: T[], foldAt = FOLD_AT): (T & { filing_group?: FilingGroup })[] {
  const scored = rows.filter((r) => r.floor_score !== null && r.floor_score !== undefined);
  scored.sort((a, b) => (b.floor_score! - a.floor_score!) || day(b.disclosure_date).localeCompare(day(a.disclosure_date)) || b.id - a.id);
  const per = new Map<number, number>();
  for (const r of scored) if (r.filing_id) per.set(r.filing_id, (per.get(r.filing_id) || 0) + 1);
  const shown = new Set<number>();
  const out: (T & { filing_group?: FilingGroup })[] = [];
  for (const r of scored) {
    const n = r.filing_id ? per.get(r.filing_id)! : 1;
    if (n <= foldAt) { out.push(r); continue; }
    if (shown.has(r.filing_id!)) continue;
    shown.add(r.filing_id!);
    out.push({ ...r, filing_group: { filing_id: r.filing_id!, count: n } });
  }
  return out;
}
