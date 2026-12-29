// Sync now (Settings > Data, owner only; middleware enforces that). The web app never runs a sync itself: POST adds a row to
// sync_requests, and the worker's every-minute cron job (floor.cli requests) picks it up. GET reports progress.
import { NextResponse } from "next/server";
import { one, q } from "@/lib/db";
import { currentUser } from "@/lib/users";
import { senateFile, sourceIssues, sources } from "@/lib/v2/sources";
import { stepLines } from "@/lib/v2/stepsCore";
import type { OutsideSites } from "@/lib/v2/syncCore";

export const dynamic = "force-dynamic";

async function status() {
  const [lock, run, request, lastOk, src, lastRun, scans, file, steps, outside] = await Promise.all([
    // The worker holds advisory lock 777 for the whole sync, so this is true only while one is really running.
    one<{ running: boolean }>(`SELECT EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND objid = 777 AND granted) AS running`),
    one(`SELECT id, kind, status, stage, progress, started_at, finished_at FROM sync_runs ORDER BY id DESC LIMIT 1`),
    one(`SELECT id, status, requested_at, picked_at, finished_at, run_id FROM sync_requests ORDER BY id DESC LIMIT 1`),
    one(`SELECT max(finished_at) AS at FROM sync_runs WHERE status = 'ok'`),
    sources(),
    // How long the last finished sync took, step by step (worker/floor/sync.py stats.timings).
    one<{ seconds: number | null; timings: Record<string, number> | null }>(
      `SELECT (stats->>'seconds')::float AS seconds, stats->'timings' AS timings FROM sync_runs
       WHERE finished_at IS NOT NULL AND status = 'ok' ORDER BY id DESC LIMIT 1`),
    // The background scan reader (worker/floor/scans.py): running means it holds advisory lock 778.
    // Named fields only: the note can also hold an error's raw text, which isn't sent to the page.
    one<{ running: boolean; value: Record<string, unknown> | null }>(
      `SELECT EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND objid = 778 AND granted) AS running,
              (SELECT jsonb_build_object('done', value->'done', 'total', value->'total', 'left', value->'left',
                 'finished_at', value->'finished_at', 'refresh_due', value->'refresh_due') FROM kv WHERE key = 'scans') AS value`),
    senateFile(),
    // How each outside data step fared (insiders, hearings, contracts...). Only the plain lines leave the server.
    one<{ value: unknown }>(`SELECT value FROM kv WHERE key = 'steps'`),
    // The background reader of outside sites (worker/floor/outside.py): running means it holds advisory lock 779.
    one<{ running: boolean; sites: OutsideSites["sites"] }>(
      `SELECT EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND objid = 779 AND granted) AS running,
              (SELECT value->'sites' FROM kv WHERE key = 'outside') AS sites`),
  ]);
  return { running: !!lock?.running, run, request, last_ok: lastOk?.at || null, sources: sourceIssues(src, file), steps: stepLines(steps?.value),
    last_seconds: lastRun?.seconds ?? null, timings: lastRun?.timings ?? null,
    scans: scans ? { ...(scans.value || {}), running: !!scans.running } : null,
    outside };
}

export async function GET() {
  return NextResponse.json(await status());
}

export async function POST() {
  const me = await currentUser();
  const s = await status();
  if (s.running) return NextResponse.json({ ...s, note: "already_running" });
  // One waiting request is enough; pressing again doesn't queue more.
  const waiting = await q(`SELECT id FROM sync_requests WHERE status = 'pending' LIMIT 1`);
  if (!waiting.length) await q(`INSERT INTO sync_requests (requested_by) VALUES ($1)`, [me.username]);
  return NextResponse.json({ ...(await status()), note: "requested" });
}
