import { NextResponse } from "next/server";
import { one } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET() {
  const [run, counts] = await Promise.all([
    one(`SELECT kind, status, started_at, finished_at, stats FROM sync_runs ORDER BY id DESC LIMIT 1`),
    one(`SELECT (SELECT count(*)::int FROM trades) AS trades,
                (SELECT count(*)::int FROM filings) AS filings,
                (SELECT count(*)::int FROM filings WHERE status = 'paper') AS paper,
                (SELECT count(*)::int FROM filings WHERE status = 'ocr') AS scanned,
                (SELECT count(*)::int FROM trades WHERE source = 'ocr') AS scanned_trades,
                (SELECT max(disclosure_date) FROM trades) AS latest,
                (SELECT max(d) FROM prices WHERE ticker = 'SPY') AS prices_as_of,
                (SELECT max(finished_at) FROM sync_runs WHERE status = 'ok') AS last_ok`),
  ]);
  return NextResponse.json({ run, ...counts });
}
