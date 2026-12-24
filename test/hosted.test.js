'use strict';
// Apple Wallet through WalletWallet (no Apple certificate), against a fake of its API.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const KEY = 'ww_live_0123456789abcdef0123456789abcdef';
const calls = [];
const remote = new Map();
let failWith = null; // { status, body, headers } for the next writes
const api = http.createServer((req, res) => {
  let raw = '';
  req.on('data', d => { raw += d; });
  req.on('end', () => {
    const send = (st, o, h = {}) => { res.writeHead(st, { 'content-type': 'application/json', ...h }); res.end(JSON.stringify(o)); };
    if (req.headers.authorization !== `Bearer ${KEY}`) return send(401, { error: 'bad key' });
    if (req.url === '/api/auth/usage') return send(200, { count: 1, limit: 1000, remaining: 999, plan: 'trial', trialExpiresAt: '2027-01-01T00:00:00Z' });
    const body = raw ? JSON.parse(raw) : null;
    calls.push({ method: req.method, url: req.url, body });
    if (failWith) return send(failWith.status, failWith.body || { error: 'x' }, failWith.headers);
    if (req.method === 'POST') {
      const id = `r${remote.size + 1}`; remote.set(id, body);
      return setTimeout(() => send(200, { serialNumber: id, googleSaveUrl: 'https://pay.google.com/x', applePass: Buffer.from(`PK-${id}`).toString('base64'), shareUrl: `https://pass.walletwallet.dev/p/${id}` }), 50);
    }
    const id = req.url.split('/').pop();
    if (!remote.has(id)) return send(404, { error: 'not found' });
    if (req.method === 'DELETE') { remote.delete(id); return send(200, { deleted: true }); }
    remote.set(id, body); send(200, { serialNumber: id, notifiedDevices: 1, unchanged: false });
  });
});

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'loyalty-hosted-'));
for (const k of Object.keys(process.env)) if (/^(APPLE|GOOGLE|WALLETWALLET)_/.test(k)) delete process.env[k];
let request, app, admin, core, hosted, wallet, config, cust;
before(async () => {
  await new Promise(r => api.listen(0, '127.0.0.1', r));
  Object.assign(process.env, {
    ENV_FILE: '/nonexistent', DATA_DIR: TMP, PUBLIC_URL: 'https://loyalty.test', ADMIN_PASSWORD: 'pw-123456',
    WALLETWALLET_API_BASE: `http://127.0.0.1:${api.address().port}`, WALLETWALLET_GAP_MS: '1',
  });
  request = require('supertest'); app = require('../src/server');
  core = require('../src/core'); hosted = require('../src/hosted'); wallet = require('../src/wallet'); config = require('../src/config');
  admin = request.agent(app);
  await admin.post('/api/login').send({ role: 'admin', password: 'pw-123456' }).expect(200);
});
after(() => api.close());
const settle = async () => { await wallet.flush(); await hosted.drain(); };
const raw = r => r.buffer(true).parse((res, cb) => { const d = []; res.on('data', x => d.push(x)); res.on('end', () => cb(null, Buffer.concat(d))); });

test('the key is checked before it is saved, and never sent back', async () => {
  const j = await request(app).post('/api/join').send({ name: 'ليلى', phone: '0591112222' }).expect(201);
  cust = core.byToken(j.body.token);
  let c = await request(app).get(`/api/card/${cust.token}`).expect(200);
  assert.equal(c.body.wallets.apple, false);
  await request(app).post('/api/admin/hosted').send({ apiKey: KEY }).expect(401);
  await admin.post('/api/admin/hosted').send({ apiKey: 'nope' }).expect(400);
  await admin.post('/api/admin/hosted').send({ apiKey: KEY.replace('0', '9') }).expect(400);
  const r = await admin.post('/api/admin/hosted').send({ apiKey: KEY }).expect(200);
  assert.equal(r.body.active, true);
  assert.equal(r.body.plan, 'trial');
  assert.ok(!JSON.stringify(r.body).includes(KEY));
  assert.equal(fs.statSync(path.join(TMP, 'certs', 'walletwallet.json')).mode & 0o777, 0o600);
  c = await request(app).get(`/api/card/${cust.token}`).expect(200);
  assert.equal(c.body.wallets.apple, true);
});

test('a double tap makes one pass, within the limits of the API', async () => {
  await admin.put('/api/admin/settings').send({ terms: 'ش'.repeat(900), branches: [{ id: 'b1', name: 'جنين', lat: 32.46, lng: 35.3 }] }).expect(200);
  const url = `/c/${cust.token}/apple.pkpass`;
  const [a, b] = await Promise.all([raw(request(app).get(url)), raw(request(app).get(url))]);
  for (const r of [a, b]) {
    assert.equal(r.headers['content-type'], 'application/vnd.apple.pkpass');
    assert.equal(r.body.toString(), 'PK-r1');
  }
  assert.equal(calls.filter(c => c.method === 'POST').length, 1);
  const body = remote.get('r1');
  assert.equal(body.barcodeValue, cust.code);
  assert.equal(body.color, '#1E1F23');
  assert.match(body.stripURL, /^https:\/\/loyalty\.test\/img\/apple-strip\/1-6-0\.png$/);
  // same shape as the iPhone's strip area (375x144), or the first and last stamps get cut off
  const img = await request(app).get(new URL(body.stripURL).pathname).expect(200);
  assert.equal((img.body.readUInt32BE(16) / img.body.readUInt32BE(20)).toFixed(3), (375 / 144).toFixed(3));
  await request(app).get('/img/other/1-6-0.png').expect(404);
  assert.equal(body.locations.length, 1);
  assert.match(body.locations[0].relevantText, /معك 1 من 6/);
  for (const f of [...body.headerFields, ...body.secondaryFields, ...body.backFields]) assert.ok(f.value.length >= 1 && f.value.length <= 256 && f.label.length <= 64);
  assert.ok(body.backFields.length <= 10);
});

test('a stamp updates the card with a message; later taps open the up-to-date page', async () => {
  calls.length = 0;
  await admin.post('/api/cashier/stamp').send({ customerId: cust.id }).expect(200);
  await settle();
  const put = calls.find(c => c.method === 'PUT');
  assert.equal(put.url, '/api/passes/r1');
  assert.equal(put.body.headerFields[0].value, '2/6');
  assert.match(put.body.notification, /معك 2 من 6/);
  assert.equal(core.byId(cust.id).wallet_apple, 1);
  const r = await request(app).get(`/c/${cust.token}/apple.pkpass`).expect(302);
  assert.equal(r.headers.location, 'https://pass.walletwallet.dev/p/r1');
  // nothing changed: nothing is sent, so no quota is used
  calls.length = 0;
  hosted.enqueueAll(); await hosted.drain();
  assert.equal(calls.length, 0);
});

test('undo clears the message', async () => {
  const ev = core.history(cust.id, 5).find(e => e.type === 'stamp');
  calls.length = 0;
  await admin.post('/api/cashier/undo').send({ eventId: ev.id }).expect(200);
  await settle();
  assert.equal(calls[0].body.notification, null);
  assert.equal(calls[0].body.headerFields[0].value, '1/6');
});

test('an offer reaches the cards', async () => {
  calls.length = 0;
  const r = await admin.post('/api/admin/promo').send({ text: 'خصم 20% على الأحذية' }).expect(200);
  assert.equal(r.body.result.hosted.queued, 1);
  await settle();
  assert.equal(calls[0].body.notification, 'خصم 20% على الأحذية');
});

test('changing the gift reaches cards already issued, also right after a stamp change', async () => {
  calls.length = 0;
  await admin.post(`/api/admin/customers/${cust.id}/adjust`).send({ stamps: 0 }).expect(200);
  await wallet.flush();
  const r = await admin.put('/api/admin/settings').send({ rewardTitle: 'خصم 100 ₪', minPurchase: 200 }).expect(200);
  assert.equal(r.body.walletResult.hosted.queued, 1);
  for (let i = 0; i < 40 && (await hosted.status()).pending; i++) await new Promise(ok => setTimeout(ok, 25)); // on its own, without drain()
  const last = calls.filter(c => c.method === 'PUT').at(-1).body;
  assert.equal(last.headerFields[0].value, '0/6');
  assert.equal(last.secondaryFields[1].value, 'خصم 100 ₪');
  await admin.post(`/api/admin/customers/${cust.id}/adjust`).send({ stamps: 1 }).expect(200);
  await settle();
});

test('an outage delays an update instead of losing it', async () => {
  failWith = { status: 503 };
  await admin.post('/api/cashier/stamp').send({ customerId: cust.id, force: true }).expect(200);
  await settle();
  assert.equal((await hosted.status()).pending, 1);
  assert.equal((await hosted.status()).lastError.status, 503);
  failWith = null; calls.length = 0;
  await hosted.drain();
  assert.equal(calls[0].body.headerFields[0].value, '2/6');
  assert.match(calls[0].body.notification, /معك 2 من 6/);
  assert.equal((await hosted.status()).pending, 0);
});

test('a failed creation sends the customer back to the card', async () => {
  const j = await request(app).post('/api/join').send({ name: 'سامي', phone: '0593334444' }).expect(201);
  failWith = { status: 500 };
  const r = await request(app).get(`/c/${j.body.token}/apple.pkpass`).expect(302);
  assert.equal(r.headers.location, `/c/${j.body.token}?walletErr=1`);
  failWith = null;
  await raw(request(app).get(`/c/${j.body.token}/apple.pkpass`)).expect(200);
});

test('with our own certificate, issued cards still update', async () => {
  config.apple.enabled = true;
  try {
    assert.equal((await hosted.status()).active, false);
    calls.length = 0;
    hosted.enqueue(cust.serial, { note: 'مرحبا' }); await hosted.drain();
    assert.equal(calls[0].method, 'PUT');
  } finally { config.apple.enabled = false; }
});

test('deleting a customer revokes the card', async () => {
  calls.length = 0;
  await admin.delete(`/api/admin/customers/${cust.id}`).send({}).expect(200);
  await settle();
  assert.ok(calls.some(c => c.method === 'DELETE' && c.url === '/api/passes/r1'));
  assert.equal(hosted.counts().passes, 1);
});
