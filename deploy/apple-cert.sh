#!/bin/bash
# Step 2 of the Apple certificate: installs the pass.cer downloaded from Apple and turns Apple Wallet on.
# Usage: bash deploy/apple-cert.sh /path/to/pass.cer
set -euo pipefail
CER="${1:-}"
[ -f "$CER" ] || { echo "Usage: bash deploy/apple-cert.sh /path/to/pass.cer"; exit 1; }
cd "$(dirname "$0")/.."
[ -f certs/signerKey.pem ] || { echo "certs/signerKey.pem is missing: run deploy/apple-csr.sh first (on this same server)"; exit 1; }

openssl x509 -inform DER -in "$CER" -out certs/signerCert.pem 2>/dev/null || cp "$CER" certs/signerCert.pem

# The certificate must belong to our private key.
A="$(openssl x509 -in certs/signerCert.pem -noout -pubkey | openssl sha256)"
B="$(openssl pkey -in certs/signerKey.pem -pubout | openssl sha256)"
[ "$A" = "$B" ] || { echo "ERROR: this pass.cer was made from a different request (pass.csr). Make a new certificate with certs/pass.csr from this server."; exit 1; }

echo "==> Downloading Apple WWDR G4"
curl -fsSL https://www.apple.com/certificateauthority/AppleWWDRCAG4.cer -o certs/AppleWWDRCAG4.cer
openssl x509 -inform DER -in certs/AppleWWDRCAG4.cer -out certs/wwdr.pem

SUBJ="$(openssl x509 -in certs/signerCert.pem -noout -subject -nameopt multiline)"
PASS_ID="$(echo "$SUBJ" | awk -F'= ' '/userId|UID/{print $2; exit}')"
TEAM_ID="$(echo "$SUBJ" | awk -F'= ' '/organizationalUnitName/{print $2; exit}')"
EXP="$(openssl x509 -in certs/signerCert.pem -noout -enddate | cut -d= -f2)"
[ -n "$PASS_ID" ] && [ -n "$TEAM_ID" ] || { echo "Could not read the Pass Type ID / Team ID from the certificate:"; echo "$SUBJ"; exit 1; }

touch .env
set_env() { if grep -q "^$1=" .env; then sed -i "s#^$1=.*#$1=$2#" .env; else echo "$1=$2" >> .env; fi; }
set_env APPLE_PASS_TYPE_ID "$PASS_ID"
set_env APPLE_TEAM_ID "$TEAM_ID"
set_env APPLE_SIGNER_CERT_PATH ./certs/signerCert.pem
set_env APPLE_SIGNER_KEY_PATH ./certs/signerKey.pem
set_env APPLE_WWDR_CERT_PATH ./certs/wwdr.pem

chown 1000:1000 certs/* 2>/dev/null || true
chmod 600 certs/signerKey.pem

echo "==> Restarting"
docker compose up -d --force-recreate >/dev/null 2>&1 || true
echo
echo "Apple Wallet is on."
echo "  Pass Type ID: $PASS_ID"
echo "  Team ID:      $TEAM_ID"
echo "  Certificate expires: $EXP  (renew before this date, same steps)"
