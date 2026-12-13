import { NextRequest, NextResponse } from "next/server";
import { pool, userId } from "@/lib/db";

// { member_id, follow: boolean, bell?: boolean }
export async function POST(req: NextRequest) {
  const uid = await userId();
  const b = await req.json();
  const mid = Number(b.member_id);
  if (!mid) return NextResponse.json({ error: "member_id required" }, { status: 400 });
  if (b.follow === false) {
    await pool.query("DELETE FROM follows WHERE user_id = $1 AND member_id = $2", [uid, mid]);
  } else {
    await pool.query(
      `INSERT INTO follows (user_id, member_id, bell) VALUES ($1, $2, coalesce($3, true))
       ON CONFLICT (user_id, member_id) DO UPDATE SET bell = coalesce($3, follows.bell)`,
      [uid, mid, typeof b.bell === "boolean" ? b.bell : null]);
  }
  return NextResponse.json({ ok: true });
}
