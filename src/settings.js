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
  rewardDescription: 'خصم 50 ₪ {giftOn} بعد ما تكمّل 6 أختام.',

  // Earning rules
  minPurchase: 100,             // minimum invoice (₪) for one stamp, 0 = any purchase
  rewardMinPurchase: 200,       // minimum invoice (₪, before the discount) to use the gift on, 0 = any purchase
  stampsPerVisit: 1,
  maxStampsPerDay: 1,           // anti-abuse: how many stamps one customer can get per day (0 = no limit)
  signupBonus: 1,               // stamps given on joining
  // «جيب صاحبك»: one stamp for the customer and one for the friend
  referralOn: true,
  referralMinPurchase: 200,     // the friend's first invoice (₪) that gives the two stamps, 0 = any purchase
  referralMaxPerMonth: 5,       // friends one customer gets a stamp for in a month, 0 = no limit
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

  // Each branch: id (stable, used in records), name, optional lat/lng for the "nearby" lock-screen notification.
  branches: [
    { id: 'b1', name: 'الفرع الأول', lat: null, lng: null, radius: 150 },
    { id: 'b2', name: 'الفرع الثاني', lat: null, lng: null, radius: 150 },
  ],

  publicUrl: '',                // overrides PUBLIC_URL (e.g. after moving to the real domain)
  cashierPinHash: '',           // set from admin; empty = cashier login disabled until set
};

const PUBLIC_KEYS = Object.keys(DEFAULTS).filter(k => k !== 'cashierPinHash');

function getAll() {
  const out = { ...DEFAULTS };
  for (const row of db.prepare('SELECT key, value FROM settings').all()) {
    try { out[row.key] = JSON.parse(row.value); } catch { /* ignore */ }
  }
  // Older versions stored branches without ids / names.
  if (Array.isArray(out.branches)) out.branches = out.branches.map((b, i) => ({ id: b.id || `b${i + 1}`, name: b.name || `فرع ${i + 1}`, lat: b.lat ?? null, lng: b.lng ?? null, radius: b.radius || 150, address: b.address || '', phone: b.phone || '', whatsapp: b.whatsapp || '', hours: b.hours || '', reviewUrl: b.reviewUrl || '' }));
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
      case 'rewardMinPurchase': case 'referralMinPurchase':
      case 'minPurchase': next[k] = num(v, 0, 100000, cur[k]); break;
      case 'stampsPerVisit': next[k] = Math.round(num(v, 1, 5, cur[k])); break;
      case 'maxStampsPerDay': next[k] = Math.round(num(v, 0, 20, cur[k])); break;
      case 'referralOn': next[k] = v === true || v === 'true'; break;
      case 'referralMaxPerMonth': next[k] = Math.round(num(v, 0, 1000, cur[k])); break;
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
      {
        const used = new Set();
        next[k] = v.slice(0, 10).map((b, i) => {
          let id = String(b.id || '').replace(/[^a-z0-9_-]/gi, '').slice(0, 20);
          if (!id || used.has(id)) { let n = i + 1; while (used.has(`b${n}`)) n++; id = `b${n}`; }
          used.add(id);
          let lat = num(b.lat, -90, 90, null, 7), lng = num(b.lng, -180, 180, null, 7);
          if (lat === null || lng === null || (lat === 0 && lng === 0)) { lat = null; lng = null; }
          return { id, name: str(b.name, 60) || `فرع ${i + 1}`, lat, lng, radius: Math.round(num(b.radius, 20, 1000, 150)), address: str(b.address, 120), phone: str(b.phone, 30), whatsapp: str(b.whatsapp, 30), hours: str(b.hours, 120), reviewUrl: /^https:\/\/\S+$/.test(str(b.reviewUrl, 300)) ? str(b.reviewUrl, 300) : '' };
        });
        if (!next[k].length) throw Object.assign(new Error('لازم يكون في فرع واحد على الأقل'), { status: 400 });
        break;
      }
      case 'publicUrl': {
        const u = str(v, 200).replace(/\/+$/, '');
        if (u && !/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(u)) throw Object.assign(new Error('الرابط لازم يكون مثل https://loyalty.salecenter.ps'), { status: 400 });
        next[k] = u.toLowerCase();
        break;
      }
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

// Which invoices the gift can be used on, in the customer's words.
const giftOn = s => (s.rewardMinPurchase > 0 ? `على أي فاتورة بقيمة ${s.rewardMinPurchase} ₪ أو أكثر (قبل الخصم)` : 'على أي فاتورة');
// Descriptions saved before the gift had a minimum said «any invoice». Runs once; true when a text changed.
function addGiftMinimum() {
  if (db.prepare("SELECT 1 FROM settings WHERE key='giftMinimumAdded'").get()) return false;
  const old = get('rewardDescription');
  db.prepare("INSERT INTO settings(key, value) VALUES ('giftMinimumAdded', 'true')").run();
  update({ rewardDescription: old.replace('على أي فاتورة', '{giftOn}') });
  return true;
}

// Fill {placeholders} for a customer.
function fill(template, s, c, extra = {}) {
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
    branch: extra.branch || s.storeName,
    giftOn: giftOn(s),
    rule: (s.minPurchase > 0 ? `ختم واحد لكل فاتورة بقيمة ${s.minPurchase} ₪ أو أكثر.` : 'ختم واحد لكل فاتورة.')
      + (s.rewardMinPurchase > 0 ? ` الهدية بتنفع على فاتورة بقيمة ${s.rewardMinPurchase} ₪ أو أكثر قبل الخصم، من البيعة اللي بعد اكتمال الأختام.` : ''),
  };
  return String(template || '').replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}

function publicView(s = getAll()) {
  const o = {};
  for (const k of PUBLIC_KEYS) o[k] = s[k];
  o.cashierPinSet = !!s.cashierPinHash;
  return o;
}

const geoBranches = (s = getAll()) => (s.branches || []).filter(b => Number.isFinite(b.lat) && Number.isFinite(b.lng));
const branchName = (id, s = getAll()) => { const b = (s.branches || []).find(x => x.id === id); return b ? b.name : (id ? id : ''); };

module.exports = { geoBranches, branchName, DEFAULTS, getAll, get, update, checkPin, giftOn, addGiftMinimum, fill, publicView };
