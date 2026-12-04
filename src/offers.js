'use strict';
// Offers shown in the app (and the latest one on the back of the Wallet card).
const db = require('./db');
const settings = require('./settings');

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Hebron' }).format(new Date());

function list({ activeOnly = false } = {}) {
  const rows = db.prepare('SELECT * FROM offers ORDER BY id DESC LIMIT 100').all();
  const t = today();
  return rows
    .map(o => ({ ...o, active: !!o.active, expired: !!(o.ends_at && o.ends_at < t) }))
    .filter(o => !activeOnly || (o.active && !o.expired));
}

function create({ title = '', body, endsAt }) {
  const b = String(body || '').trim().slice(0, 500);
  if (!b) throw Object.assign(new Error('اكتب نص العرض'), { status: 400 });
  const t = String(title || '').trim().slice(0, 80);
  const e = /^\d{4}-\d{2}-\d{2}$/.test(String(endsAt || '')) ? endsAt : null;
  const id = db.prepare('INSERT INTO offers(title, body, ends_at) VALUES (?,?,?)').run(t, b, e).lastInsertRowid;
  // The newest offer also goes on the back of the Wallet card.
  settings.update({ promoText: t ? `${t}: ${b}` : b });
  return db.prepare('SELECT * FROM offers WHERE id=?').get(id);
}

function setActive(id, active) {
  db.prepare('UPDATE offers SET active=? WHERE id=?').run(active ? 1 : 0, id);
}
function remove(id) { db.prepare('DELETE FROM offers WHERE id=?').run(id); }
function markNotified(id) { db.prepare('UPDATE offers SET notified=1 WHERE id=?').run(id); }

module.exports = { list, create, setActive, remove, markNotified, today };
