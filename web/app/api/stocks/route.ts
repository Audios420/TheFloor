import { NextRequest, NextResponse } from "next/server";
import { one, q } from "@/lib/db";
import { CHG_SQL, PRICE_JOINS, TRADE_COLS } from "@/lib/sql";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const s = (req.nextUrl.searchParams.get("q") || "").trim();
  if (s) {
    const rows = await q(`
      SELECT t.ticker, coalesce(sec.name, max(t.asset)) AS name, count(*)::int AS trades, max(t.disclosure_date) AS last
      FROM trades t LEFT JOIN securities sec ON sec.ticker = t.ticker
      WHERE t.ticker IS NOT NULL AND (t.ticker LIKE $1 OR lower(coalesce(sec.name, t.asset)) LIKE $2)
      GROUP BY t.ticker, sec.name ORDER BY (t.ticker = $3) DESC, trades DESC LIMIT 15`,
      [s.toUpperCase() + "%", "%" + s.toLowerCase() + "%", s.toUpperCase()]);
    return NextResponse.json({ results: rows });
  }
  const featured = await one(`
    SELECT t.ticker, sec.name, count(*) FILTER (WHERE t.type = 'buy')::int AS buys,
           count(*) FILTER (WHERE t.type = 'sell')::int AS sells,
           (SELECT close FROM prices p WHERE p.ticker = t.ticker ORDER BY d DESC LIMIT 1) AS price
    FROM trades t LEFT JOIN securities sec ON sec.ticker = t.ticker
    WHERE t.ticker IS NOT NULL AND t.trade_date >= current_date - 90
      AND EXISTS (SELECT 1 FROM prices p WHERE p.ticker = t.ticker)
    GROUP BY t.ticker, sec.name ORDER BY buys DESC, sells ASC LIMIT 1`);
  const latest = await q(`
    SELECT * FROM (
      SELECT DISTINCT ON (t.ticker) ${TRADE_COLS}, ${CHG_SQL}
      FROM trades t JOIN members m ON m.id = t.member_id LEFT JOIN securities s ON s.ticker = t.ticker
      ${PRICE_JOINS}
      WHERE t.ticker IS NOT NULL AND t.disclosure_date >= current_date - 120
      ORDER BY t.ticker, t.disclosure_date DESC, t.id DESC
    ) x ORDER BY disclosure_date DESC, id DESC LIMIT 30`);
  return NextResponse.json({ featured, latest });
}
