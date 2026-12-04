'use strict';
// Program settings, editable from the admin dashboard.
const crypto = require('crypto');
const db = require('./db');

const DEFAULTS = {
  programName: 'بطاقة ولاء سيل سنتر',
  storeName: 'Sale Center | سيل سنتر',

  // Reward
  stampsRequired: 6,
  rewardTitle: 'خصم 50 ₪',
  rewardValue: 50,
  rewardDescription: 'خصم 50 ₪ على أي فاتورة بعد ما تكمّل 6 أختام.',

  // Earning rules
  minPurchase: 100,             // minimum invoice (₪) for one stamp, 0 = any purchase
  stampsPerVisit: 1,
  maxStampsPerDay: 1,           // anti-abuse: how many stamps one customer can get per day (0 = no limit)
  signupBonus: 1,               // stamps given on joining
  undoMinutes: 10,              // cashier can undo a stamp/redeem within N minutes

  // Wallet texts
  nearbyMessage: 'قريب منّا؟ معك {stamps} من {required} أختام، باقيلك {remaining} للهدية 🎁',
  rewardReadyMessage: 'هديتك جاهزة! {reward} بانتظارك بالمحل 🎁',
  promoText: 'أهلاً فيك ببرنامج ولاء سيل سنتر! جمّع {required} أختام وخذ {reward} 🎁',
  terms: '{rule} الهدية لا تستبدل نقداً. يحق للمحل تعديل البرنامج.',
  phone: '',
  whatsapp: '',
  website: 'https://salecenter.ps',
  instagram: '',
  address: '',

  branches: [
    // { name: 'الفرع الرئيسي', lat: 31.9038, lng: 35.2034, radius: 150 }
  ],

  cashierPinHash: '',           // set from admin; empty = cashier login disabled until set
};

const PUBLIC_KEYS = Object.keys(DEFAULTS).filter(k => k !== 'cashierPinHash');

function getAll() {
  const out = { ...DEFAULTS };
  for (const row of db.prepare('SELECT key, value FROM settings').all()) {
    try { out[row.key] = JSON.parse(row.value); } catch { /* ignore */ }
  }
  return out;
}

function get(key) {
  return getAll()[key];
}

const num = (v, min, max, def, decimals = 2) => {
  if (v === '' || v === null || v === undefined) return def;
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  const f = 10 ** decimals;
  return Math.min(max, Math.max(min, Math.round(n * f) / f));
};
const str = (v, max = 500) => String(v ?? '').slice(0, max).trim();

// Validate + save a partial update. Returns the full new settings.
function update(patch) {
  const cur = getAll();
  const next = { ...cur };
  for (const [k, v] of Object.entries(patch || {})) {
    switch (k) {
      case 'stampsRequired': next[k] = Math.round(num(v, 2, 12, cur[k])); break;
      case 'rewardValue': next[k] = num(v, 0, 100000, cur[k]); break;
      case 'minPurchase': next[k] = num(v, 0, 100000, cur[k]); break;
      case 'stampsPerVisit': next[k] = Math.round(num(v, 1, 5, cur[k])); break;
      case 'maxStampsPerDay': next[k] = Math.round(num(v, 0, 20, cur[k])); break;
      case 'signupBonus': next[k] = Math.round(num(v, 0, 5, cur[k])); break;
      case 'undoMinutes': next[k] = Math.round(num(v, 0, 1440, cur[k])); break;
      case 'programName': case 'storeName': case 'rewardTitle':
        next[k] = str(v, 60) || cur[k]; break;
      case 'rewardDescription': case 'nearbyMessage': case 'rewardReadyMessage':
      case 'promoText': case 'terms':
        next[k] = str(v, 1000); break;
      case 'phone': case 'whatsapp': case 'website': case 'instagram': case 'address':
        next[k] = str(v, 200); break;
      case 'branches':
        if (!Array.isArray(v)) break;
        next[k] = v.slice(0, 10).map(b => ({
          name: str(b.name, 60),
          lat: num(b.lat, -90, 90, NaN, 7),
          lng: num(b.lng, -180, 180, NaN, 7),
          radius: Math.round(num(b.radius, 20, 1000, 150)),
        })).filter(b => Number.isFinite(b.lat) && Number.isFinite(b.lng) && !(b.lat === 0 && b.lng === 0));
        break;
      case 'cashierPin': {
        const pin = String(v || '').replace(/\D/g, '');
        if (pin.length < 4 || pin.length > 8) throw Object.assign(new Error('رمز الكاشير لازم يكون 4-8 أرقام'), { status: 400 });
        next.cashierPinHash = hashPin(pin);
        break;
      }
      default: break; // unknown keys are ignored
    }
  }
  const save = db.prepare('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  db.transaction(() => {
    for (const k of Object.keys(next)) {
      if (JSON.stringify(next[k]) !== JSON.stringify(cur[k])) save.run(k, JSON.stringify(next[k]));
    }
  })();
  return next;
}

function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  const h = crypto.scryptSync(pin, salt, 32).toString('hex');
  return `${salt}:${h}`;
}
function checkPin(pin) {
  const stored = get('cashierPinHash');
  if (!stored) return false;
  const [salt, h] = stored.split(':');
  const test = crypto.scryptSync(String(pin || ''), salt, 32);
  return crypto.timingSafeEqual(test, Buffer.from(h, 'hex'));
}

// Fill {placeholders} for a customer.
function fill(template, s, c) {
  const required = s.stampsRequired;
  const stamps = c ? c.stamps : 0;
  const vars = {
    stamps, required,
    remaining: Math.max(0, required - stamps),
    reward: s.rewardTitle,
    rewardValue: s.rewardValue,
    name: c ? c.name : '',
    minPurchase: s.minPurchase,
    rewards: c ? c.rewards_available : 0,
    rule: s.minPurchase > 0 ? `ختم واحد لكل فاتورة بقيمة ${s.minPurchase} ₪ أو أكثر.` : 'ختم واحد لكل فاتورة.',
  };
  return String(template || '').replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}

function publicView(s = getAll()) {
  const o = {};
  for (const k of PUBLIC_KEYS) o[k] = s[k];
  o.cashierPinSet = !!s.cashierPinHash;
  return o;
}

module.exports = { DEFAULTS, getAll, get, update, checkPin, fill, publicView };
