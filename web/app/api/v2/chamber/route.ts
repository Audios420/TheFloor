import { NextResponse } from "next/server";
import { seats } from "@/lib/v2/chamber";

export const dynamic = "force-dynamic";

/** Members in office with their trades disclosed this week, for the Chamber drawing. */
export async function GET() {
  return NextResponse.json({ seats: await seats(7) });
}
