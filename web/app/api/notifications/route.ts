import { NextResponse } from "next/server";
import { pool, userId } from "@/lib/db";

// Mark everything read.
export async function POST() {
  const uid = await userId();
  await pool.query("UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL", [uid]);
  return NextResponse.json({ ok: true });
}
