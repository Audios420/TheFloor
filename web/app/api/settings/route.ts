import { NextRequest, NextResponse } from "next/server";
import { pool, userId } from "@/lib/db";

export async function POST(req: NextRequest) {
  const uid = await userId();
  const b = await req.json();
  await pool.query(
    `UPDATE alert_settings SET in_app = coalesce($2, in_app), email = coalesce($3, email) WHERE user_id = $1`,
    [uid, typeof b.in_app === "boolean" ? b.in_app : null, typeof b.email === "boolean" ? b.email : null]);
  return NextResponse.json({ ok: true });
}
