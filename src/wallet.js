'use strict';
// Keeps Apple + Google wallet cards in sync with the database.
const db = require('./db');
const core = require('./core');
const settings = require('./settings');
const apple = require('./apple');
const google = require('./google');
const hosted = require('./hosted');
const webpush = require('./webpush');

const pending = new Map(); // customerId -> info (debounced per customer)
let timer = null;

function queue(c, info = {}) {
  const prev = pending.get(c.id) || {};
  pending.set(c.id, { completed: prev.completed || info.completed, type: info.type });
  if (!timer) timer = setTimeout(flush, 300);
}

async function flush() {
  timer = null;
  const jobs = [...pending.entries()];
  pending.clear();
  const s = settings.getAll();
  for (const [id, info] of jobs) {
    const c = core.byId(id);
    if (!c) continue;
    try {
      await apple.notify(c.serial);
    } catch (e) { console.warn('[wallet] apple', e.message); }
    const remaining = Math.max(0, s.stampsRequired - c.stamps);
    const stampText = `معك ${c.stamps} من ${s.stampsRequired} أختام${remaining ? `، باقيلك ${remaining} للهدية 🎁` : ''}. شكراً لزيارتك 🧡`;
    // Undo and manual changes clear the last message, so the back of the card never shows an old count.
    const friendText = `نزلك ختم من «جيب صاحبك» 🧡 معك ${c.stamps} من ${s.stampsRequired} أختام${remaining ? `، باقيلك ${remaining} للهدية 🎁` : ''}.`;
    const note = info.completed ? settings.fill(s.rewardReadyMessage, s, c)
      : info.type === 'stamp' ? `انضافلك ختم ✓ ${stampText}`
      : info.type === 'referral' ? friendText
      : info.type === 'redeem' ? 'استلمت هديتك 🎁 شكراً إلك!' : '';
    hosted.enqueue(c.serial, { note, urgent: true });
    try {
      // Home-screen card (Web Push)
      if (info.completed) await webpush.toCustomer(c, 'هديتك جاهزة! 🎁', settings.fill(s.rewardReadyMessage, s, c));
      else if (info.type === 'stamp') await webpush.toCustomer(c, 'انضافلك ختم ✓', stampText);
      else if (info.type === 'referral') await webpush.toCustomer(c, 'ختم إلك وختم لصاحبك ✓', friendText);
      else if (info.type === 'redeem') await webpush.toCustomer(c, 'استلمت هديتك 🎁', 'شكراً إلك! بلّش جمّع أختام من جديد 🧡');
    } catch (e) { console.warn('[wallet] webpush', e.message); }
    try {
      const notify = info.completed ? { header: 'هديتك جاهزة! 🎁', body: settings.fill(s.rewardReadyMessage, s, c) } : null;
      await google.updateObject(c, { notify });
    } catch (e) { console.warn('[wallet] google', e.message); }
  }
}

core.bus.on('changed', (c, info) => queue(c, info));
core.bus.on('deleted', c => { google.expireObject(c).catch(() => { }); apple.notify(c.serial).catch(() => { }); hosted.enqueue(c.serial, { urgent: true }); });

// Settings changed: every card must be regenerated.
async function refreshAll({ promo } = {}) {
  db.prepare(`UPDATE customers SET updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')`).run();
  const result = { apple: null, google: null };
  try { result.apple = await apple.notifyAll(); } catch (e) { result.apple = { error: e.message }; }
  result.hosted = hosted.enqueueAll(promo ? { note: promo.body } : {});
  try {
    await google.syncClass();
    if (promo) result.google = await google.broadcast(promo.header, promo.body);
    // Update Google objects in the background (only those that saved the card).
    const ids = db.prepare('SELECT id FROM customers WHERE wallet_google=1').all();
    (async () => { for (const { id } of ids) { const c = core.byId(id); if (c) await google.updateObject(c).catch(() => { }); } })();
  } catch (e) { result.google = { error: e.message }; }
  if (promo) { try { result.webpush = await webpush.toAll(promo.header, promo.body); } catch (e) { result.webpush = { error: e.message }; } }
  return result;
}

module.exports = { refreshAll, flush };
