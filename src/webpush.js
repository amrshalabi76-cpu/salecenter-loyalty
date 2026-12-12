'use strict';
// Web Push for the "home screen" card (iPhone iOS 16.4+ and Android browsers): no app store, no Apple Wallet needed.
const fs = require('fs');
const path = require('path');
const webpush = require('web-push');
const config = require('./config');
const db = require('./db');

db.exec(`
CREATE TABLE IF NOT EXISTS push_subs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  endpoint    TEXT NOT NULL UNIQUE,
  keys        TEXT NOT NULL,
  ua          TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS push_subs_customer ON push_subs(customer_id);
`);

// VAPID keys are generated once and kept in the data folder.
const KEY_FILE = path.join(config.dataDir, 'vapid.json');
function keys() {
  if (!keys.cache) {
    if (!fs.existsSync(KEY_FILE)) {
      fs.mkdirSync(config.dataDir, { recursive: true });
      fs.writeFileSync(KEY_FILE, JSON.stringify(webpush.generateVAPIDKeys()), { mode: 0o600 });
    }
    keys.cache = JSON.parse(fs.readFileSync(KEY_FILE, 'utf8'));
  }
  return keys.cache;
}
function publicKey() { return keys().publicKey; }

const err = (m, s = 400) => Object.assign(new Error(m), { status: s });

function subscribe(customerId, sub, ua = '') {
  if (!sub || typeof sub.endpoint !== 'string' || !/^https:\/\//.test(sub.endpoint) || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) throw err('اشتراك غير صحيح');
  if (sub.endpoint.length > 1000) throw err('اشتراك غير صحيح');
  db.prepare(`INSERT INTO push_subs(customer_id, endpoint, keys, ua) VALUES (?,?,?,?)
    ON CONFLICT(endpoint) DO UPDATE SET customer_id=excluded.customer_id, keys=excluded.keys, ua=excluded.ua`)
    .run(customerId, sub.endpoint, JSON.stringify({ p256dh: String(sub.keys.p256dh), auth: String(sub.keys.auth) }), String(ua).slice(0, 200));
}
function unsubscribe(customerId, endpoint) {
  db.prepare('DELETE FROM push_subs WHERE customer_id=? AND endpoint=?').run(customerId, String(endpoint || ''));
}
function hasSub(customerId) { return !!db.prepare('SELECT 1 FROM push_subs WHERE customer_id=?').get(customerId); }
function count() { return db.prepare('SELECT COUNT(DISTINCT customer_id) n FROM push_subs').get().n; }

let sender = (sub, payload, opts) => webpush.sendNotification(sub, payload, opts);
function _setSender(fn) { sender = fn; }

async function sendTo(rows, msg) {
  const k = keys();
  const opts = { vapidDetails: { subject: config.publicUrl.startsWith('https://') ? config.publicUrl : 'mailto:noreply@example.com', publicKey: k.publicKey, privateKey: k.privateKey }, TTL: 24 * 3600, urgency: 'normal' };
  const payload = JSON.stringify(msg);
  let sent = 0;
  for (const r of rows) {
    try {
      await sender({ endpoint: r.endpoint, keys: JSON.parse(r.keys) }, payload, opts);
      sent++;
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) db.prepare('DELETE FROM push_subs WHERE id=?').run(r.id);
      else console.warn('[webpush]', e.statusCode || '', (e.body || e.message || '').toString().slice(0, 200));
    }
  }
  return { sent, total: rows.length };
}

function toCustomer(c, title, body, url) {
  const rows = db.prepare('SELECT * FROM push_subs WHERE customer_id=?').all(c.id);
  if (!rows.length) return Promise.resolve({ sent: 0, total: 0 });
  return sendTo(rows, { title, body, url: url || `/c/${c.token}`, tag: 'card' });
}
function toAll(title, body) {
  const rows = db.prepare('SELECT s.*, c.token FROM push_subs s JOIN customers c ON c.id=s.customer_id').all();
  // each customer opens their own card
  return (async () => {
    let sent = 0;
    for (const r of rows) sent += (await sendTo([r], { title, body, url: `/c/${r.token}`, tag: 'offer' })).sent;
    return { sent, total: rows.length };
  })();
}

module.exports = { publicKey, subscribe, unsubscribe, hasSub, count, toCustomer, toAll, _setSender };
