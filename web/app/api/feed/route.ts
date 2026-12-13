import { NextRequest, NextResponse } from "next/server";
import { q } from "@/lib/db";
import { CHG_SQL, PRICE_JOINS, TRADE_COLS } from "@/lib/sql";

export const dynamic = "force-dynamic";
const PAGE = 30;

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const f = sp.get("f") || "all";
  const query = (sp.get("q") || "").trim();
  const offset = Math.max(0, Number(sp.get("offset") || 0));
  const where: string[] = ["t.disclosure_date IS NOT NULL"];
  const params: unknown[] = [];
  if (f === "buy") where.push("t.type = 'buy'");
  if (f === "sell") where.push("t.type = 'sell'");
  if (f === "senate") where.push("m.chamber = 'Senate'");
  if (f === "house") where.push("m.chamber = 'House'");
  if (f === "big") where.push("t.amount_low > 50000");
  if (query) {
    params.push(query.toUpperCase(), "%" + query.toLowerCase() + "%");
    where.push(`(t.ticker = $${params.length - 1} OR lower(m.full_name) LIKE $${params.length} OR lower(coalesce(s.name, t.asset)) LIKE $${params.length})`);
  }
  params.push(PAGE + 1, offset);
  const rows = await q(`
    SELECT ${TRADE_COLS}, ${CHG_SQL}
    FROM trades t JOIN members m ON m.id = t.member_id
    LEFT JOIN securities s ON s.ticker = t.ticker
    ${PRICE_JOINS}
    WHERE ${where.join(" AND ")}
    ORDER BY t.disclosure_date DESC, t.id DESC
    LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
  return NextResponse.json({ trades: rows.slice(0, PAGE), more: rows.length > PAGE, next: offset + PAGE });
}
