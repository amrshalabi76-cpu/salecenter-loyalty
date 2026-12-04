#!/bin/bash
# One-time server setup on a fresh Ubuntu 24.04 VPS.
# Usage (as root, from inside the project folder):  bash deploy/setup.sh loyalty.salecenter.ps
set -euo pipefail

DOMAIN="${1:-}"
if [ -z "$DOMAIN" ]; then echo "Usage: bash deploy/setup.sh <domain>   e.g. loyalty.salecenter.ps"; exit 1; fi
if [ "$(id -u)" != "0" ]; then echo "Run as root (sudo -i)"; exit 1; fi

APP=/opt/salecenter-loyalty
SRC="$(cd "$(dirname "$0")/.." && pwd)"

echo "==> Installing Docker, Caddy, firewall"
apt-get update -y
DEBIAN_FRONTEND=noninteractive apt-get install -y docker.io docker-compose-v2 caddy ufw sqlite3 openssl curl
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
  sed -i "s#^PUBLIC_URL=.*#PUBLIC_URL=https://$DOMAIN#" .env
  sed -i "s#^ADMIN_PASSWORD=.*#ADMIN_PASSWORD=$ADMIN_PASS#" .env
  sed -i "s#^APPLE_PASS_TYPE_ID=.*#APPLE_PASS_TYPE_ID=#; s#^APPLE_TEAM_ID=.*#APPLE_TEAM_ID=#" .env
  chmod 600 .env
  echo "$ADMIN_PASS" > /root/salecenter-admin-password.txt
  chmod 600 /root/salecenter-admin-password.txt
fi

echo "==> HTTPS with Caddy for $DOMAIN"
cat > /etc/caddy/Caddyfile <<CADDY
$DOMAIN {
  encode gzip
  reverse_proxy 127.0.0.1:3000
}
CADDY
systemctl restart caddy

echo "==> Firewall"
ufw allow OpenSSH >/dev/null
ufw allow 80,443/tcp >/dev/null
ufw --force enable >/dev/null

echo "==> Starting the app"
docker compose up -d --build

echo "==> Daily backup at 03:00"
cat > /etc/cron.d/salecenter-backup <<CRON
0 3 * * * root DATA_DIR=$APP/data $APP/scripts-backup.sh
CRON

sleep 4
if curl -fsS http://127.0.0.1:3000/health >/dev/null; then echo "App is running."; else echo "App did not start, check: docker compose logs"; fi
echo
echo "=================================================="
echo " Admin:    https://$DOMAIN/admin"
echo " Password: $(cat /root/salecenter-admin-password.txt 2>/dev/null || echo '(see ADMIN_PASSWORD in .env)')"
echo " Cashier:  https://$DOMAIN/cashier"
echo " Next: bash deploy/apple-csr.sh   (Apple Wallet certificate)"
echo "=================================================="
