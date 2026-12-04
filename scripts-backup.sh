#!/bin/sh
# Daily database backup: add to cron, e.g. 0 3 * * * /path/scripts-backup.sh
set -e
DIR="$(dirname "$0")"
DATA="${DATA_DIR:-$DIR/data}"
mkdir -p "$DATA/backups"
sqlite3 "$DATA/loyalty.db" ".backup '$DATA/backups/loyalty-$(date +%F).db'" 2>/dev/null || cp "$DATA/loyalty.db" "$DATA/backups/loyalty-$(date +%F).db"
find "$DATA/backups" -name 'loyalty-*.db' -mtime +30 -delete
