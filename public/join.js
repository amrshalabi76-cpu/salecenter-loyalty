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

  // Opened from a friend's «ابعت لصاحبك» link.
  const ref = (location.pathname.match(/^\/j\/([a-z0-9]{8})$/) || [])[1] || '';
  if (ref) {
    try {
      const v = await api(`/api/invite/${ref}`);
      $('#from').textContent = `إلك من ${v.name}`;
      $('#from').hidden = false;
      $('#title').textContent = 'ختم إلك وختم إله';
      $('#perk2').textContent = `بعد ${v.minPurchase > 0 ? `أول فاتورة بـ ${v.minPurchase} ₪ أو أكثر` : 'أول فاتورة'}، بينزل ختم زيادة إلك وختم لـ ${v.name}`;
      $('#hint').hidden = false;
    } catch { /* the plain sign-up page */ }
  }

  $('#form').addEventListener('submit', async e => {
    e.preventDefault();
    $('#err').textContent = '';
    const btn = $('#submit');
    btn.disabled = true;
    try {
      const branch = new URLSearchParams(location.search).get('b') || '';
      const r = await api('/api/join', { method: 'POST', body: { name: $('#name').value, phone: $('#phone').value, branch, ref } });
      localStorage.setItem('sc_card', r.token);
      location.href = r.cardUrl + '?new=1';
    } catch (err) {
      $('#err').textContent = err.message;
      btn.disabled = false;
    }
  });
})();
