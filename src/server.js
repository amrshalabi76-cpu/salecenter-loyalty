'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');
const QRCode = require('qrcode');

const config = require('./config');
const appleSetup = require('./apple-setup');
const googleSetup = require('./google-setup');
appleSetup.load();
googleSetup.load();
const hosted = require('./hosted');
hosted.load();
if (require('./settings').get('publicUrl')) config.publicUrl = require('./settings').get('publicUrl');
const db = require('./db');
const settings = require('./settings');
const core = require('./core');
const images = require('./images');
const apple = require('./apple');
const google = require('./google');
const wallet = require('./wallet');
const staffAccounts = require('./staff');
const adminPassword = require('./admin-password');
const ratings = require('./ratings');
const webpush = require('./webpush');
const storeLink = require('./store-link');
const referrals = require('./referrals');
const home = require('./home');
appleSetup.setOnChange(() => apple.close());
googleSetup.setOnChange(() => { google.resetClient(); google.syncClass().catch(e => console.warn('[google] class sync failed', e.message)); });

const PUB = path.join(config.root, 'public');
const app = express();
if (config.trustProxy) app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com'],
      imgSrc: ["'self'", 'data:', 'blob:'],
      connectSrc: ["'self'"],
      frameAncestors: ["'none'"],
      upgradeInsecureRequests: config.publicUrl.startsWith('https://') ? [] : null,
    },
  },
  crossOriginEmbedderPolicy: false,
  strictTransportSecurity: config.publicUrl.startsWith('https://'),
}));
app.use(cookieParser());

// ---------- helpers ----------
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
// Pages name their scripts and styles by content (?v=hash), so a new release never runs with a browser's cached old script.
const assetVersion = new Map();
const versioned = html => html.replace(/(\/static\/([\w.-]+\.(?:js|css)))(?:\?v=\w+)?(?=")/g, (m, url, file) => {
  if (!assetVersion.has(file)) {
    const full = path.join(PUB, file);
    assetVersion.set(file, fs.existsSync(full) ? crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex').slice(0, 10) : '');
  }
  return assetVersion.get(file) ? `${url}?v=${assetVersion.get(file)}` : m;
});
const escHtml = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const page = f => {
  const html = versioned(fs.readFileSync(path.join(PUB, f), 'utf8'));
  return (req, res) => res.set('Cache-Control', 'no-cache').type('html').send(html);
};
const limiter = (max, windowMin = 15) => rateLimit({ windowMs: windowMin * 60e3, limit: max, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'محاولات كثيرة، جرّب بعد شوي' } });

function publicCustomer(c, s = settings.getAll()) {
  return {
    name: c.name, code: c.code, stamps: c.stamps, required: s.stampsRequired,
    rewardsAvailable: c.rewards_available, rewardsRedeemed: c.rewards_redeemed,
    rewardTitle: s.rewardTitle, rewardDescription: settings.fill(s.rewardDescription, s, c),
    promo: settings.fill(s.promoText, s, c), terms: settings.fill(s.terms, s, c),
    programName: s.programName, storeName: s.storeName,
    contact: { phone: s.phone, whatsapp: s.whatsapp, website: s.website, instagram: s.instagram, address: s.address },
    wallets: { apple: config.apple.enabled || hosted.enabled(), google: config.google.enabled },
  };
}
function staffCustomer(c) {
  return {
    id: c.id, name: c.name, phone: c.phone, code: c.code, nfc: c.nfc, stamps: c.stamps,
    rewards_available: c.rewards_available, total_stamps: c.total_stamps, rewards_redeemed: c.rewards_redeemed,
    notes: c.notes, wallet_apple: !!c.wallet_apple, wallet_google: !!c.wallet_google,
    created_at: c.created_at, last_visit: c.last_visit, token: c.token,
    home_branch: c.home_branch, home_branch_name: settings.branchName(c.home_branch),
    card_url: `${config.publicUrl}/c/${c.token}`,
  };
}

// ---------- staff sessions ----------
const SESSION_HOURS = { admin: 12, cashier: 16 };
function createSession(req, res, role, name, branch = '', staffId = null) {
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO staff_sessions(token, role, name, expires_at, branch, staff_id) VALUES (?,?,?,?,?,?)').run(token, role, name, Date.now() + SESSION_HOURS[role] * 3600e3, branch, staffId);
  db.prepare('DELETE FROM staff_sessions WHERE expires_at < ?').run(Date.now());
  res.cookie('sid', token, { httpOnly: true, sameSite: 'strict', secure: req.secure, maxAge: SESSION_HOURS[role] * 3600e3, path: '/' });
}
function session(req) {
  const t = req.cookies && req.cookies.sid;
  if (!t) return null;
  const s = db.prepare('SELECT * FROM staff_sessions WHERE token=?').get(t);
  if (!s || s.expires_at < Date.now()) return null;
  if (s.staff_id && !staffAccounts.isActive(s.staff_id)) return null; // employee disabled or deleted
  return s;
}
const requireRole = (...roles) => (req, res, next) => {
  const s = session(req);
  if (!s || !roles.includes(s.role)) return res.status(401).json({ error: 'سجّل دخول أول' });
  // Only accept JSON for state-changing staff requests (blocks cross-site form posts).
  if (!['GET', 'HEAD'].includes(req.method) && !req.is('application/json')) return res.status(415).json({ error: 'JSON only' });
  req.staff = s;
  next();
};

const json = express.json({ limit: '200kb' });

// Customers' cards, their images and passes, and the API stay out of search engines.
// robots.txt must not block these paths: a crawler has to be able to read this header to obey it.
app.use(['/c', '/j', '/api', '/wallet'], (req, res, next) => { res.set('X-Robots-Tag', 'noindex, nofollow'); next(); });

// ---------- static ----------
// Loyalty banners shown on the store (salecenter.ps), so other sites may load them.
app.use('/assets/store', express.static(path.join(config.root, 'assets', 'store'), {
  maxAge: '1d',
  setHeaders: (res) => res.set({ 'Cross-Origin-Resource-Policy': 'cross-origin', 'Access-Control-Allow-Origin': '*' }),
}));
app.use('/assets', express.static(path.join(config.root, 'assets'), { maxAge: '7d' }));
app.use('/static', express.static(PUB, { maxAge: '1h', index: false }));
app.get('/vendor/jsQR.js', (req, res) => res.sendFile(require.resolve('jsqr/dist/jsQR.js')));
app.get('/health', (req, res) => res.json({ ok: true, storeLink: storeLink.health() }));

// ---------- images (used by Google Wallet + web card) ----------
// strip = Google's hero shape (1032x336). apple-strip = the shape iPhone shows on a store card (375x144); any wider
// image gets its sides cut off there. The extra side margin allows for small differences between iPhone models.
const STRIPS = { strip: { width: 1032, height: 336 }, 'apple-strip': { width: 1125, height: 432, pad: 0.07 } };
app.get('/img/:kind/:spec.png', wrap(async (req, res, next) => {
  if (!Object.hasOwn(STRIPS, req.params.kind)) return next();
  const m = String(req.params.spec).match(/^(\d{1,2})-(\d{1,2})-([01])$/);
  if (!m) return res.sendStatus(404);
  const required = Math.min(12, Math.max(2, +m[2]));
  const buf = await images.strip({ stamps: Math.min(+m[1], required), required, ready: m[3] === '1', ...STRIPS[req.params.kind] });
  res.set('Cache-Control', 'public, max-age=31536000, immutable').type('png').send(buf);
}));
app.get('/img/logo-square.png', wrap(async (req, res) => res.set('Cache-Control', 'public, max-age=86400').type('png').send(await images.icon(660))));
app.get('/img/icon-:size.png', wrap(async (req, res) => {
  const size = Math.min(1024, Math.max(16, parseInt(req.params.size, 10) || 192));
  res.set('Cache-Control', 'public, max-age=86400').type('png').send(await images.icon(size));
}));
app.get('/img/logo-wide.png', wrap(async (req, res) => res.set('Cache-Control', 'public, max-age=86400').type('png').send(await images.passLogo(1008))));

// ---------- Apple Wallet web service ----------
app.use('/wallet/apple', apple.router());

// ---------- public pages ----------
app.get('/', (req, res) => res.set('Cache-Control', 'no-cache').type('html').send(home.render()));
app.get('/robots.txt', (req, res) => res.type('text/plain').send(home.robots()));
app.get('/sitemap.xml', (req, res) => res.type('application/xml').send(home.sitemap()));
app.get('/join', page('join.html'));
// A customer's «ابعت لصاحبك» link: the sign-up page, with a WhatsApp preview that says who sent it.
const JOIN_HTML = versioned(fs.readFileSync(path.join(PUB, 'join.html'), 'utf8'));
app.get('/j/:code', limiter(300), (req, res) => {
  const inv = referrals.invite(req.params.code);
  if (!inv) return res.redirect('/join');
  const og = { title: `بطاقة سيل سنتر إلك من ${inv.name}`, description: 'سجّل من هون: ختم إلك وختم إله. ببلاش وبدون تطبيق.', image: `${config.publicUrl}/assets/friend.png`, url: `${config.publicUrl}/j/${req.params.code}`, type: 'website' };
  const tags = Object.entries(og).map(([k, v]) => `<meta property="og:${k}" content="${escHtml(v)}">`).join('\n');
  res.set('Cache-Control', 'no-cache').type('html').send(JOIN_HTML.replace(/<link rel="canonical"[^>]*>/, () => tags));
});
app.get('/api/invite/:code', limiter(300), (req, res) => {
  const inv = referrals.invite(req.params.code);
  if (!inv) return res.status(404).json({ error: 'الرابط مش شغّال' });
  res.set('Cache-Control', 'no-store').json(inv);
});
// Card page: link a per-customer manifest so "Add to Home Screen" opens this customer's card.
const CARD_HTML = versioned(fs.readFileSync(path.join(PUB, 'card.html'), 'utf8'));
app.get('/c/:token', (req, res) => {
  const t = String(req.params.token);
  if (!/^[A-Za-z0-9_-]{10,60}$/.test(t)) return res.status(404).send('Not found');
  res.set('Cache-Control', 'no-store').type('html')
    .send(CARD_HTML.replace('<link rel="icon"', `<link rel="manifest" href="/c/${t}/manifest.webmanifest">\n<link rel="icon"`));
});
app.get('/c/:token/manifest.webmanifest', (req, res) => {
  const t = String(req.params.token);
  if (!/^[A-Za-z0-9_-]{10,60}$/.test(t)) return res.sendStatus(404);
  res.type('application/manifest+json').send(JSON.stringify({
    name: 'Sale Center | بطاقتي', short_name: 'Sale Center', start_url: `/c/${t}`, scope: '/', id: `/c/${t}`,
    display: 'standalone', background_color: '#1E1F23', theme_color: '#1E1F23', dir: 'rtl', lang: 'ar',
    icons: [
      { src: '/img/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/img/icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/img/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  }));
});
app.get('/sw.js', (req, res) => {
  res.set({ 'Service-Worker-Allowed': '/', 'Cache-Control': 'no-cache' }).type('application/javascript').sendFile(path.join(PUB, 'sw.js'));
});
app.get('/api/push/key', (req, res) => res.json({ publicKey: webpush.publicKey() }));
app.get('/cashier', page('cashier.html'));
app.get('/admin', page('admin.html'));
app.post('/admin', (req, res) => res.redirect(303, '/admin')); // a form posted by the browser itself (old cached script): back to the page, body unread
app.get('/poster', page('poster.html'));
app.get('/manifest.webmanifest', (req, res) => res.type('application/manifest+json').send(JSON.stringify({
  name: 'Sale Center', short_name: 'Sale Center', start_url: '/cashier', display: 'standalone',
  background_color: '#1E1F23', theme_color: '#1E1F23', dir: 'rtl', lang: 'ar',
  icons: [{ src: '/img/icon-192.png', sizes: '192x192', type: 'image/png' }, { src: '/img/icon-512.png', sizes: '512x512', type: 'image/png' }],
})));

app.get('/api/program', (req, res) => {
  const s = settings.getAll();
  res.json({
    programName: s.programName, storeName: s.storeName, stampsRequired: s.stampsRequired,
    rewardTitle: s.rewardTitle, rewardDescription: settings.fill(s.rewardDescription, s, null),
    signupBonus: s.signupBonus, minPurchase: s.minPurchase, rewardMinPurchase: s.rewardMinPurchase, terms: settings.fill(s.terms, s, null),
    joinUrl: `${config.publicUrl}/join`,
  });
});

app.get('/api/branches', (req, res) => {
  res.json({ branches: (settings.get('branches') || []).map(b => ({ id: b.id, name: b.name })) });
});

app.post('/api/join', limiter(20), json, (req, res) => {
  const { name, phone, branch, ref } = req.body || {};
  const { customer, existing } = referrals.join({ name, phone, branch: String(branch || '') }, ref);
  if (existing) return res.status(409).json({ error: 'هاد الرقم مسجّل عنا من قبل. اطلب من الكاشير يبعتلك رابط بطاقتك على واتساب.', code: 'EXISTS' });
  res.status(201).json({ token: customer.token, cardUrl: `/c/${customer.token}` });
});

const cardLimiter = limiter(300);
function cardCustomer(req, res) {
  const c = core.byToken(req.params.token);
  if (!c) { res.status(404).json({ error: 'البطاقة مش موجودة' }); return null; }
  return c;
}
app.get('/api/card/:token', cardLimiter, (req, res) => {
  const c = cardCustomer(req, res); if (!c) return;
  res.set('Cache-Control', 'no-store').json({ ...publicCustomer(c), pendingRating: ratings.pending(c.id), referral: referrals.forCard(c), pushEnabled: webpush.hasSub(c.id) });
});
app.post('/api/card/:token/push', limiter(30), json, (req, res) => {
  const c = cardCustomer(req, res); if (!c) return;
  webpush.subscribe(c.id, (req.body || {}).subscription, req.get('user-agent'));
  res.status(201).json({ ok: true });
});
app.delete('/api/card/:token/push', limiter(30), json, (req, res) => {
  const c = cardCustomer(req, res); if (!c) return;
  webpush.unsubscribe(c.id, (req.body || {}).endpoint);
  res.json({ ok: true });
});
app.post('/api/card/:token/rating', limiter(30), json, (req, res) => {
  const c = cardCustomer(req, res); if (!c) return;
  const { eventId, stars, comment } = req.body || {};
  res.json(ratings.submit(c.id, { eventId, stars, comment }));
});
app.post('/api/card/:token/rating/comment', limiter(30), json, (req, res) => {
  const c = cardCustomer(req, res); if (!c) return;
  const { eventId, comment } = req.body || {};
  ratings.addComment(c.id, eventId, comment);
  res.json({ ok: true });
});
app.get('/c/:token/qr.svg', cardLimiter, wrap(async (req, res) => {
  const c = cardCustomer(req, res); if (!c) return;
  const svg = await QRCode.toString(c.code, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#1E1F23', light: '#FFFFFF' } });
  res.set('Cache-Control', 'no-store').type('image/svg+xml').send(svg);
}));
app.get('/c/:token/strip.png', cardLimiter, wrap(async (req, res) => {
  const c = cardCustomer(req, res); if (!c) return;
  const s = settings.getAll();
  const buf = await images.strip({ stamps: c.stamps, required: s.stampsRequired, ready: c.rewards_available > 0, width: 1125, height: 432 });
  res.set('Cache-Control', 'no-store').type('png').send(buf);
}));
app.get('/c/:token/apple.pkpass', cardLimiter, wrap(async (req, res) => {
  const c = cardCustomer(req, res); if (!c) return;
  let buf;
  if (!config.apple.enabled && hosted.enabled()) {
    let p;
    try { p = await hosted.open(c); } catch { return res.redirect(`/c/${c.token}?walletErr=1`); }
    if (p.url) return res.set('Cache-Control', 'no-store').redirect(p.url);
    buf = p.pkpass;
  } else buf = await apple.buildPass(c);
  res.set({ 'Content-Type': 'application/vnd.apple.pkpass', 'Content-Disposition': 'attachment; filename="salecenter.pkpass"', 'Cache-Control': 'no-store' }).send(buf);
}));
app.get('/c/:token/google', cardLimiter, (req, res) => {
  const c = cardCustomer(req, res); if (!c) return;
  const url = google.saveUrl(c);
  if (!url) return res.status(503).json({ error: 'Google Wallet غير مفعّل بعد' });
  res.redirect(url);
});

// ---------- auth ----------
const loginLimiter = limiter(10);
app.post('/api/login', loginLimiter, json, (req, res) => {
  const { role, password, pin, name } = req.body || {};
  if (role === 'admin') {
    if (!adminPassword.isSet()) return res.status(503).json({ error: 'ADMIN_PASSWORD مش معرّف بالسيرفر' });
    if (!adminPassword.check(password)) return res.status(401).json({ error: 'كلمة السر غلط' });
    createSession(req, res, 'admin', 'المدير');
    return res.json({ role: 'admin' });
  }
  if (role === 'cashier' && (req.body || {}).staffId) {
    const emp = staffAccounts.login(req.body.staffId, pin);
    if (!emp) return res.status(401).json({ error: 'الرمز غلط' });
    const branches = settings.get('branches') || [];
    let branch = emp.branch || String(req.body.branch || '');
    if (branches.length === 1) branch = branches[0].id;
    if (!branches.some(b => b.id === branch)) return res.status(400).json({ error: 'اختار الفرع' });
    createSession(req, res, 'cashier', emp.name, branch, emp.id);
    return res.json({ role: 'cashier', branch, name: emp.name });
  }
  if (role === 'cashier') {
    if (staffAccounts.count() > 0) return res.status(400).json({ error: 'اختار اسمك من القائمة' });
    if (!settings.get('cashierPinHash')) return res.status(503).json({ error: 'المدير لازم يحدد رمز الكاشير من لوحة التحكم أول' });
    const branches = settings.get('branches') || [];
    let branch = String((req.body || {}).branch || '');
    if (branches.length === 1) branch = branches[0].id;
    if (!branches.some(b => b.id === branch)) return res.status(400).json({ error: 'اختار الفرع' });
    if (!settings.checkPin(pin)) return res.status(401).json({ error: 'الرمز غلط' });
    createSession(req, res, 'cashier', core.cleanName(name) || 'كاشير', branch);
    return res.json({ role: 'cashier', branch });
  }
  res.status(400).json({ error: 'طلب غير صحيح' });
});
app.post('/api/logout', (req, res) => {
  const t = req.cookies && req.cookies.sid;
  if (t) db.prepare('DELETE FROM staff_sessions WHERE token=?').run(t);
  res.clearCookie('sid', { path: '/' }).json({ ok: true });
});
app.get('/api/staff-list', (req, res) => res.json({ staff: staffAccounts.activeList() }));
app.get('/api/me', (req, res) => {
  const s = session(req);
  res.json(s ? { role: s.role, name: s.name, branch: s.branch, branchName: settings.branchName(s.branch) } : { role: null });
});

// ---------- cashier ----------
const staff = express.Router();
staff.use(requireRole('cashier', 'admin'), json);

staff.get('/config', (req, res) => {
  const s = settings.getAll();
  res.json({ stampsRequired: s.stampsRequired, rewardTitle: s.rewardTitle, minPurchase: s.minPurchase, rewardMinPurchase: s.rewardMinPurchase, undoMinutes: s.undoMinutes, staff: req.staff.name, role: req.staff.role, branch: req.staff.branch, branchName: settings.branchName(req.staff.branch, s) || (req.staff.role === 'admin' ? 'الإدارة' : '') });
});
staff.get('/lookup', (req, res) => {
  const q = String(req.query.q || '');
  const c = core.findByScan(q);
  if (c) return res.json({ customer: staffCustomer(c), history: core.history(c.id, 8) });
  const list = q.trim().length >= 2 ? core.search(q, 10).map(staffCustomer) : [];
  res.status(list.length ? 200 : 404).json({ customer: null, matches: list, error: list.length ? undefined : 'ما لقينا زبون بهاد الكود' });
});
staff.post('/stamp', (req, res) => {
  const { customerId, amount, count, force } = req.body || {};
  const r = referrals.stamp(Number(customerId), { staff: req.staff.name, branch: req.staff.branch, amount, count, force: !!force && req.staff.role === 'admin' });
  res.json({ customer: staffCustomer(r.customer), eventId: r.eventId, completed: r.completed });
});
staff.post('/redeem', (req, res) => {
  const r = core.redeem(Number((req.body || {}).customerId), { staff: req.staff.name, branch: req.staff.branch });
  res.json({ customer: staffCustomer(r.customer), eventId: r.eventId });
});
staff.post('/undo', (req, res) => {
  const r = referrals.undo(Number((req.body || {}).eventId), { staff: req.staff.name, branch: req.staff.branch, admin: req.staff.role === 'admin' });
  res.json({ customer: staffCustomer(r.customer) });
});
staff.post('/link-nfc', (req, res) => {
  const { customerId, nfc } = req.body || {};
  const c = core.updateProfile(Number(customerId), { nfc });
  res.json({ customer: staffCustomer(c) });
});
staff.post('/register', (req, res) => {
  const { name, phone } = req.body || {};
  const { customer, existing } = core.join({ name, phone, branch: req.staff.branch, staff: req.staff.name });
  res.status(existing ? 200 : 201).json({ customer: staffCustomer(customer), existing });
});
staff.get('/recent', (req, res) => {
  const since = new Date(Date.now() - 24 * 3600e3).toISOString();
  res.json({ events: core.recentEvents({ limit: 30, since, branch: req.staff.branch || undefined }) });
});
app.use('/api/cashier', staff);

// ---------- admin ----------
const admin = express.Router();
admin.use(requireRole('admin'), json);

admin.get('/status', (req, res) => {
  res.json({
    storeLink: storeLink.health(),
    giftAlerts: storeLink.giftAlerts(),
    publicUrl: config.publicUrl,
    apple: { enabled: config.apple.enabled, passTypeId: config.apple.passTypeId, https: config.publicUrl.startsWith('https://') },
    google: { enabled: config.google.enabled, issuerId: config.google.issuerId, classId: config.google.enabled ? google.classId() : null },
    hosted: { active: hosted.enabled() && !config.apple.enabled, ...hosted.counts() },
    appleDevices: db.prepare('SELECT COUNT(*) n FROM apple_devices').get().n,
  });
});
admin.get('/settings', (req, res) => res.json(settings.publicView()));
admin.put('/settings', wrap(async (req, res) => {
  const before = settings.getAll();
  const next = settings.update(req.body || {});
  if (next.stampsRequired !== before.stampsRequired) core.resettleAll();
  if (next.publicUrl !== before.publicUrl) config.publicUrl = next.publicUrl || (process.env.PUBLIC_URL || config.publicUrl).replace(/\/+$/, '');
  core.logEvent(null, 'settings', { staff: req.staff.name, note: Object.keys(req.body || {}).filter(k => k !== 'cashierPin').join(', ') });
  const walletKeys = ['programName', 'storeName', 'stampsRequired', 'rewardTitle', 'rewardDescription', 'nearbyMessage', 'rewardReadyMessage', 'promoText', 'terms', 'phone', 'whatsapp', 'website', 'instagram', 'address', 'branches', 'minPurchase', 'rewardMinPurchase', 'publicUrl'];
  const changed = walletKeys.some(k => JSON.stringify(before[k]) !== JSON.stringify(next[k]));
  const walletResult = changed ? await wallet.refreshAll() : null;
  res.json({ settings: settings.publicView(next), walletRefreshed: changed, walletResult });
}));
admin.post('/password', limiter(10), (req, res) => {
  const { current, next } = req.body || {};
  adminPassword.change(current, next, req.staff.token);
  res.json({ ok: true });
});
admin.get('/stats', (req, res) => res.json({ ...core.stats(), staff: staffAccounts.stats(), ratings: ratings.summary(), pushCustomers: webpush.count() }));
admin.get('/ratings', (req, res) => res.json({
  summary: ratings.summary(),
  ratings: ratings.list({ low: req.query.low === '1', branch: req.query.branch || undefined, limit: Number(req.query.limit) || 100 }),
}));
admin.patch('/ratings/:id', (req, res) => { ratings.setHandled(req.params.id, !!(req.body || {}).handled); res.json({ ok: true }); });
admin.get('/staff', (req, res) => res.json({ staff: staffAccounts.list() }));
admin.post('/staff', (req, res) => res.status(201).json({ staff: staffAccounts.create(req.body || {}) }));
admin.patch('/staff/:id', (req, res) => res.json({ staff: staffAccounts.update(Number(req.params.id), req.body || {}) }));
admin.delete('/staff/:id', (req, res) => { staffAccounts.remove(Number(req.params.id)); res.json({ ok: true }); });
admin.get('/customers', (req, res) => {
  const limit = Math.min(200, Number(req.query.limit) || 50);
  const offset = Math.max(0, Number(req.query.offset) || 0);
  const total = db.prepare('SELECT COUNT(*) n FROM customers').get().n;
  res.json({ total, customers: core.search(req.query.q, limit, offset).map(staffCustomer) });
});
admin.get('/customers/:id', (req, res) => {
  const c = core.byId(Number(req.params.id));
  if (!c) return res.status(404).json({ error: 'مش موجود' });
  res.json({ customer: staffCustomer(c), history: core.history(c.id, 100), referral: referrals.ofCustomer(c.id) });
});
admin.patch('/customers/:id', (req, res) => {
  const { name, phone, nfc, notes } = req.body || {};
  res.json({ customer: staffCustomer(core.updateProfile(Number(req.params.id), { name, phone, nfc, notes })) });
});
admin.post('/customers/:id/adjust', (req, res) => {
  const { stamps, rewards_available, note } = req.body || {};
  res.json({ customer: staffCustomer(core.adjust(Number(req.params.id), { stamps, rewards_available, note, staff: req.staff.name }).customer) });
});
admin.delete('/customers/:id', (req, res) => { core.remove(Number(req.params.id)); res.json({ ok: true }); });
admin.get('/events', (req, res) => {
  const s = settings.getAll();
  const events = core.recentEvents({ limit: Math.min(500, Number(req.query.limit) || 200), type: req.query.type || undefined, branch: req.query.branch || undefined });
  res.json({ events: events.map(e => ({ ...e, branch_name: settings.branchName(e.branch, s) })) });
});
admin.post('/promo', wrap(async (req, res) => {
  const text = String((req.body || {}).text || '').trim().slice(0, 500);
  if (!text) return res.status(400).json({ error: 'اكتب نص العرض' });
  settings.update({ promoText: text });
  core.logEvent(null, 'promo', { staff: req.staff.name, note: text });
  // A broadcast goes to everyone at once, so fill {placeholders} with the program values (no per-customer data).
  const s = settings.getAll();
  const result = await wallet.refreshAll({ promo: { header: s.storeName, body: settings.fill(text, s, null) } });
  res.json({ ok: true, result });
}));
admin.get('/referrals', (req, res) => res.json(referrals.report()));
admin.get('/export.csv', (req, res) => {
  const s = settings.getAll();
  const rows = db.prepare('SELECT name, phone, code, stamps, rewards_available, total_stamps, rewards_redeemed, home_branch, created_at, last_visit FROM customers ORDER BY id').all()
    .map(r => ({ ...r, home_branch: settings.branchName(r.home_branch, s) }));
  const esc = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const head = ['الاسم', 'الجوال', 'الكود', 'الأختام', 'هدايا جاهزة', 'مجموع الأختام', 'هدايا مستلمة', 'فرع التسجيل', 'تاريخ التسجيل', 'آخر زيارة'];
  const csv = '﻿' + [head.map(esc).join(','), ...rows.map(r => Object.values(r).map(esc).join(','))].join('\r\n');
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="customers.csv"' }).send(csv);
});
admin.get('/join-qr.svg', wrap(async (req, res) => {
  const b = String(req.query.b || '').replace(/[^a-z0-9_-]/gi, '');
  const svg = await QRCode.toString(`${config.publicUrl}/join${b ? `?b=${b}` : ''}`, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#1E1F23', light: '#FFFFFF' } });
  res.type('image/svg+xml').send(svg);
}));
admin.get('/apple', (req, res) => res.json(appleSetup.status()));
admin.post('/apple/csr', (req, res) => res.json({ csr: appleSetup.createCsr() }));
admin.post('/apple/cert', express.json({ limit: '1mb' }), wrap(async (req, res) => {
  const { cer, wwdr } = req.body || {};
  if (!cer) return res.status(400).json({ error: 'اختار ملف pass.cer' });
  const st = await appleSetup.installCert(Buffer.from(String(cer), 'base64'), wwdr ? Buffer.from(String(wwdr), 'base64') : null);
  res.json(st);
}));
admin.get('/hosted', wrap(async (req, res) => res.json(await hosted.status())));
admin.post('/hosted', wrap(async (req, res) => res.json(await hosted.save((req.body || {}).apiKey))));
admin.delete('/hosted', wrap(async (req, res) => { hosted.remove(); res.json(await hosted.status()); }));
admin.get('/store-link', (req, res) => res.json(storeLink.status()));
admin.get('/store-link/reach', limiter(30), wrap(async (req, res) => res.json(await storeLink.exclusive(storeLink.reach))));
admin.post('/store-link', limiter(10), wrap(async (req, res) => res.json(await storeLink.connect(req.body))));
admin.put('/store-link/mode', wrap(async (req, res) => res.json(await storeLink.setMode(String((req.body || {}).mode)))));
admin.put('/store-link/branches', (req, res) => res.json(storeLink.setBranches(req.body)));
admin.put('/store-link/gift-stamp', (req, res) => res.json(storeLink.setGiftStamp((req.body || {}).on === true)));
admin.post('/store-link/gifts/:id/seen', (req, res) => res.json(storeLink.giftSeen(req.params.id)));
admin.get('/gifts.csv', (req, res) => {
  const esc = v => `"${String(v ?? '').replace(/^[=+\-@\t]/, "'$&").replace(/"/g, '""')}"`;
  const head = ['رقم البيعة', 'التاريخ', 'الساعة', 'الفرع', 'الزبون', 'الجوال', 'المدفوع بعد الخصم', 'خصم الهدية', 'المصدر', 'ملاحظة'];
  const rows = storeLink.giftRows().map(r => [r.id, r.day, r.time, r.shop, r.customer, r.phone, r.amount, r.discount, 'نظام الولاء · أختام', r.low ? 'أقل من حد الهدية' : '']);
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="loyalty-gifts.csv"' }).send('﻿' + [head, ...rows].map(r => r.map(esc).join(',')).join('\r\n'));
});
admin.delete('/store-link', wrap(async (req, res) => res.json(await storeLink.disconnect())));
admin.get('/google', (req, res) => res.json(googleSetup.status()));
admin.post('/google', express.json({ limit: '1mb' }), (req, res) => res.json(googleSetup.save(req.body || {})));
admin.post('/wallet/sync', wrap(async (req, res) => res.json(await wallet.refreshAll())));
app.use('/api/admin', admin);

// ---------- errors ----------
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  const status = err.status || err.statusCode || 500;
  if (status >= 500) console.error(err);
  if (res.headersSent) return;
  const msg = status >= 500 && !(err instanceof core.AppError) ? 'صار خطأ بالسيرفر' : err.message;
  if (req.path.startsWith('/api') || req.path.startsWith('/c/') || req.path.startsWith('/wallet')) return res.status(status).json({ error: msg, code: err.code });
  res.status(status).send(msg);
});

module.exports = app;

if (require.main === module) {
  settings.addGiftMinimum();
  hosted.enqueueAll(); // cards whose design changed in this version, and anything left over; unchanged ones are skipped
  storeLink.start();
  app.listen(config.port, () => {
    console.log(`Sale Center loyalty running on :${config.port} (${config.publicUrl})`);
    console.log(`  Apple Wallet: ${config.apple.enabled ? 'ON' : hosted.enabled() ? 'ON (via WalletWallet)' : 'OFF (missing certificates)'}`);
    console.log(`  Google Wallet: ${config.google.enabled ? 'ON' : 'OFF (missing issuer / service account)'}`);
    if (!adminPassword.isSet()) console.warn('  ⚠ ADMIN_PASSWORD is not set: admin login disabled');
    google.syncClass().catch(e => console.warn('[google] class sync failed', e.message));
  });
}
