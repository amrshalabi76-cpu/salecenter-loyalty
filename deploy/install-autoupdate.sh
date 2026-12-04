#!/bin/bash
# One-time: makes the server update itself from GitHub every 5 minutes.
set -e
chmod +x /root/salecenter/deploy/autoupdate.sh
echo '*/5 * * * * root /root/salecenter/deploy/autoupdate.sh >> /var/log/salecenter-update.log 2>&1' > /etc/cron.d/salecenter-autoupdate
echo "Updating now (takes a few minutes)..."
FORCE=1 /root/salecenter/deploy/autoupdate.sh
echo "OK: auto-update installed."
