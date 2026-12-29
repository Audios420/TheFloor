import { NextResponse } from "next/server";
import { one, pool, userId } from "@/lib/db";
import { SITE_NAME } from "@/lib/site";

export async function POST() {
  const uid = await userId();
  const t = await one(`SELECT t.ticker, t.type, t.amount_low, t.amount_high, m.full_name, m.chamber FROM trades t
                       JOIN members m ON m.id = t.member_id WHERE t.ticker IS NOT NULL ORDER BY t.disclosure_date DESC, t.id DESC LIMIT 1`);
  const title = t
    ? `Test: ${t.chamber === "Senate" ? "Sen." : "Rep."} ${t.full_name} ${t.type === "buy" ? "bought" : "sold"} ${t.ticker}.`
    : `Test alert from ${SITE_NAME}.`;
  await pool.query(`INSERT INTO notifications (user_id, kind, title, body) VALUES ($1, 'test', $2, $3)`,
    [uid, title, "This is what an alert looks like. Real alerts arrive after each 6-hourly sync."]);
  const s = await one(`SELECT email FROM alert_settings WHERE user_id = $1`, [uid]);
  let email: { sent: boolean; reason?: string } = { sent: false, reason: "Email delivery is off" };
  if (s?.email) {
    try {
      const r = await fetch((process.env.ANALYTICS_URL || "http://analytics:8000") + "/test-email", { method: "POST" });
      email = await r.json();
    } catch (e) {
      email = { sent: false, reason: String(e) };
    }
  }
  return NextResponse.json({ ok: true, title, email });
}
