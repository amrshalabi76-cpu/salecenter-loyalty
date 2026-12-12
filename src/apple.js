'use strict';
// Apple Wallet: .pkpass generation, the PassKit web service, and APNs update pushes.
const http2 = require('http2');
const express = require('express');
const { PKPass } = require('passkit-generator');
const config = require('./config');
const db = require('./db');
const settings = require('./settings');
const core = require('./core');
const images = require('./images');

const A = config.apple;

function fields(c, s) {
  const ready = c.rewards_available > 0;
  const remaining = Math.max(0, s.stampsRequired - c.stamps);
  const status = ready
    ? (c.rewards_available > 1 ? `🎁 عندك ${c.rewards_available} هدايا جاهزة` : '🎁 هديتك جاهزة!')
    : remaining === 1 ? 'باقيلك ختم واحد للهدية' : `باقيلك ${remaining} أختام للهدية`;
  const contact = [
    s.phone && `هاتف: ${s.phone}`,
    s.whatsapp && `واتساب: ${s.whatsapp}`,
    s.address && `العنوان: ${s.address}`,
    s.website, s.instagram,
  ].filter(Boolean).join('\n');
  return {
    headerFields: [{ key: 'stamps', label: 'الأختام', value: `${c.stamps}/${s.stampsRequired}`, textAlignment: 'PKTextAlignmentRight' }],
    secondaryFields: [
      { key: 'name', label: 'الاسم', value: c.name, textAlignment: 'PKTextAlignmentRight' },
      { key: 'reward', label: 'الهدية', value: s.rewardTitle, textAlignment: 'PKTextAlignmentLeft' },
    ],
    auxiliaryFields: [
      { key: 'status', label: 'الحالة', value: status, changeMessage: '%@', textAlignment: 'PKTextAlignmentRight' },
    ],
    backFields: [
      { key: 'promo', label: 'آخر العروض', value: settings.fill(s.promoText, s, c) || ' ', changeMessage: '%@' },
      { key: 'how', label: 'كيف بتشتغل البطاقة', value: `اعرض الكود للكاشير مع كل شراء. ${s.stampsRequired} أختام = ${s.rewardTitle}.\n${settings.fill(s.rewardDescription, s, c)}` },
      { key: 'progress', label: 'رصيدك', value: `أختام البطاقة الحالية: ${c.stamps}/${s.stampsRequired}\nهدايا جاهزة: ${c.rewards_available}\nهدايا استلمتها: ${c.rewards_redeemed}` },
      { key: 'code', label: 'رقم البطاقة', value: c.code },
      ...(contact ? [{ key: 'contact', label: 'تواصل معنا', value: contact }] : []),
      { key: 'rate', label: 'قيّم زيارتك', value: `${config.publicUrl}/c/${c.token}#rate`, attributedValue: `<a href="${config.publicUrl}/c/${c.token}#rate">⭐ قيّم آخر زيارة</a>` },
      { key: 'card', label: 'بطاقتك على الويب', value: `${config.publicUrl}/c/${c.token}`, attributedValue: `<a href="${config.publicUrl}/c/${c.token}">افتح البطاقة</a>` },
      { key: 'terms', label: 'الشروط', value: settings.fill(s.terms, s, c) || ' ' },
    ],
  };
}

function passJson(c, s = settings.getAll()) {
  const ready = c.rewards_available > 0;
  const json = {
    formatVersion: 1,
    passTypeIdentifier: A.passTypeId || 'pass.example.loyalty',
    teamIdentifier: A.teamId || 'TEAMID0000',
    serialNumber: c.serial,
    organizationName: s.storeName,
    description: s.programName,
    backgroundColor: 'rgb(30, 31, 35)',
    foregroundColor: 'rgb(255, 255, 255)',
    labelColor: 'rgb(244, 140, 6)',
    sharingProhibited: true,
    storeCard: fields(c, s),
    barcodes: [{ format: 'PKBarcodeFormatQR', message: c.code, messageEncoding: 'iso-8859-1', altText: c.code }],
  };
  if (config.publicUrl.startsWith('https://') || process.env.APPLE_ALLOW_HTTP === '1') {
    json.webServiceURL = `${config.publicUrl}/wallet/apple`;
    json.authenticationToken = c.token;
  }
  const locs = settings.geoBranches(s).slice(0, 10);
  if (locs.length) {
    json.locations = locs.map(b => ({
      latitude: b.lat, longitude: b.lng,
      relevantText: settings.fill(ready ? s.rewardReadyMessage : s.nearbyMessage, s, c, { branch: b.name }),
    }));
    json.maxDistance = Math.max(...locs.map(b => b.radius || 150));
  }
  return json;
}

async function buildPass(c) {
  if (!A.enabled) throw new core.AppError('Apple Wallet غير مفعّل بعد (ناقص شهادات Apple)', 503);
  const s = settings.getAll();
  const ready = c.rewards_available > 0;
  const [st1, st2, st3, ic1, ic2, ic3, lg1, lg2, lg3] = await Promise.all([
    images.strip({ stamps: c.stamps, required: s.stampsRequired, ready, width: 375, height: 144 }),
    images.strip({ stamps: c.stamps, required: s.stampsRequired, ready, width: 750, height: 288 }),
    images.strip({ stamps: c.stamps, required: s.stampsRequired, ready, width: 1125, height: 432 }),
    images.icon(29), images.icon(58), images.icon(87),
    images.passLogo(160), images.passLogo(320), images.passLogo(480),
  ]);
  const pass = new PKPass({
    'pass.json': Buffer.from(JSON.stringify(passJson(c, s))),
    'strip.png': st1, 'strip@2x.png': st2, 'strip@3x.png': st3,
    'icon.png': ic1, 'icon@2x.png': ic2, 'icon@3x.png': ic3,
    'logo.png': lg1, 'logo@2x.png': lg2, 'logo@3x.png': lg3,
  }, {
    wwdr: A.wwdr, signerCert: A.signerCert, signerKey: A.signerKey, signerKeyPassphrase: A.signerKeyPassphrase,
  });
  return pass.getAsBuffer();
}

// ---------------- APNs ----------------
let apns = null;
function apnsSession() {
  if (apns && !apns.closed && !apns.destroyed) return apns;
  apns = http2.connect(A.apnsHost, { cert: A.signerCert, key: A.signerKey, passphrase: A.signerKeyPassphrase });
  apns.on('error', err => { console.warn('[apns] session error', err.message); apns = null; });
  apns.on('goaway', () => { apns = null; });
  apns.setTimeout(10 * 60e3, () => { try { apns.close(); } catch { } apns = null; });
  return apns;
}
function pushToken(token) {
  return new Promise(resolve => {
    let sess;
    try { sess = apnsSession(); } catch (e) { return resolve({ ok: false, error: e.message }); }
    const req = sess.request({ ':method': 'POST', ':path': `/3/device/${token}`, 'apns-topic': A.passTypeId, 'content-type': 'application/json' });
    let status = 0, body = '';
    req.setTimeout(15000, () => { req.close(); resolve({ ok: false, error: 'timeout' }); });
    req.on('response', h => { status = h[':status']; });
    req.on('data', d => { body += d; });
    req.on('end', () => resolve({ ok: status === 200, status, body }));
    req.on('error', e => resolve({ ok: false, error: e.message }));
    req.end('{}');
  });
}

// Tell every device holding this pass to fetch the new version.
async function notify(serial) {
  if (!A.enabled) return { sent: 0 };
  const rows = db.prepare(`SELECT d.device_id, d.push_token FROM apple_registrations r JOIN apple_devices d ON d.device_id = r.device_id WHERE r.serial = ?`).all(serial);
  let sent = 0;
  for (const r of rows) {
    const res = await pushToken(r.push_token);
    if (res.ok) sent++;
    else if (res.status === 410 || (res.status === 400 && /BadDeviceToken/.test(res.body))) {
      db.prepare('DELETE FROM apple_registrations WHERE device_id=?').run(r.device_id);
      db.prepare('DELETE FROM apple_devices WHERE device_id=?').run(r.device_id);
    } else console.warn('[apns] push failed', res.status || '', res.error || res.body);
  }
  return { sent, devices: rows.length };
}

async function notifyAll() {
  if (!A.enabled) return { sent: 0 };
  const tokens = db.prepare('SELECT DISTINCT push_token FROM apple_devices d JOIN apple_registrations r ON r.device_id = d.device_id').all();
  let sent = 0;
  for (const t of tokens) if ((await pushToken(t.push_token)).ok) sent++;
  return { sent, devices: tokens.length };
}

// ---------------- Web service (https://developer.apple.com/documentation/walletpasses/adding_a_web_service_to_update_passes) ----------------
const updatedTag = iso => String(Date.parse(iso));

function router() {
  const r = express.Router();
  r.use(express.json({ limit: '100kb' }));

  const auth = (req, res, next) => {
    const h = req.get('authorization') || '';
    const m = h.match(/^ApplePass\s+(.+)$/i);
    const c = m && core.bySerial(req.params.serial);
    if (!c || c.token !== m[1].trim() || req.params.passTypeId !== A.passTypeId) return res.sendStatus(401);
    req.customer = c;
    next();
  };

  // Register a device to receive push notifications for a pass
  r.post('/v1/devices/:deviceId/registrations/:passTypeId/:serial', auth, (req, res) => {
    const pushTok = req.body && req.body.pushToken;
    if (!pushTok || !/^[A-Za-z0-9]{16,200}$/.test(pushTok)) return res.sendStatus(400);
    const devId = String(req.params.deviceId).slice(0, 200);
    db.prepare('INSERT INTO apple_devices(device_id, push_token) VALUES (?,?) ON CONFLICT(device_id) DO UPDATE SET push_token=excluded.push_token').run(devId, pushTok);
    const exists = db.prepare('SELECT 1 FROM apple_registrations WHERE device_id=? AND serial=?').get(devId, req.customer.serial);
    if (exists) return res.sendStatus(200);
    db.prepare('INSERT INTO apple_registrations(device_id, serial) VALUES (?,?)').run(devId, req.customer.serial);
    db.prepare('UPDATE customers SET wallet_apple=1 WHERE id=?').run(req.customer.id);
    res.sendStatus(201);
  });

  // Serial numbers of passes updated since a tag
  r.get('/v1/devices/:deviceId/registrations/:passTypeId', (req, res) => {
    if (req.params.passTypeId !== A.passTypeId) return res.sendStatus(404);
    const since = Number(req.query.passesUpdatedSince || 0);
    const rows = db.prepare('SELECT c.serial, c.updated_at FROM apple_registrations r JOIN customers c ON c.serial = r.serial WHERE r.device_id = ?').all(req.params.deviceId);
    if (!rows.length) return res.sendStatus(404);
    const changed = rows.filter(x => Date.parse(x.updated_at) > since);
    if (!changed.length) return res.sendStatus(204);
    const last = Math.max(...rows.map(x => Date.parse(x.updated_at)));
    res.json({ serialNumbers: changed.map(x => x.serial), lastUpdated: String(last) });
  });

  // Unregister
  r.delete('/v1/devices/:deviceId/registrations/:passTypeId/:serial', auth, (req, res) => {
    db.prepare('DELETE FROM apple_registrations WHERE device_id=? AND serial=?').run(req.params.deviceId, req.customer.serial);
    if (!db.prepare('SELECT 1 FROM apple_registrations WHERE device_id=?').get(req.params.deviceId))
      db.prepare('DELETE FROM apple_devices WHERE device_id=?').run(req.params.deviceId);
    if (!db.prepare('SELECT 1 FROM apple_registrations WHERE serial=?').get(req.customer.serial))
      db.prepare('UPDATE customers SET wallet_apple=0 WHERE id=?').run(req.customer.id);
    res.sendStatus(200);
  });

  // Latest version of a pass
  r.get('/v1/passes/:passTypeId/:serial', auth, async (req, res, next) => {
    try {
      const c = req.customer;
      // Always serve the current pass (second-precision If-Modified-Since could hide fast consecutive updates).
      const lm = new Date(Date.parse(c.updated_at));
      const buf = await buildPass(c);
      res.set({ 'Content-Type': 'application/vnd.apple.pkpass', 'Last-Modified': lm.toUTCString(), 'Cache-Control': 'no-cache' });
      res.send(buf);
    } catch (e) { next(e); }
  });

  r.post('/v1/log', (req, res) => {
    const logs = (req.body && req.body.logs) || [];
    const ins = db.prepare('INSERT INTO apple_log(message) VALUES (?)');
    for (const l of logs.slice(0, 50)) { ins.run(String(l).slice(0, 1000)); console.warn('[wallet log]', String(l).slice(0, 300)); }
    db.prepare('DELETE FROM apple_log WHERE id NOT IN (SELECT id FROM apple_log ORDER BY id DESC LIMIT 500)').run();
    res.sendStatus(200);
  });

  return r;
}

function close() { if (apns) { try { apns.close(); } catch { } apns = null; } }

module.exports = { close, buildPass, passJson, notify, notifyAll, router, updatedTag };
