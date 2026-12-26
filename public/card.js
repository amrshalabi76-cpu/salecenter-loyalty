'use strict';
(() => {
  const token = location.pathname.split('/')[2];
  const base = `/c/${token}`;
  const ua = navigator.userAgent;
  const isIOS = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isAndroid = /Android/.test(ua);
  let last = null;
  // ---------- home-screen card + push notifications ----------
  const standalone = window.navigator.standalone === true || (window.matchMedia && matchMedia('(display-mode: standalone)').matches);
  const inApp = /FBAN|FBAV|Instagram|WhatsApp|Line\/|Snapchat|TikTok/i.test(ua);
  const pushOK = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => { });
  function b64ToBytes(s) {
    const pad = '='.repeat((4 - s.length % 4) % 4);
    const raw = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(raw, ch => ch.charCodeAt(0));
  }
  function renderInstall(d) {
    const dismissed = localStorage.getItem('sc_install_x') === '1';
    const showInstall = isIOS && !standalone && !dismissed && !d.wallets.apple;
    $('#install').classList.toggle('hidden', !showInstall);
    $('#installSteps').classList.toggle('hidden', inApp);
    $('#installSafari').classList.toggle('hidden', !inApp);
    // Notifications: on iPhone only inside the installed icon; elsewhere wherever the browser supports push.
    const canAsk = pushOK && (!isIOS || standalone) && Notification.permission !== 'denied';
    const on = d.pushEnabled && pushOK && Notification.permission === 'granted';
    $('#notify').classList.toggle('hidden', !(canAsk || on));
    $('#notifyText').textContent = on ? '🔔 الإشعارات مفعّلة: بيوصلك إشعار مع كل ختم وبالعروض.' : '🔔 بدك يوصلك إشعار مع كل ختم، ولما تجهز هديتك، وبالعروض؟';
    $('#notifyBtn').classList.toggle('hidden', on);
  }
  $('#installX').addEventListener('click', () => { localStorage.setItem('sc_install_x', '1'); $('#install').classList.add('hidden'); });
  $('#notifyBtn').addEventListener('click', async () => {
    const btn = $('#notifyBtn'); btn.disabled = true;
    try {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') { toast('ما انسمح بالإشعارات. بتقدر تفعّلها من إعدادات الجوال.', 'bad', 5000); return; }
      const reg = await navigator.serviceWorker.ready;
      const { publicKey } = await api('/api/push/key');
      let sub = await reg.pushManager.getSubscription();
      if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(publicKey) });
      await api(`/api/card/${encodeURIComponent(token)}/push`, { method: 'POST', body: { subscription: sub.toJSON() } });
      toast('تم تفعيل الإشعارات 🔔');
      if (last) { last.pushEnabled = true; renderInstall(last); }
    } catch (err) { toast('ما زبط تفعيل الإشعارات. جرّب كمان مرة.', 'bad'); }
    finally { btn.disabled = false; }
  });
  let rating = null;      // pending rating { eventId, branchName }
  let rateStage = 'ask';  // ask | low | high | done
  const wantsRate = location.hash === '#rate';

  function renderRate(d) {
    const box = $('#rate');
    if (d.pendingRating && rateStage === 'ask') {
      rating = d.pendingRating;
      $('#rateTitle').textContent = rating.branchName ? `كيف كانت زيارتك لفرع ${rating.branchName}؟` : 'كيف كانت زيارتك اليوم؟';
      box.classList.remove('hidden');
    } else if (!d.pendingRating && rateStage === 'ask') {
      box.classList.add('hidden');
      if (wantsRate && !renderRate.told) { renderRate.told = true; toast('ما في زيارة جديدة للتقييم. بعد شرائك الجاي بتقدر تقيّم 🙏'); }
    }
    if (wantsRate && !box.classList.contains('hidden') && !renderRate.scrolled) { renderRate.scrolled = true; box.scrollIntoView({ behavior: 'smooth' }); }
  }
  function stage(s) {
    rateStage = s;
    ['Ask', 'Low', 'High', 'Done'].forEach(k => $('#rate' + k).classList.toggle('hidden', k.toLowerCase() !== s));
  }
  $$('#stars button').forEach(b => {
    b.addEventListener('mouseenter', () => $$('#stars button').forEach(x => x.classList.toggle('on', +x.dataset.v <= +b.dataset.v)));
    b.addEventListener('click', async () => {
      const v = +b.dataset.v;
      $$('#stars button').forEach(x => x.classList.toggle('on', +x.dataset.v <= v));
      try {
        const r = await api(`/api/card/${encodeURIComponent(token)}/rating`, { method: 'POST', body: { eventId: rating.eventId, stars: v } });
        if (v <= 3) { stage('low'); $('#rateComment').focus(); }
        else {
          stage('high');
          if (r.reviewUrl) { $('#rateGoogle').href = r.reviewUrl; $('#rateGoogle').classList.remove('hidden'); $('#rateHighText').textContent = 'إذا عندك دقيقة، تقييمك على Google بيساعد ناس ثانيين يعرفونا 🙏'; }
        }
      } catch (err) { toast(err.message, 'bad'); }
    });
  });
  $('#stars').addEventListener('mouseleave', () => $$('#stars button').forEach(x => x.classList.remove('on')));
  $('#rateSend').addEventListener('click', async () => {
    const t = $('#rateComment').value.trim();
    if (!t) return toast('اكتب كم كلمة لو سمحت', 'bad');
    try { await api(`/api/card/${encodeURIComponent(token)}/rating/comment`, { method: 'POST', body: { eventId: rating.eventId, comment: t } }); stage('done'); }
    catch (err) { toast(err.message, 'bad'); }
  });
  $('#rateSkip').addEventListener('click', async () => {
    try { await api(`/api/card/${encodeURIComponent(token)}/rating`, { method: 'POST', body: { eventId: rating.eventId, stars: 0 } }); } catch { /* ignore */ }
    $('#rate').classList.add('hidden'); rateStage = 'done';
  });

  function renderFriend(f) {
    $('#friend').classList.toggle('hidden', !f);
    $('#brought').classList.toggle('hidden', !(f && f.waiting));
    if (!f) return;
    const invoice = f.minPurchase > 0 ? `أول فاتورة بـ ${f.minPurchase} ₪ أو أكثر` : 'أول فاتورة';
    $('#brought').textContent = `بعد ${invoice}، بينزلك ختم زيادة${f.broughtBy ? `، وختم لـ ${f.broughtBy}` : ''}.`;
    $('#friendSend').href = `https://wa.me/?text=${encodeURIComponent(f.message)}`;
    $('#friendRule').textContent = f.full
      ? `أخذت ختم عن ${f.month} أصحاب هالشهر، وهاد الحد. صاحبك الجديد بياخد ختمه، وأختامك بترجع من أول الشهر الجاي.`
      : `بعد ${invoice} لصاحبك.${f.maxPerMonth > 0 ? ` لحد ${f.maxPerMonth} أصحاب بالشهر.` : ''}`;
    $('#friends').classList.toggle('hidden', !f.friends.length);
    $('#friends').innerHTML = f.friends.map(x => `<li><b>${esc(x.name)}</b><span class="${x.stamped ? 'yes' : 'mut'}">${x.stamped ? '✓ نزل ختمك' : x.bought ? 'اشترى' : 'مسجّل، باقي أول فاتورة'}</span></li>`).join('');
  }
  $('#friendCopy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(last.referral.url); toast('انتسخ رابطك ✓'); }
    catch { toast('ما زبط النسخ. ابعته من زر «ابعت لصاحبك».', 'bad', 4000); }
  });

  function show(d) {
    $('#loading').classList.add('hidden');
    $('#main').classList.remove('hidden');
    renderRate(d);
    renderInstall(d);
    renderFriend(d.referral);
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
    $('#walletHint').classList.toggle('hidden', showApple || showGoogle || standalone || !$('#install').classList.contains('hidden'));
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
  if (new URLSearchParams(location.search).get('walletErr')) {
    toast('ما قدرنا نجهّز بطاقة Apple Wallet هلأ. جرّب بعد شوي.', 'bad', 6000);
    history.replaceState(null, '', base);
  }
  if (new URLSearchParams(location.search).get('new')) {
    toast('أهلاً فيك! هاي بطاقتك 🎉', 'ok', 4000);
    history.replaceState(null, '', base);
  }
  setInterval(() => { if (document.visibilityState === 'visible') load(); }, 15000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') load(); });
})();
