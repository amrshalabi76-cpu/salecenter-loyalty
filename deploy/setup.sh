#!/bin/bash
# One-time server setup on a fresh Ubuntu 24.04 VPS.
# Usage (as root, from inside the project folder):  bash deploy/setup.sh loyalty.salecenter.ps
set -euo pipefail

DOMAIN="${1:-}"
if [ -z "$DOMAIN" ]; then echo "Usage: bash deploy/setup.sh <domain>   e.g. loyalty.salecenter.ps"; exit 1; fi
if [ "$(id -u)" != "0" ]; then echo "Run as root (sudo -i)"; exit 1; fi

APP=/opt/salecenter-loyalty
# Optional: EXTRA_DOMAINS="1-2-3-4.sslip.io" (also served), PUBLIC_DOMAIN (the address used in cards/posters; default: DOMAIN)
SITES="$DOMAIN${EXTRA_DOMAINS:+, $EXTRA_DOMAINS}"
PUBLIC="${PUBLIC_DOMAIN:-$DOMAIN}"
SRC="$(cd "$(dirname "$0")/.." && pwd)"

echo "==> Installing Docker + firewall"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y ca-certificates curl ufw sqlite3 openssl git
if ! command -v docker >/dev/null || ! docker compose version >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sh
fi
systemctl enable --now docker

echo "==> Copying the app to $APP"
mkdir -p "$APP"
if [ "$SRC" != "$APP" ]; then cp -a "$SRC"/. "$APP"/; fi
cd "$APP"
mkdir -p data certs
chown -R 1000:1000 data certs     # the container runs as uid 1000
mkdir -p data/certs && chown 1000:1000 data/certs && chmod 700 data/certs

if [ ! -f .env ]; then
  ADMIN_PASS="${ADMIN_PASSWORD:-$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-16)}"
  cp .env.example .env
  sed -i "s#^PUBLIC_URL=.*#PUBLIC_URL=https://$PUBLIC#" .env
  if [ -n "${ADMIN_PASSWORD_HASH:-}" ]; then
    sed -i "s#^ADMIN_PASSWORD=.*#ADMIN_PASSWORD_HASH=$ADMIN_PASSWORD_HASH#" .env
    ADMIN_PASS=""
  else
    sed -i "s#^ADMIN_PASSWORD=.*#ADMIN_PASSWORD=$ADMIN_PASS#" .env
  fi
  sed -i "s#^APPLE_PASS_TYPE_ID=.*#APPLE_PASS_TYPE_ID=#; s#^APPLE_TEAM_ID=.*#APPLE_TEAM_ID=#" .env
  chmod 600 .env
  if [ -n "$ADMIN_PASS" ]; then echo "$ADMIN_PASS" > /root/salecenter-admin-password.txt; chmod 600 /root/salecenter-admin-password.txt; fi
fi

echo "==> HTTPS (Caddy) for: $SITES"
cat > Caddyfile <<CADDY
$SITES {
  encode gzip
  reverse_proxy loyalty:3000
}
CADDY
# an older install may have Caddy on the host: stop it so the container gets ports 80/443
systemctl disable --now caddy 2>/dev/null || true

echo "==> Firewall"
ufw allow OpenSSH >/dev/null
ufw allow 80,443/tcp >/dev/null
ufw --force enable >/dev/null

echo "==> Starting the app"
docker compose up -d --build

if [ -d /root/salecenter/.git ]; then
  echo "==> Auto-update from GitHub every 5 minutes"
  chmod +x /root/salecenter/deploy/autoupdate.sh
  echo '*/5 * * * * root /root/salecenter/deploy/autoupdate.sh >> /var/log/salecenter-update.log 2>&1' > /etc/cron.d/salecenter-autoupdate
fi

echo "==> Daily backup at 03:00"
cat > /etc/cron.d/salecenter-backup <<CRON
0 3 * * * root DATA_DIR=$APP/data $APP/scripts-backup.sh
CRON

sleep 4
if curl -fsS http://127.0.0.1:3000/health >/dev/null; then echo "App is running."; else echo "App did not start, check: docker compose logs"; fi
echo
echo "=================================================="
echo " Admin:    https://$PUBLIC/admin"
echo " Password: $( [ -f /root/salecenter-admin-password.txt ] && echo 'saved in /root/salecenter-admin-password.txt' || echo '(the one you chose)')"
echo " Cashier:  https://$PUBLIC/cashier"
echo " Next: bash deploy/apple-csr.sh   (Apple Wallet certificate)"
echo "=================================================="
