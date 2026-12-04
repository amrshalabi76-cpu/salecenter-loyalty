'use strict';
(async () => {
  $('#print').addEventListener('click', () => window.print());
  const params = new URLSearchParams(location.search);
  const setQr = b => {
    $('#qr').src = `/api/admin/join-qr.svg${b ? `?b=${encodeURIComponent(b)}` : ''}`;
    const opt = $(`#branchSel option[value="${CSS.escape(b || '')}"]`);
    $('#branchNote').textContent = b && opt ? opt.textContent : '';
  };
  $('#qr').onerror = () => { location.href = '/admin'; };
  try {
    const [p, br] = await Promise.all([api('/api/program'), api('/api/branches')]);
    $('#offer').textContent = `كل شراء = ختم · ${p.stampsRequired} أختام = ${p.rewardTitle}`;
    $('#branchSel').innerHTML = br.branches.map(b => `<option value="${esc(b.id)}">بوستر ${esc(b.name)}</option>`).join('');
    $('#branchSel').classList.toggle('hidden', br.branches.length < 2);
    const b = params.get('b') || (br.branches[0] && br.branches[0].id) || '';
    $('#branchSel').value = b;
    setQr(b);
    $('#branchSel').addEventListener('change', e => { history.replaceState(null, '', `?b=${e.target.value}`); setQr(e.target.value); });
  } catch { setQr(params.get('b')); }
})();
