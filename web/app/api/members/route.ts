import { NextRequest, NextResponse } from "next/server";
import { q } from "@/lib/db";

export const dynamic = "force-dynamic";

// Member search (for follows and mirrors).
export async function GET(req: NextRequest) {
  const s = (req.nextUrl.searchParams.get("q") || "").trim().toLowerCase();
  if (s.length < 2) return NextResponse.json({ members: [] });
  const rows = await q(`
    SELECT m.slug, m.id, m.full_name, m.party, m.state, m.chamber,
           (SELECT count(*)::int FROM trades t WHERE t.member_id = m.id) AS trades
    FROM members m WHERE lower(m.full_name) LIKE $1
    ORDER BY trades DESC, m.in_office DESC, m.full_name LIMIT 12`, ["%" + s + "%"]);
  return NextResponse.json({ members: rows });
}
