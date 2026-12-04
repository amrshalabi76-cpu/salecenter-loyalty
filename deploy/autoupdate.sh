#!/bin/bash
# Pulls the latest code from GitHub (main) and redeploys if it changed. Run by cron every 5 minutes.
set -euo pipefail
exec 9>/var/lock/salecenter-update.lock
flock -n 9 || exit 0
SRC=/root/salecenter
APP=/opt/salecenter-loyalty
cd "$SRC"
git fetch -q origin main
if [ "${FORCE:-0}" != "1" ] && [ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ]; then exit 0; fi
git reset -q --hard origin/main
echo "$(date -u +%FT%TZ) deploying $(git rev-parse --short HEAD)"
cp -a "$SRC"/. "$APP"/
cd "$APP"
docker compose up -d --build
docker image prune -f >/dev/null 2>&1 || true
echo "$(date -u +%FT%TZ) done"
