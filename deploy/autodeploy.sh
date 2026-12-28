#!/usr/bin/env bash
# Checks GitHub for new commits and redeploys TheFloor when there are any.
# Run by the thefloor-autodeploy systemd timer every minute: it looks at GitHub every 20 minutes, or at once when
# someone pressed Update now in Settings (a row in deploy_requests). Only DEPLOY_BRANCH (main) is ever deployed;
# a request carries nothing but its id and whether to go ahead during a sync.
# Logs: journalctl -u thefloor-autodeploy -n 50
set -euo pipefail

# Everything is inside main() so bash reads the whole script before running it.
# That matters because "git merge" below can replace this very file.
# Keeps the installed timer in step with deploy/thefloor-autodeploy.timer,
# so a schedule change pushed to GitHub applies without touching the server.
sync_timer() {
  local src=deploy/thefloor-autodeploy.timer
  local dst=/etc/systemd/system/thefloor-autodeploy.timer
  cmp -s "$src" "$dst" && return 0
  local s=""; [ "$(id -u)" -ne 0 ] && s="sudo -n"
  if $s cp "$src" "$dst" && $s systemctl daemon-reload \
     && $s systemctl restart --no-block thefloor-autodeploy.timer; then
    echo "Updated the check schedule from $src."
  else
    echo "Couldn't update the check schedule (needs root). Run: bash deploy/install-autodeploy.sh"
  fi
}

# Tells the app how the last deploy went (shown on the Feed when it failed). Best-effort: the db may be down.
record_deploy() {
  local value
  value=$(printf '{"sha":"%s","status":"%s","at":"%s"}' "$1" "$2" "$(date -u +%Y-%m-%dT%H:%M:%SZ)")
  docker compose exec -T db psql -U floor -d floor -q -c \
    "INSERT INTO kv (key, value) VALUES ('deploy', '$value') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value" \
    >/dev/null 2>&1 || true
}

# The oldest open Update now request, as "id force" (force is t or f), or nothing. Best-effort: the table may not exist yet.
open_request() {
  docker compose exec -T db psql -U floor -d floor -tA -F ' ' -c "
    SELECT id, force FROM deploy_requests WHERE status IN ('pending', 'checking', 'waiting_sync', 'building')
    ORDER BY id LIMIT 1" 2>/dev/null || true
}

# Writes a request's status and a plain note for Settings. Values go in as psql variables, never pasted into the SQL.
set_request() {
  [ -n "${1:-}" ] || return 0
  printf "%s\n" "UPDATE deploy_requests SET status = :'st', note = :'note', sha = coalesce(nullif(:'sha', ''), sha),
      picked_at = coalesce(picked_at, now()),
      finished_at = CASE WHEN :'st' IN ('done', 'up_to_date', 'failed') THEN now() END
    WHERE id = :'id';" |
    docker compose exec -T db psql -U floor -d floor -q -v id="$1" -v st="$2" -v note="$3" -v sha="${4:-}" \
    >/dev/null 2>&1 || true
}

# How long an update waits for a running data sync before going ahead anyway (a stuck sync mustn't block updates).
SYNC_WAIT_HOURS="${SYNC_WAIT_HOURS:-3}"

# Prints the running sync's stage and minutes so far, if one is running and younger than SYNC_WAIT_HOURS; else nothing.
# "Running" means the worker holds the sync lock (pg advisory lock 777), not just a row left marked running.
running_sync() {
  docker compose exec -T db psql -U floor -d floor -tA -F ' ' -c "
    SELECT coalesce(r.stage, 'starting'), round(extract(epoch FROM now() - r.started_at) / 60)
    FROM sync_runs r
    WHERE r.finished_at IS NULL AND r.started_at > now() - make_interval(hours => ${SYNC_WAIT_HOURS})
      AND EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND objid = 777 AND granted)
    ORDER BY r.id DESC LIMIT 1" 2>/dev/null || true
}

main() {
  cd "$(dirname "$(readlink -f "$0")")/.."
  local branch="${DEPLOY_BRANCH:-main}"

  # Only one deploy at a time.
  exec 9>/tmp/thefloor-autodeploy.lock
  flock -n 9 || { echo "Another deploy is already running."; exit 0; }

  sync_timer

  # Every minute: an Update now request goes ahead at once; otherwise GitHub is checked every 20 minutes.
  local req rid="" force="f" stamp=/tmp/thefloor-autodeploy.last now last
  req="$(open_request | head -n1)"
  if [ -n "$req" ]; then
    rid="${req%% *}"; force="${req##* }"
    [[ "$rid" =~ ^[0-9]+$ ]] || { rid=""; force="f"; }
  fi
  now="$(date +%s)"; last="$(cat "$stamp" 2>/dev/null || echo 0)"
  if [ -z "$rid" ]; then
    [ $((now - last)) -lt "${CHECK_EVERY_SECONDS:-1140}" ] && exit 0
    echo "$now" > "$stamp"
  fi
  set_request "$rid" checking "Checking GitHub for the newest version."

  if ! git fetch --quiet origin "$branch"; then
    set_request "$rid" failed "Couldn't reach GitHub from the server just now. Try again in a few minutes."
    exit 1
  fi
  local here there
  here="$(git rev-parse HEAD)"
  there="$(git rev-parse "origin/$branch")"
  # A build that failed last time is retried even with no new commits (the old containers kept running).
  local failed=""
  [ -f .deploy-failed ] && failed="$(cat .deploy-failed)"
  if [ "$here" = "$there" ] && [ "$failed" != "$here" ]; then
    set_request "$rid" up_to_date "Already on the newest version (${here:0:7})." "${here:0:7}"
    exit 0
  fi

  if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
    echo "Files were edited directly on the server, so I won't overwrite them."
    echo "Run 'git status' in $(pwd), then commit and push or discard those edits."
    set_request "$rid" failed "Files were edited directly on the server, so the update won't overwrite them. Run git status in the app folder to see which."
    exit 1
  fi

  # Recreating the worker would cut off a running sync, so the update waits for it (checked again every minute while
  # a request waits, otherwise every 20). Update anyway goes ahead: the worker starts the sync again when it's back.
  local busy
  busy="$(running_sync)"
  if [ -n "$busy" ] && [ "$force" != "t" ]; then
    echo "A data sync is running (stage: ${busy% *}, ${busy##* } minutes so far). The update waits for it to finish."
    set_request "$rid" waiting_sync "Waiting for the data sync to finish (${busy##* } minutes so far). The update starts right after."
    exit 0
  fi
  [ -n "$busy" ] && echo "Update now was pressed with Update anyway: going ahead during the sync, which starts again afterward."

  if [ "$here" != "$there" ]; then
    echo "New commits on GitHub: ${here:0:7} -> ${there:0:7}"
    if ! git merge --ff-only --quiet "origin/$branch"; then
      echo "Can't fast-forward to origin/$branch: this copy has commits that aren't on GitHub. Run 'git log origin/$branch..HEAD' in $(pwd)."
      set_request "$rid" failed "The server's copy has its own commits that aren't on GitHub, so the update can't move it to the newest version. Run git log origin/$branch..HEAD in the app folder to see them."
      exit 1
    fi
  else
    echo "Retrying the build of ${here:0:7}, which failed last time."
  fi
  local sha
  sha="$(git rev-parse --short HEAD)"
  set_request "$rid" building "Building version ${sha}. The site restarts for a minute or two near the end." "$sha"
  # GIT_SHA is shown in the app's status line (docker-compose.yml passes it to the web build).
  if GIT_SHA="$sha" docker compose up -d --build; then
    rm -f .deploy-failed
    record_deploy "$sha" ok
    set_request "$rid" done "Updated to version ${sha}." "$sha"
    docker image prune -f >/dev/null 2>&1 || true
    echo "Deployed: $(git log -1 --format='%h %s')"
  else
    git rev-parse HEAD > .deploy-failed
    record_deploy "$sha" failed
    set_request "$rid" failed "The build of version ${sha} failed, so the previous version keeps running. The server tries it again in 20 minutes." "$sha"
    echo "Build of $sha failed; the previous version keeps running. It is retried on the next check."
    exit 1
  fi
}

main "$@"
