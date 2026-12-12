'use strict';
// Home-screen card: per-customer manifest, service worker, push subscription and notifications.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

Object.assign(process.env, {
  ENV_FILE: '/nonexistent', DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'loyalty-push-')),
  PUBLIC_URL: 'https://loyalty.test', ADMIN_PASSWORD: 'pw-123456',
});
for (const k of Object.keys(process.env)) if (k.startsWith('APPLE_') || k.startsWith('GOOGLE_') || k === 'ADMIN_PASSWORD_HASH') delete process.env[k];

test('home-screen card and web push', async () => {
  const request = require('supertest');
  const app = require('../src/server');
  const webpush = require('../src/webpush');
  const wallet = require('../src/wallet');
  const sent = [];
  let fail = null;
  webpush._setSender(async (sub, payload) => {
    if (fail && sub.endpoint === fail) { const e = new Error('gone'); e.statusCode = 410; throw e; }
    sent.push({ endpoint: sub.endpoint, msg: JSON.parse(payload) });
  });

  const admin = request.agent(app);
  await admin.post('/api/login').send({ role: 'admin', password: 'pw-123456' }).expect(200);
  await admin.put('/api/admin/settings').send({ maxStampsPerDay: 0, minPurchase: 0 }).expect(200);

  const j = await request(app).post('/api/join').send({ name: 'ليلى', phone: '0591239001' }).expect(201);
  const tok = j.body.token;

  // card page links a manifest that opens this customer's card
  const page = await request(app).get(`/c/${tok}`).expect(200);
  assert.match(page.text, new RegExp(`<link rel="manifest" href="/c/${tok}/manifest.webmanifest">`));
  const man = await request(app).get(`/c/${tok}/manifest.webmanifest`).expect(200);
  const m = JSON.parse(man.text);
  assert.equal(m.start_url, `/c/${tok}`);
  assert.equal(m.display, 'standalone');
  await request(app).get('/c/bad<token>/manifest.webmanifest').expect(404);
  const sw = await request(app).get('/sw.js').expect(200);
  assert.equal(sw.headers['service-worker-allowed'], '/');
  const key = await request(app).get('/api/push/key').expect(200);
  assert.ok(key.body.publicKey.length > 40);

  await request(app).post(`/api/card/${tok}/push`).send({ subscription: { endpoint: 'http://x' } }).expect(400);
  const sub = { endpoint: 'https://web.push.apple.com/abc', keys: { p256dh: 'BOtest', auth: 'authtest' } };
  await request(app).post(`/api/card/${tok}/push`).send({ subscription: sub }).expect(201);
  let card = await request(app).get(`/api/card/${tok}`).expect(200);
  assert.equal(card.body.pushEnabled, true);

  // a stamp sends "new stamp"; completing the card sends "reward ready"
  const c = await request(app).get(`/api/card/${tok}`).expect(200);
  const look = await admin.get(`/api/cashier/lookup?q=${c.body.code}`).expect(200);
  await admin.post('/api/cashier/stamp').send({ customerId: look.body.customer.id }).expect(200);
  await new Promise(r => setTimeout(r, 400)); await wallet.flush();
  assert.equal(sent.length, 1);
  assert.match(sent[0].msg.title, /ختم/);
  assert.match(sent[0].msg.body, /2 من 6/);
  assert.equal(sent[0].msg.url, `/c/${tok}`);
  await admin.post('/api/cashier/stamp').send({ customerId: look.body.customer.id, count: 4 }).expect(200);
  await new Promise(r => setTimeout(r, 400)); await wallet.flush();
  assert.match(sent[1].msg.title, /هديتك جاهزة/);

  // offers reach every subscribed customer
  await admin.post('/api/admin/promo').send({ text: 'خصم 20% على الأحذية' }).expect(200);
  assert.ok(sent.some(s => s.msg.body === 'خصم 20% على الأحذية' && s.msg.tag === 'offer'));
  const stats = await admin.get('/api/admin/stats').expect(200);
  assert.equal(stats.body.pushCustomers, 1);

  // an expired subscription is removed
  fail = sub.endpoint;
  await admin.post('/api/admin/promo').send({ text: 'عرض ثاني' }).expect(200);
  card = await request(app).get(`/api/card/${tok}`).expect(200);
  assert.equal(card.body.pushEnabled, false);
});
