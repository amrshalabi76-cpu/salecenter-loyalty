'use strict';
// Apple Wallet certificate setup from the admin dashboard (no SSH needed):
//  1. the server makes a private key + a certificate request (pass.csr) to upload to Apple
//  2. the admin uploads the pass.cer Apple gives back; the server checks it and turns Apple Wallet on.
// Files live in DATA_DIR/certs (the persistent volume). Certificates set in .env take precedence.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const forge = require('node-forge');
const config = require('./config');

const DIR = path.join(config.dataDir, 'certs');
const F = {
  pendingKey: path.join(DIR, 'pending-key.pem'),
  key: path.join(DIR, 'signer-key.pem'),
  cert: path.join(DIR, 'signer-cert.pem'),
  wwdr: path.join(DIR, 'wwdr.pem'),
  meta: path.join(DIR, 'apple.json'),
};
const WWDR_URL = 'https://www.apple.com/certificateauthority/AppleWWDRCAG4.cer';
const fromEnv = config.apple.enabled;

let onChange = () => { };
function setOnChange(fn) { onChange = fn; }

function err(msg, status = 400) { return Object.assign(new Error(msg), { status }); }
const read = f => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');
function write(f, data) { fs.mkdirSync(DIR, { recursive: true, mode: 0o700 }); fs.writeFileSync(f, data, { mode: 0o600 }); }

// Apply certificates saved from the dashboard (called at startup and after an upload).
function load() {
  if (fromEnv) return false;
  const meta = (() => { try { return JSON.parse(read(F.meta)); } catch { return null; } })();
  const cert = read(F.cert), key = read(F.key), wwdr = read(F.wwdr);
  if (!meta || !cert || !key || !wwdr) return false;
  Object.assign(config.apple, { passTypeId: meta.passTypeId, teamId: meta.teamId, signerCert: cert, signerKey: key, signerKeyPassphrase: undefined, wwdr, enabled: true });
  return true;
}

// Step 1: a certificate request for Apple. The key stays on the server.
function createCsr() {
  let keyPem = read(F.pendingKey);
  if (!keyPem) {
    const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    keyPem = privateKey.export({ type: 'pkcs1', format: 'pem' });
    write(F.pendingKey, keyPem);
  }
  const priv = forge.pki.privateKeyFromPem(keyPem);
  const csr = forge.pki.createCertificationRequest();
  csr.publicKey = forge.pki.setRsaPublicKey(priv.n, priv.e);
  csr.setSubject([{ name: 'commonName', value: 'Sale Center Pass' }, { name: 'organizationName', value: 'Sale Center' }, { name: 'countryName', value: 'PS' }]);
  csr.sign(priv, forge.md.sha256.create());
  return forge.pki.certificationRequestToPem(csr);
}

function parseCert(buf) {
  let x;
  try { x = new crypto.X509Certificate(buf); } catch { throw err('الملف مش شهادة صحيحة. لازم يكون pass.cer اللي نزّلته من Apple.'); }
  const subj = x.subject.split('\n').reduce((o, l) => { const i = l.indexOf('='); if (i > 0) o[l.slice(0, i)] = l.slice(i + 1); return o; }, {});
  return { x, passTypeId: subj.UID || '', teamId: subj.OU || '', cn: subj.CN || '' };
}

async function fetchWwdr() {
  const res = await fetch(WWDR_URL, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw err(`ما قدرنا ننزّل شهادة Apple الوسيطة (${res.status}). ارفعها يدوياً.`, 502);
  return Buffer.from(await res.arrayBuffer());
}

// Step 2: install the certificate Apple returned.
async function installCert(cerBuf, wwdrBuf) {
  if (fromEnv) throw err('شهادات Apple معرّفة بملف ‎.env‎ على السيرفر. شيلها من هناك أول إذا بدك ترفع من اللوحة.', 409);
  const { x, passTypeId, teamId } = parseCert(cerBuf);
  if (!passTypeId.startsWith('pass.')) throw err('هاي الشهادة مش شهادة Pass Type ID. لازم تعملها من Identifiers ← Pass Type IDs.');
  if (!teamId) throw err('ما لقينا Team ID بالشهادة.');
  if (x.validTo && Date.parse(x.validTo) < Date.now()) throw err('الشهادة منتهية. اعمل شهادة جديدة.');

  // Which of our keys does it belong to?
  const candidates = [F.pendingKey, F.key].map(read).filter(Boolean);
  const keyPem = candidates.find(k => { try { return x.checkPrivateKey(crypto.createPrivateKey(k)); } catch { return false; } });
  if (!keyPem) throw err('الشهادة معمولة من ملف طلب ثاني. نزّل pass.csr من هاي الصفحة واعمل شهادة جديدة فيه.');

  const wwdr = new crypto.X509Certificate(wwdrBuf || await fetchWwdr());
  if (!x.verify(wwdr.publicKey) && !/Apple Worldwide Developer Relations/.test(x.issuer)) {
    // Not signed by this WWDR (e.g. Apple rotated it). Keep going but tell the admin.
    console.warn('[apple-setup] certificate not signed by the downloaded WWDR', x.issuer);
  }

  write(F.key, keyPem);
  write(F.cert, x.toString());
  write(F.wwdr, wwdr.toString());
  write(F.meta, JSON.stringify({ passTypeId, teamId, installedAt: new Date().toISOString(), validTo: x.validTo }, null, 2));
  if (fs.existsSync(F.pendingKey) && read(F.pendingKey) === keyPem) fs.unlinkSync(F.pendingKey);
  load();
  onChange();
  return status();
}

function status() {
  let validTo = null;
  try { validTo = new crypto.X509Certificate(config.apple.signerCert).validTo; } catch { /* none */ }
  return {
    enabled: config.apple.enabled,
    source: fromEnv ? 'env' : (config.apple.enabled ? 'dashboard' : null),
    passTypeId: config.apple.passTypeId || null,
    teamId: config.apple.teamId || null,
    validTo,
    pendingRequest: fs.existsSync(F.pendingKey),
  };
}

module.exports = { load, createCsr, installCert, status, setOnChange, parseCert };
