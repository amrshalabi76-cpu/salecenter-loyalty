'use strict';
// Admin login with ADMIN_PASSWORD_HASH (no plain password in config).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const hash = execFileSync('node', [path.join(__dirname, '..', 'deploy', 'hash-password.js')], { input: 'My-Secret-1\n' }).toString().trim();
Object.assign(process.env, {
  ENV_FILE: '/nonexistent', DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'loyalty-hash-')),
  PUBLIC_URL: 'https://loyalty.test', ADMIN_PASSWORD_HASH: hash,
});
delete process.env.ADMIN_PASSWORD;

test('admin login with a password hash', async () => {
  assert.match(hash, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
  const request = require('supertest');
  const app = require('../src/server');
  await request(app).post('/api/login').send({ role: 'admin', password: 'wrong' }).expect(401);
  await request(app).post('/api/login').send({ role: 'admin', password: 'My-Secret-1' }).expect(200);
});
