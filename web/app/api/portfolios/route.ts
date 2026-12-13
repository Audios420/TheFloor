import { NextRequest, NextResponse } from "next/server";
import { analytics, one, pool, q, userId } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET() {
  const uid = await userId();
  const rows = await q(`
    SELECT p.id, p.amount, p.start_date, p.active, p.paused_at, p.created_at,
           m.id AS member_id, m.slug, m.full_name, m.party, m.state, m.chamber
    FROM paper_portfolios p JOIN members m ON m.id = p.member_id
    WHERE p.user_id = $1 ORDER BY p.created_at DESC`, [uid]);
  const out = await Promise.all(rows.map(async (r) => {
    const qs = new URLSearchParams({ member_id: String(r.member_id), amount: String(r.amount), start: r.start_date });
    if (r.paused_at) qs.set("paused_at", r.paused_at);
    try {
      return { ...r, sim: await analytics(`/mirror?${qs}`) };
    } catch (e) {
      return { ...r, sim: null, error: String(e) };
    }
  }));
  return NextResponse.json({ portfolios: out });
}

// { member_id | slug, amount, start_date }
export async function POST(req: NextRequest) {
  const uid = await userId();
  const b = await req.json();
  const m = b.member_id ? { id: Number(b.member_id) } : await one(`SELECT id FROM members WHERE slug = $1`, [b.slug]);
  const amount = Number(b.amount);
  const start = String(b.start_date || "");
  if (!m?.id) return NextResponse.json({ error: "Pick a member" }, { status: 400 });
  if (!(amount > 0 && amount <= 1e9)) return NextResponse.json({ error: "Amount must be between $1 and $1B" }, { status: 400 });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || start < "2024-01-01" || new Date(start) > new Date())
    return NextResponse.json({ error: "Start date must be between 2024-01-01 and today" }, { status: 400 });
  const r = await one(`INSERT INTO paper_portfolios (user_id, member_id, amount, start_date) VALUES ($1,$2,$3,$4) RETURNING id`,
    [uid, m.id, amount, start]);
  return NextResponse.json({ id: r.id });
}
