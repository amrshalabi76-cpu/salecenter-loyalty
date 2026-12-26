'use strict';
// Customer + stamp logic. Every change goes through here so wallets stay in sync.
const crypto = require('crypto');
const { EventEmitter } = require('events');
const db = require('./db');
const settings = require('./settings');

const bus = new EventEmitter(); // emits 'changed' (customer, info)
const TZ = 'Asia/Hebron';

class AppError extends Error {
  constructor(message, status = 400, code) { super(message); this.status = status; this.code = code; }
}

// ---------- normalisation ----------
const AR_DIGITS = { '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
  '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9' };
// Keys a scanner "types" while the PC keyboard is on the Arabic layout.
const AR_LAYOUT = { 'ش': 'A', 'لا': 'B', 'ؤ': 'C', 'ي': 'D', 'ث': 'E', 'ب': 'F' };

function normScan(raw) {
  let s = String(raw || '').trim();
  s = s.replace(/لا/g, 'B');
  s = s.replace(/[٠-٩۰-۹]/g, d => AR_DIGITS[d]);
  s = s.replace(/[شؤيثب]/g, ch => AR_LAYOUT[ch]);
  return s.toUpperCase().replace(/\s+/g, '');
}

function normPhone(raw) {
  let d = normScan(raw).replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('970') || d.startsWith('972')) d = '0' + d.slice(3);
  if (d.length === 9 && d.startsWith('5')) d = '0' + d;
  return d;
}
function validPhone(p) { return /^05\d{8}$/.test(p); }

function cleanName(raw) {
  return String(raw || '').replace(/[<>\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
}

// ---------- ids ----------
function newCode() {
  for (let i = 0; i < 50; i++) {
    const c = String(crypto.randomInt(10000000, 100000000));
    if (!db.prepare('SELECT 1 FROM customers WHERE code = ?').get(c)) return c;
  }
  throw new AppError('تعذر توليد كود', 500);
}
const newToken = () => crypto.randomBytes(18).toString('base64url');
const newSerial = () => crypto.randomUUID();

// ---------- queries ----------
const byId = id => db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
const bySerial = s => db.prepare('SELECT * FROM customers WHERE serial = ?').get(s);
const byToken = t => db.prepare('SELECT * FROM customers WHERE token = ?').get(String(t || ''));
const byPhone = p => db.prepare('SELECT * FROM customers WHERE phone = ?').get(p);

// Find a customer from anything the scanner / cashier typed.
function findByScan(raw) {
  const s = normScan(raw);
  if (!s) return null;
  // Web-card URL in the QR (…/c/<token>)
  const m = String(raw).match(/\/c\/([A-Za-z0-9_-]{10,})/);
  if (m) { const c = byToken(m[1]); if (c) return c; }
  if (/^\d{8}$/.test(s)) { const c = db.prepare('SELECT * FROM customers WHERE code = ?').get(s); if (c) return c; }
  { const c = db.prepare('SELECT * FROM customers WHERE nfc = ?').get(s); if (c) return c; }
  const p = normPhone(s);
  if (validPhone(p)) { const c = byPhone(p); if (c) return c; }
  return null;
}

function search(q, limit = 50, offset = 0) {
  const s = String(q || '').trim();
  if (!s) return db.prepare('SELECT * FROM customers ORDER BY COALESCE(last_visit, created_at) DESC LIMIT ? OFFSET ?').all(limit, offset);
  const exact = findByScan(s);
  const like = `%${s.replace(/[%_]/g, '')}%`;
  const ph = `%${normPhone(s) || s}%`;
  const rows = db.prepare(`SELECT * FROM customers WHERE name LIKE ? OR phone LIKE ? OR code LIKE ?
    ORDER BY COALESCE(last_visit, created_at) DESC LIMIT ? OFFSET ?`).all(like, ph, like, limit, offset);
  if (exact && !rows.find(r => r.id === exact.id)) rows.unshift(exact);
  return rows;
}

// ---------- mutations ----------
function snapshot(c) {
  return JSON.stringify({ stamps: c.stamps, rewards_available: c.rewards_available, total_stamps: c.total_stamps, rewards_redeemed: c.rewards_redeemed, last_visit: c.last_visit });
}
function logEvent(c, type, { delta = 0, amount = null, staff = '', note = '', snap = null, branch = '' } = {}) {
  return db.prepare('INSERT INTO events(customer_id, type, delta, amount, staff, note, snapshot, branch) VALUES (?,?,?,?,?,?,?,?)')
    .run(c ? c.id : null, type, delta, amount, String(staff).slice(0, 40), String(note).slice(0, 300), snap, String(branch || '').slice(0, 20)).lastInsertRowid;
}
function saveCounters(id, v) {
  db.prepare(`UPDATE customers SET stamps=?, rewards_available=?, total_stamps=?, rewards_redeemed=?, last_visit=?,
    updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`)
    .run(v.stamps, v.rewards_available, v.total_stamps, v.rewards_redeemed, v.last_visit ?? null, id);
}
// Turn full cards into rewards.
function settle(v, required) {
  while (v.stamps >= required) { v.stamps -= required; v.rewards_available += 1; }
  return v;
}
const nowIso = () => new Date().toISOString();

function join({ name, phone, branch = '', staff = '' }) {
  const n = cleanName(name);
  const p = normPhone(phone);
  if (n.length < 2) throw new AppError('اكتب اسمك لو سمحت');
  if (!validPhone(p)) throw new AppError('رقم الجوال لازم يكون مثل 0591234567');
  const existing = byPhone(p);
  if (existing) return { customer: existing, existing: true };
  const s = settings.getAll();
  const bonus = s.signupBonus || 0;
  const v = settle({ stamps: bonus, rewards_available: 0, total_stamps: bonus, rewards_redeemed: 0 }, s.stampsRequired);
  const br = (s.branches || []).some(b => b.id === branch) ? branch : '';
  const info = db.prepare(`INSERT INTO customers(serial, code, token, name, phone, stamps, rewards_available, total_stamps, home_branch)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(newSerial(), newCode(), newToken(), n, p, v.stamps, v.rewards_available, v.total_stamps, br);
  const c = byId(info.lastInsertRowid);
  logEvent(c, 'join', { delta: bonus, note: bonus ? `هدية تسجيل ${bonus}` : '', branch: br, staff });
  bus.emit('changed', c, { type: 'join' });
  return { customer: c, existing: false };
}

function localDay(d) { return new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(d); }

function stampsToday(customerId) {
  const since = new Date(Date.now() - 30 * 3600e3).toISOString();
  const today = localDay(new Date());
  return db.prepare(`SELECT delta, created_at FROM events WHERE customer_id=? AND type='stamp' AND undone=0 AND created_at >= ?`)
    .all(customerId, since).filter(e => localDay(new Date(e.created_at)) === today)
    .reduce((a, e) => a + e.delta, 0);
}

function addStamp(customerId, { staff = '', amount = null, count, force = false, branch = '' } = {}) {
  const s = settings.getAll();
  return db.transaction(() => {
    const c = byId(customerId);
    if (!c) throw new AppError('الزبون مش موجود', 404);
    if (amount !== null && amount !== '' && amount !== undefined) {
      amount = Number(amount);
      if (!Number.isFinite(amount) || amount < 0) throw new AppError('قيمة الفاتورة غير صحيحة');
      if (s.minPurchase > 0 && amount < s.minPurchase && !force)
        throw new AppError(`الفاتورة أقل من ${s.minPurchase} ₪، ما بتاخد ختم`, 400, 'MIN_PURCHASE');
    } else amount = null;
    const n = Math.max(1, Math.min(10, Math.round(Number(count) || s.stampsPerVisit || 1)));
    if (s.maxStampsPerDay > 0 && !force) {
      const today = stampsToday(c.id);
      if (today + n > s.maxStampsPerDay)
        throw new AppError('هاد الزبون أخد ختم اليوم. الحد الأقصى ' + s.maxStampsPerDay + ' باليوم', 409, 'DAILY_LIMIT');
    }
    const snap = snapshot(c);
    const before = c.rewards_available;
    const v = settle({ stamps: c.stamps + n, rewards_available: c.rewards_available, total_stamps: c.total_stamps + n, rewards_redeemed: c.rewards_redeemed, last_visit: nowIso() }, s.stampsRequired);
    saveCounters(c.id, v);
    const eventId = logEvent(c, 'stamp', { delta: n, amount, staff, snap, branch });
    const out = byId(c.id);
    const completed = out.rewards_available > before;
    bus.emit('changed', out, { type: 'stamp', completed });
    return { customer: out, eventId, completed };
  })();
}

function redeem(customerId, { staff = '', note = '', branch = '' } = {}) {
  return db.transaction(() => {
    const c = byId(customerId);
    if (!c) throw new AppError('الزبون مش موجود', 404);
    if (c.rewards_available < 1) throw new AppError('ما في هدية جاهزة لهاد الزبون', 409, 'NO_REWARD');
    const snap = snapshot(c);
    saveCounters(c.id, { ...c, rewards_available: c.rewards_available - 1, rewards_redeemed: c.rewards_redeemed + 1, last_visit: nowIso() });
    const eventId = logEvent(c, 'redeem', { delta: -1, staff, note: note || settings.get('rewardTitle'), snap, branch });
    const out = byId(c.id);
    bus.emit('changed', out, { type: 'redeem' });
    return { customer: out, eventId };
  })();
}

// «جيب صاحبك» stamps (see referrals.js). Not a visit, so they are outside the daily limit and the ratings.
function giveReferralStamp(customerId, { note = '', branch = '' } = {}) {
  const c = byId(customerId);
  const v = settle({ ...c, stamps: c.stamps + 1, total_stamps: c.total_stamps + 1 }, settings.get('stampsRequired'));
  saveCounters(c.id, v);
  const eventId = logEvent(c, 'referral', { delta: 1, staff: 'تلقائي', note, snap: snapshot(c), branch });
  const out = byId(c.id);
  bus.emit('changed', out, { type: 'referral', completed: out.rewards_available > c.rewards_available });
  return eventId;
}
// False when the stamp can't come back, because its gift was already used.
function takeReferralStamp(eventId, note = '') {
  const ev = db.prepare('SELECT * FROM events WHERE id=?').get(eventId);
  const c = ev && !ev.undone && byId(ev.customer_id);
  if (!c) return true;
  if (c.stamps < 1 && c.rewards_available < 1) return false;
  const latest = db.prepare('SELECT id FROM events WHERE customer_id=? AND undone=0 AND snapshot IS NOT NULL ORDER BY id DESC LIMIT 1').get(c.id);
  const isLatest = latest.id === ev.id;
  // Opening a full card gives its other stamps back.
  const v = isLatest ? JSON.parse(ev.snapshot)
    : { ...c, total_stamps: Math.max(0, c.total_stamps - 1), ...(c.stamps ? { stamps: c.stamps - 1 } : { stamps: settings.get('stampsRequired') - 1, rewards_available: c.rewards_available - 1 }) };
  saveCounters(c.id, v);
  db.prepare('UPDATE events SET undone=1 WHERE id=?').run(ev.id);
  logEvent(c, 'unreferral', { delta: -1, staff: 'تلقائي', note, branch: ev.branch, snap: isLatest ? null : snapshot(c) });
  bus.emit('changed', byId(c.id), { type: 'undo' });
  return true;
}

// Undo a stamp/redeem: only the customer's latest active event, within the undo window (admins: any time).
function undo(eventId, { staff = '', admin = false, branch = '' } = {}) {
  return db.transaction(() => {
    const ev = db.prepare('SELECT * FROM events WHERE id=?').get(eventId);
    if (!ev || !['stamp', 'redeem', 'adjust'].includes(ev.type) || !ev.snapshot) throw new AppError('ما بنقدر نتراجع عن هاي العملية', 400);
    if (ev.undone) throw new AppError('تم التراجع عنها قبل', 409);
    const latest = db.prepare(`SELECT id FROM events WHERE customer_id=? AND undone=0 AND snapshot IS NOT NULL ORDER BY id DESC LIMIT 1`).get(ev.customer_id);
    if (!latest || latest.id !== ev.id) throw new AppError('في عمليات أحدث على هاد الزبون. تراجع عنها أول.', 409);
    const mins = settings.get('undoMinutes');
    if (!admin && (Date.now() - Date.parse(ev.created_at)) / 60000 > mins) throw new AppError(`التراجع مسموح خلال ${mins} دقائق بس`, 403);
    const snap = JSON.parse(ev.snapshot);
    saveCounters(ev.customer_id, snap);
    db.prepare('UPDATE events SET undone=1 WHERE id=?').run(ev.id);
    const c = byId(ev.customer_id);
    logEvent(c, ev.type === 'stamp' ? 'unstamp' : ev.type === 'redeem' ? 'unredeem' : 'unadjust', { delta: -ev.delta, staff, note: `تراجع عن #${ev.id}`, branch: branch || ev.branch });
    bus.emit('changed', c, { type: 'undo' });
    return { customer: c };
  })();
}

// Admin: set counters directly.
function adjust(customerId, { stamps, rewards_available, rewards_redeemed, staff = 'admin', note = '' }) {
  const s = settings.getAll();
  return db.transaction(() => {
    const c = byId(customerId);
    if (!c) throw new AppError('الزبون مش موجود', 404);
    const ns = stamps === undefined ? c.stamps : Math.max(0, Math.round(Number(stamps) || 0));
    const nr = rewards_available === undefined ? c.rewards_available : Math.max(0, Math.round(Number(rewards_available) || 0));
    const v = settle({ stamps: ns, rewards_available: nr, total_stamps: c.total_stamps + Math.max(0, ns - c.stamps), rewards_redeemed: rewards_redeemed === undefined ? c.rewards_redeemed : rewards_redeemed, last_visit: c.last_visit }, s.stampsRequired);
    const snap = snapshot(c);
    saveCounters(c.id, v);
    logEvent(c, 'adjust', { delta: v.stamps - c.stamps, staff, note: note || `تعديل يدوي: ${c.stamps}→${v.stamps} أختام، ${c.rewards_available}→${v.rewards_available} هدايا`, snap });
    const out = byId(c.id);
    bus.emit('changed', out, { type: 'adjust' });
    return { customer: out };
  })();
}

function updateProfile(customerId, { name, phone, nfc, notes }) {
  const c = byId(customerId);
  if (!c) throw new AppError('الزبون مش موجود', 404);
  const n = name === undefined ? c.name : cleanName(name);
  if (n.length < 2) throw new AppError('الاسم قصير');
  let p = c.phone;
  if (phone !== undefined) {
    p = normPhone(phone);
    if (!validPhone(p)) throw new AppError('رقم الجوال غير صحيح');
    const o = byPhone(p); if (o && o.id !== c.id) throw new AppError('هاد الرقم مسجّل لزبون ثاني', 409);
  }
  let tag = c.nfc;
  if (nfc !== undefined) {
    tag = normScan(nfc) || null;
    if (tag) {
      const o = db.prepare('SELECT id, name FROM customers WHERE nfc=?').get(tag);
      if (o && o.id !== c.id) throw new AppError(`هاي البطاقة مربوطة مع ${o.name}`, 409);
      if (/^\d{8}$/.test(tag) && db.prepare('SELECT 1 FROM customers WHERE code=? AND id<>?').get(tag, c.id)) throw new AppError('رقم البطاقة متضارب مع كود زبون', 409);
    }
  }
  const nt = notes === undefined ? c.notes : String(notes).slice(0, 500);
  db.prepare(`UPDATE customers SET name=?, phone=?, nfc=?, notes=?, updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`).run(n, p, tag, nt, c.id);
  const out = byId(c.id);
  if (n !== c.name) bus.emit('changed', out, { type: 'profile' });
  return out;
}

function remove(customerId) {
  const c = byId(customerId);
  if (!c) throw new AppError('الزبون مش موجود', 404);
  db.transaction(() => {
    db.prepare('DELETE FROM apple_registrations WHERE serial=?').run(c.serial);
    db.prepare('DELETE FROM customers WHERE id=?').run(c.id);
    logEvent(null, 'delete', { note: `حذف ${c.name} ${c.phone}` });
  })();
  bus.emit('deleted', c);
  return true;
}

// After the admin changes stampsRequired: turn any full cards into rewards.
function resettleAll() {
  const req = settings.get('stampsRequired');
  const rows = db.prepare('SELECT * FROM customers WHERE stamps >= ?').all(req);
  for (const c of rows) {
    const v = settle({ ...c }, req);
    saveCounters(c.id, v);
  }
  return rows.length;
}

function history(customerId, limit = 30) {
  return db.prepare('SELECT * FROM events WHERE customer_id=? ORDER BY id DESC LIMIT ?').all(customerId, limit);
}

function recentEvents({ limit = 100, type, since, branch } = {}) {
  const where = []; const args = [];
  if (branch) { where.push('e.branch = ?'); args.push(branch); }
  if (type) { where.push('e.type = ?'); args.push(type); }
  if (since) { where.push('e.created_at >= ?'); args.push(since); }
  return db.prepare(`SELECT e.*, c.name AS customer_name, c.phone AS customer_phone FROM events e
    LEFT JOIN customers c ON c.id = e.customer_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY e.id DESC LIMIT ?`).all(...args, limit);
}

function stats() {
  const perBranch = branchStats();
  const one = sql => db.prepare(sql).get();
  const since = d => new Date(Date.now() - d * 864e5).toISOString();
  const today = new Date(); today.setUTCHours(0, 0, 0, 0);
  const daily = db.prepare(`SELECT substr(created_at,1,10) AS day,
      SUM(CASE WHEN type='stamp' AND undone=0 THEN delta ELSE 0 END) AS stamps,
      SUM(CASE WHEN type='join' THEN 1 ELSE 0 END) AS joins,
      SUM(CASE WHEN type='redeem' AND undone=0 THEN 1 ELSE 0 END) AS redeems
    FROM events WHERE created_at >= ? GROUP BY day ORDER BY day`).all(since(30));
  return {
    customers: one('SELECT COUNT(*) n FROM customers').n,
    joined7: db.prepare('SELECT COUNT(*) n FROM customers WHERE created_at >= ?').get(since(7)).n,
    active30: db.prepare('SELECT COUNT(*) n FROM customers WHERE last_visit >= ?').get(since(30)).n,
    stamps7: db.prepare(`SELECT COALESCE(SUM(delta),0) n FROM events WHERE type='stamp' AND undone=0 AND created_at >= ?`).get(since(7)).n,
    stampsToday: perBranch.reduce((a, b) => a + b.stampsToday, 0),
    rewardsWaiting: one('SELECT COALESCE(SUM(rewards_available),0) n FROM customers').n,
    rewardsRedeemed: one('SELECT COALESCE(SUM(rewards_redeemed),0) n FROM customers').n,
    redeemed30: db.prepare(`SELECT COUNT(*) n FROM events WHERE type='redeem' AND undone=0 AND created_at >= ?`).get(since(30)).n,
    sales30: db.prepare(`SELECT COALESCE(SUM(amount),0) n FROM events WHERE type='stamp' AND undone=0 AND created_at >= ?`).get(since(30)).n,
    wallet: one('SELECT SUM(wallet_apple) apple, SUM(wallet_google) google FROM customers'),
    nearReward: db.prepare('SELECT id, name, phone, stamps FROM customers WHERE stamps >= ? ORDER BY stamps DESC, last_visit DESC LIMIT 10').all(Math.max(1, settings.get('stampsRequired') - 1)),
    daily,
    branches: perBranch,
  };
}

// Per-branch activity: today and the last 30 days.
function branchStats() {
  const s = settings.getAll();
  const since30 = new Date(Date.now() - 30 * 864e5).toISOString();
  const since1 = new Date(Date.now() - 26 * 3600e3).toISOString();
  const today = localDay(new Date());
  const rows = db.prepare(`SELECT branch, type, delta, amount, created_at FROM events
    WHERE created_at >= ? AND undone = 0 AND type IN ('stamp','redeem','join')`).all(since30);
  const out = new Map();
  const ids = [...(s.branches || []).map(b => b.id)];
  for (const id of ids) out.set(id, { id, name: settings.branchName(id, s), stampsToday: 0, stamps30: 0, redeems30: 0, joins30: 0, sales30: 0 });
  for (const r of rows) {
    const id = r.branch || '';
    if (!out.has(id)) out.set(id, { id, name: id ? settings.branchName(id, s) : 'بدون فرع', stampsToday: 0, stamps30: 0, redeems30: 0, joins30: 0, sales30: 0 });
    const o = out.get(id);
    if (r.type === 'stamp') {
      o.stamps30 += r.delta; o.sales30 += r.amount || 0;
      if (r.created_at >= since1 && localDay(new Date(r.created_at)) === today) o.stampsToday += r.delta;
    } else if (r.type === 'redeem') o.redeems30 += 1;
    else if (r.type === 'join') o.joins30 += 1;
  }
  return [...out.values()].filter(b => b.id || b.stamps30 || b.joins30 || b.redeems30);
}

module.exports = {
  bus, AppError, normScan, normPhone, validPhone, cleanName,
  byId, bySerial, byToken, byPhone, findByScan, search,
  join, addStamp, giveReferralStamp, takeReferralStamp, redeem, undo, adjust, updateProfile, remove, resettleAll, history, recentEvents, stats, logEvent,
};
