'use strict';
// Admin password. Until it is changed from the dashboard, the one in the environment is used
// (ADMIN_PASSWORD_HASH or ADMIN_PASSWORD). After that only the hash stored here counts.
// Forgotten password: deploy/reset-admin-password.js removes the stored one.
const crypto = require('crypto');
const config = require('./config');
const db = require('./db');

const MIN = 8;
const MAX = 128;

db.exec(`CREATE TABLE IF NOT EXISTS admin_password (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  hash       TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
)`);

const stored = () => { const r = db.prepare('SELECT hash FROM admin_password WHERE id=1').get(); return r ? r.hash : ''; };
const sha = v => crypto.createHash('sha256').update(v).digest();

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  return `scrypt:${salt.toString('hex')}:${crypto.scryptSync(pw, salt, 32).toString('hex')}`;
}
function matchesHash(pw, value) {
  const [algo, salt, hash] = value.split(':');
  if (algo !== 'scrypt' || !salt || !hash) return false;
  const want = Buffer.from(hash, 'hex');
  if (!want.length) return false;
  return crypto.timingSafeEqual(crypto.scryptSync(pw, Buffer.from(salt, 'hex'), want.length), want);
}

const isSet = () => !!(stored() || config.adminPasswordHash || config.adminPassword);

function check(pw) {
  if (typeof pw !== 'string' || !pw) return false;
  const hash = stored() || config.adminPasswordHash;
  if (hash) return matchesHash(pw, hash);
  return !!config.adminPassword && crypto.timingSafeEqual(sha(pw), sha(config.adminPassword));
}

const bad = message => Object.assign(new Error(message), { status: 400 });

// Saves the new password and signs out every other admin session. Cashiers stay signed in.
function change(current, next, keepToken) {
  if (!check(current)) throw bad('كلمة السر الحالية غلط');
  if (typeof next !== 'string' || next.length < MIN) throw bad(`كلمة السر الجديدة لازم تكون ${MIN} أحرف أو أرقام على الأقل`);
  if (next.length > MAX) throw bad('كلمة السر الجديدة طويلة كثير');
  if (next !== next.trim()) throw bad('كلمة السر الجديدة فيها فراغ بأولها أو بآخرها');
  if (next === current) throw bad('كلمة السر الجديدة نفس الحالية، اختار وحدة ثانية');
  const hash = hashPassword(next);
  db.transaction(() => {
    db.prepare(`INSERT INTO admin_password(id, hash) VALUES (1, ?)
      ON CONFLICT(id) DO UPDATE SET hash = excluded.hash, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`).run(hash);
    db.prepare("DELETE FROM staff_sessions WHERE role='admin' AND token<>?").run(keepToken);
  })();
}

// Back to the environment password.
function reset() {
  return db.transaction(() => {
    db.prepare("DELETE FROM staff_sessions WHERE role='admin'").run();
    return db.prepare('DELETE FROM admin_password').run().changes > 0;
  })();
}

module.exports = { isSet, check, change, reset };
