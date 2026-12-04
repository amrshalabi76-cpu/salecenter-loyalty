'use strict';
// Employee accounts for the cashier screen: each has a name, a personal PIN and optionally a fixed branch.
const crypto = require('crypto');
const db = require('./db');
const settings = require('./settings');

db.exec(`
CREATE TABLE IF NOT EXISTS staff (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL UNIQUE,
  pin_hash   TEXT NOT NULL,
  branch     TEXT NOT NULL DEFAULT '',     -- '' = can work in any branch
  active     INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_login TEXT
);
`);
if (!db.prepare('PRAGMA table_info(staff_sessions)').all().some(c => c.name === 'staff_id')) {
  db.exec('ALTER TABLE staff_sessions ADD COLUMN staff_id INTEGER');
}

const err = (m, s = 400) => Object.assign(new Error(m), { status: s });
const cleanName = n => String(n || '').replace(/[<>\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 30);

function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `${salt}:${crypto.scryptSync(pin, salt, 32).toString('hex')}`;
}
function pinOk(pin, stored) {
  const [salt, h] = String(stored || '').split(':');
  if (!salt || !h) return false;
  return crypto.timingSafeEqual(crypto.scryptSync(String(pin || ''), salt, 32), Buffer.from(h, 'hex'));
}
function validPin(pin) {
  const p = String(pin || '').replace(/\D/g, '');
  if (p.length < 4 || p.length > 8) throw err('الرمز لازم يكون 4-8 أرقام');
  return p;
}
function validBranch(b) {
  const id = String(b || '');
  if (id && !(settings.get('branches') || []).some(x => x.id === id)) throw err('الفرع مش موجود');
  return id;
}

const view = s => s && ({ id: s.id, name: s.name, branch: s.branch, branchName: s.branch ? settings.branchName(s.branch) : '', active: !!s.active, created_at: s.created_at, last_login: s.last_login });
const byId = id => db.prepare('SELECT * FROM staff WHERE id=?').get(id);

function list() { return db.prepare('SELECT * FROM staff ORDER BY active DESC, name').all().map(view); }
function activeList() { return db.prepare('SELECT * FROM staff WHERE active=1 ORDER BY name').all().map(s => ({ id: s.id, name: s.name, branch: s.branch })); }
function count() { return db.prepare('SELECT COUNT(*) n FROM staff WHERE active=1').get().n; }

function create({ name, pin, branch }) {
  const n = cleanName(name);
  if (n.length < 2) throw err('اكتب اسم الموظف');
  if (db.prepare('SELECT 1 FROM staff WHERE name=?').get(n)) throw err('في موظف بنفس الاسم', 409);
  const id = db.prepare('INSERT INTO staff(name, pin_hash, branch) VALUES (?,?,?)').run(n, hashPin(validPin(pin)), validBranch(branch)).lastInsertRowid;
  return view(byId(id));
}

function update(id, { name, pin, branch, active }) {
  const s = byId(id);
  if (!s) throw err('الموظف مش موجود', 404);
  const n = name === undefined ? s.name : cleanName(name);
  if (n.length < 2) throw err('اكتب اسم الموظف');
  const o = db.prepare('SELECT id FROM staff WHERE name=?').get(n);
  if (o && o.id !== s.id) throw err('في موظف بنفس الاسم', 409);
  const ph = pin ? hashPin(validPin(pin)) : s.pin_hash;
  const br = branch === undefined ? s.branch : validBranch(branch);
  const ac = active === undefined ? s.active : (active ? 1 : 0);
  db.prepare('UPDATE staff SET name=?, pin_hash=?, branch=?, active=? WHERE id=?').run(n, ph, br, ac, s.id);
  // Changing the PIN, branch or disabling logs the employee out everywhere.
  if (pin || !ac || br !== s.branch) db.prepare('DELETE FROM staff_sessions WHERE staff_id=?').run(s.id);
  return view(byId(s.id));
}

function remove(id) {
  db.prepare('DELETE FROM staff_sessions WHERE staff_id=?').run(id);
  db.prepare('DELETE FROM staff WHERE id=?').run(id);
}

// Returns the staff row if the PIN matches and the account is active.
function login(id, pin) {
  const s = byId(Number(id));
  if (!s || !s.active || !pinOk(pin, s.pin_hash)) return null;
  db.prepare("UPDATE staff SET last_login=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").run(s.id);
  return s;
}

function isActive(id) { const s = byId(id); return !!(s && s.active); }

// Stamps / redeems per employee (events store the employee's name).
function stats() {
  const since30 = new Date(Date.now() - 30 * 864e5).toISOString();
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Hebron' }).format(new Date());
  const rows = db.prepare(`SELECT staff, type, delta, created_at FROM events WHERE created_at >= ? AND undone=0 AND type IN ('stamp','redeem','join') AND staff <> ''`).all(since30);
  const out = new Map();
  for (const r of rows) {
    if (!out.has(r.staff)) out.set(r.staff, { name: r.staff, stampsToday: 0, stamps30: 0, redeems30: 0, joins30: 0 });
    const o = out.get(r.staff);
    if (r.type === 'stamp') {
      o.stamps30 += r.delta;
      if (new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Hebron' }).format(new Date(r.created_at)) === today) o.stampsToday += r.delta;
    } else if (r.type === 'redeem') o.redeems30 += 1;
    else o.joins30 += 1;
  }
  return [...out.values()].sort((a, b) => b.stamps30 - a.stamps30);
}

module.exports = { list, activeList, count, create, update, remove, login, isActive, stats };
