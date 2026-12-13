import { NextResponse } from "next/server";
import { one, q, userId } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET() {
  const uid = await userId();
  const [follows, watches, rules, settings, notifications, unread] = await Promise.all([
    q(`SELECT m.id, m.slug, m.full_name, m.party, m.state, m.chamber, f.bell FROM follows f JOIN members m ON m.id = f.member_id
       WHERE f.user_id = $1 ORDER BY f.created_at`, [uid]),
    q(`SELECT w.ticker, w.enabled, coalesce(s.name, w.ticker) AS name FROM ticker_watches w
       LEFT JOIN securities s ON s.ticker = w.ticker WHERE w.user_id = $1 ORDER BY w.created_at`, [uid]),
    q(`SELECT rule, enabled, threshold FROM alert_rules WHERE user_id = $1`, [uid]),
    one(`SELECT in_app, email FROM alert_settings WHERE user_id = $1`, [uid]),
    q(`SELECT n.id, n.kind, n.title, n.body, n.created_at, n.read_at, m.slug, t.ticker
       FROM notifications n LEFT JOIN trades t ON t.id = n.trade_id LEFT JOIN members m ON m.id = t.member_id
       WHERE n.user_id = $1 ORDER BY n.created_at DESC, n.id DESC LIMIT 60`, [uid]),
    one(`SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND read_at IS NULL`, [uid]),
  ]);
  return NextResponse.json({
    follows, watches, rules, settings, notifications, unread: unread?.n || 0,
    smtp: !!(process.env.SMTP_HOST && process.env.ALERT_EMAIL_TO),
  });
}
