import { NextRequest, NextResponse } from "next/server";
import { pool, userId } from "@/lib/db";

// { ticker, enabled?: boolean, remove?: boolean }
export async function POST(req: NextRequest) {
  const uid = await userId();
  const b = await req.json();
  const t = String(b.ticker || "").toUpperCase().trim();
  if (!/^[A-Z]{1,5}(\.[A-Z]{1,2})?$/.test(t)) return NextResponse.json({ error: "Not a ticker" }, { status: 400 });
  if (b.remove) await pool.query("DELETE FROM ticker_watches WHERE user_id = $1 AND ticker = $2", [uid, t]);
  else await pool.query(
    `INSERT INTO ticker_watches (user_id, ticker, enabled) VALUES ($1, $2, coalesce($3, true))
     ON CONFLICT (user_id, ticker) DO UPDATE SET enabled = coalesce($3, true)`,
    [uid, t, typeof b.enabled === "boolean" ? b.enabled : null]);
  return NextResponse.json({ ok: true });
}
