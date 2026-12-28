#!/usr/bin/env bash
# Checks GitHub for new commits and redeploys TheFloor when there are any.
# Run by the thefloor-autodeploy systemd timer every 20 minutes.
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

  git fetch --quiet origin "$branch"
  local here there
  here="$(git rev-parse HEAD)"
  there="$(git rev-parse "origin/$branch")"
  # A build that failed last time is retried even with no new commits (the old containers kept running).
  local failed=""
  [ -f .deploy-failed ] && failed="$(cat .deploy-failed)"
  [ "$here" = "$there" ] && [ "$failed" != "$here" ] && exit 0

  if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
    echo "Files were edited directly on the server, so I won't overwrite them."
    echo "Run 'git status' in $(pwd), then commit and push or discard those edits."
    exit 1
  fi

  # Recreating the worker would cut off a running sync, so the update waits for it (checked again every 20 minutes).
  local busy
  busy="$(running_sync)"
  if [ -n "$busy" ]; then
    echo "A data sync is running (stage: ${busy% *}, ${busy##* } minutes so far). The update waits for it to finish."
    exit 0
  fi

  if [ "$here" != "$there" ]; then
    echo "New commits on GitHub: ${here:0:7} -> ${there:0:7}"
    git merge --ff-only --quiet "origin/$branch"
  else
    echo "Retrying the build of ${here:0:7}, which failed last time."
  fi
  local sha
  sha="$(git rev-parse --short HEAD)"
  # GIT_SHA is shown in the app's status line (docker-compose.yml passes it to the web build).
  if GIT_SHA="$sha" docker compose up -d --build; then
    rm -f .deploy-failed
    record_deploy "$sha" ok
    docker image prune -f >/dev/null 2>&1 || true
    echo "Deployed: $(git log -1 --format='%h %s')"
  else
    git rev-parse HEAD > .deploy-failed
    record_deploy "$sha" failed
    echo "Build of $sha failed; the previous version keeps running. It is retried on the next check."
    exit 1
  fi
}

main "$@"
