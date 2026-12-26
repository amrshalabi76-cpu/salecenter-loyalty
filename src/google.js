'use strict';
// Google Wallet: loyalty class/object, "Add to Google Wallet" link, live updates and notifications.
const jwt = require('jsonwebtoken');
const { GoogleAuth } = require('google-auth-library');
const config = require('./config');
const db = require('./db');
const settings = require('./settings');

const G = config.google;
const classId = () => `${G.issuerId}.${G.classSuffix}`;
const objectId = c => `${G.issuerId}.c_${c.serial.replace(/[^A-Za-z0-9]/g, '')}`;

let client = null, override = null;
async function http() {
  if (override) return override;
  if (!client) {
    const auth = new GoogleAuth({ credentials: G.serviceAccount, scopes: ['https://www.googleapis.com/auth/wallet_object.issuer'] });
    client = await auth.getClient();
  }
  return client;
}
async function api(method, path, data) {
  const cl = await http();
  try {
    const res = await cl.request({ url: `${G.apiBase}${path}`, method, data });
    return { status: res.status, data: res.data };
  } catch (e) {
    const status = e.response ? e.response.status : 0;
    return { status, error: e.response ? JSON.stringify(e.response.data).slice(0, 500) : e.message };
  }
}

const img = (uri, desc) => ({ sourceUri: { uri }, contentDescription: { defaultValue: { language: 'ar', value: desc } } });
const L = v => ({ defaultValue: { language: 'ar', value: String(v) } });

function classBody(s = settings.getAll()) {
  const body = {
    id: classId(),
    issuerName: s.storeName,
    programName: s.programName,
    localizedIssuerName: L(s.storeName),
    localizedProgramName: L(s.programName),
    programLogo: img(`${config.publicUrl}/img/logo-square.png`, 'Sale Center'),
    wideProgramLogo: img(`${config.publicUrl}/img/logo-wide.png`, 'Sale Center'),
    hexBackgroundColor: '#1E1F23',
    reviewStatus: 'UNDER_REVIEW',
    countryCode: 'PS',
    multipleDevicesAndHoldersAllowedStatus: 'ONE_USER_ALL_DEVICES',
    accountNameLabel: 'الاسم',
    accountIdLabel: 'رقم البطاقة',
    rewardsTierLabel: 'الهدية',
    rewardsTier: s.rewardTitle,
    localizedRewardsTier: L(s.rewardTitle),
    textModulesData: [
      { id: 'how', header: 'كيف بتشتغل البطاقة', body: `اعرض الكود للكاشير مع كل شراء. ${s.stampsRequired} أختام = ${s.rewardTitle} ${settings.giftOn(s)}.` },
      { id: 'terms', header: 'الشروط', body: settings.fill(s.terms, s, null) || ' ' },
    ],
  };
  const branches = settings.geoBranches(s).slice(0, 10);
  if (branches.length) body.merchantLocations = branches.map(b => ({ latitude: b.lat, longitude: b.lng }));
  const links = [];
  if (s.website) links.push({ uri: s.website, description: 'الموقع', id: 'web' });
  if (s.phone) links.push({ uri: `tel:${s.phone.replace(/[^\d+]/g, '')}`, description: 'اتصل فينا', id: 'tel' });
  if (s.whatsapp) links.push({ uri: `https://wa.me/${s.whatsapp.replace(/\D/g, '').replace(/^0/, '970')}`, description: 'واتساب', id: 'wa' });
  if (links.length) body.linksModuleData = { uris: links };
  return body;
}

function objectBody(c, s = settings.getAll()) {
  const ready = c.rewards_available > 0;
  const remaining = Math.max(0, s.stampsRequired - c.stamps);
  return {
    id: objectId(c),
    classId: classId(),
    state: 'ACTIVE',
    accountId: c.code,
    accountName: c.name,
    loyaltyPoints: { label: 'الأختام', localizedLabel: L('الأختام'), balance: { string: `${c.stamps}/${s.stampsRequired}` } },
    secondaryLoyaltyPoints: { label: 'هدايا جاهزة', localizedLabel: L('هدايا جاهزة'), balance: { int: c.rewards_available } },
    barcode: { type: 'QR_CODE', value: c.code, alternateText: c.code },
    heroImage: img(`${config.publicUrl}/img/strip/${c.stamps}-${s.stampsRequired}-${ready ? 1 : 0}.png`, `${c.stamps} من ${s.stampsRequired} أختام`),
    hexBackgroundColor: '#1E1F23',
    textModulesData: [
      { id: 'status', header: 'الحالة', body: ready ? `🎁 هديتك جاهزة: ${s.rewardTitle}` : `باقيلك ${remaining} ${remaining === 1 ? 'ختم' : 'أختام'} للهدية (${s.rewardTitle})` },
      { id: 'promo', header: 'آخر العروض', body: settings.fill(s.promoText, s, c) || ' ' },
    ],
    linksModuleData: { uris: [
      { uri: `${config.publicUrl}/c/${c.token}#rate`, description: '⭐ قيّم آخر زيارة', id: 'rate' },
      { uri: `${config.publicUrl}/c/${c.token}`, description: 'بطاقتك على الويب', id: 'card' },
    ] },
  };
}

// "Add to Google Wallet" link. The object is embedded so it is created on save.
function saveUrl(c) {
  if (!G.enabled) return null;
  const token = jwt.sign({
    iss: G.serviceAccount.client_email,
    aud: 'google',
    typ: 'savetowallet',
    origins: [config.publicUrl],
    payload: { loyaltyObjects: [objectBody(c)] },
  }, G.serviceAccount.private_key, { algorithm: 'RS256' });
  return `https://pay.google.com/gp/v/save/${token}`;
}

async function syncClass() {
  if (!G.enabled) return { skipped: true };
  const body = classBody();
  const got = await api('GET', `/loyaltyClass/${classId()}`);
  if (got.status === 404) return api('POST', '/loyaltyClass', body);
  if (got.status === 200) return api('PUT', `/loyaltyClass/${classId()}`, { ...got.data, ...body });
  console.warn('[google] class check failed', got.status, got.error);
  return got;
}

// Push the customer's new state; returns false if they never saved the card.
async function updateObject(c, { notify } = {}) {
  if (!G.enabled) return { skipped: true };
  const body = objectBody(c);
  const res = await api('PATCH', `/loyaltyObject/${body.id}`, body);
  if (res.status === 404) return { saved: false };
  if (res.status >= 300) { console.warn('[google] update failed', res.status, res.error); return { error: res.status }; }
  if (!c.wallet_google) db.prepare('UPDATE customers SET wallet_google=1 WHERE id=?').run(c.id);
  if (notify) await addObjectMessage(c, notify.header, notify.body);
  return { saved: true };
}

async function addObjectMessage(c, header, body) {
  if (!G.enabled) return { skipped: true };
  return api('POST', `/loyaltyObject/${objectId(c)}/addMessage`, {
    message: { id: `m${Date.now()}`, header, body, messageType: 'TEXT_AND_NOTIFY' },
  });
}

// Broadcast to every holder (Google limits notifications to a few per day per pass).
async function broadcast(header, body) {
  if (!G.enabled) return { skipped: true };
  return api('POST', `/loyaltyClass/${classId()}/addMessage`, {
    message: { id: `b${Date.now()}`, header, body, messageType: 'TEXT_AND_NOTIFY' },
  });
}

async function expireObject(c) {
  if (!G.enabled) return;
  await api('PATCH', `/loyaltyObject/${objectId(c)}`, { state: 'INACTIVE' });
}

module.exports = { _setClient: c => { override = c; }, resetClient: () => { client = null; }, classBody, objectBody, saveUrl, syncClass, updateObject, addObjectMessage, broadcast, expireObject, classId, objectId };
