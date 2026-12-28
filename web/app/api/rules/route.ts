import { NextRequest, NextResponse } from "next/server";
import { pool, userId } from "@/lib/db";

const RULES = ["big_trade", "committee_sector", "late_filing", "cluster", "top_trader", "high_score", "watch_exit",
  "flag_election", "flag_hearing", "flag_insider"];

export async function POST(req: NextRequest) {
  const uid = await userId();
  const b = await req.json();
  if (!RULES.includes(b.rule)) return NextResponse.json({ error: "bad rule" }, { status: 400 });
  // Only the Floor Score level can be set here: 50 to 95.
  const threshold = b.rule === "high_score" && Number.isFinite(Number(b.threshold)) ? Math.max(50, Math.min(95, Math.round(Number(b.threshold)))) : null;
  if (threshold !== null) {
    await pool.query(
      `INSERT INTO alert_rules (user_id, rule, enabled, threshold) VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id, rule) DO UPDATE SET enabled = $3, threshold = $4`, [uid, b.rule, !!b.enabled, threshold]);
  } else {
    await pool.query(
      `INSERT INTO alert_rules (user_id, rule, enabled) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, rule) DO UPDATE SET enabled = $3`, [uid, b.rule, !!b.enabled]);
  }
  return NextResponse.json({ ok: true });
}
