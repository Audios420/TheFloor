import { NextRequest, NextResponse } from "next/server";
import { pool, userId } from "@/lib/db";

// { active: boolean } pauses (freezes tracking at today) or resumes.
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const uid = await userId();
  const b = await req.json();
  await pool.query(
    `UPDATE paper_portfolios SET active = $3, paused_at = CASE WHEN $3 THEN NULL ELSE current_date END
     WHERE id = $1 AND user_id = $2`, [Number(id), uid, !!b.active]);
  return NextResponse.json({ ok: true });
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const uid = await userId();
  await pool.query(`DELETE FROM paper_portfolios WHERE id = $1 AND user_id = $2`, [Number(id), uid]);
  return NextResponse.json({ ok: true });
}
