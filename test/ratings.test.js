'use strict';
// Post-purchase ratings: one per stamped visit; 4-5 stars get the branch's Google review link, 1-3 stay private.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

Object.assign(process.env, {
  ENV_FILE: '/nonexistent', DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'loyalty-ratings-')),
  PUBLIC_URL: 'https://loyalty.test', ADMIN_PASSWORD: 'pw-123456',
});
for (const k of Object.keys(process.env)) if (k.startsWith('APPLE_') || k.startsWith('GOOGLE_') || k === 'ADMIN_PASSWORD_HASH') delete process.env[k];

test('ratings after a purchase', async () => {
  const request = require('supertest');
  const app = require('../src/server');
  const admin = request.agent(app);
  await admin.post('/api/login').send({ role: 'admin', password: 'pw-123456' }).expect(200);
  await admin.put('/api/admin/settings').send({ maxStampsPerDay: 0, minPurchase: 0, branches: [
    { id: 'b1', name: 'الشارع العسكري', reviewUrl: 'https://g.page/r/test-review' },
    { id: 'b2', name: 'سيتي سنتر مول', reviewUrl: 'not a url' },
  ] }).expect(200);
  const st = await admin.get('/api/admin/settings').expect(200);
  assert.equal(st.body.branches[0].reviewUrl, 'https://g.page/r/test-review');
  assert.equal(st.body.branches[1].reviewUrl, '');

  const emp = (await admin.post('/api/admin/staff').send({ name: 'أحمد', pin: '4321', branch: 'b1' }).expect(201)).body.staff;
  const cashier = request.agent(app);
  await cashier.post('/api/login').send({ role: 'cashier', staffId: emp.id, pin: '4321' }).expect(200);

  const j = await request(app).post('/api/join').send({ name: 'سامي', phone: '0591230001' }).expect(201);
  const tok = j.body.token;
  // joining is not a purchase: nothing to rate yet
  let card = await request(app).get(`/api/card/${tok}`).expect(200);
  assert.equal(card.body.pendingRating, null);

  const look = await cashier.get(`/api/cashier/lookup?q=${card.body.code}`).expect(200);
  const s1 = await cashier.post('/api/cashier/stamp').send({ customerId: look.body.customer.id, amount: 150 }).expect(200);
  card = await request(app).get(`/api/card/${tok}`).expect(200);
  assert.equal(card.body.pendingRating.eventId, s1.body.eventId);
  assert.equal(card.body.pendingRating.branchName, 'الشارع العسكري');

  await request(app).post(`/api/card/${tok}/rating`).send({ eventId: s1.body.eventId, stars: 9 }).expect(400);
  await request(app).post(`/api/card/${tok}/rating`).send({ eventId: 999999, stars: 5 }).expect(400);
  const r5 = await request(app).post(`/api/card/${tok}/rating`).send({ eventId: s1.body.eventId, stars: 5 }).expect(200);
  assert.equal(r5.body.reviewUrl, 'https://g.page/r/test-review');
  await request(app).post(`/api/card/${tok}/rating`).send({ eventId: s1.body.eventId, stars: 4 }).expect(409);
  card = await request(app).get(`/api/card/${tok}`).expect(200);
  assert.equal(card.body.pendingRating, null);

  // second visit, low rating with a private comment, no Google link
  const s2 = await cashier.post('/api/cashier/stamp').send({ customerId: look.body.customer.id }).expect(200);
  const r2 = await request(app).post(`/api/card/${tok}/rating`).send({ eventId: s2.body.eventId, stars: 2 }).expect(200);
  assert.equal(r2.body.reviewUrl, '');
  await request(app).post(`/api/card/${tok}/rating/comment`).send({ eventId: s2.body.eventId, comment: 'انتظرت كثير عالكاشير' }).expect(200);
  // another customer's token can't rate this visit
  const other = await request(app).post('/api/join').send({ name: 'غريب', phone: '0591230002' }).expect(201);
  const s3 = await cashier.post('/api/cashier/stamp').send({ customerId: look.body.customer.id }).expect(200);
  await request(app).post(`/api/card/${other.body.token}/rating`).send({ eventId: s3.body.eventId, stars: 1 }).expect(400);
  // skipping (0) hides the prompt and isn't counted
  await request(app).post(`/api/card/${tok}/rating`).send({ eventId: s3.body.eventId, stars: 0 }).expect(200);

  const r = await admin.get('/api/admin/ratings').expect(200);
  assert.equal(r.body.summary.count30, 2);
  assert.equal(r.body.summary.avg30, 3.5);
  assert.equal(r.body.summary.openLow, 1);
  assert.equal(r.body.summary.staff[0].name, 'أحمد');
  const low = await admin.get('/api/admin/ratings?low=1').expect(200);
  assert.equal(low.body.ratings.length, 1);
  assert.equal(low.body.ratings[0].comment, 'انتظرت كثير عالكاشير');
  assert.equal(low.body.ratings[0].branch_name, 'الشارع العسكري');
  await admin.patch(`/api/admin/ratings/${low.body.ratings[0].id}`).send({ handled: true }).expect(200);
  const after = await admin.get('/api/admin/stats').expect(200);
  assert.equal(after.body.ratings.openLow, 0);
  await request(app).get('/api/admin/ratings').expect(401);
});
