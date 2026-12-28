import { NextRequest, NextResponse } from "next/server";
import { moneyFlow } from "@/lib/v2/flow";

export const dynamic = "force-dynamic";

/**
 * Congress money flow by sector: estimated stock buying minus selling (range midpoints) by trade date over the last
 * ?days= (30 or 90), beside each sector's average stock move over the same days. Options are left out.
 * Recent weeks fill in as filings arrive (members have up to 45 days to disclose).
 */
export async function GET(req: NextRequest) {
  const days = req.nextUrl.searchParams.get("days") === "30" ? 30 : 90;
  const rows = await moneyFlow(days);
  return NextResponse.json({ days, sectors: rows });
}
