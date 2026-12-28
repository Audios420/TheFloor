import { NextRequest, NextResponse } from "next/server";
import { MIN_RANKED, parseHorizon, trackRecords, waitingRecords } from "@/lib/signals";

export const dynamic = "force-dynamic";

/** Members ranked by how their stock buys did when copied on the disclosure date (vs SPY), and those still waiting. ?h=30|90|180 */
export async function GET(req: NextRequest) {
  const h = parseHorizon(req.nextUrl.searchParams.get("h"));
  const [rows, waiting] = await Promise.all([trackRecords(h), waitingRecords(h)]);
  return NextResponse.json({ horizon: h, min_ranked: MIN_RANKED, rows, waiting });
}
