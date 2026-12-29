// Place a paper order: POST { ticker, side: "buy" | "sell", shares, client_key, from_trade? }.
// The page sends no price: the server fetches one and fills at it (lib/paper.ts). Pretend money only; nothing is
// sent to a brokerage. client_key is made once per confirm sheet, so a double tap fills once.
import { NextRequest, NextResponse } from "next/server";
import { fromThisSite, knownTicker, OrderError, placeOrder } from "@/lib/paper";
import { parseId, parseShares } from "@/lib/paperCore";
import { currentUser } from "@/lib/users";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!fromThisSite(req)) return NextResponse.json({ error: "Bad origin" }, { status: 403 });
  const me = await currentUser();
  const b = (await req.json().catch(() => null)) || {};
  const ticker = await knownTicker(b.ticker);
  if (!ticker) return NextResponse.json({ error: "Unknown stock" }, { status: 404 });
  const side = b.side === "sell" ? "sell" : b.side === "buy" ? "buy" : null;
  if (!side) return NextResponse.json({ error: "Pick buy or sell." }, { status: 400 });
  const shares = parseShares(b.shares);
  if (!shares) return NextResponse.json({ error: "Shares must be a whole number from 1 to 1,000,000." }, { status: 400 });
  const clientKey = typeof b.client_key === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(b.client_key) ? b.client_key : null;
  if (!clientKey) return NextResponse.json({ error: "Missing order key; reload the page and try again." }, { status: 400 });
  const fromTradeId = Number.isSafeInteger(Number(b.from_trade)) && Number(b.from_trade) > 0 ? Number(b.from_trade) : null;
  try {
    const o = await placeOrder(me.id, parseId((await params).id), { ticker, side, shares, clientKey, fromTradeId }, me.owner);
    return NextResponse.json({ order: o });
  } catch (e) {
    if (e instanceof OrderError) return NextResponse.json({ error: e.message }, { status: e.message === "Account not found" ? 404 : 409 });
    throw e;
  }
}
