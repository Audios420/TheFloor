import { NextResponse } from "next/server";
import { clusters } from "@/lib/signals";

export const dynamic = "force-dynamic";

/** Tickers 3+ members bought within 30 days, with a buy disclosed in the last 60. */
export async function GET() {
  return NextResponse.json({ clusters: await clusters() });
}
