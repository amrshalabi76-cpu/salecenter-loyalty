#!/bin/sh
# Generates throwaway certificates for tests (NOT valid with Apple/Google).
set -e
D="$1"; mkdir -p "$D"; cd "$D"
[ -f signer.pem ] && exit 0
openssl req -x509 -newkey rsa:2048 -nodes -keyout wwdr.key -out wwdr.pem -days 30 -subj "/CN=Test WWDR" 2>/dev/null
openssl req -newkey rsa:2048 -nodes -keyout signer.key -out signer.csr -subj "/UID=pass.test.loyalty/CN=Pass Type ID: pass.test.loyalty/OU=TEAMTEST01" 2>/dev/null
openssl x509 -req -in signer.csr -CA wwdr.pem -CAkey wwdr.key -CAcreateserial -out signer.pem -days 30 2>/dev/null
openssl genrsa -out google.key 2048 2>/dev/null
