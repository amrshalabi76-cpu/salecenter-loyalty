'use strict';
// Run: npm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http2 = require('http2');
const { execFileSync } = require('child_process');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'loyalty-test-'));
const FIX = path.join(TMP, 'certs');
execFileSync('sh', [path.join(__dirname, 'fixtures.sh'), FIX]);

// Fake APNs server (TLS http2) that records pushes.
const pushes = [];
const apnsServer = http2.createSecureServer({
  key: fs.readFileSync(path.join(FIX, 'signer.key')), cert: fs.readFileSync(path.join(FIX, 'signer.pem')),
});
apnsServer.on('stream', (stream, headers) => {
  pushes.push({ path: headers[':path'], topic: headers['apns-topic'] });
  stream.respond({ ':status': 200 }); stream.end();
});

Object.assign(process.env, {
  ENV_FILE: '/nonexistent',
  DATA_DIR: TMP,
  PUBLIC_URL: 'https://loyalty.test',
  ADMIN_PASSWORD: 'admin-pass-123',
  APPLE_PASS_TYPE_ID: 'pass.test.loyalty',
  APPLE_TEAM_ID: 'TEAMTEST01',
  APPLE_SIGNER_CERT_PATH: path.join(FIX, 'signer.pem'),
  APPLE_SIGNER_KEY_PATH: path.join(FIX, 'signer.key'),
  APPLE_WWDR_CERT_PATH: path.join(FIX, 'wwdr.pem'),
  GOOGLE_ISSUER_ID: '3388000000000000000',
  GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email: 'wallet@test.iam.gserviceaccount.com', private_key: fs.readFileSync(path.join(FIX, 'google.key'), 'utf8') }),
  NODE_TLS_REJECT_UNAUTHORIZED: '0', // fake APNs uses a self-signed cert
});

let request, app, google, wallet, jwt, AdmZip;
const googleCalls = [];
let admin, cashier;

before(async () => {
  await new Promise(r => apnsServer.listen(0, '127.0.0.1', r));
  process.env.APPLE_APNS_HOST = `https://127.0.0.1:${apnsServer.address().port}`;
  request = require('supertest');
  jwt = require('jsonwebtoken');
  app = require('../src/server');
  google = require('../src/google');
  wallet = require('../src/wallet');
  google._setClient({
    request: async ({ url, method, data }) => {
      googleCalls.push({ url, method, data });
      if (method === 'GET') { const e = new Error('nf'); e.response = { status: 404, data: {} }; throw e; }
      return { status: 200, data: {} };
    },
  });
  admin = request.agent(app);
  cashier = request.agent(app);
});
after(() => { require('../src/apple').close(); apnsServer.close(); });

const unzip = buf => {
  // minimal zip reader using the central directory (no extra dependency)
  const files = {};
  let eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const zlib = require('zlib');
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(off + 10);
    const csize = buf.readUInt32LE(off + 20);
    const nlen = buf.readUInt16LE(off + 28), elen = buf.readUInt16LE(off + 30), clen = buf.readUInt16LE(off + 32);
    const local = buf.readUInt32LE(off + 42);
    const name = buf.slice(off + 46, off + 46 + nlen).toString();
    const lnlen = buf.readUInt16LE(local + 26), lelen = buf.readUInt16LE(local + 28);
    const data = buf.slice(local + 30 + lnlen + lelen, local + 30 + lnlen + lelen + csize);
    files[name] = method === 8 ? zlib.inflateRawSync(data) : data;
    off += 46 + nlen + elen + clen;
  }
  return files;
};

let cust; // { token, ... }

test('public program info', async () => {
  const r = await request(app).get('/api/program').expect(200);
  assert.equal(r.body.stampsRequired, 6);
  assert.equal(r.body.rewardTitle, 'خصم 50 ₪');
});

test('join validates input', async () => {
  await request(app).post('/api/join').send({ name: 'م', phone: '0591234567' }).expect(400);
  await request(app).post('/api/join').send({ name: 'محمد', phone: '123' }).expect(400);
});

test('join creates a card with the signup bonus', async () => {
  const r = await request(app).post('/api/join').send({ name: '  محمد   خالد ', phone: '+970 59-123-4567' }).expect(201);
  assert.match(r.body.cardUrl, /^\/c\//);
  cust = { token: r.body.token };
  const c = await request(app).get(`/api/card/${cust.token}`).expect(200);
  assert.equal(c.body.name, 'محمد خالد');
  assert.equal(c.body.stamps, 1);
  assert.match(c.body.code, /^\d{8}$/);
  assert.deepEqual(c.body.wallets, { apple: true, google: true });
  cust.code = c.body.code;
  // the same phone (other format) is rejected
  const d = await request(app).post('/api/join').send({ name: 'غيره', phone: '0591234567' }).expect(409);
  assert.equal(d.body.code, 'EXISTS');
});

test('card assets render', async () => {
  const q = await request(app).get(`/c/${cust.token}/qr.svg`).expect(200);
  assert.match(q.headers['content-type'], /svg/);
  const s = await request(app).get(`/c/${cust.token}/strip.png`).expect(200);
  assert.equal(s.body.slice(1, 4).toString(), 'PNG');
  await request(app).get('/img/strip/3-6-0.png').expect(200);
  await request(app).get('/img/strip/x.png').expect(404);
  await request(app).get('/api/card/nope-nope-nope').expect(404);
});

test('staff routes need login', async () => {
  await request(app).get('/api/cashier/lookup?q=1').expect(401);
  await request(app).get('/api/admin/settings').expect(401);
  await cashier.post('/api/login').send({ role: 'cashier', pin: '1234' }).expect(503); // no PIN yet
  await admin.post('/api/login').send({ role: 'admin', password: 'wrong' }).expect(401);
  await admin.post('/api/login').send({ role: 'admin', password: 'admin-pass-123' }).expect(200);
  await admin.put('/api/admin/settings').send({ cashierPin: '12' }).expect(400);
  const r = await admin.put('/api/admin/settings').send({ cashierPin: '4321' }).expect(200);
  assert.equal(r.body.settings.cashierPinSet, true);
  assert.equal(r.body.settings.cashierPinHash, undefined);
  await cashier.post('/api/login').send({ role: 'cashier', pin: '0000', branch: 'b1' }).expect(401);
  // two branches by default: the cashier must pick one
  const br = await request(app).get('/api/branches').expect(200);
  assert.deepEqual(br.body.branches.map(b => b.id), ['b1', 'b2']);
  await cashier.post('/api/login').send({ role: 'cashier', pin: '4321', name: 'أحمد' }).expect(400);
  await cashier.post('/api/login').send({ role: 'cashier', pin: '4321', name: 'أحمد', branch: 'zz' }).expect(400);
  await cashier.post('/api/login').send({ role: 'cashier', pin: '4321', name: 'أحمد', branch: 'b1' }).expect(200);
  const me = await cashier.get('/api/me').expect(200);
  assert.equal(me.body.branchName, 'الفرع الأول');
  // cashier cannot reach admin
  await cashier.get('/api/admin/settings').expect(401);
  // form posts are refused (CSRF guard)
  await cashier.post('/api/cashier/stamp').type('form').send('customerId=1').expect(415);
});

test('lookup by code, Arabic digits and phone', async () => {
  const ar = cust.code.replace(/\d/g, d => '٠١٢٣٤٥٦٧٨٩'[d]);
  for (const q of [cust.code, ar, '0591234567', `https://loyalty.test/c/${cust.token}`]) {
    const r = await cashier.get(`/api/cashier/lookup?q=${encodeURIComponent(q)}`).expect(200);
    assert.equal(r.body.customer.name, 'محمد خالد', q);
    cust.id = r.body.customer.id;
  }
  await cashier.get('/api/cashier/lookup?q=99999999').expect(404);
});

test('stamp rules: min purchase and one per day', async () => {
  let r = await cashier.post('/api/cashier/stamp').send({ customerId: cust.id, amount: 40 }).expect(400);
  assert.equal(r.body.code, 'MIN_PURCHASE');
  r = await cashier.post('/api/cashier/stamp').send({ customerId: cust.id, amount: 150 }).expect(200);
  assert.equal(r.body.customer.stamps, 2);
  r = await cashier.post('/api/cashier/stamp').send({ customerId: cust.id }).expect(409);
  assert.equal(r.body.code, 'DAILY_LIMIT');
  // a cashier can't force, the flag is ignored
  await cashier.post('/api/cashier/stamp').send({ customerId: cust.id, force: true }).expect(409);
  // admin can force
  r = await admin.post('/api/cashier/stamp').send({ customerId: cust.id, force: true }).expect(200);
  assert.equal(r.body.customer.stamps, 3);
});

test('completing the card creates a reward; redeem and undo', async () => {
  await admin.put('/api/admin/settings').send({ maxStampsPerDay: 0, minPurchase: 0 }).expect(200);
  let r;
  for (let i = 0; i < 3; i++) r = await cashier.post('/api/cashier/stamp').send({ customerId: cust.id }).expect(200);
  assert.equal(r.body.completed, true);
  assert.equal(r.body.customer.stamps, 0);
  assert.equal(r.body.customer.rewards_available, 1);

  const card = await request(app).get(`/api/card/${cust.token}`).expect(200);
  assert.equal(card.body.rewardsAvailable, 1);

  // undo the completing stamp -> back to 5/6, no reward
  const u = await cashier.post('/api/cashier/undo').send({ eventId: r.body.eventId }).expect(200);
  assert.equal(u.body.customer.stamps, 5);
  assert.equal(u.body.customer.rewards_available, 0);
  await cashier.post('/api/cashier/undo').send({ eventId: r.body.eventId }).expect(409);
  await cashier.post('/api/cashier/redeem').send({ customerId: cust.id }).expect(409);

  r = await cashier.post('/api/cashier/stamp').send({ customerId: cust.id }).expect(200);
  const red = await cashier.post('/api/cashier/redeem').send({ customerId: cust.id }).expect(200);
  assert.equal(red.body.customer.rewards_available, 0);
  assert.equal(red.body.customer.rewards_redeemed, 1);
  // older event can't be undone while a newer one exists
  await cashier.post('/api/cashier/undo').send({ eventId: r.body.eventId }).expect(409);
});

test('admin edits the reward and the stamp count; full cards become rewards', async () => {
  await admin.post(`/api/admin/customers/${cust.id}/adjust`).send({ stamps: 4, note: 'test' }).expect(200);
  const r = await admin.put('/api/admin/settings').send({ rewardTitle: 'شنطة رياضية هدية', rewardValue: 80, stampsRequired: 3 }).expect(200);
  assert.equal(r.body.settings.rewardTitle, 'شنطة رياضية هدية');
  assert.equal(r.body.walletRefreshed, true);
  const c = await admin.get(`/api/admin/customers/${cust.id}`).expect(200);
  assert.equal(c.body.customer.stamps, 1);
  assert.equal(c.body.customer.rewards_available, 1);
  // out-of-range values are clamped
  const s = await admin.put('/api/admin/settings').send({ stampsRequired: 99 }).expect(200);
  assert.equal(s.body.settings.stampsRequired, 12);
  await admin.put('/api/admin/settings').send({ branches: [] }).expect(400);
  await admin.put('/api/admin/settings').send({ stampsRequired: 6, branches: [
    { id: 'b1', name: 'رام الله', lat: '31.9038', lng: '35.2034', radius: 200 },
    { id: 'b2', name: 'نابلس', lat: 'bad', lng: 1 },
  ], nearbyMessage: 'قريب من فرع {branch}؟ معك {stamps}/{required}' }).expect(200);
  const st = await admin.get('/api/admin/settings').expect(200);
  assert.equal(st.body.branches.length, 2);
  assert.equal(st.body.branches[1].lat, null); // invalid coordinates are cleared, the branch stays
});

test('Apple Wallet pass is a signed bundle with the right fields', async () => {
  const r = await request(app).get(`/c/${cust.token}/apple.pkpass`).buffer(true).parse((res, cb) => { const d = []; res.on('data', x => d.push(x)); res.on('end', () => cb(null, Buffer.concat(d))); }).expect(200);
  assert.equal(r.headers['content-type'], 'application/vnd.apple.pkpass');
  const files = unzip(r.body);
  for (const f of ['pass.json', 'manifest.json', 'signature', 'icon.png', 'icon@2x.png', 'logo@2x.png', 'strip@3x.png']) assert.ok(files[f], f);
  const pj = JSON.parse(files['pass.json']);
  assert.equal(pj.passTypeIdentifier, 'pass.test.loyalty');
  assert.equal(pj.webServiceURL, 'https://loyalty.test/wallet/apple');
  assert.equal(pj.barcodes[0].message, cust.code);
  assert.equal(pj.storeCard.headerFields[0].value, '1/6');
  assert.equal(pj.storeCard.secondaryFields[1].value, 'شنطة رياضية هدية');
  assert.match(pj.storeCard.auxiliaryFields[0].value, /هديتك جاهزة/);
  assert.equal(pj.locations.length, 1); // only branches with coordinates
  assert.equal(pj.locations[0].latitude, 31.9038);
  assert.match(pj.locations[0].relevantText, /هديتك جاهزة/);
  const manifest = JSON.parse(files['manifest.json']);
  assert.ok(manifest['strip@2x.png']);
});

test('Apple web service: register, list, fetch, push, unregister', async () => {
  const card = await admin.get(`/api/admin/customers/${cust.id}`).expect(200);
  const serial = (await require('../src/core').byId(cust.id)).serial;
  const base = `/wallet/apple/v1/devices/dev123/registrations/pass.test.loyalty`;
  await request(app).post(`${base}/${serial}`).set('Authorization', 'ApplePass wrong').send({ pushToken: 'abcdef0123456789abcdef' }).expect(401);
  await request(app).post(`${base}/${serial}`).set('Authorization', `ApplePass ${card.body.customer.token}`).send({ pushToken: 'abcdef0123456789abcdef' }).expect(201);
  await request(app).post(`${base}/${serial}`).set('Authorization', `ApplePass ${card.body.customer.token}`).send({ pushToken: 'abcdef0123456789abcdef' }).expect(200);
  const list = await request(app).get(`${base}?passesUpdatedSince=0`).expect(200);
  assert.deepEqual(list.body.serialNumbers, [serial]);
  await request(app).get(`${base}?passesUpdatedSince=${list.body.lastUpdated}`).expect(204);

  await request(app).get(`/wallet/apple/v1/passes/pass.test.loyalty/${serial}`).set('Authorization', `ApplePass ${card.body.customer.token}`).expect(200);

  // a stamp triggers an APNs push to the registered device
  pushes.length = 0;
  await cashier.post('/api/cashier/stamp').send({ customerId: cust.id }).expect(200);
  await wallet.flush();
  await new Promise(r => setTimeout(r, 400));
  await wallet.flush();
  assert.ok(pushes.some(p => p.path === '/3/device/abcdef0123456789abcdef' && p.topic === 'pass.test.loyalty'), JSON.stringify(pushes));
  const after = await request(app).get(`${base}?passesUpdatedSince=${list.body.lastUpdated}`).expect(200);
  assert.deepEqual(after.body.serialNumbers, [serial]);

  await request(app).post('/wallet/apple/v1/log').send({ logs: ['test log'] }).expect(200);
  await request(app).delete(`${base}/${serial}`).set('Authorization', `ApplePass ${card.body.customer.token}`).expect(200);
  await request(app).get(`${base}?passesUpdatedSince=0`).expect(404);
});

test('Google Wallet save link carries a signed loyalty object', async () => {
  const r = await request(app).get(`/c/${cust.token}/google`).expect(302);
  const token = r.headers.location.split('/save/')[1];
  const pub = require('crypto').createPublicKey(JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON).private_key).export({ type: 'spki', format: 'pem' });
  const p = jwt.verify(token, pub, { algorithms: ['RS256'] });
  assert.equal(p.typ, 'savetowallet');
  assert.deepEqual(p.origins, ['https://loyalty.test']);
  const o = p.payload.loyaltyObjects[0];
  assert.equal(o.classId, '3388000000000000000.salecenter_loyalty');
  assert.equal(o.barcode.value, cust.code);
  assert.match(o.heroImage.sourceUri.uri, /^https:\/\/loyalty\.test\/img\/strip\/\d+-6-[01]\.png$/);
  // stamp -> PATCH to the Google object
  googleCalls.length = 0;
  await cashier.post('/api/cashier/stamp').send({ customerId: cust.id }).expect(200);
  await new Promise(r2 => setTimeout(r2, 400));
  await wallet.flush();
  assert.ok(googleCalls.some(c => c.method === 'PATCH' && c.url.includes('/loyaltyObject/')));
});

test('promo broadcast + stats + export', async () => {
  googleCalls.length = 0;
  await admin.post('/api/admin/promo').send({ text: 'خصم 20% على الأحذية' }).expect(200);
  assert.ok(googleCalls.some(c => c.url.includes('/loyaltyClass/') && c.url.endsWith('/addMessage')));
  const card = await request(app).get(`/api/card/${cust.token}`).expect(200);
  assert.equal(card.body.promo, 'خصم 20% على الأحذية');
  const st = await admin.get('/api/admin/stats').expect(200);
  assert.equal(st.body.customers, 1);
  assert.ok(st.body.stamps7 >= 5);
  const csv = await admin.get('/api/admin/export.csv').expect(200);
  assert.match(csv.text, /محمد خالد/);
});

test('NFC link and delete', async () => {
  await cashier.post('/api/cashier/register').send({ name: 'سارة', phone: '0569876543' }).expect(201);
  const r = await cashier.post('/api/cashier/link-nfc').send({ customerId: cust.id, nfc: '04a1b2c3' }).expect(200);
  assert.equal(r.body.customer.nfc, '04A1B2C3');
  // scanner typing on the Arabic keyboard layout: 04ش1لا2ؤ3
  const l = await cashier.get(`/api/cashier/lookup?q=${encodeURIComponent('04ش1لا2ؤ3')}`).expect(200);
  assert.equal(l.body.customer.id, cust.id);
  const sara = await admin.get('/api/admin/customers?q=سارة').expect(200);
  await cashier.post('/api/cashier/link-nfc').send({ customerId: sara.body.customers[0].id, nfc: '04A1B2C3' }).expect(409);
  await admin.delete(`/api/admin/customers/${sara.body.customers[0].id}`).send({}).expect(200);
  const all = await admin.get('/api/admin/customers').expect(200);
  assert.equal(all.body.total, 1);
});

test('two branches: records, stats, nearby text per branch', async () => {
  await admin.put('/api/admin/settings').send({ branches: [
    { id: 'b1', name: 'رام الله', lat: 31.9038, lng: 35.2034 },
    { id: 'b2', name: 'نابلس', lat: 32.2211, lng: 35.2544 },
  ] }).expect(200);
  const c2 = request.agent(app);
  await c2.post('/api/login').send({ role: 'cashier', pin: '4321', name: 'خالد', branch: 'b2' }).expect(200);
  const cfg = await c2.get('/api/cashier/config').expect(200);
  assert.equal(cfg.body.branchName, 'نابلس');
  await c2.post('/api/cashier/stamp').send({ customerId: cust.id, amount: 200 }).expect(200);
  const j = await request(app).post('/api/join').send({ name: 'رامي', phone: '0597778888', branch: 'b2' }).expect(201);
  const st = await admin.get('/api/admin/stats').expect(200);
  const nab = st.body.branches.find(b => b.id === 'b2');
  assert.equal(nab.name, 'نابلس');
  assert.ok(nab.stampsToday >= 1);
  assert.equal(nab.joins30, 1);
  assert.ok(nab.sales30 >= 200);
  const ev = await admin.get('/api/admin/events?branch=b2').expect(200);
  assert.ok(ev.body.events.length >= 2 && ev.body.events.every(e => e.branch === 'b2' && e.branch_name === 'نابلس'));
  const list = await admin.get('/api/admin/customers?q=رامي').expect(200);
  assert.equal(list.body.customers[0].home_branch_name, 'نابلس');
  // the Apple pass has one location per branch, each with its own name
  const pass = require('../src/apple').passJson(require('../src/core').byToken(j.body.token));
  assert.equal(pass.locations.length, 2);
  assert.match(pass.locations[1].relevantText, /نابلس/);
  assert.match(pass.locations[0].relevantText, /رام الله/);
  // Google class lists both stores
  assert.equal(require('../src/google').classBody().merchantLocations.length, 2);
});
