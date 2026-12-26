'use strict';
// Automatic stamps from the store (salecenter.ps). The store has no API, so this signs in to its panel with a
// view-only user and reads two lists: shop sales (POS, about once a minute) and delivered online orders.
// Modes: off; test (records what would happen, gives nothing); live.
// Every sale is one row in store_sales, written in the same transaction as its stamp: a sale can't count twice.
const fs = require('fs');
const path = require('path');
const { parse } = require('node-html-parser');
const config = require('./config');
const db = require('./db');
const settings = require('./settings');
const core = require('./core');
const referrals = require('./referrals');

const BASE = new URL(process.env.STORE_ADMIN_URL || 'https://www.salecenter.ps/admin/');
const FILE = path.join(config.dataDir, 'certs', 'store-link.json');
const TZ = 'Asia/Hebron';
const MIN = 60e3, HOUR = 60 * MIN, DAY = 24 * HOUR;
const POLL_MS = MIN;               // shop sales
const ORDERS_MS = 5 * MIN;         // delivered online orders
const SWEEP_MS = HOUR;             // deleted, returned or reduced sales
const STALE_MS = 15 * MIN;         // no successful read for this long = stopped
const LOGIN_RETRY_MS = 30 * MIN;
const JOIN_WINDOW = DAY;           // a customer who signs up this soon after buying still gets the stamp
const CHECK_DAYS = 14;             // how long a stamped sale is watched for a return
const ORDER_DAYS = 75;             // online orders created in this window are watched for delivery
const MAX_PAGES = 40;
const MAX_REVERSALS = 3;           // more than this in one pass looks like a misread page, not returns
const DELIVERED = 7;
const GIFT_RETRY_MS = 10 * MIN;    // wait after an invoice that couldn't be opened
const GIFT_EARLY_MS = 15 * MIN;    // a stamp by hand this close before a sale is taken as that sale's stamp

db.exec(`
CREATE TABLE IF NOT EXISTS store_sales (
  kind        TEXT NOT NULL,              -- pos | order
  id          INTEGER NOT NULL,           -- the store's own number
  mode        TEXT NOT NULL,              -- test | live
  status      TEXT NOT NULL,              -- baseline | stamped | would | below | no_phone | no_card | already | wholesale | reversed | review
  warehouse   TEXT NOT NULL DEFAULT '',
  amount      REAL,
  phone       TEXT NOT NULL DEFAULT '',   -- cleared after a day when the buyer has no card
  day         TEXT NOT NULL DEFAULT '',
  customer_id INTEGER,
  event_id    INTEGER,
  missing     INTEGER NOT NULL DEFAULT 0,
  seen_at     INTEGER NOT NULL,
  PRIMARY KEY (kind, id)
);
CREATE INDEX IF NOT EXISTS store_sales_status ON store_sales(status, seen_at);
CREATE INDEX IF NOT EXISTS store_sales_phone ON store_sales(phone);
CREATE TABLE IF NOT EXISTS store_link_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`);
// The gift side of a sale. gift: NULL = read before gifts were tracked | '' none | redeemed | returned | would (test)
// | unread (invoice not opened yet) | to look at: no_ready, early, bigger, no_card, no_phone
{
  const have = new Set(db.pragma('table_info(store_sales)').map(c => c.name));
  for (const [name, type] of Object.entries({ gift: 'TEXT', gift_event: 'INTEGER', gift_customer: 'INTEGER', gift_seen: 'INTEGER NOT NULL DEFAULT 0', gift_low: 'INTEGER NOT NULL DEFAULT 0', discount: 'REAL', read_key: "TEXT NOT NULL DEFAULT ''", sale_time: "TEXT NOT NULL DEFAULT ''" }))
    if (!have.has(name)) db.exec(`ALTER TABLE store_sales ADD COLUMN ${name} ${type}`);
}

// ---------- small state ----------
const getState = (k, def) => { const r = db.prepare('SELECT value FROM store_link_state WHERE key=?').get(k); return r ? JSON.parse(r.value) : def; };
const setState = (k, v) => db.prepare('INSERT INTO store_link_state(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, JSON.stringify(v));
const mode = () => getState('mode', 'off');
const err = (m, s = 400) => new core.AppError(m, s);
class LinkError extends Error { constructor(code, message) { super(message); this.code = code; } }

function creds() {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return null; }
}

// ---------- reading the panel's pages ----------
// These use only calls that browsers' DOM has too, so they can be checked against the real pages there.
const money = html => { const m = String(html).match(/([\d,]+(?:\.\d+)?)\s*<sup[^>]*>\s*₪/); return m ? Number(m[1].replace(/,/g, '')) : null; };
const findPhone = text => {
  for (const re of [/\d{9,14}/g, /\d[\d\- ]{7,16}\d/g]) { // whole numbers first, then ones typed with spaces or dashes
    for (const m of String(text).matchAll(re)) { const p = core.normPhone(m[0]); if (core.validPhone(p)) return p; }
  }
  return '';
};
const cellsOf = tr => [...tr.children].filter(c => /^t[dh]$/i.test(c.tagName));
const totalOf = doc => { const m = doc.textContent.replace(/\s+/g, ' ').match(/من أصل \( ?([\d,]+) ?\)/); return m ? Number(m[1].replace(/,/g, '')) : null; };

function readPos(doc) {
  const rows = [];
  for (const tr of doc.querySelectorAll('tr')) {
    const m = /^id(\d+)$/.exec(tr.getAttribute('id') || '');
    const c = m && cellsOf(tr);
    if (!c || c.length < 5) continue;
    const ref = c[1].innerHTML.match(/pos_warehouse_id(?:%3D|=)(\d+)/i);
    rows.push({ id: Number(m[1]), phone: findPhone(c[1].textContent), when: c[1].textContent, amount: money(c[4].innerHTML), warehouse: ref ? ref[1] : '' });
  }
  return { rows, total: totalOf(doc) };
}
function readOrders(doc) {
  const rows = [];
  for (const box of doc.querySelectorAll('input[name="selected[]"]')) {
    const tr = box.closest('tr');
    const c = tr ? cellsOf(tr) : [];
    if (c.length < 5) continue;
    const call = c[1].querySelector('a[href*="order.call."]');
    const status = c[2].querySelector('a[href*="changeStatus"]') || c[2];
    rows.push({
      id: Number(box.getAttribute('value')), phone: findPhone((call || c[1]).textContent), amount: money(c[3].innerHTML),
      delivered: /تم التسليم/.test(status.textContent), wholesale: /price_category=wholesale/.test(c[0].innerHTML),
    });
  }
  return { rows, total: totalOf(doc) };
}
// Delivery charge on an order's own page, or null when it can't be read.
function readDelivery(doc) {
  let grand = false;
  for (const tr of doc.querySelectorAll('tr')) {
    const t = tr.textContent.replace(/\s+/g, ' ').trim();
    if (/^رسوم/.test(t)) { const all = [...t.matchAll(/([\d,]+(?:\.\d+)?) ?₪/g)]; return all.length ? Number(all[all.length - 1][1].replace(/,/g, '')) : null; }
    if (/^المجموع النهائي/.test(t)) grand = true;
  }
  return grand ? 0 : null;
}
// The cashier's own discount («خصم خاص») on a sale's page: 0 when there is none, null when the page can't be read.
function readDiscount(doc) {
  let grand = false, off = 0;
  for (const tr of doc.querySelectorAll('tr')) {
    const c = cellsOf(tr);
    if (c.length < 2) continue;
    const label = c[0].textContent.replace(/\s+/g, ' ').trim();
    if (label.startsWith('خصم خاص')) { off = money(c[1].innerHTML); if (off === null) return null; }
    if (label.startsWith('المجموع النهائي')) grand = true;
  }
  return grand ? off : null;
}
function readWarehouses(doc) {
  const out = new Map();
  for (const a of doc.querySelectorAll('a[href*="pos.select."]')) {
    const m = /pos\.select\.(\d+)/.exec(a.getAttribute('href'));
    if (m) out.set(m[1], a.textContent.replace('point_of_sale', '').replace(/\s+/g, ' ').trim().slice(0, 60));
  }
  return [...out].map(([id, name]) => ({ id, name }));
}

// ---------- signed-in requests ----------
let jar = new Map();
let signIns = 0, shopSignIn = 0; // a new sign-in forgets the chosen shop
async function request(url, opts = {}) {
  let target = new URL(url, BASE), o = opts;
  for (let hop = 0; hop < 6; hop++) {
    let res;
    try {
      res = await fetch(target, {
        ...o, redirect: 'manual', signal: AbortSignal.timeout(20000),
        // The panel answers 403 to a form that doesn't say which page it came from.
        headers: { origin: BASE.origin, referer: target.href, 'user-agent': 'SaleCenterLoyalty/1.0', cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') },
      });
    } catch (e) { throw new LinkError('network', `ما قدرنا نوصل للمتجر (${(e.cause && e.cause.code) || e.name})`); }
    for (const c of res.headers.getSetCookie()) {
      const m = /^([^=;]+)=([^;]*)/.exec(c);
      if (m) jar.set(m[1].trim(), m[2]);
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      await res.arrayBuffer();
      target = new URL(res.headers.get('location'), target);
      if (target.host !== BASE.host || target.protocol !== BASE.protocol) throw new LinkError('layout', 'المتجر حوّلنا على موقع ثاني');
      o = {};
      continue;
    }
    if (res.status >= 500) throw new LinkError('network', `المتجر رد بخطأ ${res.status}`);
    const html = await res.text();
    return { status: res.status, doc: parse(html), signedOut: res.status === 401 || /<input[^>]*type=['"]password['"][^>]*name=['"]password['"]/.test(html) };
  }
  throw new LinkError('layout', 'تحويلات كثيرة من المتجر');
}
async function signIn(c) {
  jar = new Map();
  const page = await request('./?account=login');
  const token = page.doc.querySelector('input[name=token]');
  if (!token) throw new LinkError('layout', 'صفحة دخول المتجر تغيّرت');
  const form = new FormData();
  for (const [k, v] of Object.entries({ email: c.email, password: c.password, remember: 'y', token: token.getAttribute('value') || '', submit: 'submit' })) form.set(k, v);
  const sent = await request('./?account=login', { method: 'POST', body: form });
  if (sent.status === 403) throw new LinkError('layout', 'المتجر رفض طلب الدخول نفسه (403)، قبل ما يفحص كلمة السر');
  const check = await request('./?app=pos.select');
  if (check.signedOut) { jar = new Map(); throw new LinkError('login', 'المتجر ما قبل الإيميل أو كلمة السر'); }
  signIns++;
  return check.doc;
}
async function open(query) {
  if (jar.size) {
    const r = await request(`./?app=${query}`);
    if (!r.signedOut) return r.doc;
  }
  await signIn(creds() || {});
  const r = await request(`./?app=${query}`);
  if (r.signedOut) throw new LinkError('login', 'المستخدم ما عنده صلاحية يشوف هاي الصفحة');
  return r.doc;
}

async function posPage(w, n) {
  // Naming a shop makes the panel remember it and always answers with page 1, so later pages are asked for without it.
  let doc = await open(n === 1 ? `pos.list&pos_warehouse_id=${w}` : `pos.list..${n}`);
  if (n > 1 && signIns !== shopSignIn) { await open(`pos.list&pos_warehouse_id=${w}`); shopSignIn = signIns; doc = await open(`pos.list..${n}`); }
  shopSignIn = signIns;
  const page = readPos(doc);
  if (page.total === null && !page.rows.length) throw new LinkError('layout', 'ما قدرنا نقرأ سجل مبيعات الـPOS');
  if (page.rows.some(r => r.amount === null || (r.warehouse && r.warehouse !== w))) throw new LinkError('layout', 'شكل سجل مبيعات الـPOS تغيّر');
  return page;
}
async function deliveredOrders() {
  const day = d => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(d);
  const q = `&status_id=${DELIVERED}&from=${day(Date.now() - ORDER_DAYS * DAY)}&to=${day(Date.now() + DAY)}`;
  const all = new Map();
  for (let n = 1; n <= MAX_PAGES; n++) {
    const page = readOrders(await open(`order.list${n > 1 ? `..${n}` : ''}${q}`));
    if (page.total === null && !page.rows.length) { if (n === 1) throw new LinkError('layout', 'ما قدرنا نقرأ طلبات المتجر'); break; }
    if (page.rows.some(r => r.amount === null || !r.delivered)) throw new LinkError('layout', 'شكل صفحة الطلبات تغيّر');
    const before = all.size;
    for (const r of page.rows) all.set(r.id, r);
    if (all.size === before || all.size >= page.total) return [...all.values()];
  }
  throw new LinkError('layout', 'ما قدرنا نكمّل قراءة الطلبات');
}

// Never stops the stamps: an invoice that can't be opened is tried again later.
let giftPause = 0;
async function saleDiscount(id) {
  if (Date.now() < giftPause) return null;
  let off = null, why = 'ما قدرنا نقرأ الخصم من فاتورة المتجر';
  try { off = readDiscount(await open(`pos.show.${id}`)); } catch (e) { if (!(e instanceof LinkError)) throw e; why = e.message; }
  if (off === null) { giftPause = Date.now() + GIFT_RETRY_MS; setState('giftProblem', { message: why, at: Date.now() }); }
  else { giftPause = 0; if (getState('giftProblem', null)) setState('giftProblem', null); }
  return off;
}

// ---------- deciding ----------
const localDay = t => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(t);
function saleDay(text) {
  const m = /(\d{2})\/(\d{2})\/(\d{4})/.exec(text || '');
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  return localDay(/أمس/.test(text || '') ? Date.now() - DAY : Date.now());
}
const saved = (kind, id) => db.prepare('SELECT * FROM store_sales WHERE kind=? AND id=?').get(kind, id);
const put = r => db.prepare(`INSERT INTO store_sales(kind,id,mode,status,warehouse,amount,phone,day,customer_id,event_id,seen_at)
  VALUES (@kind,@id,@mode,@status,@warehouse,@amount,@phone,@day,@customer_id,@event_id,@seen_at)
  ON CONFLICT(kind,id) DO UPDATE SET mode=excluded.mode, status=excluded.status, amount=excluded.amount, phone=excluded.phone,
    customer_id=excluded.customer_id, event_id=excluded.event_id`)
  .run({ warehouse: '', amount: null, phone: '', day: '', customer_id: null, event_id: null, seen_at: Date.now(), ...r });

// A stamp given by hand that day is taken as the stamp for this sale.
function stampedByHand(customerId, day) {
  const from = new Date(Date.parse(`${day}T00:00:00Z`) - DAY).toISOString();
  return db.prepare(`SELECT created_at FROM events e WHERE customer_id=? AND type='stamp' AND undone=0 AND created_at>=?
      AND NOT EXISTS (SELECT 1 FROM store_sales s WHERE s.event_id=e.id)`).all(customerId, from)
    .some(e => localDay(new Date(e.created_at)) === day);
}

// ---------- gifts ----------
const localMinute = t => new Date(t).toLocaleString('sv-SE', { timeZone: TZ }).slice(0, 16);
const saleTime = text => (/(\d{1,2}:\d{2})/.exec(text || '') || ['', ''])[1].padStart(5, '0');
const setGift = (row, v) => db.prepare('UPDATE store_sales SET gift=@gift, gift_event=@gift_event, gift_customer=@gift_customer, discount=@discount, gift_low=@gift_low, gift_seen=0 WHERE kind=@kind AND id=@id')
  .run({ gift_event: null, gift_customer: null, gift_low: 0, ...v, kind: row.kind, id: row.id });

// The gift counts from the sale after the one that filled the card.
function giftBefore(c, row) {
  if (c.rewards_available !== 1) return c.rewards_available > 1;
  const filled = db.prepare("SELECT id, created_at FROM events WHERE customer_id=? AND undone=0 AND type IN ('stamp','referral') AND json_extract(snapshot,'$.rewards_available')=0 ORDER BY id DESC LIMIT 1").get(c.id);
  if (!filled) return true;
  const by = db.prepare('SELECT kind, id FROM store_sales WHERE event_id=?').get(filled.id)
    || db.prepare('SELECT sale_kind AS kind, sale_id AS id FROM referrals WHERE sale_id IS NOT NULL AND (friend_event=@id OR referrer_event=@id)').get({ id: filled.id });
  if (by && by.kind === row.kind) return by.id < row.id;
  return localMinute(Date.parse(filled.created_at) + (by ? 0 : GIFT_EARLY_MS)) < `${row.day} ${row.sale_time || '23:59'}`;
}
// The cashier already pressed «redeem» on the loyalty screen for this sale.
function redeemedByHand(customerId, day) {
  const from = new Date(Date.parse(`${day}T00:00:00Z`) - DAY).toISOString();
  return db.prepare(`SELECT id, created_at FROM events e WHERE customer_id=? AND type='redeem' AND undone=0 AND created_at>=?
      AND NOT EXISTS (SELECT 1 FROM store_sales s WHERE s.gift_event=e.id) ORDER BY id DESC`).all(customerId, from)
    .find(e => localDay(new Date(e.created_at)) === day);
}
function returnGift(row) {
  const ev = db.prepare('SELECT * FROM events WHERE id=?').get(row.gift_event);
  const c = ev && !ev.undone && core.byId(ev.customer_id);
  if (c) {
    const latest = db.prepare('SELECT id FROM events WHERE customer_id=? AND undone=0 AND snapshot IS NOT NULL ORDER BY id DESC LIMIT 1').get(c.id);
    if (latest && latest.id === ev.id) core.undo(ev.id, { staff: 'تلقائي', admin: true });
    else {
      core.adjust(c.id, { rewards_available: c.rewards_available + 1, rewards_redeemed: Math.max(0, c.rewards_redeemed - 1), staff: 'تلقائي', note: `رجعت الهدية، بيعة المتجر رقم ${row.id}` });
      db.prepare('UPDATE events SET undone=1 WHERE id=?').run(ev.id);
    }
  }
  setGift(row, { gift: 'returned', gift_event: row.gift_event, gift_customer: row.gift_customer, discount: row.discount });
}
// Only a discount of exactly the gift's value, for a card with a gift waiting, uses a gift. Anything else never touches a card.
const settleGift = db.transaction((row, discount, m) => {
  const value = settings.get('rewardValue') || 0;
  // The customer did get the money off, so a gift used on a small sale is still used; it is only listed for a look.
  const gift_low = row.amount + (discount || 0) < (settings.get('rewardMinPurchase') || 0) ? 1 : 0;
  if (row.gift === 'redeemed') {
    if (discount === null) return;
    if (discount === row.discount) { if (gift_low !== row.gift_low) db.prepare('UPDATE store_sales SET gift_low=?, gift_seen=0 WHERE kind=? AND id=?').run(gift_low, row.kind, row.id); return; }
    returnGift(row);
  }
  const done = (gift, more = {}) => setGift(row, { gift, discount, ...more });
  if (discount === null) return done('unread');
  if (!value || discount < value) return done('');
  const c = row.phone ? core.byPhone(row.phone) : null;
  if (discount > value) return done(c && c.rewards_available ? 'bigger' : '', c && c.rewards_available ? { gift_customer: c.id } : {});
  if (!row.phone) return done('no_phone');
  if (!c) return done('no_card');
  const hand = redeemedByHand(c.id, row.day);
  if (hand) return done('redeemed', { gift_event: hand.id, gift_customer: c.id, gift_low });
  if (!giftBefore(c, row)) return done(c.rewards_available ? 'early' : 'no_ready', { gift_customer: c.id });
  if (m !== 'live') return done('would', { gift_customer: c.id });
  const branch = (getState('branches', {}))[row.warehouse] || '';
  const { eventId } = core.redeem(c.id, { staff: 'تلقائي · POS', note: `هدية ولاء ${value} ₪، بيعة المتجر رقم ${row.id}`, branch });
  done('redeemed', { gift_event: eventId, gift_customer: c.id, gift_low });
});

const settleSale = db.transaction((sale, m) => {
  const s = settings.getAll();
  const { gifted, time, ...row } = { ...sale, mode: m };
  const c = sale.phone ? core.byPhone(sale.phone) : null;
  if (c) row.customer_id = c.id;
  const finish = status => {
    put({ ...row, status });
    if (c && m === 'live' && !sale.wholesale) referrals.storeSale(c.id, { kind: sale.kind, id: sale.id, amount: sale.amount, day: sale.day, time, seenAt: sale.seen_at, branch: getState('branches', {})[sale.warehouse] || '' });
    return status;
  };
  if (sale.wholesale) return finish('wholesale');
  if (sale.amount < (s.minPurchase || 0)) return finish('below');
  if (sale.gifted && !getState('giftStamp', true)) return finish('gift_sale');
  if (!sale.phone) return finish('no_phone');
  if (!c) return finish('no_card');
  if (stampedByHand(c.id, sale.day)) return finish('already');
  if (m !== 'live') {
    const earlier = db.prepare("SELECT COUNT(*) n FROM store_sales WHERE customer_id=? AND day=? AND status='would' AND NOT (kind=? AND id=?)").get(c.id, sale.day, sale.kind, sale.id).n;
    return finish(s.maxStampsPerDay > 0 && earlier >= s.maxStampsPerDay ? 'already' : 'would');
  }
  try {
    const branch = (getState('branches', {}))[sale.warehouse] || '';
    row.event_id = core.addStamp(c.id, { staff: sale.kind === 'pos' ? 'تلقائي · POS' : 'تلقائي · أونلاين', amount: sale.amount, branch }).eventId;
  } catch (e) {
    if (e.code === 'DAILY_LIMIT') return finish('already');
    throw e;
  }
  return finish('stamped');
});

const EDITABLE = ['below', 'no_phone', 'no_card', 'would'];
async function takePos(r, w, m) {
  const old = saved('pos', r.id);
  const key = `${r.amount}|${r.phone}`;
  const sale = { kind: 'pos', id: r.id, warehouse: w, amount: r.amount, phone: r.phone, day: saleDay(r.when), time: r.when && /\d:\d{2}/.test(r.when) ? saleTime(r.when) : '' };
  if (!old) {
    const off = await saleDiscount(r.id);
    return db.transaction(() => {
      // The gift is settled first, so a sale can't use the gift that its own stamp completes.
      { const { time, ...row } = sale; put({ ...row, mode: m, status: 'review' }); }
      db.prepare("UPDATE store_sales SET sale_time=?, read_key=? WHERE kind='pos' AND id=?").run(saleTime(r.when), key, r.id);
      settleGift(saved('pos', r.id), off, m);
      const { gift, gift_customer: who } = saved('pos', r.id);
      settleSale({ ...sale, gifted: gift === 'redeemed' || gift === 'would' }, m);
      if (gift === 'no_ready' && core.byId(who).rewards_available) db.prepare("UPDATE store_sales SET gift='early' WHERE kind='pos' AND id=?").run(r.id);
    })();
  }
  if (old.mode !== m || Date.now() - old.seen_at >= DAY) return;
  // The cashier corrected the number, the amount or the discount after we read it.
  const changed = old.gift !== null && old.read_key !== key;
  const retry = old.gift === 'unread' && Date.now() >= giftPause;
  const off = changed || retry ? await saleDiscount(r.id) : null;
  db.transaction(() => {
    if (changed || retry) {
      db.prepare("UPDATE store_sales SET amount=?, phone=?, read_key=? WHERE kind='pos' AND id=?").run(r.amount, r.phone || old.phone, off === null ? old.read_key : key, r.id);
      if (off !== null) settleGift(saved('pos', r.id), off, m);
    }
    if (EDITABLE.includes(old.status) && (old.amount !== r.amount || (r.phone && old.phone !== r.phone)))
      settleSale({ ...sale, day: old.day, seen_at: old.seen_at, gifted: ['redeemed', 'would'].includes((saved('pos', r.id) || {}).gift) }, m);
  })();
}

// ---------- the passes ----------
async function pollPos(m) {
  const cursors = getState('cursors', {});
  for (const w of getState('warehouses', [])) {
    const first = await posPage(w.id, 1);
    const top = Math.max(0, ...first.rows.map(r => r.id));
    if (cursors[w.id] === undefined) { cursors[w.id] = top; setState('cursors', cursors); continue; } // sales before the link never count
    const rows = [...first.rows];
    for (let n = 2; rows.length && Math.min(...rows.map(r => r.id)) > cursors[w.id] && rows.length < first.total; n++) {
      if (n > MAX_PAGES) throw new LinkError('layout', 'في مبيعات كثيرة ما انقرت');
      const more = (await posPage(w.id, n)).rows;
      if (!more.length) break;
      rows.push(...more);
    }
    const fresh = [...new Map(rows.map(r => [r.id, r])).values()].sort((a, b) => a.id - b.id);
    for (const r of fresh) if (r.id > cursors[w.id] || saved('pos', r.id)) await takePos(r, w.id, m);
    if (top > cursors[w.id]) { cursors[w.id] = top; setState('cursors', cursors); }
  }
}
async function pollOrders(m) {
  const list = await deliveredOrders();
  if (!getState('ordersBaseline', false)) {
    db.transaction(() => { for (const r of list) if (!saved('order', r.id)) put({ kind: 'order', id: r.id, mode: m, status: 'baseline' }); setState('ordersBaseline', true); })();
    return list;
  }
  const min = settings.get('minPurchase') || 0;
  for (const r of list.sort((a, b) => a.id - b.id)) {
    if (saved('order', r.id)) continue;
    const sale = { kind: 'order', id: r.id, amount: r.amount, phone: r.phone, day: localDay(Date.now()), wholesale: r.wholesale };
    if (r.amount >= min && !r.wholesale) {
      const fee = readDelivery(await open(`order.show.${r.id}`));
      if (fee === null) { put({ ...sale, mode: m, status: 'review' }); continue; }
      sale.amount = Math.round((r.amount - fee) * 100) / 100;
    }
    settleSale(sale, m);
  }
  return list;
}

function takeBack(row) {
  const ev = db.prepare('SELECT * FROM events WHERE id=?').get(row.event_id);
  const mark = status => db.prepare('UPDATE store_sales SET status=? WHERE kind=? AND id=?').run(status, row.kind, row.id);
  if (!ev || ev.undone) return mark('reversed');
  db.transaction(() => {
    const c = core.byId(row.customer_id);
    if (!c) return mark('reversed');
    const latest = db.prepare('SELECT id FROM events WHERE customer_id=? AND undone=0 AND snapshot IS NOT NULL ORDER BY id DESC LIMIT 1').get(c.id);
    if (latest && latest.id === ev.id) core.undo(ev.id, { staff: 'تلقائي', admin: true });
    else if (c.stamps >= ev.delta) {
      core.adjust(c.id, { stamps: c.stamps - ev.delta, staff: 'تلقائي', note: `مرتجع من المتجر رقم ${row.id}` });
      db.prepare('UPDATE events SET undone=1 WHERE id=?').run(ev.id);
    } else return mark('review'); // the card was already turned into a gift: a person decides
    return mark('reversed');
  })();
}
// Stamped sales that were deleted, returned or edited below the minimum. Two passes must agree.
async function sweep(orders) {
  const since = Date.now() - CHECK_DAYS * DAY;
  const watch = kind => db.prepare("SELECT * FROM store_sales WHERE kind=? AND (status='stamped' OR gift='redeemed' OR EXISTS (SELECT 1 FROM referrals f WHERE f.sale_kind=kind AND f.sale_id=store_sales.id AND f.status='done')) AND seen_at>=? ORDER BY id").all(kind, since);
  const min = settings.get('minPurchase') || 0;
  const gone = [];
  const judge = (row, now, covered) => {
    if (!covered) return;
    const less = limit => !now || (row.kind === 'pos' && now.amount < limit);
    const stamp = row.status === 'stamped' && less(min);
    const paid = referrals.bySale(row.kind, row.id);
    const friend = !!paid && less(Math.min(settings.get('referralMinPurchase') || 0, paid.amount)); // raising the minimum later takes nothing back
    if (now && !stamp && !friend) { if (row.missing) db.prepare('UPDATE store_sales SET missing=0 WHERE kind=? AND id=?').run(row.kind, row.id); return; }
    gone.push({ ...row, vanished: !now, stamp, friend });
  };
  for (const w of getState('warehouses', [])) {
    const rows = watch('pos').filter(r => r.warehouse === w.id);
    if (!rows.length) continue;
    const seen = new Map();
    let low = Infinity, all = false;
    for (let n = 1; n <= MAX_PAGES && low > rows[0].id; n++) {
      const page = await posPage(w.id, n);
      const before = seen.size;
      for (const r of page.rows) { seen.set(r.id, r); low = Math.min(low, r.id); }
      if (seen.size >= page.total || seen.size === before) { all = seen.size >= page.total; break; }
    }
    for (const r of rows) judge(r, seen.get(r.id), all || r.id > low);
  }
  const ids = new Map(orders.map(r => [r.id, r]));
  const lowOrder = Math.min(...ids.keys());
  for (const r of watch('order')) judge(r, ids.get(r.id), r.id > lowOrder);
  if (gone.length > MAX_REVERSALS) throw new LinkError('layout', `${gone.length} فواتير اختفت مرة وحدة من المتجر، فما رجّعنا أي ختم`);
  for (const r of gone) {
    if (r.missing) db.transaction(() => {
      if (r.friend) referrals.saleGone(r.kind, r.id); // before the sale's own stamp, which came first
      if (r.stamp) takeBack(r);
      if (r.vanished && r.gift === 'redeemed') returnGift(r);
    })();
    else db.prepare('UPDATE store_sales SET missing=1 WHERE kind=? AND id=?').run(r.kind, r.id);
  }
}

// Buyers who signed up after paying, and privacy for those who didn't.
function creditJoined(phone) {
  const rows = db.prepare(`SELECT * FROM store_sales WHERE status='no_card' AND phone<>'' AND seen_at>=? ${phone ? 'AND phone=?' : ''} ORDER BY id`)
    .all(...[Date.now() - JOIN_WINDOW, phone].filter(Boolean));
  const m = mode();
  for (const r of rows) if (r.mode === m && core.byPhone(r.phone)) settleSale({ kind: r.kind, id: r.id, warehouse: r.warehouse, amount: r.amount, phone: r.phone, day: r.day, seen_at: r.seen_at }, m);
}
const forgetPhones = () => db.prepare("UPDATE store_sales SET phone='', read_key='' WHERE status IN ('no_card','below','no_phone','wholesale') AND customer_id IS NULL AND phone<>'' AND seen_at<?").run(Date.now() - JOIN_WINDOW);
core.bus.on('changed', (c, info) => {
  if (info && info.type === 'join' && mode() !== 'off') setImmediate(() => { try { creditJoined(c.phone); } catch (e) { console.warn('[store]', e.message); } });
});

let running = null, timer = null, lastOrders = 0, lastSweep = 0;
async function pass({ orders = false, check = false } = {}) {
  const m = mode();
  if (m === 'off' || !creds()) return;
  const known = getState('problem', null);
  if (known && known.code === 'login' && !orders && Date.now() - known.at < LOGIN_RETRY_MS) return; // the store blocks repeated wrong passwords
  try {
    await pollPos(m);
    creditJoined();
    forgetPhones();
    if (orders || Date.now() - lastOrders >= ORDERS_MS) {
      const list = await pollOrders(m);
      lastOrders = Date.now();
      if (m === 'live' && (check || Date.now() - lastSweep >= SWEEP_MS)) { lastSweep = Date.now(); await sweep(list); }
    }
    setState('lastOk', Date.now());
    if (known) setState('problem', null);
  } catch (e) {
    const problem = { code: e.code || 'bug', message: e instanceof LinkError ? e.message : 'خطأ داخلي', at: Date.now() };
    setState('problem', problem);
    console.warn('[store]', problem.code, e instanceof LinkError ? e.message : e.stack);
  }
}
function run(opts) {
  if (!running) running = pass(opts).finally(() => { running = null; });
  return running;
}
async function runNow(opts) { if (running) await running; return run(opts); }
function start() {
  if (timer) return;
  timer = setInterval(() => { if (!busy) run(); }, POLL_MS);
  timer.unref();
  run();
}

// ---------- the dashboard ----------
let busy = false;
async function exclusive(fn) {
  if (busy) throw err('استنى شوي، في عملية شغّالة', 409);
  busy = true;
  try { if (running) await running; return await fn(); } finally { busy = false; }
}
function guessBranch(name, branches, taken) {
  const words = s => String(s).split(/\s+/).filter(x => x.length > 3 && !/^(الفرع|فرع|رقم)$/.test(x));
  const hit = branches.find(b => words(name).some(x => words(b.name).includes(x)));
  if (hit) return hit.id;
  const free = branches.filter(b => !taken.includes(b.id));
  return /الرئيسي/.test(name) && free.length === 1 ? free[0].id : '';
}
const connect = body => exclusive(async () => {
  const c = { email: String((body || {}).email || '').trim(), password: String((body || {}).password || '') };
  if (!c.email || !c.password) throw err('اكتب إيميل المستخدم وكلمة سره');
  let warehouses;
  try {
    warehouses = readWarehouses(await signIn(c));
    if (!warehouses.length) throw new LinkError('layout', 'المستخدم مش شايف ولا نقطة بيع. فعّل له «نقاط المبيعات» والفروع');
    for (const w of warehouses) await posPage(w.id, 1);
    await deliveredOrders();
  } catch (e) {
    jar = new Map();
    // Kept so a failed try can be looked into later. Never holds what was typed.
    setState('lastTry', { at: Date.now(), code: e.code || 'bug', message: e instanceof LinkError ? e.message : 'خطأ داخلي' });
    if (!(e instanceof LinkError)) console.warn('[store] connect', e.stack);
    throw e instanceof LinkError ? err(e.message, e.code === 'network' ? 502 : 400) : e;
  }
  fs.mkdirSync(path.dirname(FILE), { recursive: true, mode: 0o700 });
  fs.writeFileSync(FILE, JSON.stringify(c), { mode: 0o600 });
  const branches = settings.getAll().branches || [];
  const map = getState('branches', {});
  // Names that match go first; what is left over can then be the main shop.
  for (const w of [...warehouses].sort((a, b) => /الرئيسي/.test(a.name) - /الرئيسي/.test(b.name))) if (map[w.id] === undefined) map[w.id] = guessBranch(w.name, branches, Object.values(map));
  setState('lastTry', null);
  setState('warehouses', warehouses); setState('branches', map); setState('problem', null);
  if (mode() === 'off') setState('mode', 'test');
  await runNow({ orders: true });
  return status();
});
const setMode = next => exclusive(async () => {
  if (!['off', 'test', 'live'].includes(next)) throw err('وضع غير معروف');
  if (next !== 'off' && !creds()) throw err('اربط مستخدم المتجر أول');
  const cur = mode();
  if (next === cur) return status();
  if (next === 'live') {
    // Read everything up to this moment as a test, so only later sales get stamps.
    if (cur === 'off') { setState('cursors', {}); setState('ordersBaseline', false); setState('mode', 'test'); }
    await runNow({ orders: true });
    const p = getState('problem', null);
    if (p) throw err(`ما شغّلناه، لأن قراءة المتجر واقفة: ${p.message}`, 409);
  } else if (cur === 'off') { setState('cursors', {}); setState('ordersBaseline', false); }
  setState('mode', next);
  core.logEvent(null, 'settings', { note: `الختم التلقائي: ${next}` });
  if (next === 'test') await runNow({ orders: true });
  return status();
});
function setBranches(map) {
  const ok = new Set((settings.getAll().branches || []).map(b => b.id));
  const cur = getState('branches', {});
  for (const w of getState('warehouses', [])) { const v = (map || {})[w.id]; if (v !== undefined) cur[w.id] = ok.has(v) ? v : ''; }
  setState('branches', cur);
  return status();
}
const disconnect = () => exclusive(async () => {
  setState('mode', 'off');
  if (fs.existsSync(FILE)) fs.unlinkSync(FILE);
  jar = new Map();
  setState('problem', null); setState('cursors', {}); setState('ordersBaseline', false);
  return status();
});

// ---------- the gift report ----------
const GIFT_ALERTS = "(gift IN ('no_ready','early','bigger','no_card','no_phone') OR (gift='redeemed' AND gift_low=1)) AND gift_seen=0";
const shopName = id => (getState('warehouses', []).find(w => w.id === id) || {}).name || '';
function giftRows() {
  return db.prepare(`SELECT s.id, s.day, s.sale_time AS time, s.warehouse, s.amount, s.discount, s.gift_low AS low, c.name AS customer, c.phone
    FROM store_sales s JOIN events e ON e.id=s.gift_event AND e.undone=0 LEFT JOIN customers c ON c.id=s.gift_customer
    WHERE s.gift='redeemed' ORDER BY s.day DESC, s.id DESC`).all().map(r => ({ ...r, shop: shopName(r.warehouse) }));
}
function gifts() {
  const rows = giftRows();
  const months = new Map();
  for (const r of rows) {
    const k = `${r.day.slice(0, 7)}|${r.warehouse}`;
    const o = months.get(k) || { month: r.day.slice(0, 7), shop: r.shop, count: 0, discount: 0, sales: 0 };
    o.count++; o.discount += r.discount; o.sales = Math.round((o.sales + r.amount) * 100) / 100;
    months.set(k, o);
  }
  return {
    value: settings.get('rewardValue') || 0, min: settings.get('rewardMinPurchase') || 0, stamp: getState('giftStamp', true), problem: getState('giftProblem', null), months: [...months.values()],
    recent: rows.slice(0, 50).map(({ phone, ...r }) => r),
    alerts: db.prepare(`SELECT s.id, s.day, s.sale_time AS time, s.warehouse, s.amount, s.discount, CASE WHEN s.gift='redeemed' THEN 'low' ELSE s.gift END AS gift, c.name AS customer
      FROM store_sales s LEFT JOIN customers c ON c.id=s.gift_customer WHERE ${GIFT_ALERTS} ORDER BY s.id DESC LIMIT 50`).all().map(r => ({ ...r, shop: shopName(r.warehouse) })),
  };
}
const giftAlerts = () => db.prepare(`SELECT COUNT(*) n FROM store_sales WHERE ${GIFT_ALERTS}`).get().n + (getState('giftProblem', null) ? 1 : 0);
function setGiftStamp(on) { setState('giftStamp', !!on); core.logEvent(null, 'settings', { note: `ختم على بيعة الهدية: ${on ? 'نعم' : 'لا'}` }); return status(); }
function giftSeen(id) { db.prepare("UPDATE store_sales SET gift_seen=1 WHERE kind='pos' AND id=?").run(Number(id)); return status(); }

// Can this server open the store's sign-in page at all? Sends no user or password.
async function reach() {
  const kept = jar;
  jar = new Map();
  try {
    const page = await request('./?account=login');
    return page.doc.querySelector('input[name=token]') ? { ok: true } : { ok: false, message: `صفحة دخول المتجر ردّت بشكل ثاني (${page.status})` };
  } catch (e) { return { ok: false, message: e.message }; } finally { jar = kept; }
}

// off | ok | stopped. Also on /health, so the link can be watched from outside.
function health() {
  if (mode() === 'off') return 'off';
  const p = getState('problem', null);
  if (p && (p.code === 'login' || p.code === 'layout' || p.code === 'bug')) return 'stopped';
  return Date.now() - getState('lastOk', 0) > STALE_MS ? 'stopped' : 'ok';
}
function status() {
  const c = creds();
  const rows = db.prepare(`SELECT s.kind, s.id, s.mode, s.status, s.warehouse, s.amount, s.day, s.seen_at, s.phone, c.name AS customer
    FROM store_sales s LEFT JOIN customers c ON c.id=s.customer_id WHERE s.status<>'baseline' ORDER BY s.seen_at DESC, s.id DESC LIMIT 40`).all();
  const counts = {};
  for (const r of db.prepare("SELECT status, COUNT(*) n FROM store_sales WHERE status<>'baseline' AND mode=? AND seen_at>=? GROUP BY status").all(mode(), Date.now() - 7 * DAY)) counts[r.status] = r.n;
  return {
    connected: !!c, email: c ? c.email : '', mode: mode(), health: health(), problem: getState('problem', null), lastOk: getState('lastOk', null), lastTry: getState('lastTry', null),
    warehouses: getState('warehouses', []), branches: getState('branches', {}), counts, gifts: gifts(),
    recent: rows.map(({ phone, ...r }) => ({ ...r, phoneEnd: phone.slice(-3) })),
  };
}

module.exports = { start, exclusive, runNow, connect, disconnect, reach, setMode, setBranches, status, health, giftRows, giftAlerts, setGiftStamp, giftSeen, readPos, readDiscount, readOrders, readDelivery, readWarehouses, money, findPhone, cellsOf, totalOf };
