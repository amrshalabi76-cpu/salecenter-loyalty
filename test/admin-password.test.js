'use strict';
// Changing the admin password from the dashboard.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const OLD = 'Old-Secret-1';
const NEW = 'كلمة-New-2';
const hash = execFileSync('node', [path.join(ROOT, 'deploy', 'hash-password.js')], { input: OLD }).toString().trim();
Object.assign(process.env, {
  ENV_FILE: '/nonexistent', DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'loyalty-pass-')),
  PUBLIC_URL: 'https://loyalty.test', ADMIN_PASSWORD_HASH: hash,
});
delete process.env.ADMIN_PASSWORD;
const request = require('supertest');
const app = require('../src/server');
const db = require('../src/db');

const login = (agent, password) => agent.post('/api/login').send({ role: 'admin', password });
const role = async agent => (await agent.get('/api/me')).body.role;

test('change the admin password', async () => {
  const admin = request.agent(app), other = request.agent(app), cashier = request.agent(app);
  await login(admin, OLD).expect(200);
  await login(other, OLD).expect(200);
  const branch = (await admin.get('/api/admin/settings')).body.branches[0].id;
  await admin.post('/api/admin/staff').send({ name: 'أحمد', pin: '4821', branch }).expect(201);
  const staffId = (await cashier.get('/api/staff-list')).body.staff[0].id;
  const cashierLogin = agent => agent.post('/api/login').send({ role: 'cashier', staffId, pin: '4821', branch });
  await cashierLogin(cashier).expect(200);

  const change = (agent, current, next) => agent.post('/api/admin/password').send({ current, next });
  await change(request(app), OLD, NEW).expect(401);
  await change(cashier, OLD, NEW).expect(401);
  await change(admin, 'wrong', NEW).expect(400);
  await change(admin, OLD, 'short').expect(400);
  await change(admin, OLD, ` ${NEW}`).expect(400);
  await change(admin, OLD, OLD).expect(400);
  await change(admin, OLD, { a: 1 }).expect(400);
  assert.equal(await role(other), 'admin', 'a refused change signs nobody out');

  await change(admin, OLD, NEW).expect(200, { ok: true });
  assert.equal(await role(admin), 'admin');
  assert.equal(await role(other), null);
  assert.equal(await role(cashier), 'cashier');
  await login(request(app), OLD).expect(401);
  await login(request(app), NEW).expect(200);
  await cashierLogin(request(app)).expect(200);

  const row = db.prepare('SELECT hash FROM admin_password').get();
  assert.match(row.hash, /^scrypt:/);
  assert.ok(!JSON.stringify((await admin.get('/api/admin/settings')).body).includes(row.hash));
});

test('the new password survives a restart, and the reset script brings the old one back', () => {
  const run = (...args) => execFileSync('node', args, { cwd: ROOT, env: process.env }).toString().trim();
  const check = () => run('-e', `const p=require('./src/admin-password');console.log(p.check(${JSON.stringify(OLD)}),p.check(${JSON.stringify(NEW)}))`);
  assert.equal(check(), 'false true');
  assert.match(run('deploy/reset-admin-password.js'), /^OK/);
  assert.equal(check(), 'true false');
});
