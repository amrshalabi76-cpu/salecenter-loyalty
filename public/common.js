'use strict';
/* Shared helpers for all pages */
window.$ = (s, el = document) => el.querySelector(s);
window.$$ = (s, el = document) => [...el.querySelectorAll(s)];

window.api = async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  let data = null;
  try { data = await res.json(); } catch { /* not json */ }
  if (!res.ok) {
    const err = new Error((data && data.error) || `خطأ ${res.status}`);
    err.status = res.status; err.code = data && data.code; err.data = data;
    throw err;
  }
  return data;
};

let toastTimer;
window.toast = function toast(msg, kind = 'ok', ms = 2600) {
  let t = $('#toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; t.className = 'toast'; t.setAttribute('role', 'status'); t.setAttribute('aria-live', 'polite'); document.body.appendChild(t); }
  t.textContent = msg;
  t.className = `toast show ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
};

window.esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

window.GIFT_SVG = color => `<svg viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="10" width="18" height="11" rx="1.5"/><rect x="2" y="7" width="20" height="3.5" rx="1"/><path d="M12 7v14"/><path d="M12 7C9 3 5.5 5 8 7"/><path d="M12 7c3-4 6.5-2 4 0"/></svg>`;

// Render stamp dots into el
window.renderDots = function renderDots(el, stamps, required, ready) {
  const cols = required > 6 ? Math.ceil(required / 2) : required;
  el.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
  let html = '';
  for (let i = 0; i < required; i++) {
    const on = ready || i < stamps;
    const gift = i === required - 1;
    if (on) html += `<div class="dot on" aria-label="ختم">${gift ? GIFT_SVG('#1A1B1F') : '<img src="/assets/logo-stack-dark.png" alt="">'}</div>`;
    else html += `<div class="dot ${gift ? 'gift' : ''}" aria-label="فاضي">${gift ? GIFT_SVG('#F48C06') : ''}</div>`;
  }
  el.innerHTML = html;
};

window.fmtDate = iso => {
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleString('ar-PS-u-nu-latn', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
};
window.fmtDay = iso => iso ? new Date(iso).toLocaleDateString('ar-PS-u-nu-latn', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';

window.EVENT_LABEL = {
  join: 'سجّل', stamp: 'ختم', unstamp: 'تراجع عن ختم', redeem: 'استلم الهدية', unredeem: 'تراجع عن هدية',
  referral: 'ختم جيب صاحبك', unreferral: 'رجوع ختم جيب صاحبك',
  adjust: 'تعديل يدوي', unadjust: 'تراجع عن تعديل', promo: 'عرض جديد', settings: 'تعديل الإعدادات', delete: 'حذف زبون',
};
