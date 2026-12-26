'use strict';
// Automatic stamps, against a small copy of the store panel (same page structure, invented data).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const PASS = 'store-pass-1';
const store = { sales: { 1: [], 3: [] }, orders: [], fees: {}, sessions: new Map(), logins: 0, broken: false, down: false };
const wrapPage = body => `<!DOCTYPE html><html><body><script>var a = "<tr>";</script>${body}</body></html>`;
const loginPage = `<form method='post'><input type='email' name='email'><input type='password' value="" name='password' id='password'><input type='hidden' value="tok#1" id='token' name='token'></form>`;
const SIZE = 3;
const pageOf = (all, n) => ({ rows: all.slice((n - 1) * SIZE, n * SIZE), total: all.length });
const count = (n, t) => `<div>عرض من ( 1 ) إلى ( ${n} ) من أصل ( ${t.toLocaleString('en-US')} ) سجل</div>`;
const posRow = (s, w) => `<tr id="id${s.id}"><td class="text-center"><style>#id${s.id}:target{}</style><a href="javascript:PopupCenter('./?app=pos.show.${s.id}')">${s.id}</a></td>
  <td>زبون تجربة 2 <br> ${s.phone || ''} <div><a href="./?app=pos.list&amp;user_id=2">بائع</a></div><a href="./?app=issue.add&amp;reference_url=.%2F%3Fapp%3Dpos.list%26id%3D${s.id}%26pos_warehouse_id%3D${w}">x</a><div>${s.when || 'اليوم 10:00'}</div></td>
  <td></td><td>1</td><td>${s.amount}<sup>₪</sup> <div><hr>سعر التكلفة 999<sup>₪</sup></div></td><td></td></tr>`;
const orderRow = o => `<tr><td><input type="checkbox" name="selected[]" value="${o.id}"><a href="javascript:modalAjax('./?app=order.info&amp;price_category=${o.wholesale ? 'wholesale' : 'retail'}');">x</a></td>
  <td>زبون <a href="javascript:modalAjax('./?app=order.call.${o.id}')"><span>phone_iphone</span> ${o.phone} </a></td><td><a href="javascript:modalPage('./?app=order.changeStatus.${o.id}')">تم التسليم</a></td>
  <td>1 <a>join</a><hr> ${o.total}<sup>₪</sup></td><td><table><tr><th>FHL</th></tr><tr><td>100570000000</td></tr></table></td></tr>`;

const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', c => chunks.push(c)).on('end', () => {
    if (store.down) { res.statusCode = 503; return res.end('down'); }
    const url = new URL(req.url, 'http://x');
    const sid = (/sid=(\w+)/.exec(req.headers.cookie || '') || [])[1];
    const send = (body, status = 200) => { res.statusCode = status; res.setHeader('content-type', 'text/html; charset=utf-8'); res.end(wrapPage(body)); };
    const go = to => { res.statusCode = 302; res.setHeader('location', to); res.end(); };
    if (url.searchParams.get('account') === 'login') {
      if (req.method !== 'POST') { res.setHeader('set-cookie', 'pre=1; path=/'); return send(loginPage, 401); }
      if (req.headers.origin !== `http://${req.headers.host}` || !req.headers.referer) return send('Error c715: forbidden', 403);
      store.logins++;
      const body = Buffer.concat(chunks).toString();
      if (!body.includes(PASS) || !body.includes('tok#1') || !/pre=1/.test(req.headers.cookie)) return send(loginPage, 401);
      const id = `s${store.logins}`; store.sessions.set(id, { w: null });
      res.setHeader('set-cookie', `sid=${id}; path=/; HttpOnly`);
      return go('./');
    }
    const session = store.sessions.get(sid);
    if (!session) return url.searchParams.get('app') ? go('./?account=login') : send(loginPage, 401);
    const app = url.searchParams.get('app') || '';
    if (store.broken) return send('<p>new design</p>');
    if (app === 'pos.select') return send('<a href="./?app=pos.select.1"><span>point_of_sale</span> الفرع الرئيسي</a><a href="./?app=pos.select.3">point_of_sale ستي سنتر</a>');
    if (app.startsWith('pos.list')) {
      if (url.searchParams.get('pos_warehouse_id')) { session.w = url.searchParams.get('pos_warehouse_id'); return go('./?app=pos.list'); }
      const p = pageOf([...store.sales[session.w]].sort((a, b) => b.id - a.id), Number(app.split('..')[1] || 1));
      return send(`<table><tr><th>#</th></tr>${p.rows.map(s => posRow(s, session.w)).join('')}</table>${count(p.rows.length, p.total)}`);
    }
    if (app.startsWith('order.list')) {
      assert.equal(url.searchParams.get('status_id'), '7');
      const p = pageOf([...store.orders].sort((a, b) => b.id - a.id), Number(app.split('..')[1] || 1));
      return send(`<table>${p.rows.map(orderRow).join('')}</table>${count(p.rows.length, p.total)}`);
    }
    const show = /^order\.show\.(\d+)$/.exec(app);
    if (show) { const o = store.orders.find(x => x.id === Number(show[1])); return send(`<table>${o.fee ? `<tr><td>رسوم خدمة التوصيل</td><td>${o.fee}₪</td></tr>` : ''}<tr><td>المجموع النهائي</td><td>---900₪ ${o.total}₪</td></tr></table>`); }
    const inv = /^pos\.show\.(\d+)$/.exec(app);
    if (inv && !store.noInvoice) {
      const o = [...store.sales[1], ...store.sales[3]].find(x => x.id === Number(inv[1]));
      return send(`<table><tr><td>خصم خاص بالزبون؟ حذاء</td></tr>${o.off ? `<tr><td colspan="5">خصم خاص ${o.why ? `(${o.why})` : ''}</td> <td class="text-center">${o.off}<sup>₪</sup>-</td></tr>` : ''}<tr class="success"><td colspan="3">المجموع النهائي</td><td>1</td><td>---</td><td><del>900</del><sup>₪</sup><br> ${o.amount}<sup>₪</sup></td></tr></table>`);
    }
    return send('?', 404);
  });
});

let link, core, db, request, app, admin, settings;
before(async () => {
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  Object.assign(process.env, {
    ENV_FILE: '/nonexistent', DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'loyalty-store-')), PUBLIC_URL: 'https://loyalty.test',
    ADMIN_PASSWORD: 'Admin-pass-1', STORE_ADMIN_URL: `http://127.0.0.1:${server.address().port}/admin/`,
  });
  request = require('supertest'); app = require('../src/server'); db = require('../src/db');
  core = require('../src/core'); link = require('../src/store-link'); settings = require('../src/settings');
  settings.update({ minPurchase: 200, signupBonus: 1, stampsRequired: 6, branches: [{ id: 'b1', name: 'الشارع العسكري' }, { id: 'b2', name: 'سيتي سنتر مول' }] });
  admin = request.agent(app);
  await admin.post('/api/login').send({ role: 'admin', password: 'Admin-pass-1' }).expect(200);
});
after(() => server.close());

let phoneNo = 1000000;
const member = () => core.join({ name: 'زبون', phone: `059${phoneNo++}` }).customer;
const stamps = c => core.byId(c.id).stamps;
const sale = (id, phone, amount, w = 1, extra = {}) => store.sales[w].push({ id, phone, amount, ...extra });
const st = (id, kind = 'pos') => (db.prepare('SELECT status FROM store_sales WHERE kind=? AND id=?').get(kind, id) || {}).status;
const all = { orders: true, check: true };
const mode = m => admin.put('/api/admin/store-link/mode').send({ mode: m });

test('connect: checks the user, starts in test mode, old sales do not count', async () => {
  const old = member();
  for (let i = 1; i <= 5; i++) sale(i, old.phone, 300);
  store.orders.push({ id: 6, phone: old.phone, total: 500 });
  await request(app).get('/api/admin/store-link').expect(401);
  await admin.post('/api/admin/store-link').send({ email: 'l@x.ps', password: 'wrong' }).expect(400);
  assert.equal(link.status().connected, false);
  assert.equal(link.status().lastTry.code, 'login');
  assert.deepEqual((await admin.get('/api/admin/store-link/reach').expect(200)).body, { ok: true });
  const r = await admin.post('/api/admin/store-link').send({ email: 'l@x.ps', password: PASS }).expect(200);
  assert.equal(r.body.mode, 'test'); assert.equal(r.body.health, 'ok');
  assert.deepEqual(r.body.branches, { 1: 'b1', 3: 'b2' });
  assert.ok(!JSON.stringify(r.body).includes(PASS));
  await link.runNow(all);
  assert.equal(stamps(old), 1);
});

test('test mode records and gives nothing; those sales stay unstamped after going live', async () => {
  const a = member();
  sale(10, a.phone, 250);
  await link.runNow(all);
  assert.equal(st(10), 'would'); assert.equal(stamps(a), 1);
  sale(11, a.phone, 250);
  await mode('live').expect(200);
  await link.runNow(all);
  assert.equal(stamps(a), 1, 'sales from before the switch get no stamp');
});

test('one stamp per invoice, both shops, several pages', async () => {
  const cs = Array.from({ length: 8 }, member);
  cs.forEach((c, i) => sale(100 + i, i % 2 ? c.phone : `+970 ${c.phone.slice(1, 3)}-${c.phone.slice(3)}`, 200));
  const other = member(); sale(120, other.phone, 1200, 3);
  await link.runNow(); await link.runNow(all); await link.runNow(all);
  cs.forEach(c => assert.equal(stamps(c), 2));
  assert.equal(stamps(other), 2);
  assert.deepEqual(core.history(other.id)[0].branch, 'b2');
  assert.equal(core.history(cs[0].id)[0].staff, 'تلقائي · POS');
});

test('below the minimum, no phone, no card, and a number corrected later', async () => {
  const c = member();
  sale(130, c.phone, 199.5); sale(131, '', 300); sale(132, '0597777777', 300);
  await link.runNow();
  assert.deepEqual([130, 131, 132].map(i => st(i)), ['below', 'no_phone', 'no_card']);
  store.sales[1].find(s => s.id === 131).phone = c.phone;
  await link.runNow();
  assert.equal(st(131), 'stamped'); assert.equal(stamps(c), 2);
  const late = core.join({ name: 'جديد', phone: '0597777777' }).customer;
  await new Promise(ok => setTimeout(ok, 30));
  assert.equal(st(132), 'stamped'); assert.equal(stamps(late), 2);
});

test('a stamp by hand the same day is not doubled, before or after', async () => {
  const a = member(), b = member();
  core.addStamp(a.id, { staff: 'كاشير', amount: 300 });
  sale(140, a.phone, 300); sale(141, b.phone, 300);
  await link.runNow();
  assert.equal(st(140), 'already'); assert.equal(stamps(a), 2);
  assert.throws(() => core.addStamp(b.id, { staff: 'كاشير', amount: 300 }), /أخد ختم اليوم/);
  assert.equal(stamps(b), 2);
});

test('a stamp by hand yesterday covers yesterday\'s late sale', async () => {
  const c = member();
  const { eventId } = core.addStamp(c.id, { staff: 'كاشير', amount: 300 });
  db.prepare('UPDATE events SET created_at=? WHERE id=?').run(new Date(Date.now() - 864e5).toISOString(), eventId);
  sale(145, c.phone, 300, 1, { when: 'أمس 23:59' });
  await link.runNow();
  assert.equal(st(145), 'already'); assert.equal(stamps(c), 2);
});

test('online orders: delivered only, delivery charge not counted, wholesale skipped', async () => {
  const a = member(), b = member(), w = member();
  store.orders.push({ id: 200, phone: a.phone, total: 220, fee: 20 }, { id: 201, phone: b.phone, total: 210, fee: 20 }, { id: 202, phone: w.phone, total: 900, wholesale: true });
  await link.runNow(all); await link.runNow(all);
  assert.deepEqual([200, 201, 202].map(i => st(i, 'order')), ['stamped', 'below', 'wholesale']);
  assert.deepEqual([a, b, w].map(stamps), [2, 1, 1]);
});

test('returns: taken back after two passes agree, also after later activity', async () => {
  const a = member(), b = member(), c = member();
  sale(300, a.phone, 300); sale(301, b.phone, 300); sale(302, c.phone, 300); sale(303, '', 10);
  store.orders.push({ id: 310, phone: member().phone, total: 300 }, { id: 311, phone: '0591', total: 5 });
  await link.runNow(all);
  assert.equal(stamps(a), 2);
  core.addStamp(b.id, { staff: 'x', force: true });
  store.sales[1] = store.sales[1].filter(s => s.id !== 300 && s.id !== 301);
  store.sales[1].find(s => s.id === 302).amount = 100;
  await link.runNow(all);
  assert.equal(stamps(a), 2, 'one missing read is not enough');
  await link.runNow(all);
  assert.deepEqual([300, 301, 302].map(i => st(i)), ['reversed', 'reversed', 'reversed']);
  assert.deepEqual([a, b, c].map(stamps), [1, 2, 1]);
  await link.runNow(all);
  assert.deepEqual([a, b, c].map(stamps), [1, 2, 1]);
});

test('many vanished sales at once: nothing is taken back, and the link reports a stop', async () => {
  const cs = Array.from({ length: 5 }, member);
  cs.forEach((c, i) => sale(400 + i, c.phone, 300)); sale(410, '', 5);
  await link.runNow(all);
  const keep = store.sales[1];
  store.sales[1] = keep.filter(s => s.id < 400 || s.id > 404);
  await link.runNow(all); await link.runNow(all);
  cs.forEach(c => assert.equal(stamps(c), 2));
  assert.equal(link.health(), 'stopped');
  store.sales[1] = keep;
  await link.runNow(all);
  assert.equal(link.health(), 'ok');
});

test('sign-out, outage and a changed page: catches up, never doubles', async () => {
  const a = member();
  store.sessions.clear();
  sale(500, a.phone, 300);
  await link.runNow();
  assert.equal(stamps(a), 2);
  const b = member();
  store.down = true; sale(501, b.phone, 300);
  await link.runNow();
  assert.equal(link.status().problem.code, 'network');
  store.down = false; store.broken = true;
  await link.runNow();
  assert.equal((await request(app).get('/health')).body.storeLink, 'stopped');
  store.broken = false;
  await link.runNow();
  assert.equal(stamps(b), 2); assert.equal(link.health(), 'ok');
});

const gift = id => db.prepare('SELECT gift FROM store_sales WHERE kind=? AND id=?').get('pos', id).gift;
const card = c => { const x = core.byId(c.id); return [x.stamps, x.rewards_available, x.rewards_redeemed]; };
const full = () => { const c = member(); core.adjust(c.id, { stamps: 0, rewards_available: 1 }); return c; };
const drop = (...ids) => { store.sales[1] = store.sales[1].filter(s => !ids.includes(s.id)); };

test('gift: a 100 discount on a ready card is redeemed once, reported, and the sale can still earn a stamp', async () => {
  settings.update({ rewardValue: 100 });
  const a = full(), b = full();
  sale(700, a.phone, 250, 1, { off: 100 }); sale(701, b.phone, 150, 3, { off: 100, why: 'هدية ولاء' });
  await link.runNow(all); await link.runNow(all);
  assert.deepEqual([card(a), card(b)], [[1, 0, 1], [0, 0, 1]]);
  assert.deepEqual([st(700), st(701)], ['stamped', 'below']);
  const g = (await admin.get('/api/admin/store-link').expect(200)).body.gifts;
  assert.deepEqual(g.recent.map(r => [r.id, r.discount, r.amount]), [[701, 100, 150], [700, 100, 250]]);
  assert.deepEqual(g.months.map(x => x.count), [1, 1]);
  const csv = (await admin.get('/api/admin/gifts.csv').expect(200)).text;
  assert.ok(csv.includes('"700"') && csv.includes('نظام الولاء'));
  await request(app).get('/api/admin/gifts.csv').expect(401);
  sale(702, a.phone, 150, 1, { off: 100 });
  await link.runNow();
  assert.equal(gift(702), 'no_ready'); assert.deepEqual(card(a), [1, 0, 1]);
});

test('gift: other discounts only alert or are ignored, and never touch a card', async () => {
  const none = member(), big = full();
  sale(710, none.phone, 150, 1, { off: 100 }); sale(711, '', 150, 1, { off: 100 }); sale(712, '0596666666', 150, 1, { off: 100 });
  sale(713, big.phone, 150, 1, { off: 120 }); sale(714, big.phone, 150, 1, { off: 50 }); sale(715, big.phone, 150);
  await link.runNow();
  assert.deepEqual([710, 711, 712, 713, 714, 715].map(gift), ['no_ready', 'no_phone', 'no_card', 'bigger', '', '']);
  assert.deepEqual([card(none), card(big)], [[1, 0, 0], [0, 1, 0]]);
  const n = (await admin.get('/api/admin/status')).body.giftAlerts;
  await admin.post('/api/admin/store-link/gifts/710/seen').send({}).expect(200);
  assert.equal((await admin.get('/api/admin/status')).body.giftAlerts, n - 1);
});

test('gift: not on the sale that fills the card, but on the next one', async () => {
  const a = member(), h = member();
  core.adjust(a.id, { stamps: 5 }); core.adjust(h.id, { stamps: 5 });
  core.addStamp(h.id, { staff: 'كاشير', amount: 300 });
  const now = new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Hebron' }).slice(0, 5);
  sale(720, a.phone, 300, 1, { off: 100, when: `اليوم ${now}` }); sale(721, h.phone, 300, 1, { off: 100, when: `اليوم ${now}` });
  await link.runNow();
  assert.deepEqual([720, 721].map(gift), ['early', 'early']);
  assert.deepEqual([card(a), card(h)], [[0, 1, 0], [0, 1, 0]]);
  sale(722, a.phone, 150, 1, { off: 100, when: `اليوم ${now}` });
  await link.runNow();
  assert.equal(gift(722), 'redeemed'); assert.deepEqual(card(a), [0, 0, 1]);
});

test('gift: redeemed by hand for the same sale is not taken twice', async () => {
  const a = member(); core.adjust(a.id, { stamps: 0, rewards_available: 2 });
  core.redeem(a.id, { staff: 'كاشير' });
  sale(730, a.phone, 150, 1, { off: 100 });
  await link.runNow();
  assert.equal(gift(730), 'redeemed'); assert.deepEqual(card(a), [0, 1, 1]);
});

test('gift: under the minimum before the discount it is used up and listed for a look', async () => {
  const a = full(), b = full(), before = link.giftAlerts();
  sale(735, a.phone, 100, 1, { off: 100 }); sale(736, b.phone, 99, 1, { off: 100 });
  await link.runNow();
  assert.deepEqual([card(a), card(b)], [[0, 0, 1], [0, 0, 1]]);
  assert.equal(link.giftAlerts(), before + 1);
  assert.equal(link.status().gifts.alerts.find(x => x.id === 736).gift, 'low');
  store.sales[1].find(s => s.id === 736).amount = 120;
  await link.runNow();
  assert.equal(link.giftAlerts(), before); assert.deepEqual(card(b), [0, 0, 1]);
});

test('the gift minimum is written for customers, also in a description saved earlier', async () => {
  settings.update({ rewardDescription: 'خصم 100₪ على أي فاتورة بعد ما تكمّل 6 أختام.' });
  assert.equal(settings.addGiftMinimum(), true); assert.equal(settings.addGiftMinimum(), false);
  const p = (await request(app).get('/api/program').expect(200)).body;
  assert.equal(p.rewardDescription, 'خصم 100₪ على أي فاتورة بقيمة 200 ₪ أو أكثر (قبل الخصم) بعد ما تكمّل 6 أختام.');
  assert.match(p.terms, /الهدية بتنفع على فاتورة بقيمة 200 ₪/);
  assert.match((await request(app).get('/').expect(200)).text, /على أي فاتورة بقيمة 200/);
});

test('gift: a deleted sale gives back the gift and the stamp, also after later activity', async () => {
  const a = full(), b = full();
  sale(740, a.phone, 250, 1, { off: 100 }); sale(741, b.phone, 150, 1, { off: 100 }); sale(742, '', 5);
  await link.runNow(all);
  core.addStamp(b.id, { staff: 'x', amount: 300 });
  drop(740, 741);
  await link.runNow(all);
  assert.deepEqual(card(a), [1, 0, 1], 'one missing read is not enough');
  await link.runNow(all); await link.runNow(all);
  assert.deepEqual([gift(740), gift(741)], ['returned', 'returned']);
  assert.deepEqual([card(a), card(b)], [[0, 1, 0], [1, 1, 0]]);
  assert.ok(!link.giftRows().some(r => r.id === 740 || r.id === 741));
});

test('gift: phone or discount corrected afterwards', async () => {
  const a = full(), b = full();
  sale(750, '', 150, 1, { off: 100 }); sale(751, b.phone, 150, 1, { off: 100 });
  await link.runNow();
  Object.assign(store.sales[1].find(s => s.id === 750), { phone: a.phone });
  Object.assign(store.sales[1].find(s => s.id === 751), { amount: 250, off: 0 });
  await link.runNow();
  assert.deepEqual([gift(750), gift(751)], ['redeemed', '']);
  assert.deepEqual([card(a), card(b)], [[0, 0, 1], [1, 1, 0]]);
});

test('gift: an invoice that cannot be opened never stops the stamps, and is tried again', async () => {
  const a = full(); store.noInvoice = true;
  sale(760, a.phone, 250, 1, { off: 100 });
  await link.runNow();
  assert.equal(gift(760), 'unread'); assert.equal(stamps(a), 1); assert.equal(link.health(), 'ok');
  assert.ok(link.status().gifts.problem);
  store.noInvoice = false;
  const real = Date.now; Date.now = () => real() + 11 * 60e3;
  try { await link.runNow(); } finally { Date.now = real; }
  assert.equal(gift(760), 'redeemed'); assert.deepEqual(card(a), [1, 0, 1]); assert.equal(link.status().gifts.problem, null);
});

test('gift: the stamp on a gift sale can be switched off', async () => {
  const a = full();
  await admin.put('/api/admin/store-link/gift-stamp').send({ on: false }).expect(200);
  sale(770, a.phone, 250, 1, { off: 100 });
  await link.runNow();
  assert.equal(st(770), 'gift_sale'); assert.deepEqual(card(a), [0, 0, 1]);
  await admin.put('/api/admin/store-link/gift-stamp').send({ on: true }).expect(200);
});

// ---------- «جيب صاحبك» ----------
const codeOf = c => require('../src/referrals').codeOf(core.byId(c.id));
const friendOf = async c => {
  const phone = `059${phoneNo++}`;
  await request(app).post('/api/join').send({ name: 'صاحب جديد', phone, ref: codeOf(c) }).expect(201);
  const f = core.byPhone(phone);
  db.prepare('UPDATE referrals SET created_at=? WHERE friend_id=?').run(new Date(Date.now() - 2 * 864e5).toISOString(), f.id); // signed up two days ago
  return f;
};
const ref = f => db.prepare('SELECT * FROM referrals WHERE friend_id=?').get(f.id);
const myCard = async c => (await request(app).get(`/api/card/${c.token}`).expect(200)).body;

test('friend: the link says who sent it, without the phone or the card, and a bad link is the plain sign-up', async () => {
  const a = core.join({ name: 'سارة <b>أحمد', phone: `059${phoneNo++}` }).customer;
  const r = (await myCard(a)).referral;
  const link_ = r.url.replace('https://loyalty.test', '');
  assert.match(link_, /^\/j\/[a-z0-9]{8}$/); assert.ok(r.message.includes(r.url));
  assert.equal((await myCard(a)).referral.url, r.url);
  const html = (await request(app).get(link_).expect(200).expect('X-Robots-Tag', /noindex/)).text;
  const inv = (await request(app).get(`/api/invite/${link_.slice(3)}`).expect(200)).body;
  assert.equal(inv.name, 'سارة');
  for (const t of [html, JSON.stringify(inv), r.message]) assert.ok(!t.includes(a.phone) && !t.includes(a.token) && !t.includes(a.code));
  assert.match(html, /og:title" content="[^"]*سارة"/);
  await request(app).get('/j/zzzzzzzz').expect(302).expect('Location', '/join');
  await request(app).get('/api/invite/zzzzzzzz').expect(404);
});

test('friend: one stamp each after the first invoice of the minimum, once, on top of the usual stamps', async () => {
  const a = member(), f = await friendOf(a);
  assert.deepEqual((await myCard(a)).referral.friends, [{ name: 'صاحب', bought: false, stamped: false }]);
  assert.equal((await myCard(f)).referral.broughtBy, 'زبون');
  sale(800, f.phone, 199); await link.runNow();
  assert.deepEqual([stamps(a), stamps(f)], [1, 1]);
  sale(801, f.phone, 200); await link.runNow(all); await link.runNow(all);
  assert.deepEqual([stamps(a), stamps(f)], [2, 3]);
  sale(802, f.phone, 500); await link.runNow(all);
  assert.deepEqual([stamps(a), stamps(f)], [2, 3]);
  const b = (await myCard(a));
  assert.deepEqual(b.referral.friends, [{ name: 'صاحب', bought: true, stamped: true }]);
  assert.equal(b.pendingRating, null, 'the friend stamp is not a visit to rate');
  sale(803, a.phone, 300); await link.runNow();
  assert.equal(stamps(a), 3, 'and it does not use up the daily stamp');
  const rep = (await admin.get('/api/admin/referrals').expect(200)).body;
  assert.equal(rep.rows.find(r => r.friend_id === f.id).referrer_id, a.id);
  await request(app).get('/api/admin/referrals').expect(401);
});

test('friend: a number that already has a card, the own number and a second link never count', async () => {
  const a = member(), b = member(), f = await friendOf(a);
  for (const [c, by] of [[b, a], [a, a], [f, b]]) await request(app).post('/api/join').send({ name: 'صاحب', phone: c.phone, ref: codeOf(by) }).expect(409);
  assert.equal(ref(b), undefined); assert.equal(ref(a), undefined); assert.equal(ref(f).referrer_id, a.id);
});

test('friend: an invoice from before signing up does not count, the next one does', async () => {
  const a = member(), phone = `059${phoneNo++}`;
  sale(810, phone, 300); await link.runNow();
  await request(app).post('/api/join').send({ name: 'صاحب', phone, ref: codeOf(a) }).expect(201);
  await new Promise(ok => setTimeout(ok, 30));
  const f = core.byPhone(phone);
  assert.equal(st(810), 'stamped'); assert.deepEqual([stamps(a), stamps(f)], [1, 2]);
  sale(811, phone, 300, 1, { when: 'أمس 12:00' }); await link.runNow();
  assert.equal(ref(f).status, 'waiting');
  const at = new Date(Date.now() + 60e3).toLocaleTimeString('en-GB', { timeZone: 'Asia/Hebron' }).slice(0, 5);
  sale(812, phone, 300, 1, { when: `اليوم ${at}` }); await link.runNow();
  assert.equal(st(812), 'already'); assert.deepEqual([stamps(a), stamps(f)], [2, 3]);
});

test('friend: a deleted or reduced sale takes both stamps back, and a later sale pays again', async () => {
  const a = member(), f = await friendOf(a), b = member(), g = await friendOf(b);
  sale(820, f.phone, 300); sale(821, g.phone, 300); sale(822, '', 5); await link.runNow(all);
  assert.deepEqual([a, f, b, g].map(stamps), [2, 3, 2, 3]);
  core.adjust(b.id, { stamps: 4 }); // activity after the friend stamp
  drop(820); store.sales[1].find(s => s.id === 821).amount = 50;
  await link.runNow(all);
  assert.deepEqual([a, f, b, g].map(stamps), [2, 3, 4, 3], 'one missing read is not enough');
  await link.runNow(all); await link.runNow(all);
  assert.deepEqual([a, f, b, g].map(stamps), [1, 1, 3, 1]);
  assert.equal(ref(f).status, 'waiting');
  sale(823, f.phone, 300); await link.runNow(all);
  assert.deepEqual([a, f].map(stamps), [2, 3]);
});

test('friend: raising the minimum later takes nothing back', async () => {
  const a = member(), f = await friendOf(a);
  sale(825, f.phone, 220); await link.runNow(all);
  settings.update({ referralMinPurchase: 300 });
  await link.runNow(all); await link.runNow(all);
  assert.deepEqual([a, f].map(stamps), [2, 3]);
  settings.update({ referralMinPurchase: 200 });
});

test('friend: the stamp that fills a card makes a gift; it comes back too, unless the gift was used', async () => {
  const a = member(), f = await friendOf(a), b = member(), g = await friendOf(b);
  core.adjust(a.id, { stamps: 5 }); core.adjust(b.id, { stamps: 5 });
  sale(830, f.phone, 300); sale(831, g.phone, 300); sale(832, '', 5); await link.runNow(all);
  assert.deepEqual([card(a), card(b)], [[0, 1, 0], [0, 1, 0]]);
  sale(833, b.phone, 150, 1, { off: 100 }); await link.runNow(all); // the next sale can use it
  assert.deepEqual([gift(833), card(b)], ['redeemed', [0, 0, 1]]);
  drop(830, 831); await link.runNow(all); await link.runNow(all);
  assert.deepEqual([card(a), card(b)], [[5, 0, 0], [0, 0, 1]]);
  assert.deepEqual([ref(f).status, ref(g).status], ['waiting', 'review']);
  assert.equal(stamps(g), 1);
});

test('friend: at the month limit the friend still gets a stamp, the customer does not', async () => {
  settings.update({ referralMaxPerMonth: 2 });
  const a = member(), fs3 = [await friendOf(a), await friendOf(a), await friendOf(a)];
  fs3.forEach((f, i) => sale(840 + i, f.phone, 300)); await link.runNow(all);
  assert.deepEqual([stamps(a), ...fs3.map(stamps)], [3, 3, 3, 3]);
  assert.equal((await myCard(a)).referral.full, true);
  db.prepare('UPDATE referrals SET done_at=? WHERE referrer_id=?').run(new Date(Date.now() - 32 * 864e5).toISOString(), a.id);
  assert.equal((await myCard(a)).referral.full, false);
  settings.update({ referralMaxPerMonth: 5 });
});

test('friend: a stamp by hand counts too, once with its store sale, and undoing it takes both back', async () => {
  const a = member(), f = await friendOf(a), b = member(), g = await friendOf(b);
  const hand = (c, amount) => admin.post('/api/cashier/stamp').send({ customerId: c.id, amount }).expect(200);
  const r = (await hand(f, 250)).body;
  assert.equal(r.customer.stamps, 3); assert.equal(stamps(a), 2);
  await admin.post('/api/cashier/undo').send({ eventId: r.eventId }).expect(200);
  assert.deepEqual([a, f].map(stamps), [1, 1]); assert.equal(ref(f).status, 'waiting');
  await hand(g, 250);
  sale(850, g.phone, 250); sale(851, '', 5); await link.runNow(all);
  assert.deepEqual([st(850), stamps(b), stamps(g)], ['already', 2, 3]);
  drop(850); await link.runNow(all); await link.runNow(all);
  assert.deepEqual([b, g].map(stamps), [1, 2]);
});

test('friend: switched off, there is no button, no link and no stamp', async () => {
  const a = member(), f = await friendOf(a), code = codeOf(a);
  await admin.put('/api/admin/settings').send({ referralOn: 'false' }).expect(200);
  assert.equal((await myCard(a)).referral, null);
  await request(app).get(`/j/${code}`).expect(302);
  sale(860, f.phone, 300); await link.runNow();
  assert.deepEqual([a, f].map(stamps), [1, 2]);
  await admin.put('/api/admin/settings').send({ referralOn: 'true' }).expect(200);
});

test('off stops it, sales made while off never count, disconnect forgets the password', async () => {
  const a = member();
  await mode('off').expect(200);
  sale(600, a.phone, 300);
  await link.runNow(all);
  await mode('live').expect(200);
  await link.runNow(all);
  assert.equal(stamps(a), 1);
  await admin.delete('/api/admin/store-link').send({}).expect(200);
  assert.equal(link.status().connected, false);
  assert.ok(!fs.existsSync(path.join(process.env.DATA_DIR, 'certs', 'store-link.json')));
});

test('pages ask for the current scripts, whatever the browser has cached', async () => {
  const crypto = require('crypto');
  const html = (await request(app).get('/admin').expect(200).expect('Cache-Control', 'no-cache')).text;
  for (const f of ['admin.js', 'common.js']) {
    const v = crypto.createHash('sha256').update(fs.readFileSync(path.join(__dirname, '..', 'public', f))).digest('hex').slice(0, 10);
    assert.ok(html.includes(`/static/${f}?v=${v}"`), f);
  }
});

test('a form the browser posts by itself lands back on the panel', () => request(app).post('/admin').type('form').send({ a: 1 }).expect(303).expect('Location', '/admin'));
