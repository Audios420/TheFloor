import { NextResponse } from "next/server";
import { one } from "@/lib/db";
import { senateFile, sourceIssues, sources } from "@/lib/v2/sources";

export const dynamic = "force-dynamic";

const HOUR = 3600 * 1000;

export async function GET() {
  const [run, counts, kv, src, file] = await Promise.all([
    // Not sync_runs.stats: its error texts can hold an API key, and any signed-in user can read this.
    one(`SELECT kind, status, started_at, finished_at FROM sync_runs ORDER BY id DESC LIMIT 1`),
    one(`SELECT (SELECT count(*)::int FROM trades) AS trades,
                (SELECT count(*)::int FROM filings) AS filings,
                (SELECT count(*)::int FROM filings WHERE status = 'paper') AS paper,
                (SELECT count(*)::int FROM filings WHERE status = 'ocr') AS scanned,
                (SELECT count(*)::int FROM trades WHERE source = 'ocr') AS scanned_trades,
                (SELECT max(disclosure_date) FROM trades) AS latest,
                (SELECT max(d) FROM prices WHERE ticker = 'SPY') AS prices_as_of,
                (SELECT max(finished_at) FROM sync_runs WHERE status = 'ok') AS last_ok,
                -- Filers the sync couldn't match to the member directory (candidates file too, so a few are expected).
                (SELECT count(*)::int FROM members WHERE bioguide IS NULL AND chamber IN ('House', 'Senate')) AS unmatched_members`),
    one<{ deploy: any; backup: any }>(`SELECT (SELECT value FROM kv WHERE key = 'deploy') AS deploy,
                                              (SELECT value FROM kv WHERE key = 'backup') AS backup`),
    sources(),
    senateFile(),
  ]);
  const version = process.env.GIT_SHA || null;
  const deploy = kv?.deploy || null;
  const backup = kv?.backup || null;

  // Problems worth a banner. Syncs run every 6 hours, so two missed ones is stale.
  const issues: string[] = [];
  const now = Date.now();
  if (counts?.trades) {
    if (!counts.last_ok || now - new Date(counts.last_ok).getTime() > 13 * HOUR)
      issues.push(counts.last_ok ? `No successful data sync since ${new Date(counts.last_ok).toUTCString().slice(5, 22)} UTC.` : "No successful data sync yet.");
    if (run?.status === "error") issues.push("The last data sync failed; the next one runs within 6 hours.");
    if (counts.prices_as_of && now - new Date(counts.prices_as_of + "T00:00:00Z").getTime() > 5 * 24 * HOUR)
      issues.push(`Prices are from ${counts.prices_as_of}; the price source may be failing.`);
    if (!backup) issues.push("No database backup has been made yet.");
    else if (now - new Date(backup.at).getTime() > 50 * HOUR) issues.push(`Last database backup was ${String(backup.at).slice(0, 10)}.`);
  }
  issues.push(...sourceIssues(src, file));
  if (deploy?.status === "failed")
    issues.push(`The latest update from GitHub (${deploy.sha}) failed to build, so the previous version is still running. It's retried every 20 minutes.`);

  return NextResponse.json({ run, ...counts, version, deploy, backup, issues });
}
