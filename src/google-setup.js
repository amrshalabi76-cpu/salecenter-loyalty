'use strict';
// Google Wallet setup from the admin dashboard: issuer ID + service-account JSON key.
const fs = require('fs');
const path = require('path');
const config = require('./config');

const FILE = path.join(config.dataDir, 'certs', 'google.json');
const fromEnv = config.google.enabled;
let onChange = () => { };
const err = (m, s = 400) => Object.assign(new Error(m), { status: s });

function load() {
  if (fromEnv || !fs.existsSync(FILE)) return false;
  try {
    const d = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    Object.assign(config.google, { issuerId: d.issuerId, serviceAccount: d.serviceAccount, enabled: true });
    return true;
  } catch { return false; }
}

function save({ issuerId, serviceAccount }) {
  if (fromEnv) throw err('Google Wallet معرّف بملف ‎.env‎ على السيرفر.', 409);
  const id = String(issuerId || '').replace(/\D/g, '');
  if (id.length < 10) throw err('Issuer ID لازم يكون رقم طويل من كونسول Google Wallet.');
  let sa = serviceAccount;
  if (typeof sa === 'string') { try { sa = JSON.parse(sa); } catch { throw err('ملف الـ JSON مش صحيح.'); } }
  if (!sa || sa.type !== 'service_account' || !sa.client_email || !sa.private_key) throw err('هاد مش ملف مفتاح Service account. نزّله من Google Cloud ← Service accounts ← Keys.');
  fs.mkdirSync(path.dirname(FILE), { recursive: true, mode: 0o700 });
  fs.writeFileSync(FILE, JSON.stringify({ issuerId: id, serviceAccount: sa }), { mode: 0o600 });
  load();
  onChange();
  return status();
}

function status() {
  return {
    enabled: config.google.enabled,
    source: fromEnv ? 'env' : (config.google.enabled ? 'dashboard' : null),
    issuerId: config.google.issuerId || null,
    serviceAccountEmail: config.google.serviceAccount ? config.google.serviceAccount.client_email : null,
  };
}

module.exports = { load, save, status, setOnChange: fn => { onChange = fn; } };
