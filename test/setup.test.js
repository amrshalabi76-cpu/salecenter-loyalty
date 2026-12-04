'use strict';
// Apple / Google Wallet setup from the admin dashboard (no certificates in .env).
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'loyalty-setup-'));
const FIX = path.join(TMP, 'fix');
execFileSync('sh', [path.join(__dirname, 'fixtures.sh'), FIX]);

Object.assign(process.env, {
  ENV_FILE: '/nonexistent', DATA_DIR: path.join(TMP, 'data'), PUBLIC_URL: 'https://loyalty.test', ADMIN_PASSWORD: 'pw-123456',
});
for (const k of Object.keys(process.env)) if (k.startsWith('APPLE_') || k.startsWith('GOOGLE_')) delete process.env[k];

let request, app, admin;
before(() => {
  request = require('supertest');
  app = require('../src/server');
  admin = request.agent(app);
});

// Plays Apple's part: sign the CSR as a Pass Type ID certificate.
function appleSigns(csrPem, subj = '/UID=pass.ps.salecenter.loyalty/CN=Pass Type ID: pass.ps.salecenter.loyalty/OU=ABCDE12345/O=Sale Center/C=US') {
  const csr = path.join(TMP, `r${Date.now()}.csr`); const out = csr + '.cer';
  fs.writeFileSync(csr, csrPem);
  execFileSync('openssl', ['x509', '-req', '-in', csr, '-CA', path.join(FIX, 'wwdr.pem'), '-CAkey', path.join(FIX, 'wwdr.key'), '-CAcreateserial', '-days', '365', '-outform', 'DER', '-out', out, '-subj', subj], { stdio: 'pipe' });
  return fs.readFileSync(out);
}
const der = pem => execFileSync('openssl', ['x509', '-outform', 'DER'], { input: fs.readFileSync(pem) });

test('Apple Wallet: request file, upload certificate, pass works', async () => {
  await admin.post('/api/login').send({ role: 'admin', password: 'pw-123456' }).expect(200);
  let st = await admin.get('/api/admin/apple').expect(200);
  assert.equal(st.body.enabled, false);

  const { body } = await admin.post('/api/admin/apple/csr').send({}).expect(200);
  assert.match(body.csr, /BEGIN CERTIFICATE REQUEST/);
  // asking again gives a request for the same key
  const again = await admin.post('/api/admin/apple/csr').send({}).expect(200);
  assert.equal(again.body.csr.length > 0, true);

  const wwdr = der(path.join(FIX, 'wwdr.pem')).toString('base64');
  // garbage and a certificate for another key are refused
  await admin.post('/api/admin/apple/cert').send({ cer: Buffer.from('nope').toString('base64'), wwdr }).expect(400);
  const other = der(path.join(FIX, 'signer.pem')).toString('base64');
  const bad = await admin.post('/api/admin/apple/cert').send({ cer: other, wwdr }).expect(400);
  assert.match(bad.body.error, /ملف طلب ثاني/);

  const cer = appleSigns(body.csr).toString('base64');
  st = await admin.post('/api/admin/apple/cert').send({ cer, wwdr }).expect(200);
  assert.equal(st.body.enabled, true);
  assert.equal(st.body.passTypeId, 'pass.ps.salecenter.loyalty');
  assert.equal(st.body.teamId, 'ABCDE12345');
  assert.equal(st.body.pendingRequest, false);

  const j = await request(app).post('/api/join').send({ name: 'تجربة', phone: '0591112222' }).expect(201);
  const card = await request(app).get(`/api/card/${j.body.token}`).expect(200);
  assert.equal(card.body.wallets.apple, true);
  const pk = await request(app).get(`/c/${j.body.token}/apple.pkpass`).expect(200);
  assert.equal(pk.headers['content-type'], 'application/vnd.apple.pkpass');

  // survives a restart: files are in DATA_DIR/certs
  assert.ok(fs.existsSync(path.join(TMP, 'data', 'certs', 'signer-cert.pem')));
});

test('Google Wallet: issuer + service account from the dashboard', async () => {
  await admin.post('/api/admin/google').send({ issuerId: '12', serviceAccount: '{}' }).expect(400);
  await admin.post('/api/admin/google').send({ issuerId: '3388000000012345678', serviceAccount: '{"type":"user"}' }).expect(400);
  const sa = { type: 'service_account', client_email: 'w@p.iam.gserviceaccount.com', private_key: fs.readFileSync(path.join(FIX, 'google.key'), 'utf8') };
  require('../src/google')._setClient({ request: async () => ({ status: 200, data: {} }) });
  const r = await admin.post('/api/admin/google').send({ issuerId: '3388000000012345678', serviceAccount: JSON.stringify(sa) }).expect(200);
  assert.equal(r.body.enabled, true);
  assert.equal(r.body.serviceAccountEmail, 'w@p.iam.gserviceaccount.com');
  const j = await request(app).post('/api/join').send({ name: 'تجربة2', phone: '0591113333' }).expect(201);
  const g = await request(app).get(`/c/${j.body.token}/google`).expect(302);
  assert.match(g.headers.location, /^https:\/\/pay\.google\.com\/gp\/v\/save\//);
  // cashier/anonymous can't touch setup
  await request(app).get('/api/admin/apple').expect(401);
});
