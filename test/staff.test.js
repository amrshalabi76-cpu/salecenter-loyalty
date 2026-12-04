'use strict';
// Employee accounts: admin manages them, each logs in with a personal PIN; disabling logs them out.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

Object.assign(process.env, {
  ENV_FILE: '/nonexistent', DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'loyalty-staff-')),
  PUBLIC_URL: 'https://loyalty.test', ADMIN_PASSWORD: 'pw-123456',
});
for (const k of Object.keys(process.env)) if (k.startsWith('APPLE_') || k.startsWith('GOOGLE_') || k === 'ADMIN_PASSWORD_HASH') delete process.env[k];

test('staff accounts', async () => {
  const request = require('supertest');
  const app = require('../src/server');
  const admin = request.agent(app);
  await admin.post('/api/login').send({ role: 'admin', password: 'pw-123456' }).expect(200);

  // shared PIN works while there are no employees
  await admin.put('/api/admin/settings').send({ cashierPin: '1111' }).expect(200);
  await request.agent(app).post('/api/login').send({ role: 'cashier', name: 'x', pin: '1111', branch: 'b1' }).expect(200);

  await admin.post('/api/admin/staff').send({ name: 'أحمد', pin: '12' }).expect(400);
  await admin.post('/api/admin/staff').send({ name: 'أحمد', pin: '4321', branch: 'zz' }).expect(400);
  const a = (await admin.post('/api/admin/staff').send({ name: 'أحمد', pin: '4321', branch: 'b2' }).expect(201)).body.staff;
  const s = (await admin.post('/api/admin/staff').send({ name: 'سارة', pin: '5555' }).expect(201)).body.staff;
  await admin.post('/api/admin/staff').send({ name: 'أحمد', pin: '9999' }).expect(409);

  const list = await request(app).get('/api/staff-list').expect(200);
  assert.deepEqual(list.body.staff.map(x => x.name).sort(), ['أحمد', 'سارة'].sort());
  assert.equal(JSON.stringify(list.body).includes('pin'), false);

  // shared PIN is off once employees exist
  await request.agent(app).post('/api/login').send({ role: 'cashier', name: 'x', pin: '1111', branch: 'b1' }).expect(400);

  // Ahmad is fixed to branch b2 whatever he picks
  const ahmad = request.agent(app);
  await ahmad.post('/api/login').send({ role: 'cashier', staffId: a.id, pin: '0000' }).expect(401);
  const r = await ahmad.post('/api/login').send({ role: 'cashier', staffId: a.id, pin: '4321', branch: 'b1' }).expect(200);
  assert.equal(r.body.branch, 'b2');
  // Sara must choose a branch
  const sara = request.agent(app);
  await sara.post('/api/login').send({ role: 'cashier', staffId: s.id, pin: '5555' }).expect(400);
  await sara.post('/api/login').send({ role: 'cashier', staffId: s.id, pin: '5555', branch: 'b1' }).expect(200);

  // stamps are recorded with the employee's name
  const j = await request(app).post('/api/join').send({ name: 'زبون', phone: '0591234000' }).expect(201);
  const card = await request(app).get(`/api/card/${j.body.token}`).expect(200);
  const look = await ahmad.get(`/api/cashier/lookup?q=${card.body.code}`).expect(200);
  await ahmad.post('/api/cashier/stamp').send({ customerId: look.body.customer.id, amount: 150 }).expect(200);
  const st = await admin.get('/api/admin/stats').expect(200);
  const row = st.body.staff.find(x => x.name === 'أحمد');
  assert.equal(row.stampsToday, 1);

  // disabling logs Ahmad out immediately
  await admin.patch(`/api/admin/staff/${a.id}`).send({ active: false }).expect(200);
  await ahmad.get('/api/cashier/config').expect(401);
  await ahmad.post('/api/login').send({ role: 'cashier', staffId: a.id, pin: '4321' }).expect(401);
  // new PIN for Sara logs her out, the new one works
  await admin.patch(`/api/admin/staff/${s.id}`).send({ pin: '7777' }).expect(200);
  await sara.get('/api/cashier/config').expect(401);
  await sara.post('/api/login').send({ role: 'cashier', staffId: s.id, pin: '7777', branch: 'b1' }).expect(200);

  await admin.delete(`/api/admin/staff/${a.id}`).send({}).expect(200);
  const after = await admin.get('/api/admin/staff').expect(200);
  assert.equal(after.body.staff.length, 1);
  // cashiers can't manage staff
  await sara.get('/api/admin/staff').expect(401);
});
