'use strict';
// Sends login codes through the WhatsApp Business Cloud API (an approved "authentication" template).
const config = require('./config');

const W = config.whatsapp;

// 059/056 are Palestinian (+970), other 05x numbers are Israeli (+972).
function intl(phone) {
  const local = String(phone).replace(/^0/, '');
  return (/^5[69]/.test(local) ? '970' : '972') + local;
}

async function sendOtp(phone, code) {
  if (!W.enabled) {
    if (config.app.otpDev) { console.log(`[otp:dev] ${phone} -> ${code}`); return { ok: true, dev: true }; }
    return { ok: false, error: 'WhatsApp is not configured' };
  }
  const body = {
    messaging_product: 'whatsapp',
    to: intl(phone),
    type: 'template',
    template: {
      name: W.template,
      language: { code: W.lang },
      components: [
        { type: 'body', parameters: [{ type: 'text', text: code }] },
        { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: code }] },
      ],
    },
  };
  try {
    const res = await fetch(`${W.apiBase}/${W.phoneNumberId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${W.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      const t = await res.text();
      console.warn('[whatsapp] send failed', res.status, t.slice(0, 300));
      return { ok: false, error: `WhatsApp ${res.status}` };
    }
    return { ok: true };
  } catch (e) {
    console.warn('[whatsapp] send error', e.message);
    return { ok: false, error: e.message };
  }
}

module.exports = { sendOtp, intl };
