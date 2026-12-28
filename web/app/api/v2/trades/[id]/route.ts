// One trade, for its own page: the trade, how its Floor Score adds up, the price move before and after it became
// public (daily closes from the stored prices), its context flags, and its filing.
import { NextRequest, NextResponse } from "next/server";
import { one, q } from "@/lib/db";
import { CHG_SQL, TRADE_COLS } from "@/lib/sql";
import { attachFlags } from "@/lib/v2/flags";
import { scoreAll, scoreContext } from "@/lib/v2/score";
import { breakdown } from "@/lib/v2/scoreCore";
import { filingLink, moves, type Close } from "@/lib/v2/tradeCore";

export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const id = Number((await params).id);
  if (!Number.isSafeInteger(id) || id <= 0) return NextResponse.json({ error: "Trade not found" }, { status: 404 });
  const t = await one(`
    SELECT ${TRADE_COLS}, ${CHG_SQL}, t.member_id, t.description, t.asset_type, to_jsonb(t) ->> 'amended_on' AS amended_on,
           f.filing_date, f.chamber AS filing_chamber, f.url AS filing_url,
           (SELECT count(*)::int FROM trades x WHERE x.filing_id = t.filing_id) AS filing_trades
    FROM trades t JOIN members m ON m.id = t.member_id
    LEFT JOIN securities s ON s.ticker = t.ticker
    LEFT JOIN filings f ON f.id = t.filing_id
    WHERE t.id = $1`, [id]);
  if (!t) return NextResponse.json({ error: "Trade not found" }, { status: 404 });
  const ctx = await scoreContext();
  const [scored] = scoreAll([t], ctx);
  const from = t.trade_date || t.disclosure_date;
  const [stock, spy] = t.ticker && from && !t.option_kind
    ? await Promise.all([
        q<Close>(`SELECT to_char(d, 'YYYY-MM-DD') AS d, close FROM prices WHERE ticker = $1 AND d >= $2::date - 14 ORDER BY d`, [t.ticker, from]),
        q<Close>(`SELECT to_char(d, 'YYYY-MM-DD') AS d, close FROM prices WHERE ticker = 'SPY' AND d >= $1::date - 14 ORDER BY d`, [from]),
      ])
    : [[], []];
  const [withFlags] = await attachFlags([scored]);
  const { member_id: _m, filing_url, ...rest } = withFlags as any;
  return NextResponse.json({
    trade: rest,
    score: breakdown(t, scored.reasons, scored.floor_score),
    moves: moves(stock, spy, t.trade_date, t.disclosure_date),
    chart: { stock, spy },
    filing: { id: t.filing_id, trades: t.filing_trades, filed: t.filing_date, chamber: t.filing_chamber, link: filingLink(t.source_url || filing_url) },
  }, { headers: { "Cache-Control": "private, max-age=60" } });
}
