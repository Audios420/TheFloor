import { NextRequest, NextResponse } from "next/server";
import { searchMembers } from "@/lib/search";

export const dynamic = "force-dynamic";

// Member search (the Members screen, and picking a member to copy). Best match first; see lib/searchCore.ts.
export async function GET(req: NextRequest) {
  const s = (req.nextUrl.searchParams.get("q") || "").trim().slice(0, 60);
  if (s.length < 2) return NextResponse.json({ members: [] });
  return NextResponse.json(await searchMembers(s, 12));
}
