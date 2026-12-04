#!/bin/bash
# Step 1 of the Apple certificate: makes the private key + the request file to upload to Apple.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p certs
if [ -f certs/signerKey.pem ]; then
  echo "certs/signerKey.pem already exists (keeping it)."
else
  openssl genrsa -out certs/signerKey.pem 2048 2>/dev/null
fi
openssl req -new -key certs/signerKey.pem -out certs/pass.csr -subj "/CN=Sale Center Pass/O=Sale Center/C=PS"
chown 1000:1000 certs/signerKey.pem 2>/dev/null || true
chmod 600 certs/signerKey.pem
echo
echo "Done. Download this file to your computer and upload it to Apple:"
echo "  $(pwd)/certs/pass.csr"
echo "  e.g. from your computer: scp root@SERVER:$(pwd)/certs/pass.csr ."
echo "Then: developer.apple.com > Identifiers > your Pass Type ID > Create Certificate > upload pass.csr > download pass.cer"
echo "Then copy pass.cer to the server and run:  bash deploy/apple-cert.sh pass.cer"
