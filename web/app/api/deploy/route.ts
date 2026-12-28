// Site version and Update now (Settings, owner only; middleware enforces that). The web app never updates the site
// itself and has no access to the server: POST only adds a row to deploy_requests, and the server's own update script
// (deploy/autodeploy.sh, every minute) picks it up and deploys main from GitHub. GET reports both versions and progress.
import { NextRequest, NextResponse } from "next/server";
import { one, q } from "@/lib/db";
import { currentUser } from "@/lib/users";
import { fromThisSite } from "@/lib/paper";
import { latestMain } from "@/lib/v2/github";
import { compare, OPEN, type DeployRequest } from "@/lib/v2/versionCore";

export const dynamic = "force-dynamic";

async function status(refresh = false) {
  const [gh, deploy, request, sync] = await Promise.all([
    latestMain(refresh),
    one<{ value: { sha?: string; status?: string; at?: string } | null }>(`SELECT value FROM kv WHERE key = 'deploy'`),
    one<DeployRequest>(`SELECT id, status, note, force, requested_at, finished_at, sha FROM deploy_requests ORDER BY id DESC LIMIT 1`),
    one<{ running: boolean; stage: string | null }>(
      `SELECT EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND objid = 777 AND granted)
                AND EXISTS (SELECT 1 FROM sync_runs WHERE finished_at IS NULL) AS running,
              (SELECT stage FROM sync_runs WHERE finished_at IS NULL ORDER BY id DESC LIMIT 1) AS stage`),
  ]);
  // The version this container was started with (set by the update script), else the last good deploy on record.
  const d = deploy?.value || null;
  const running = process.env.GIT_SHA || (d?.status === "ok" ? d.sha || null : null);
  return {
    running, latest: gh.latest, github_error: gh.error, state: compare(running, gh.latest),
    last_deploy: d, request, sync_running: !!sync?.running, sync_stage: sync?.stage || null,
  };
}

export async function GET(req: NextRequest) {
  return NextResponse.json(await status(req.nextUrl.searchParams.get("refresh") === "1"));
}

export async function POST(req: NextRequest) {
  if (!fromThisSite(req)) return NextResponse.json({ error: "Not from this site." }, { status: 403 });
  const me = await currentUser();
  const body = await req.json().catch(() => ({}));
  const force = body?.force === true;
  const open = await one<DeployRequest>(`SELECT id, status FROM deploy_requests WHERE status = ANY($1) ORDER BY id DESC LIMIT 1`, [[...OPEN]]);
  if (open) {
    // One open request at a time; pressing Update anyway on a waiting one lets it go ahead during the sync.
    if (force && open.status === "waiting_sync") await q(`UPDATE deploy_requests SET force = true WHERE id = $1`, [open.id]);
  } else {
    await q(`INSERT INTO deploy_requests (requested_by, force) VALUES ($1, $2)`, [me.username, force]);
  }
  return NextResponse.json(await status());
}
