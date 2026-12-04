'use strict';
(async () => {
  $('#print').addEventListener('click', () => window.print());
  $('#qr').src = '/api/admin/join-qr.svg';
  $('#qr').onerror = () => { location.href = '/admin'; };
  try {
    const p = await api('/api/program');
    $('#offer').textContent = `كل شراء = ختم · ${p.stampsRequired} أختام = ${p.rewardTitle}`;
  } catch { /* defaults */ }
})();
