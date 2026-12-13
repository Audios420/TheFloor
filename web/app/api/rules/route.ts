import { NextRequest, NextResponse } from "next/server";
import { pool, userId } from "@/lib/db";

export async function POST(req: NextRequest) {
  const uid = await userId();
  const b = await req.json();
  if (!["big_trade", "committee_sector", "late_filing", "cluster", "top_trader"].includes(b.rule)) return NextResponse.json({ error: "bad rule" }, { status: 400 });
  await pool.query(
    `INSERT INTO alert_rules (user_id, rule, enabled) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, rule) DO UPDATE SET enabled = $3`, [uid, b.rule, !!b.enabled]);
  return NextResponse.json({ ok: true });
}
