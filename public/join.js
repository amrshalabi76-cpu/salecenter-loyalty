'use strict';
(async () => {
  const saved = localStorage.getItem('sc_card');
  if (saved) {
    $('#existing').hidden = false;
    $('#openCard').href = `/c/${saved}`;
  }
  try {
    const p = await api('/api/program');
    $('#title').textContent = p.programName;
    $('#sub').textContent = `${p.stampsRequired} أختام = ${p.rewardTitle}`;
    $('#perk2').textContent = p.minPurchase > 0 ? `ختم على كل فاتورة بقيمة ${p.minPurchase} ₪ أو أكثر` : 'ختم على كل فاتورة';
    $('#perk3').textContent = `كمّل ${p.stampsRequired} أختام وخذ ${p.rewardTitle}${p.rewardMinPurchase > 0 ? ` على فاتورة ${p.rewardMinPurchase} ₪ أو أكثر` : ''}`;
    $('#terms').textContent = p.terms;
    renderDots($('#dots'), Math.min(p.signupBonus || 0, p.stampsRequired), p.stampsRequired, false);
    if (p.signupBonus > 0) $('#submit').textContent = `احصل على بطاقتي + ${p.signupBonus === 1 ? 'ختم هدية' : p.signupBonus + ' أختام هدية'}`;
  } catch { /* keep defaults */ }

  $('#form').addEventListener('submit', async e => {
    e.preventDefault();
    $('#err').textContent = '';
    const btn = $('#submit');
    btn.disabled = true;
    try {
      const branch = new URLSearchParams(location.search).get('b') || '';
      const r = await api('/api/join', { method: 'POST', body: { name: $('#name').value, phone: $('#phone').value, branch } });
      localStorage.setItem('sc_card', r.token);
      location.href = r.cardUrl + '?new=1';
    } catch (err) {
      $('#err').textContent = err.message;
      btn.disabled = false;
    }
  });
})();
