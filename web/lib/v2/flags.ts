// Context flags from the worker (floor/context.py, table trade_flags): coincidences worth a look on a trade.
// They are shown beside a trade but never feed the Floor Score (lib/v2/score.ts) until they are backtested.
import { q } from "../db";
import type { TradeFlag } from "@/components/v2/flags";

/** Adds `flags` to each row that has an `id`. One query for the whole page. */
export async function attachFlags<T>(rows: T[]): Promise<(T & { flags: TradeFlag[] })[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => (r as { id: number }).id);
  const found = await q<{ trade_id: number; kind: string; detail: Record<string, unknown> }>(
    `SELECT trade_id, kind, detail FROM trade_flags WHERE trade_id = ANY($1::bigint[]) ORDER BY kind`, [ids]);
  const by = new Map<number, TradeFlag[]>();
  for (const f of found) {
    const list = by.get(f.trade_id) || [];
    list.push({ kind: f.kind, detail: f.detail });
    by.set(f.trade_id, list);
  }
  return rows.map((r) => ({ ...r, flags: by.get((r as { id: number }).id) || [] }));
}

/** SQL: the trade (alias t) has at least one context flag. */
export const FLAGGED_SQL = `EXISTS (SELECT 1 FROM trade_flags tf WHERE tf.trade_id = t.id)`;
