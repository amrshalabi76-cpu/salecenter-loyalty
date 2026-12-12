'use strict';
// Post-purchase ratings: after a stamp the customer can rate that visit (1-5 stars + comment).
// 4-5 stars are invited to review the branch on Google; 1-3 stars stay private for the owner.
const db = require('./db');
const settings = require('./settings');

db.exec(`
CREATE TABLE IF NOT EXISTS ratings (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  event_id    INTEGER NOT NULL UNIQUE,          -- the stamp (visit) being rated
  branch      TEXT NOT NULL DEFAULT '',
  staff       TEXT NOT NULL DEFAULT '',
  stars       INTEGER NOT NULL,                 -- 1..5, 0 = customer skipped
  comment     TEXT NOT NULL DEFAULT '',
  handled     INTEGER NOT NULL DEFAULT 0,       -- owner marked a low rating as dealt with
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS ratings_created ON ratings(created_at);
`);

const WINDOW_HOURS = 72; // a visit can be rated for 3 days
const err = (m, s = 400) => Object.assign(new Error(m), { status: s });

// The latest stamp of this customer that is still waiting for a rating (or null).
function pending(customerId) {
  const since = new Date(Date.now() - WINDOW_HOURS * 3600e3).toISOString();
  const ev = db.prepare(`SELECT e.id, e.branch, e.staff, e.created_at FROM events e
    WHERE e.customer_id=? AND e.type='stamp' AND e.undone=0 AND e.created_at >= ?
    ORDER BY e.id DESC LIMIT 1`).get(customerId, since);
  if (!ev) return null;
  if (db.prepare('SELECT 1 FROM ratings WHERE event_id=?').get(ev.id)) return null;
  return { eventId: ev.id, branch: ev.branch, branchName: settings.branchName(ev.branch) || '', at: ev.created_at };
}

function reviewUrlFor(branchId) {
  const all = settings.get('branches') || [];
  const b = all.find(x => x.id === branchId);
  // Visit without a branch (e.g. stamped by the admin): fall back to the first branch that has a review link.
  return (b && b.reviewUrl) || ((all.find(x => x.reviewUrl) || {}).reviewUrl) || '';
}

function submit(customerId, { eventId, stars, comment }) {
  const ev = db.prepare(`SELECT * FROM events WHERE id=? AND customer_id=? AND type='stamp' AND undone=0`).get(Number(eventId), customerId);
  if (!ev) throw err('ما لقينا هاي الزيارة');
  if (Date.now() - Date.parse(ev.created_at) > WINDOW_HOURS * 3600e3) throw err('انتهت مدة التقييم لهاي الزيارة');
  if (db.prepare('SELECT 1 FROM ratings WHERE event_id=?').get(ev.id)) throw err('قيّمت هاي الزيارة من قبل، شكراً 🙏', 409);
  const n = Math.round(Number(stars));
  if (!(n >= 0 && n <= 5)) throw err('التقييم لازم يكون من 1 لـ 5');
  const text = String(comment || '').replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, 1000);
  db.prepare('INSERT INTO ratings(customer_id, event_id, branch, staff, stars, comment) VALUES (?,?,?,?,?,?)')
    .run(customerId, ev.id, ev.branch || '', ev.staff || '', n, text);
  return { stars: n, reviewUrl: n >= 4 ? reviewUrlFor(ev.branch) : '' };
}

// Add/replace the comment of an existing rating (e.g. typed after choosing stars).
function addComment(customerId, eventId, comment) {
  const text = String(comment || '').replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, 1000);
  const r = db.prepare('UPDATE ratings SET comment=? WHERE event_id=? AND customer_id=?').run(text, Number(eventId), customerId);
  if (!r.changes) throw err('ما لقينا التقييم', 404);
}

function list({ limit = 100, low = false, branch } = {}) {
  const where = ['r.stars > 0']; const args = [];
  if (low) where.push('r.stars <= 3');
  if (branch) { where.push('r.branch = ?'); args.push(branch); }
  const s = settings.getAll();
  return db.prepare(`SELECT r.*, c.name AS customer_name, c.phone AS customer_phone FROM ratings r
    LEFT JOIN customers c ON c.id = r.customer_id WHERE ${where.join(' AND ')} ORDER BY r.id DESC LIMIT ?`)
    .all(...args, Math.min(500, limit)).map(r => ({ ...r, branch_name: settings.branchName(r.branch, s) }));
}

function setHandled(id, handled) { db.prepare('UPDATE ratings SET handled=? WHERE id=?').run(handled ? 1 : 0, Number(id)); }

function summary() {
  const s = settings.getAll();
  const since30 = new Date(Date.now() - 30 * 864e5).toISOString();
  const agg = sql => db.prepare(sql).all(since30);
  const all = db.prepare(`SELECT COUNT(*) n, AVG(stars) avg, SUM(CASE WHEN stars<=3 THEN 1 ELSE 0 END) low,
      SUM(CASE WHEN stars<=3 AND handled=0 THEN 1 ELSE 0 END) open FROM ratings WHERE stars>0 AND created_at >= ?`).get(since30);
  const dist = Object.fromEntries([1, 2, 3, 4, 5].map(k => [k, 0]));
  for (const r of agg(`SELECT stars, COUNT(*) n FROM ratings WHERE stars>0 AND created_at >= ? GROUP BY stars`)) dist[r.stars] = r.n;
  const round = v => (v == null ? null : Math.round(v * 10) / 10);
  return {
    count30: all.n, avg30: round(all.avg), low30: all.low || 0, openLow: all.open || 0, dist,
    branches: agg(`SELECT branch, COUNT(*) n, AVG(stars) avg FROM ratings WHERE stars>0 AND created_at >= ? GROUP BY branch`)
      .map(r => ({ id: r.branch, name: settings.branchName(r.branch, s) || 'بدون فرع', count: r.n, avg: round(r.avg) })),
    staff: agg(`SELECT staff, COUNT(*) n, AVG(stars) avg FROM ratings WHERE stars>0 AND staff<>'' AND created_at >= ? GROUP BY staff ORDER BY avg DESC`)
      .map(r => ({ name: r.staff, count: r.n, avg: round(r.avg) })),
  };
}

module.exports = { pending, submit, addComment, list, setHandled, summary, WINDOW_HOURS };
