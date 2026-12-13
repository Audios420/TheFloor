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
  [ "$here" = "$there" ] && exit 0

  if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
    echo "Files were edited directly on the server, so I won't overwrite them."
    echo "Run 'git status' in $(pwd), then commit and push or discard those edits."
    exit 1
  fi

  echo "New commits on GitHub: ${here:0:7} -> ${there:0:7}"
  git merge --ff-only --quiet "origin/$branch"
  docker compose up -d --build
  docker image prune -f >/dev/null 2>&1 || true
  echo "Deployed: $(git log -1 --format='%h %s')"
}

main "$@"
