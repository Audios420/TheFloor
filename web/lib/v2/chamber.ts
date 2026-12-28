// Members in office, with what they disclosed this week, for the Chamber drawing.
import { q } from "../db";
import { CHG_SQL, TRADE_COLS } from "../sql";
import { scoreAll, scoreContext } from "./score";

export interface Seat {
  slug: string; full_name: string; party: "D" | "R" | "I" | null; state: string | null; chamber: "House" | "Senate";
  trades7: number; top_score: number | null;
}

/** Every member in office. trades7 = trades disclosed in the last `days` days; top_score = their best Floor Score among them. */
export async function seats(days = 7): Promise<Seat[]> {
  const [members, recent, ctx] = await Promise.all([
    q<Omit<Seat, "trades7" | "top_score"> & { id: number }>(
      `SELECT m.id, m.slug, m.full_name, m.party, m.state, m.chamber FROM members m WHERE m.in_office ORDER BY m.chamber, m.state, m.full_name`),
    q(`SELECT ${TRADE_COLS}, ${CHG_SQL}, t.member_id FROM trades t JOIN members m ON m.id = t.member_id
       LEFT JOIN securities s ON s.ticker = t.ticker
       WHERE t.disclosure_date >= current_date - $1::int AND m.in_office`, [days]),
    scoreContext(),
  ]);
  const by = new Map<number, { n: number; best: number | null }>();
  recent.forEach((r: any) => {
    const sc = scoreAll([r], ctx)[0].floor_score;
    const cur = by.get(r.member_id) || { n: 0, best: null };
    cur.n++;
    if (sc !== null && (cur.best === null || sc > cur.best)) cur.best = sc;
    by.set(r.member_id, cur);
  });
  return members.map(({ id, ...m }) => ({ ...m, trades7: by.get(id)?.n || 0, top_score: by.get(id)?.best ?? null }));
}
