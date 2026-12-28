import { NextRequest, NextResponse } from "next/server";
import { one, q, userId } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ ticker: string }> }) {
  const ticker = (await params).ticker.toUpperCase();
  const uid = await userId();
  const [sec, prices, trades, watch] = await Promise.all([
    one(`SELECT name, sector, industry FROM securities WHERE ticker = $1`, [ticker]),
    q(`SELECT d, close FROM prices WHERE ticker = $1 AND d >= current_date - 92 ORDER BY d`, [ticker]),
    q(`SELECT t.id, t.type, t.amount_low, t.amount_high, t.trade_date, t.disclosure_date, t.owner, t.asset, t.option_kind, t.option_strike, t.option_expiry,
              m.slug, m.full_name, m.party, m.state, m.chamber
       FROM trades t JOIN members m ON m.id = t.member_id
       WHERE t.ticker = $1 AND t.trade_date >= current_date - 365
       ORDER BY t.trade_date DESC, t.id DESC`, [ticker]),
    one(`SELECT enabled FROM ticker_watches WHERE user_id = $1 AND ticker = $2`, [uid, ticker]),
  ]);
  if (!sec && trades.length === 0) {
    const any = await one(`SELECT asset FROM trades WHERE ticker = $1 LIMIT 1`, [ticker]);
    if (!any) return NextResponse.json({ error: "No disclosed trades for this ticker" }, { status: 404 });
  }
  const fallbackName = sec?.name || (await one(`SELECT asset FROM trades WHERE ticker = $1 ORDER BY id DESC LIMIT 1`, [ticker]))?.asset;
  return NextResponse.json({ ticker, name: fallbackName || ticker, sector: sec?.sector || "Other", industry: sec?.industry || null,
    prices, trades, watching: !!watch?.enabled });
}
