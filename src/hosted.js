'use strict';
// Apple Wallet without our own Apple certificate: WalletWallet (walletwallet.dev) signs the pass and pushes updates.
// Used only while config.apple is off. Once our own certificate is installed, new cards are signed by us (apple.js);
// cards already issued here keep receiving updates, because an installed pass can't move to another certificate.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');
const db = require('./db');
const settings = require('./settings');
const core = require('./core');

const H = config.hosted;
const FILE = path.join(config.dataDir, 'certs', 'walletwallet.json');
const fromEnv = !!H.apiKey;
const err = (m, s = 400) => new core.AppError(m, s);

db.exec(`
CREATE TABLE IF NOT EXISTS hosted_passes (
  serial        TEXT PRIMARY KEY,             -- customers.serial (kept after the customer is deleted, until revoked)
  remote_serial TEXT NOT NULL,
  share_url     TEXT NOT NULL DEFAULT '',
  pkpass        BLOB,                         -- the file as issued; served again while the card is unchanged
  hash          TEXT NOT NULL DEFAULT '',     -- body the service currently has
  devices       INTEGER NOT NULL DEFAULT 0,
  dirty         INTEGER NOT NULL DEFAULT 0,   -- 1 = waiting to be sent, 2 = waiting and urgent (a customer at the till)
  note          TEXT,                         -- lock-screen message to send; '' clears it; NULL leaves it
  rev           INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS hosted_dirty ON hosted_passes(dirty);
`);

const enabled = () => !!H.apiKey;
let lastError = null;

// ---------- API client ----------
async function call(method, urlPath, body, key = H.apiKey) {
  let res;
  try {
    res = await fetch(H.apiBase + urlPath, {
      method,
      headers: { authorization: `Bearer ${key}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000),
    });
  } catch (e) { return { status: 0, error: e.message, data: {} }; }
  const text = await res.text().catch(() => '');
  let data = {};
  try { data = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, ok: res.ok, data: data || {}, error: res.ok ? null : String((data && data.error) || text).slice(0, 200), retryAfter: Number(res.headers.get('retry-after')) || 0 };
}

// ---------- pass contents ----------
const cut = (v, n) => { const a = [...String(v ?? '').trim()]; return a.length > n ? a.slice(0, n - 1).join('') + '…' : a.join(''); };
function passBody(c, s = settings.getAll()) {
  const ready = c.rewards_available > 0;
  const remaining = Math.max(0, s.stampsRequired - c.stamps);
  const cardUrl = `${config.publicUrl}/c/${c.token}`;
  const contact = [s.phone && `هاتف: ${s.phone}`, s.whatsapp && `واتساب: ${s.whatsapp}`, s.address, s.website].filter(Boolean).join('\n');
  const field = (label, value) => ({ label: cut(label, 64), value: cut(value, 250) });
  const body = {
    logoText: cut(s.storeName, 60) || 'Sale Center',
    organizationName: cut(s.storeName, 60) || 'Sale Center',
    description: cut(s.programName, 120) || 'Sale Center',
    color: '#1E1F23',
    logoURL: `${config.publicUrl}/img/logo-square.png`,
    iconURL: `${config.publicUrl}/img/icon-120.png`,
    stripURL: `${config.publicUrl}/img/apple-strip/${c.stamps}-${s.stampsRequired}-${ready ? 1 : 0}.png`,
    barcodeValue: c.code, barcodeFormat: 'QR', barcodeAltText: c.code,
    sharingProhibited: true,
    headerFields: [field('الأختام', `${c.stamps}/${s.stampsRequired}`)],
    secondaryFields: [field('الاسم', c.name), field(ready ? '🎁 هديتك جاهزة' : 'الهدية', s.rewardTitle)],
    backFields: [
      field('الحالة', ready ? `🎁 هدايا جاهزة: ${c.rewards_available}` : remaining === 1 ? 'باقيلك ختم واحد للهدية' : `باقيلك ${remaining} أختام للهدية`),
      field('آخر العروض', settings.fill(s.promoText, s, c)),
      field('كيف بتشتغل البطاقة', `اعرض الكود للكاشير مع كل شراء. ${s.stampsRequired} أختام = ${s.rewardTitle} ${settings.giftOn(s)}.`),
      field('قيّم زيارتك', `${cardUrl}#rate`),
      field('بطاقتك على الويب', cardUrl),
      field('تواصل معنا', contact),
      field('الشروط', settings.fill(s.terms, s, c)),
    ].filter(f => f.value),
  };
  const locs = settings.geoBranches(s).slice(0, 10);
  if (locs.length) {
    body.locations = locs.map(b => ({
      latitude: b.lat, longitude: b.lng,
      relevantText: cut(settings.fill(ready ? s.rewardReadyMessage : s.nearbyMessage, s, c, { branch: b.name }), 120),
    }));
  }
  return body;
}
const hashOf = body => crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex');
const row = serial => db.prepare('SELECT * FROM hosted_passes WHERE serial=?').get(serial);

// ---------- issue ----------
const issuing = new Map(); // a double tap must not create two passes
async function issue(c) {
  const body = passBody(c);
  const res = await call('POST', '/api/passes', body);
  if (!res.ok || !res.data.serialNumber || !res.data.applePass) {
    lastError = { at: new Date().toISOString(), status: res.status, message: res.error || 'unexpected response' };
    console.warn('[hosted] create failed', res.status, res.error);
    throw new core.AppError('ما قدرنا نجهّز بطاقة Apple Wallet هلأ. جرّب بعد شوي.', 503);
  }
  lastError = null;
  db.prepare('INSERT INTO hosted_passes(serial, remote_serial, share_url, pkpass, hash) VALUES (?,?,?,?,?)')
    .run(c.serial, res.data.serialNumber, String(res.data.shareUrl || ''), Buffer.from(res.data.applePass, 'base64'), hashOf(body));
  // Anything that changed while the request was in flight (a stamp, or the customer being deleted)
  const now = core.byId(c.id);
  if (!now || hashOf(passBody(now)) !== hashOf(body)) enqueue(c.serial, { urgent: true });
  return row(c.serial);
}

// What to hand the phone: { pkpass } or { url } (the service's own install page, always up to date).
async function open(c) {
  let r = row(c.serial);
  if (!r) {
    if (!issuing.has(c.serial)) issuing.set(c.serial, issue(c).finally(() => issuing.delete(c.serial)));
    r = await issuing.get(c.serial);
  }
  if (r.pkpass && (r.hash === hashOf(passBody(c)) || !/^https:\/\//.test(r.share_url))) return { pkpass: r.pkpass };
  return { url: r.share_url };
}

// ---------- updates: a queue in the database, so nothing is lost on a restart or an outage ----------
function enqueue(serial, { note, urgent = false } = {}) {
  const n = db.prepare(`UPDATE hosted_passes SET dirty=MAX(dirty, ?), rev=rev+1, note=CASE WHEN ? THEN ? ELSE note END WHERE serial=?`)
    .run(urgent ? 2 : 1, note === undefined ? 0 : 1, note === undefined ? null : cut(note, 250), serial).changes;
  if (n) kick();
  return n;
}
function enqueueAll({ note } = {}) {
  const n = db.prepare('UPDATE hosted_passes SET dirty=MAX(dirty, 1), rev=rev+1, note=CASE WHEN ? THEN ? ELSE note END')
    .run(note === undefined ? 0 : 1, note === undefined ? null : cut(note, 250)).changes;
  if (n) kick();
  return { queued: enabled() ? n : 0 };
}

const drop = serial => db.prepare('DELETE FROM hosted_passes WHERE serial=?').run(serial);

// Send one waiting pass. Returns 0 to continue, or the number of ms to wait before trying again.
async function sendOne(r) {
  const c = core.bySerial(r.serial);
  const body = c && passBody(c);
  const hash = body && hashOf(body);
  const done = () => db.prepare('UPDATE hosted_passes SET dirty=0, note=NULL WHERE serial=? AND rev=?').run(r.serial, r.rev);
  if (c && hash === r.hash && r.note === null) { done(); return 0; }
  const url = `/api/passes/${encodeURIComponent(r.remote_serial)}`;
  const res = c
    ? await call('PUT', url, r.note === null ? body : { ...body, notification: r.note || null })
    : await call('DELETE', url);
  if (res.ok) {
    lastError = null;
    if (!c) { drop(r.serial); return 0; }
    db.prepare('UPDATE hosted_passes SET hash=?, pkpass=NULL WHERE serial=?').run(hash, r.serial);
    if (Number.isFinite(res.data.notifiedDevices) && !res.data.unchanged) {
      db.prepare('UPDATE hosted_passes SET devices=? WHERE serial=?').run(res.data.notifiedDevices, r.serial);
      const own = db.prepare('SELECT 1 FROM apple_registrations WHERE serial=?').get(r.serial);
      db.prepare('UPDATE customers SET wallet_apple=? WHERE serial=?').run(own || res.data.notifiedDevices > 0 ? 1 : 0, r.serial);
    }
    done();
    return 0;
  }
  if (res.status === 404 || res.status === 410) { drop(r.serial); return 0; } // gone there: the next tap makes a new one
  lastError = { at: new Date().toISOString(), status: res.status, message: res.error || '' };
  console.warn('[hosted] update failed', res.status, res.error);
  if (res.status === 400) { done(); return 0; } // our data was refused; repeating it won't help
  if (res.status === 429 && res.data.reason === 'monthly_limit') return 3600e3;
  if (res.status === 429) return Math.max(1, res.retryAfter || 30) * 1000;
  if (res.status === 401 || res.status === 403) return 600e3;
  return Math.max(60, res.retryAfter) * 1000;
}

let running = null, timer = null, waitUntil = 0;
function kick() {
  if (!enabled() || running || timer) return;
  timer = setTimeout(() => { timer = null; drain(); }, Math.max(0, waitUntil - Date.now()));
  timer.unref();
}
function drain() {
  if (!running) running = work().catch(e => { console.warn('[hosted]', e.message); waitUntil = Date.now() + 60e3; }).finally(() => { running = null; if (pending()) kick(); });
  return running;
}
async function work() {
  while (enabled()) {
    const r = db.prepare('SELECT * FROM hosted_passes WHERE dirty>0 ORDER BY dirty DESC, rowid LIMIT 1').get();
    if (!r) return;
    const wait = await sendOne(r);
    if (wait) { waitUntil = Date.now() + wait; return; }
    await new Promise(ok => setTimeout(ok, H.gapMs)); // stay under the service's writes-per-minute limit
  }
}
const pending = () => db.prepare('SELECT COUNT(*) n FROM hosted_passes WHERE dirty>0').get().n;

// ---------- setup from the dashboard ----------
function load() {
  if (fromEnv || !fs.existsSync(FILE)) return;
  try { H.apiKey = JSON.parse(fs.readFileSync(FILE, 'utf8')).apiKey || ''; } catch { console.warn('[hosted] saved key is unreadable'); }
}
async function save(apiKey) {
  if (fromEnv) throw err('المفتاح معرّف بملف ‎.env‎ على السيرفر.', 409);
  const key = String(apiKey || '').trim();
  if (!/^ww_[A-Za-z0-9_]{16,100}$/.test(key)) throw err('المفتاح مش صحيح. انسخه كامل من WalletWallet (بيبلّش بـ ww_live_).');
  const res = await call('GET', '/api/auth/usage', null, key);
  if (res.status === 401) throw err('WalletWallet ما قبل المفتاح. تأكد إنك نسخته كامل.');
  if (!res.ok) throw err('ما قدرنا نوصل لـ WalletWallet. جرّب بعد شوي.', 502);
  fs.mkdirSync(path.dirname(FILE), { recursive: true, mode: 0o700 });
  fs.writeFileSync(FILE, JSON.stringify({ apiKey: key }), { mode: 0o600 });
  H.apiKey = key;
  lastError = null; waitUntil = 0; clearTimeout(timer); timer = null;
  kick();
  return status();
}
function remove() {
  if (fromEnv) throw err('المفتاح معرّف بملف ‎.env‎ على السيرفر.', 409);
  if (fs.existsSync(FILE)) fs.unlinkSync(FILE);
  H.apiKey = '';
  clearTimeout(timer); timer = null;
}
const counts = () => db.prepare('SELECT COUNT(*) passes, COALESCE(SUM(devices),0) devices FROM hosted_passes').get();
async function status() {
  const base = { enabled: enabled(), source: fromEnv ? 'env' : (enabled() ? 'dashboard' : null), active: enabled() && !config.apple.enabled, ...counts(), pending: pending(), lastError };
  if (!base.enabled) return base;
  const u = await call('GET', '/api/auth/usage');
  if (!u.ok) return { ...base, usageError: u.status || 'network' };
  return { ...base, plan: u.data.plan, used: u.data.count, limit: u.data.limit, trialExpiresAt: u.data.trialExpiresAt || null };
}

module.exports = { enabled, load, save, remove, status, counts, passBody, open, enqueue, enqueueAll, kick, drain };
