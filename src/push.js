'use strict';
// Push notifications to the mobile app through the Expo push service.
const config = require('./config');
const db = require('./db');

const isExpoToken = t => /^Expo(nent)?PushToken\[[^\]]+\]$/.test(String(t || ''));

async function send(messages) {
  let sent = 0;
  for (let i = 0; i < messages.length; i += 100) {
    const batch = messages.slice(i, i + 100);
    try {
      const res = await fetch(config.app.expoPushUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json', Accept: 'application/json',
          ...(config.app.expoAccessToken ? { Authorization: `Bearer ${config.app.expoAccessToken}` } : {}),
        },
        body: JSON.stringify(batch),
        signal: AbortSignal.timeout(20000),
      });
      const out = await res.json().catch(() => ({}));
      (out.data || []).forEach((r, j) => {
        if (r.status === 'ok') sent++;
        else if (r.details && r.details.error === 'DeviceNotRegistered') {
          db.prepare('UPDATE app_sessions SET push_token=NULL WHERE push_token=?').run(batch[j].to);
        }
      });
    } catch (e) { console.warn('[push] failed', e.message); }
  }
  return { sent, total: messages.length };
}

function tokensFor(customerId) {
  return [...new Set(db.prepare('SELECT push_token FROM app_sessions WHERE customer_id=? AND push_token IS NOT NULL').all(customerId).map(r => r.push_token))];
}

function toCustomer(customerId, title, body, data = {}) {
  const tokens = tokensFor(customerId);
  if (!tokens.length) return Promise.resolve({ sent: 0, total: 0 });
  return send(tokens.map(to => ({ to, title, body, data, sound: 'default', channelId: 'default' })));
}

function toAll(title, body, data = {}) {
  const tokens = [...new Set(db.prepare('SELECT push_token FROM app_sessions WHERE push_token IS NOT NULL').all().map(r => r.push_token))];
  return send(tokens.map(to => ({ to, title, body, data, sound: 'default', channelId: 'default' })));
}

module.exports = { send, toCustomer, toAll, isExpoToken };
