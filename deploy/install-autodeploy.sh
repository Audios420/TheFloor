#!/usr/bin/env bash
# Installs the timer that checks for updates: Update now requests every minute, GitHub every 20 minutes.
# Run once from the repo folder: bash deploy/install-autodeploy.sh
set -euo pipefail
dir="$(cd "$(dirname "$0")/.." && pwd)"
sudo_cmd=""; [ "$(id -u)" -ne 0 ] && sudo_cmd="sudo"

sed -e "s|@DIR@|$dir|g" -e "s|@USER@|$(id -un)|g" -e "s|@HOME@|$HOME|g" \
  "$dir/deploy/thefloor-autodeploy.service" | $sudo_cmd tee /etc/systemd/system/thefloor-autodeploy.service >/dev/null
$sudo_cmd cp "$dir/deploy/thefloor-autodeploy.timer" /etc/systemd/system/
$sudo_cmd systemctl daemon-reload
$sudo_cmd systemctl enable --now thefloor-autodeploy.timer
echo "Auto-deploy is on. Check it with: systemctl list-timers thefloor-autodeploy"
