'use strict';
// All configuration comes from environment variables (see .env.example).
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

// Minimal .env loader (no extra dependency).
const envFile = process.env.ENV_FILE || path.join(ROOT, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || process.env[m[1]] !== undefined) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    process.env[m[1]] = v.replace(/\\n/g, '\n');
  }
}

const e = process.env;

// Read a value that may be given inline or as a path to a file.
function fileOrValue(valueKey, pathKey) {
  if (e[valueKey]) return e[valueKey];
  if (e[pathKey]) {
    const p = path.isAbsolute(e[pathKey]) ? e[pathKey] : path.join(ROOT, e[pathKey]);
    if (fs.existsSync(p)) return fs.readFileSync(p, 'utf8');
  }
  return '';
}

const config = {
  root: ROOT,
  port: Number(e.PORT || 3000),
  publicUrl: (e.PUBLIC_URL || 'http://localhost:3000').replace(/\/+$/, ''),
  dataDir: e.DATA_DIR ? path.resolve(ROOT, e.DATA_DIR) : path.join(ROOT, 'data'),
  adminPassword: e.ADMIN_PASSWORD || '',
  // Alternative to ADMIN_PASSWORD: scrypt:<salt hex>:<hash hex> (make one with: node deploy/hash-password.js)
  adminPasswordHash: e.ADMIN_PASSWORD_HASH || '',
  sessionSecret: e.SESSION_SECRET || '',
  trustProxy: e.TRUST_PROXY !== '0',

  apple: {
    passTypeId: e.APPLE_PASS_TYPE_ID || '',
    teamId: e.APPLE_TEAM_ID || '',
    signerCert: fileOrValue('APPLE_SIGNER_CERT', 'APPLE_SIGNER_CERT_PATH'),
    signerKey: fileOrValue('APPLE_SIGNER_KEY', 'APPLE_SIGNER_KEY_PATH'),
    signerKeyPassphrase: e.APPLE_SIGNER_KEY_PASSPHRASE || undefined,
    wwdr: fileOrValue('APPLE_WWDR_CERT', 'APPLE_WWDR_CERT_PATH'),
    apnsHost: e.APPLE_APNS_HOST || 'https://api.push.apple.com',
  },

  google: {
    issuerId: e.GOOGLE_ISSUER_ID || '',
    serviceAccount: (() => {
      const raw = fileOrValue('GOOGLE_SERVICE_ACCOUNT_JSON', 'GOOGLE_SERVICE_ACCOUNT_PATH');
      if (!raw) return null;
      try { return JSON.parse(raw); } catch { console.warn('[config] GOOGLE service account JSON is invalid'); return null; }
    })(),
    classSuffix: e.GOOGLE_CLASS_SUFFIX || 'salecenter_loyalty',
    apiBase: e.GOOGLE_API_BASE || 'https://walletobjects.googleapis.com/walletobjects/v1',
  },
};

// Apple Wallet through WalletWallet, until we have our own Apple certificate (see hosted.js).
config.hosted = {
  apiKey: e.WALLETWALLET_API_KEY || '',
  apiBase: (e.WALLETWALLET_API_BASE || 'https://api.walletwallet.dev').replace(/\/+$/, ''),
  gapMs: Number(e.WALLETWALLET_GAP_MS || 250),
};

config.whatsapp = {
  token: e.WHATSAPP_TOKEN || '',
  phoneNumberId: e.WHATSAPP_PHONE_NUMBER_ID || '',
  template: e.WHATSAPP_OTP_TEMPLATE || 'otp_code',
  lang: e.WHATSAPP_OTP_LANG || 'ar',
  apiBase: e.WHATSAPP_API_BASE || 'https://graph.facebook.com/v21.0',
};
config.whatsapp.enabled = !!(config.whatsapp.token && config.whatsapp.phoneNumberId);
config.app = {
  otpDev: e.APP_OTP_DEV === '1',            // print codes to the server log instead of WhatsApp (testing only)
  reviewPhone: e.APP_REVIEW_PHONE || '',    // fixed login for Apple/Google reviewers
  reviewCode: e.APP_REVIEW_CODE || '',
  expoPushUrl: e.EXPO_PUSH_URL || 'https://exp.host/--/api/v2/push/send',
  expoAccessToken: e.EXPO_ACCESS_TOKEN || '',
};

config.apple.enabled = !!(config.apple.passTypeId && config.apple.teamId && config.apple.signerCert && config.apple.signerKey && config.apple.wwdr);
config.google.enabled = !!(config.google.issuerId && config.google.serviceAccount);

if (!config.sessionSecret) {
  // Persist a random secret so sessions survive restarts.
  const crypto = require('crypto');
  fs.mkdirSync(config.dataDir, { recursive: true });
  const f = path.join(config.dataDir, '.session-secret');
  if (!fs.existsSync(f)) fs.writeFileSync(f, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  config.sessionSecret = fs.readFileSync(f, 'utf8').trim();
}

module.exports = config;
