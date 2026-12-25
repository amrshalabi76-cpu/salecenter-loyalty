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

const settleSale = db.transaction((sale, m) => {
  const s = settings.getAll();
  const row = { ...sale, mode: m };
  const c = sale.phone ? core.byPhone(sale.phone) : null;
  if (c) row.customer_id = c.id;
  const finish = status => { put({ ...row, status }); return status; };
  if (sale.wholesale) return finish('wholesale');
  if (sale.amount < (s.minPurchase || 0)) return finish('below');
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
function takePos(r, w, m) {
  const old = saved('pos', r.id);
  const sale = { kind: 'pos', id: r.id, warehouse: w, amount: r.amount, phone: r.phone, day: saleDay(r.when) };
  if (!old) return settleSale(sale, m);
  // The cashier corrected the number or the amount after we read it.
  if (EDITABLE.includes(old.status) && old.mode === m && Date.now() - old.seen_at < DAY && (old.amount !== r.amount || (r.phone && old.phone !== r.phone)))
    return settleSale({ ...sale, day: old.day, seen_at: old.seen_at }, m);
  return null;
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
    for (const r of fresh) if (r.id > cursors[w.id] || saved('pos', r.id)) takePos(r, w.id, m);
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
  const watch = kind => db.prepare("SELECT * FROM store_sales WHERE kind=? AND status='stamped' AND seen_at>=? ORDER BY id").all(kind, since);
  const min = settings.get('minPurchase') || 0;
  const gone = [];
  const judge = (row, now, covered) => {
    if (!covered) return;
    if (now && !(row.kind === 'pos' && now.amount < min)) { if (row.missing) db.prepare('UPDATE store_sales SET missing=0 WHERE kind=? AND id=?').run(row.kind, row.id); return; }
    gone.push(row);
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
    if (r.missing) takeBack(r);
    else db.prepare('UPDATE store_sales SET missing=1 WHERE kind=? AND id=?').run(r.kind, r.id);
  }
}

// Buyers who signed up after paying, and privacy for those who didn't.
function creditJoined(phone) {
  const rows = db.prepare(`SELECT * FROM store_sales WHERE status='no_card' AND phone<>'' AND seen_at>=? ${phone ? 'AND phone=?' : ''} ORDER BY id`)
    .all(...[Date.now() - JOIN_WINDOW, phone].filter(Boolean));
  const m = mode();
  for (const r of rows) if (r.mode === m && core.byPhone(r.phone)) settleSale(r, m);
}
const forgetPhones = () => db.prepare("UPDATE store_sales SET phone='' WHERE status IN ('no_card','below','no_phone','wholesale') AND customer_id IS NULL AND phone<>'' AND seen_at<?").run(Date.now() - JOIN_WINDOW);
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
    warehouses: getState('warehouses', []), branches: getState('branches', {}), counts,
    recent: rows.map(({ phone, ...r }) => ({ ...r, phoneEnd: phone.slice(-3) })),
  };
}

module.exports = { start, exclusive, runNow, connect, disconnect, reach, setMode, setBranches, status, health, readPos, readOrders, readDelivery, readWarehouses, money, findPhone, cellsOf, totalOf };
