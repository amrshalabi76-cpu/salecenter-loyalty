#!/bin/bash
# Update to the latest code (run on the server, e.g. from the Hetzner web console):  bash /opt/salecenter-loyalty/deploy/update.sh
set -euo pipefail
cd /root/salecenter && git pull --ff-only
cp -a /root/salecenter/. /opt/salecenter-loyalty/
cd /opt/salecenter-loyalty && docker compose up -d --build
echo "Updated."
