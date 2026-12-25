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
