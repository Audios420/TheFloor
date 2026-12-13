import { NextRequest, NextResponse } from "next/server";
import { REASONS, unusualTrades, type Reason } from "@/lib/signals";

export const dynamic = "force-dynamic";

/** Recent buys flagged unusual. ?reason=size|first_position|direct|fast_filer|top_trader|committee */
export async function GET(req: NextRequest) {
  const r = req.nextUrl.searchParams.get("reason");
  if (r && !REASONS.includes(r as Reason)) return NextResponse.json({ error: "bad reason" }, { status: 400 });
  return NextResponse.json({ trades: await unusualTrades((r as Reason) || null) });
}
