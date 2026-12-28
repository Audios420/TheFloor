// One filing and every trade in it, best Floor Score first, for the page a folded card opens.
import { NextRequest, NextResponse } from "next/server";
import { one, q } from "@/lib/db";
import { CHG_SQL, TRADE_COLS } from "@/lib/sql";
import { attachFlags } from "@/lib/v2/flags";
import { scoreAll, scoreContext } from "@/lib/v2/score";
import { filingLink } from "@/lib/v2/tradeCore";

export const dynamic = "force-dynamic";
const MAX = 3000;

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const id = Number((await params).id);
  if (!Number.isSafeInteger(id) || id <= 0) return NextResponse.json({ error: "Filing not found" }, { status: 404 });
  const f = await one(`SELECT f.id, f.chamber, f.filing_date, f.url, f.status, f.trade_count, m.slug, m.full_name, m.party, m.state
                       FROM filings f LEFT JOIN members m ON m.id = f.member_id WHERE f.id = $1`, [id]);
  if (!f) return NextResponse.json({ error: "Filing not found" }, { status: 404 });
  const [rows, ctx] = await Promise.all([
    q(`SELECT ${TRADE_COLS}, ${CHG_SQL}, t.member_id FROM trades t JOIN members m ON m.id = t.member_id
       LEFT JOIN securities s ON s.ticker = t.ticker WHERE t.filing_id = $1 ORDER BY t.trade_date DESC NULLS LAST, t.id DESC LIMIT ${MAX}`, [id]),
    scoreContext(),
  ]);
  const scored = scoreAll(rows as any[], ctx).sort((a, b) => (b.floor_score ?? -1) - (a.floor_score ?? -1));
  const offset = Math.max(0, Number(req.nextUrl.searchParams.get("offset")) || 0);
  const page = scored.slice(offset, offset + 50);
  const { url, ...meta } = f;
  return NextResponse.json({
    filing: { ...meta, link: filingLink(url), trades: rows.length, scored: scored.filter((r) => r.floor_score !== null).length },
    trades: await attachFlags(page), more: offset + 50 < scored.length, next: offset + 50,
  });
}
