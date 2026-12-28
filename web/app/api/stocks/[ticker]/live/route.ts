// Recent prices for a stock page: GET ?range=1D (5-minute candles for the latest trading day, plus the current price)
// or ?range=1W (30-minute candles for the last five). Fetched on view and cached briefly in lib/quotes.ts.
import { NextRequest, NextResponse } from "next/server";
import { one } from "@/lib/db";
import { live, type Range } from "@/lib/quotes";
import { currentUser } from "@/lib/users";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, { params }: { params: Promise<{ ticker: string }> }) {
  const ticker = (await params).ticker.toUpperCase();
  const range: Range = req.nextUrl.searchParams.get("range") === "1W" ? "1W" : "1D";
  if (!/^[A-Z][A-Z0-9.-]{0,9}$/.test(ticker)) return NextResponse.json({ error: "Unknown stock" }, { status: 404 });
  // Only stocks the app already knows, so a signed-in user can't make the server look up anything at all.
  const known = await one(`SELECT 1 FROM securities WHERE ticker = $1 UNION ALL SELECT 1 FROM prices WHERE ticker = $1 LIMIT 1`, [ticker]);
  if (!known) return NextResponse.json({ error: "Unknown stock" }, { status: 404 });
  // Alpaca's market data is licensed to the account holder for their own use, so only the owner sees it;
  // other users get Yahoo's prices.
  const me = await currentUser();
  const v = await live(ticker, range, me.owner);
  if (!v) return NextResponse.json({ error: "No recent prices right now" }, { status: 503 });
  return NextResponse.json(v, { headers: { "Cache-Control": "private, max-age=30" } });
}
