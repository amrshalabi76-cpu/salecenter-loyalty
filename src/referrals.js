'use strict';
// «جيب صاحبك»: a customer shares a personal link; a friend signs up from it, and after the friend's first invoice of
// referralMinPurchase or more, one stamp goes to each. The link carries a random code, never the phone or the card's token.
const crypto = require('crypto');
const config = require('./config');
const db = require('./db');
const settings = require('./settings');
const core = require('./core');

db.exec(`
CREATE TABLE IF NOT EXISTS referrals (
  friend_id      INTEGER PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,  -- a friend counts for one customer only
  referrer_id    INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  status         TEXT NOT NULL DEFAULT 'waiting',  -- waiting | done | review (sale deleted, but a stamp was already spent)
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  done_at        TEXT,
  amount         REAL,
  sale_kind      TEXT,                             -- the store's sale (pos | order), when it came from there
  sale_id        INTEGER,
  stamp_event    INTEGER,                          -- the stamp given by hand for that invoice, when it came from the cashier
  friend_event   INTEGER,
  referrer_event INTEGER                           -- NULL on a done row: the referrer had reached the month's limit
);
CREATE INDEX IF NOT EXISTS referrals_referrer ON referrals(referrer_id, status, done_at);
CREATE INDEX IF NOT EXISTS referrals_sale ON referrals(sale_kind, sale_id);
`);
if (!db.pragma('table_info(customers)').some(c => c.name === 'ref_code')) db.exec('ALTER TABLE customers ADD COLUMN ref_code TEXT');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS customers_ref_code ON customers(ref_code)');

const TZ = 'Asia/Hebron';
const localMinute = t => new Date(t).toLocaleString('sv-SE', { timeZone: TZ }).slice(0, 16);
const localDay = t => localMinute(t).slice(0, 10);
const firstName = c => c.name.split(' ')[0].slice(0, 15);
const rowOf = friendId => db.prepare('SELECT * FROM referrals WHERE friend_id=?').get(friendId);

// ---------- the link ----------
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
function codeOf(c) {
  const saved = db.prepare('SELECT ref_code FROM customers WHERE id=?').get(c.id).ref_code;
  if (saved) return saved;
  for (let i = 0; i < 20; i++) {
    const code = Array.from({ length: 8 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('');
    if (db.prepare('SELECT 1 FROM customers WHERE ref_code=?').get(code)) continue;
    db.prepare('UPDATE customers SET ref_code=? WHERE id=?').run(code, c.id);
    return code;
  }
  throw new core.AppError('تعذر توليد الرابط', 500);
}
const byCode = code => (/^[a-z0-9]{8}$/.test(String(code || '')) ? db.prepare('SELECT * FROM customers WHERE ref_code=?').get(code) : null) || null;

// Sign up, linked to the customer whose link was opened. A number that already has a card never counts.
const join = db.transaction((data, code) => {
  const r = core.join(data);
  const by = !r.existing && settings.get('referralOn') ? byCode(code) : null;
  if (by && by.id !== r.customer.id) db.prepare('INSERT INTO referrals(friend_id, referrer_id) VALUES (?,?)').run(r.customer.id, by.id);
  return r;
});

// ---------- the stamps ----------
function doneThisMonth(referrerId) {
  const month = localDay(Date.now()).slice(0, 7);
  return db.prepare("SELECT done_at FROM referrals WHERE referrer_id=? AND status='done' AND referrer_event IS NOT NULL AND done_at>=?")
    .all(referrerId, new Date(Date.now() - 32 * 864e5).toISOString()).filter(r => localDay(r.done_at).startsWith(month)).length;
}
const monthFull = (referrerId, s) => s.referralMaxPerMonth > 0 && doneThisMonth(referrerId) >= s.referralMaxPerMonth;

// Pays a waiting friend's first good invoice. Does nothing for anyone else, so it can be called for every invoice.
const pay = db.transaction((friendId, { amount, branch = '', sale = null, stampEvent = null }) => {
  const s = settings.getAll();
  const row = rowOf(friendId);
  if (!row || row.status !== 'waiting' || !s.referralOn || !(amount >= s.referralMinPurchase)) return false;
  const friend = core.byId(friendId), by = row.referrer_id && core.byId(row.referrer_id);
  const give = (c, note) => core.giveReferralStamp(c.id, { note, branch });
  const friendEvent = give(friend, by ? `جيب صاحبك: سجّل من رابط ${by.name}` : 'جيب صاحبك');
  const referrerEvent = by && !monthFull(by.id, s) ? give(by, `جيب صاحبك: ${friend.name}`) : null;
  db.prepare(`UPDATE referrals SET status='done', done_at=?, amount=?, sale_kind=?, sale_id=?, stamp_event=?, friend_event=?, referrer_event=? WHERE friend_id=?`)
    .run(new Date().toISOString(), amount, sale && sale.kind, sale && sale.id, stampEvent, friendEvent, referrerEvent, friendId);
  return true;
});

// A sale read from the store: day and time are the invoice's own, so one paid before signing up doesn't count.
function storeSale(friendId, { kind, id, amount, day, time = '', seenAt = Date.now(), branch }) {
  const row = rowOf(friendId);
  if (!row) return;
  if (row.status === 'done') {
    // Paid by the cashier's own stamp: remember the store's sale too, so deleting it takes the stamps back.
    if (row.stamp_event && !row.sale_id && localDay(row.done_at) === day) db.prepare('UPDATE referrals SET sale_kind=?, sale_id=? WHERE friend_id=?').run(kind, id, friendId);
    return;
  }
  const joined = localMinute(row.created_at);
  if (seenAt < Date.parse(row.created_at) || day < joined.slice(0, 10) || (time && `${day} ${time}` < joined)) return;
  pay(friendId, { amount, branch, sale: { kind, id } });
}

// Takes both stamps back; the friend then waits for another first invoice. A stamp already spent on a gift can't
// come back: the row is kept for the owner to look at, and never pays again.
const takeBack = db.transaction((row, why) => {
  const back = [row.friend_event, row.referrer_event].filter(Boolean).map(id => core.takeReferralStamp(id, why));
  if (back.every(Boolean)) db.prepare(`UPDATE referrals SET status='waiting', done_at=NULL, amount=NULL, sale_kind=NULL, sale_id=NULL, stamp_event=NULL, friend_event=NULL, referrer_event=NULL WHERE friend_id=?`).run(row.friend_id);
  else db.prepare("UPDATE referrals SET status='review' WHERE friend_id=?").run(row.friend_id);
});
const bySale = (kind, id) => db.prepare("SELECT * FROM referrals WHERE sale_kind=? AND sale_id=? AND status='done'").get(kind, id);
function saleGone(kind, id) { const row = bySale(kind, id); if (row) takeBack(row, `بيعة المتجر رقم ${id} انحذفت`); }

// The cashier's screen: a stamp by hand, and undoing it.
const stamp = db.transaction((customerId, opts) => {
  const r = core.addStamp(customerId, opts);
  const paid = pay(r.customer.id, { amount: opts.amount === '' || opts.amount == null ? NaN : Number(opts.amount), branch: opts.branch, stampEvent: r.eventId });
  return paid ? { ...r, customer: core.byId(r.customer.id), completed: core.byId(r.customer.id).rewards_available > r.customer.rewards_available || r.completed } : r;
});
const undo = db.transaction((eventId, opts) => {
  const row = db.prepare("SELECT * FROM referrals WHERE stamp_event=? AND status='done'").get(eventId);
  if (row) takeBack(row, `تراجع عن #${eventId}`);
  return core.undo(eventId, opts);
});

// ---------- what people see ----------
const rules = s => ({ minPurchase: s.referralMinPurchase, maxPerMonth: s.referralMaxPerMonth, signupBonus: s.signupBonus });

function message(url, s) {
  const first = s.signupBonus > 0 ? `أول ${s.signupBonus === 1 ? 'ختم' : `${s.signupBonus} أختام`} عليهم بس تسجّل. و` : '';
  const buy = s.referralMinPurchase > 0 ? `لما تشتري بـ ${s.referralMinPurchase} ₪ أو أكثر` : 'لما تشتري أول مرة';
  return `بتسألني من وين بشتري؟ من سيل سنتر 😄\nسجّل ببطاقة الولاء من رابطي، ببلاش وبدون تطبيق:\n${url}\n\n${first}${buy}، بينزل ختم زيادة إلك وختم إلي.\nكل ${s.stampsRequired} أختام = ${s.rewardTitle}.`;
}

// The card page: the share button, this customer's friends, and who brought them.
function forCard(c) {
  const s = settings.getAll();
  if (!s.referralOn) return null;
  const mine = rowOf(c.id), by = mine && mine.status === 'waiting' && mine.referrer_id ? core.byId(mine.referrer_id) : null;
  const url = `${config.publicUrl}/j/${codeOf(c)}`;
  return {
    ...rules(s), message: message(url, s), url,
    month: doneThisMonth(c.id), full: monthFull(c.id, s),
    broughtBy: by ? firstName(by) : '', waiting: !!(mine && mine.status === 'waiting'),
    friends: db.prepare(`SELECT c.name, r.status, r.referrer_event FROM referrals r JOIN customers c ON c.id=r.friend_id WHERE r.referrer_id=? ORDER BY COALESCE(r.done_at, r.created_at) DESC LIMIT 20`)
      .all(c.id).map(r => ({ name: firstName(r), bought: r.status !== 'waiting', stamped: r.status === 'done' && !!r.referrer_event })),
  };
}
// The page a friend lands on: the first name of whoever sent the link, and nothing else about them.
function invite(code) {
  const s = settings.getAll();
  const by = s.referralOn ? byCode(code) : null;
  return by ? { ...rules(s), name: firstName(by) } : null;
}

function report() {
  const rows = db.prepare(`SELECT r.friend_id, r.referrer_id, r.status, r.created_at, r.done_at, r.amount, r.sale_id, r.referrer_event,
      f.name AS friend, f.phone AS friend_phone, b.name AS referrer, b.phone AS referrer_phone
    FROM referrals r JOIN customers f ON f.id=r.friend_id LEFT JOIN customers b ON b.id=r.referrer_id ORDER BY COALESCE(r.done_at, r.created_at) DESC`).all();
  const top = new Map();
  for (const r of rows) {
    if (!r.referrer_id) continue;
    const o = top.get(r.referrer_id) || { id: r.referrer_id, name: r.referrer, phone: r.referrer_phone, joined: 0, bought: 0 };
    o.joined++; if (r.status === 'done') o.bought++;
    top.set(r.referrer_id, o);
  }
  const done = rows.filter(r => r.status === 'done');
  return {
    joined: rows.length, bought: done.length, sales: Math.round(done.reduce((a, r) => a + (r.amount || 0), 0)),
    review: rows.filter(r => r.status === 'review').length,
    top: [...top.values()].sort((a, b) => b.bought - a.bought || b.joined - a.joined).slice(0, 20), rows: rows.slice(0, 300),
  };
}
// For one customer's page in the dashboard.
function ofCustomer(id) {
  const n = db.prepare("SELECT COUNT(*) joined, COALESCE(SUM(status='done'),0) bought FROM referrals WHERE referrer_id=?").get(id);
  const by = db.prepare('SELECT b.name FROM referrals r JOIN customers b ON b.id=r.referrer_id WHERE r.friend_id=?').get(id);
  return { ...n, broughtBy: by ? by.name : '' };
}

module.exports = { codeOf, byCode, join, storeSale, saleGone, bySale, stamp, undo, forCard, invite, report, ofCustomer };
