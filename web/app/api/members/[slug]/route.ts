import { NextRequest, NextResponse } from "next/server";
import { analytics, one, q, userId } from "@/lib/db";
import { memberTrack } from "@/lib/signals";

export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const m = await one(`SELECT id, slug, bioguide, full_name, party, state, district, chamber, in_office FROM members WHERE slug = $1`, [slug]);
  if (!m) return NextResponse.json({ error: "Member not found" }, { status: 404 });
  const uid = await userId();
  const [committees, follow, track] = await Promise.all([
    q(`SELECT c.id, c.name, mc.role, c.sectors FROM member_committees mc JOIN committees c ON c.id = mc.committee_id
       WHERE mc.member_id = $1 ORDER BY (mc.role IS NULL), c.name`, [m.id]),
    one(`SELECT bell FROM follows WHERE user_id = $1 AND member_id = $2`, [uid, m.id]),
    memberTrack(m.id),
  ]);
  let profile = null, profile_error: string | undefined;
  try {
    profile = await analytics(`/member/${m.id}`);
  } catch (e) {
    profile_error = String(e);
  }
  return NextResponse.json({ ...m, committees, following: !!follow, bell: !!follow?.bell, track, profile, profile_error });
}
