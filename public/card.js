'use strict';
(() => {
  const token = location.pathname.split('/')[2];
  const base = `/c/${token}`;
  const ua = navigator.userAgent;
  const isIOS = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isAndroid = /Android/.test(ua);
  let last = null;

  function show(d) {
    $('#loading').classList.add('hidden');
    $('#main').classList.remove('hidden');
    const ready = d.rewardsAvailable > 0;
    $('#count').textContent = `${d.stamps}/${d.required}`;
    renderDots($('#dots'), d.stamps, d.required, ready);
    $('#name').textContent = d.name;
    $('#reward').textContent = d.rewardTitle;
    const remaining = d.required - d.stamps;
    const st = $('#status');
    st.classList.toggle('ready', ready);
    st.textContent = ready
      ? (d.rewardsAvailable > 1 ? `🎁 عندك ${d.rewardsAvailable} هدايا جاهزة! اطلبها من الكاشير` : '🎁 هديتك جاهزة! اطلبها من الكاشير')
      : remaining === 1 ? 'باقيلك ختم واحد للهدية' : `باقيلك ${remaining} أختام للهدية`;
    $('#code').textContent = d.code;
    if (!last || last.code !== d.code) $('#qr').src = `${base}/qr.svg`;
    $('#promo').textContent = d.promo || '—';
    $('#how').textContent = `اعرض الكود للكاشير مع كل شراء. ${d.required} أختام = ${d.rewardTitle}.\n${d.rewardDescription || ''}`;
    $('#terms').textContent = d.terms || '';
    const c = d.contact || {};
    const links = [];
    if (c.phone) links.push(`<a href="tel:${esc(c.phone.replace(/[^\d+]/g, ''))}">اتصل</a>`);
    if (c.whatsapp) links.push(`<a href="https://wa.me/${esc(c.whatsapp.replace(/\D/g, '').replace(/^0/, '970'))}" rel="noopener">واتساب</a>`);
    if (c.website) links.push(`<a href="${esc(c.website)}" rel="noopener">الموقع</a>`);
    if (c.instagram) links.push(`<a href="${esc(c.instagram)}" rel="noopener">إنستغرام</a>`);
    $('#contact').innerHTML = links.join('');
    // wallet buttons
    const showApple = d.wallets.apple && !isAndroid;
    const showGoogle = d.wallets.google && !isIOS;
    $('#apple').classList.toggle('hidden', !showApple);
    $('#google').classList.toggle('hidden', !showGoogle);
    $('#apple').href = `${base}/apple.pkpass`;
    $('#google').href = `${base}/google`;
    $('#walletHint').classList.toggle('hidden', showApple || showGoogle);
    if (last && d.stamps > last.stamps) toast('انضافلك ختم جديد ✓');
    if (last && d.rewardsAvailable > last.rewardsAvailable) toast('🎁 مبروك! هديتك جاهزة', 'ok', 5000);
    last = d;
  }

  async function load() {
    try {
      show(await api(`/api/card/${encodeURIComponent(token)}`));
      localStorage.setItem('sc_card', token);
    } catch (e) {
      if (e.status === 404) {
        $('#loading').classList.add('hidden');
        $('#notfound').classList.remove('hidden');
        if (localStorage.getItem('sc_card') === token) localStorage.removeItem('sc_card');
      }
    }
  }
  load();
  if (new URLSearchParams(location.search).get('new')) {
    toast('أهلاً فيك! هاي بطاقتك 🎉', 'ok', 4000);
    history.replaceState(null, '', base);
  }
  setInterval(() => { if (document.visibilityState === 'visible') load(); }, 15000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') load(); });
})();
