// Your watched tickers with what Congress did in them lately.
import { NextResponse } from "next/server";
import { q, userId } from "@/lib/db";
import { clusterBuys } from "@/lib/analysis";
import { bullishBuy } from "@/lib/sql";

export const dynamic = "force-dynamic";

export async function GET() {
  const uid = await userId();
  const [rows, clusters] = await Promise.all([
    q(`SELECT w.ticker, w.enabled, s.name,
              (SELECT count(*)::int FROM trades t WHERE t.ticker = w.ticker AND ${bullishBuy("t")} AND t.trade_date >= current_date - 90) AS buys_90,
              (SELECT count(*)::int FROM trades t WHERE t.ticker = w.ticker AND t.type = 'sell' AND t.trade_date >= current_date - 90) AS sells_90,
              (SELECT close FROM prices p WHERE p.ticker = w.ticker ORDER BY d DESC LIMIT 1) AS price,
              (SELECT round(((p1.close / nullif(p0.close, 0) - 1) * 100)::numeric, 2)
                 FROM (SELECT close FROM prices WHERE ticker = w.ticker ORDER BY d DESC LIMIT 1) p1,
                      (SELECT close FROM prices WHERE ticker = w.ticker AND d <= current_date - 30 ORDER BY d DESC LIMIT 1) p0) AS chg_30,
              last.type AS last_type, last.disclosure_date AS last_disclosed, last.full_name AS last_member, last.chamber AS last_chamber,
              last.option_kind AS last_option
       FROM ticker_watches w
       LEFT JOIN securities s ON s.ticker = w.ticker
       LEFT JOIN LATERAL (
         SELECT t.type, t.disclosure_date, t.option_kind, m.full_name, m.chamber FROM trades t JOIN members m ON m.id = t.member_id
         WHERE t.ticker = w.ticker AND t.disclosure_date IS NOT NULL ORDER BY t.disclosure_date DESC, t.id DESC LIMIT 1) last ON true
       WHERE w.user_id = $1
       ORDER BY last.disclosure_date DESC NULLS LAST, w.ticker`, [uid]),
    clusterBuys(3, 60, 200),
  ]);
  const inCluster = new Set(clusters.map((c: any) => c.ticker));
  return NextResponse.json({ rows: rows.map((r) => ({ ...r, in_cluster: inCluster.has(r.ticker) })) });
}
