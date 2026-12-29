// What a paper order for a stock would fill at right now: GET ?ticker=. Shown on the confirm sheet; the order
// route fetches its own price again when it fills, so this is a preview only.
import { NextRequest, NextResponse } from "next/server";
import { one } from "@/lib/db";
import { knownTicker, quoteFor } from "@/lib/paper";
import { currentUser } from "@/lib/users";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const ticker = await knownTicker(req.nextUrl.searchParams.get("ticker"));
  if (!ticker) return NextResponse.json({ error: "Unknown stock" }, { status: 404 });
  const me = await currentUser();
  const q = await quoteFor(ticker, me.owner);
  const held = await one<{ h: { account_id: number; shares: number }[] }>(
    `SELECT coalesce(json_agg(json_build_object('account_id', p.account_id, 'shares', p.shares)), '[]') AS h
     FROM paper_positions p JOIN paper_accounts a ON a.id = p.account_id WHERE a.user_id = $1 AND p.ticker = $2`, [me.id, ticker]);
  // A member trade being copied: its disclosed dollar range, to suggest a share count.
  const from = Number(req.nextUrl.searchParams.get("from"));
  const trade = Number.isSafeInteger(from) && from > 0 ? await one(`SELECT t.id, t.amount_low, t.amount_high, t.type, to_char(t.trade_date, 'YYYY-MM-DD') AS trade_date, m.full_name
                                   FROM trades t JOIN members m ON m.id = t.member_id WHERE t.id = $1 AND t.ticker = $2`, [from, ticker]) : null;
  return NextResponse.json({ ticker, ...q, held: held?.h ?? [], trade }, { headers: { "Cache-Control": "private, no-store" } });
}
