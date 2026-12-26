'use strict';
(() => {
  let S = null; // settings

  // ---------- auth ----------
  async function boot() {
    const me = await api('/api/me');
    if (me.role !== 'admin') return showLogin();
    $('#loginView').classList.add('hidden');
    $('#app').classList.remove('hidden');
    S = await api('/api/admin/settings');
    fillForms();
    go(location.hash.slice(1) || 'home');
  }
  function showLogin() { $('#app').classList.add('hidden'); $('#loginView').classList.remove('hidden'); $('#lpass').focus(); }
  $('#loginForm').addEventListener('submit', async e => {
    e.preventDefault(); $('#lerr').textContent = '';
    try { await api('/api/login', { method: 'POST', body: { role: 'admin', password: $('#lpass').value } }); $('#lpass').value = ''; boot(); }
    catch (err) { $('#lerr').textContent = err.message; }
  });
  $('#logout').addEventListener('click', async () => { await api('/api/logout', { method: 'POST', body: {} }); location.reload(); });

  // ---------- nav ----------
  const loaders = { friends: loadFriends, ratings: loadRatings, home: loadHome, customers: () => loadCustomers(true), log: loadLog, store: loadStore, setup: loadSetup, rewards: preview };
  function go(tab) {
    if (!$(`[data-view="${tab}"]`)) tab = 'home';
    $$('#nav button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
    const onBtn = $(`#nav button[data-tab="${tab}"]`);
    if (onBtn && onBtn.scrollIntoView) onBtn.scrollIntoView({ block: 'nearest', inline: 'center' });
    $$('[data-view]').forEach(v => v.classList.toggle('hidden', v.dataset.view !== tab));
    if (location.hash !== `#${tab}`) history.replaceState(null, '', `#${tab}`);
    if (loaders[tab]) loaders[tab]();
  }
  $$('#nav button').forEach(b => b.addEventListener('click', () => go(b.dataset.tab)));
  window.addEventListener('hashchange', () => { if (S) go(location.hash.slice(1)); });

  // ---------- forms ----------
  const FORM_KEYS = {
    rewardForm: ['rewardTitle', 'rewardValue', 'stampsRequired', 'rewardDescription', 'rewardMinPurchase', 'minPurchase', 'stampsPerVisit', 'maxStampsPerDay', 'signupBonus', 'undoMinutes', 'referralOn', 'referralMinPurchase', 'referralMaxPerMonth'],
    msgForm: ['nearbyMessage', 'rewardReadyMessage', 'terms'],
    storeForm: ['storeName', 'programName', 'phone', 'whatsapp', 'website', 'instagram', 'address'],
  };
  function fillForms() {
    for (const keys of Object.values(FORM_KEYS)) for (const k of keys) { const el = $('#' + k); if (el) el.value = S[k] ?? ''; }
    $('#currentPromo').textContent = fill(S.promoText || '—', { stamps: 0, required: S.stampsRequired, remaining: S.stampsRequired, reward: S.rewardTitle, name: '', minPurchase: S.minPurchase });
    renderBranches(S.branches || []);
    $('#pinState').textContent = S.cashierPinSet ? 'في رمز محدد. الكاشير بيدخل فيه من شاشة الكاشير.' : '⚠ لسا ما في رمز. الكاشير ما بيقدر يدخل قبل ما تحدده.';
    preview();
  }
  async function save(formId, body, statusEl) {
    const btn = $(`#${formId} button:not([type=button])`);
    btn.disabled = true; statusEl.textContent = 'جاري الحفظ…';
    try {
      const r = await api('/api/admin/settings', { method: 'PUT', body });
      S = r.settings; fillForms();
      statusEl.textContent = r.walletRefreshed ? '✓ انحفظ وتحدّثت البطاقات' : '✓ انحفظ';
      toast('تم الحفظ ✓');
    } catch (err) { statusEl.textContent = ''; toast(err.message, 'bad'); }
    finally { btn.disabled = false; setTimeout(() => { statusEl.textContent = ''; }, 5000); }
  }
  for (const [formId, keys] of Object.entries(FORM_KEYS)) {
    $('#' + formId).addEventListener('submit', e => {
      e.preventDefault();
      const body = {};
      for (const k of keys) body[k] = $('#' + k).value;
      const savedEl = { rewardForm: '#rewardSaved', msgForm: '#msgSaved', storeForm: '#storeSaved' }[formId];
      if (formId === 'rewardForm' && Number(body.stampsRequired) !== S.stampsRequired &&
        !confirm(`رح تغيّر عدد الأختام من ${S.stampsRequired} إلى ${body.stampsRequired}. الزبائن اللي معهم أختام أكثر من العدد الجديد بتتحول أختامهم لهدية جاهزة. متأكد؟`)) return;
      save(formId, body, $(savedEl));
    });
  }
  $('#urlForm').addEventListener('submit', e => {
    e.preventDefault();
    if (!confirm('تغيير رابط النظام؟ البوسترات المطبوعة بالرابط القديم بتضل شغّالة بس الأفضل تطبع جديد.')) return;
    save('urlForm', { publicUrl: $('#publicUrl').value.trim() }, $('#urlSaved'));
  });
  $('#pinForm').addEventListener('submit', e => {
    e.preventDefault();
    save('pinForm', { cashierPin: $('#cashierPin').value }, $('#pinSaved'));
    $('#cashierPin').value = '';
  });

  // admin password
  const PASS_IDS = ['#passCurrent', '#passNew', '#passAgain'];
  const showPass = on => PASS_IDS.forEach(id => { $(id).type = on ? 'text' : 'password'; });
  $('#passShow').addEventListener('change', e => showPass(e.target.checked));
  $('#passForm').addEventListener('submit', async e => {
    e.preventDefault();
    const [current, next, again] = PASS_IDS.map(id => $(id).value);
    $('#passErr').textContent = ''; $('#passSaved').textContent = '';
    if (next !== again) { $('#passErr').textContent = 'كلمة السر الجديدة مش نفسها بالخانتين'; $('#passAgain').focus(); return; }
    const btn = $('#passForm button'); btn.disabled = true;
    try {
      await api('/api/admin/password', { method: 'POST', body: { current, next } });
      e.target.reset(); showPass(false);
      $('#passSaved').textContent = '✓ تغيّرت. من هلأ ادخل بالجديدة';
      toast('تغيّرت كلمة السر ✓');
    } catch (err) { $('#passErr').textContent = err.message; }
    finally { btn.disabled = false; }
  });

  // live preview
  function fill(t, v) { return String(t || '').replace(/\{(\w+)\}/g, (m, k) => (k in v ? v[k] : m)); }
  function preview() {
    if (!S) return;
    const req = Math.min(12, Math.max(2, Number($('#stampsRequired').value) || S.stampsRequired));
    const stamps = Math.min(4, req - 1);
    const title = $('#rewardTitle').value || S.rewardTitle;
    $('#pvCount').textContent = `${stamps}/${req}`;
    renderDots($('#pvDots'), stamps, req, false);
    $('#pvReward').textContent = title;
    $('#pvStatus').textContent = `باقيلك ${req - stamps} أختام للهدية`;
    const near = $('#nearbyMessage').value || S.nearbyMessage;
    $('#pvNear').textContent = fill(near, { stamps, required: req, remaining: req - stamps, reward: title, name: 'محمد', minPurchase: $('#minPurchase').value || S.minPurchase });
  }
  ['stampsRequired', 'rewardTitle', 'nearbyMessage', 'minPurchase'].forEach(id => $('#' + id).addEventListener('input', preview));

  // promo
  $('#promoForm').addEventListener('submit', async e => {
    e.preventDefault();
    const text = $('#promoText').value.trim();
    if (!text || !confirm('رح يوصل هاد العرض لكل الزبائن. نبعت؟')) return;
    const btn = $('#promoForm button'); btn.disabled = true; $('#promoSaved').textContent = 'جاري الإرسال…';
    try {
      const r = await api('/api/admin/promo', { method: 'POST', body: { text } });
      const a = r.result && r.result.apple;
      const h = r.result && r.result.hosted;
      $('#promoSaved').textContent = h && h.queued ? `✓ عم ينبعت لـ ${h.queued} بطاقة Apple` : a && a.devices ? `✓ انبعت (${a.sent} جهاز Apple)` : '✓ انحفظ على البطاقات';
      toast('تم إرسال العرض ✓');
      $('#promoText').value = '';
    } catch (err) { $('#promoSaved').textContent = ''; toast(err.message, 'bad'); }
    finally { btn.disabled = false; }
  });

  // ---------- branches ----------
  function renderBranches(list) {
    $('#branchRows').innerHTML = '';
    if (!list.length) list = [{ name: 'الفرع الأول', lat: '', lng: '', radius: 150 }];
    list.forEach(addBranchRow);
    $('#logBranch').innerHTML = '<option value="">كل الفروع</option>' + list.filter(b => b.id).map(b => `<option value="${esc(b.id)}">${esc(b.name)}</option>`).join('');
  }
  function addBranchRow(b = { name: '', lat: '', lng: '', radius: 150 }) {
    const row = document.createElement('div');
    row.className = 'branch';
    row.dataset.id = b.id || '';
    row.innerHTML = `
      <div class="field"><label>اسم الفرع</label><input class="input b-name" maxlength="60" value="${esc(b.name)}"></div>
      <div class="field"><label>خط العرض (lat)</label><input class="input ltr num b-lat" value="${esc(b.lat ?? '')}" placeholder="31.9038"></div>
      <div class="field"><label>خط الطول (lng)</label><input class="input ltr num b-lng" value="${esc(b.lng ?? '')}" placeholder="35.2034"></div>
      <div class="field"><label>المسافة م</label><input class="input ltr num b-rad" type="number" min="20" max="1000" value="${esc(b.radius || 150)}"></div>
      <div class="field b-review-field"><label>رابط تقييم Google للفرع</label><input class="input ltr b-review" value="${esc(b.reviewUrl || '')}" placeholder="https://g.page/r/..." style="text-align:right"></div>
      <button class="btn sm ghost b-here" type="button" title="استخدم موقعي الحالي">📍 موقعي</button>
      ${b.id ? `<a class="btn sm ghost" href="/poster?b=${encodeURIComponent(b.id)}" target="_blank" rel="noopener">البوستر</a>` : '<span></span>'}
      <button class="btn sm ghost b-del" type="button" aria-label="احذف الفرع">✕</button>`;
    $('.b-del', row).addEventListener('click', () => {
      if ($$('.branch').length < 2) return toast('لازم يضل فرع واحد على الأقل', 'bad');
      if (row.dataset.id && !confirm('حذف الفرع؟ العمليات القديمة بتضل بالسجل.')) return;
      row.remove();
    });
    $('.b-here', row).addEventListener('click', () => {
      if (!navigator.geolocation) return toast('المتصفح ما بيدعم الموقع', 'bad');
      navigator.geolocation.getCurrentPosition(p => {
        $('.b-lat', row).value = p.coords.latitude.toFixed(6);
        $('.b-lng', row).value = p.coords.longitude.toFixed(6);
        toast('تم أخذ موقعك الحالي، اضغط حفظ');
      }, () => toast('ما قدرنا نجيب الموقع', 'bad'), { enableHighAccuracy: true, timeout: 15000 });
    });
    // allow pasting "31.9, 35.2" into the lat field
    $('.b-lat', row).addEventListener('paste', e => {
      const t = (e.clipboardData || window.clipboardData).getData('text');
      const m = t.match(/(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)/);
      if (m) { e.preventDefault(); $('.b-lat', row).value = m[1]; $('.b-lng', row).value = m[2]; }
    });
    $('#branchRows').appendChild(row);
    return row;
  }
  $('#addBranch').addEventListener('click', () => addBranchRow());
  $('#branchForm').addEventListener('submit', e => {
    e.preventDefault();
    const branches = $$('.branch').map(r => ({ id: r.dataset.id, name: $('.b-name', r).value, lat: $('.b-lat', r).value, lng: $('.b-lng', r).value, radius: $('.b-rad', r).value, reviewUrl: $('.b-review', r).value.trim() }));
    save('branchForm', { branches }, $('#branchSaved'));
  });

  // ---------- home ----------
  async function loadHome() {
    const [st, status] = await Promise.all([api('/api/admin/stats'), api('/api/admin/status')]);
    const tile = (k, v, s, accent) => `<div class="tile ${accent ? 'accent' : ''}"><div class="k">${k}</div><div class="v">${v}</div>${s ? `<div class="s">${s}</div>` : ''}</div>`;
    const walletCount = (st.wallet.apple || 0) + (st.wallet.google || 0);
    $('#tiles').innerHTML = [
      tile('أختام اليوم', st.stampsToday, `${st.stamps7} آخر 7 أيام`, true),
      tile('الزبائن', st.customers, `+${st.joined7} هالأسبوع`),
      tile('زبائن نشيطين', st.active30, 'زاروا آخر 30 يوم'),
      tile('هدايا جاهزة', st.rewardsWaiting, 'بانتظار التسليم'),
      tile('هدايا مستلمة', st.rewardsRedeemed, `${st.redeemed30} آخر 30 يوم · ≈ ${Math.round(st.redeemed30 * (S.rewardValue || 0))} ₪`),
      tile('التقييم', st.ratings && st.ratings.avg30 != null ? `${st.ratings.avg30} ★` : '—', st.ratings ? `${st.ratings.count30} تقييم · ${st.ratings.openLow} بدها متابعة` : ''),
      tile('بطاقات بالـ Wallet', walletCount, `Apple ${st.wallet.apple || 0} · Google ${st.wallet.google || 0}`),
    ].join('');
    const link = $('#slAlert'); link.classList.toggle('hidden', status.storeLink !== 'stopped');
    const ga = $('#giftAlert'); ga.classList.toggle('hidden', !status.giftAlerts);
    ga.innerHTML = `⚠ في خصومات هدايا بدها مراجعة منك (${status.giftAlerts}). افتح <a href="#store">ربط المتجر</a>.`;
    drawChart(st.daily);
    $('#near').innerHTML = st.nearReward.length ? st.nearReward.map(c => {
      const msg = `أهلاً ${c.name} 👋 باقيلك ختم واحد وبتاخد ${S.rewardTitle} من سيل سنتر 🎁 مستنينك!`;
      return `<li><span><b>${esc(c.name)}</b> <span class="mut num">${c.stamps}/${S.stampsRequired}</span></span><a class="btn sm ghost" target="_blank" rel="noopener" href="https://wa.me/${esc(c.phone.replace(/^0/, '970'))}?text=${encodeURIComponent(msg)}">واتساب</a></li>`;
    }).join('') : '<li class="mut">ما في حدا حالياً</li>';
    $('#branchStats').innerHTML = st.branches.map(b => `<tr><td><b>${esc(b.name)}</b></td><td class="num">${b.stampsToday}</td><td class="num">${b.stamps30}</td><td class="num">${Math.round(b.sales30)}</td><td class="num">${b.joins30}</td><td class="num">${b.redeems30}</td></tr>`).join('');
    $('#staffStats').innerHTML = (st.staff || []).map(s => `<tr><td><b>${esc(s.name)}</b></td><td class="num">${s.stampsToday}</td><td class="num">${s.stamps30}</td><td class="num">${s.joins30}</td><td class="num">${s.redeems30}</td></tr>`).join('') || '<tr><td colspan="5" class="mut">لسا ما في عمليات</td></tr>';
    renderStatus($('#walletStatus'), status);
  }

  function drawChart(daily) {
    // fill 30 days
    const map = Object.fromEntries(daily.map(d => [d.day, d]));
    const days = [];
    for (let i = 29; i >= 0; i--) {
      const d = new Date(Date.now() - i * 864e5).toISOString().slice(0, 10);
      days.push({ day: d, stamps: (map[d] && map[d].stamps) || 0, joins: (map[d] && map[d].joins) || 0, redeems: (map[d] && map[d].redeems) || 0 });
    }
    const max = Math.max(4, ...days.map(d => d.stamps));
    const step = Math.ceil(max / 4);
    const top = step * 4;
    const el = $('#chart');
    let html = '';
    for (let g = 1; g <= 4; g++) html += `<div class="grid" style="bottom:calc(22px + ${(g / 4) * 100}% - ${(g / 4) * 22}px)"><span>${g * step}</span></div>`;
    html += '<div class="bars">' + days.map((d, i) =>
      `<div class="bar" tabindex="0" data-i="${i}" aria-label="${d.day}: ${d.stamps} أختام"><i style="height:${(d.stamps / top) * 100}%"></i></div>`).join('') + '</div>';
    [0, 10, 20, 29].forEach(i => { html += `<div class="xl" style="left:calc(34px + (100% - 34px) * ${(i + 0.5) / 30})">${days[i].day.slice(5).replace('-', '/')}</div>`; });
    html += '<div class="tip hidden" id="tip"></div>';
    el.innerHTML = html;
    const tip = $('#tip', el);
    const show = bar => {
      const d = days[bar.dataset.i];
      tip.innerHTML = `<b>${fmtDay(d.day + 'T12:00:00Z')}</b><br>${d.stamps} أختام · ${d.joins} تسجيل · ${d.redeems} هدايا`;
      const r = bar.getBoundingClientRect(), pr = el.getBoundingClientRect();
      const h = bar.querySelector('i').getBoundingClientRect();
      tip.style.left = `${Math.min(pr.width - 90, Math.max(90, r.left - pr.left + r.width / 2))}px`;
      tip.style.top = `${h.top - pr.top}px`;
      tip.classList.remove('hidden');
    };
    $$('.bar', el).forEach(b => { b.addEventListener('mouseenter', () => show(b)); b.addEventListener('focus', () => show(b)); b.addEventListener('mouseleave', () => tip.classList.add('hidden')); b.addEventListener('blur', () => tip.classList.add('hidden')); });
    $('#chartTable').innerHTML = `<table><thead><tr><th>اليوم</th><th>أختام</th><th>تسجيل</th><th>هدايا</th></tr></thead><tbody>${days.slice().reverse().map(d => `<tr><td>${d.day}</td><td>${d.stamps}</td><td>${d.joins}</td><td>${d.redeems}</td></tr>`).join('')}</tbody></table>`;
  }
  $('#chartTableBtn').addEventListener('click', () => {
    const t = $('#chartTable').classList.toggle('hidden');
    $('#chart').classList.toggle('hidden', !t);
    $('#chartTableBtn').textContent = t ? 'عرض كجدول' : 'عرض كرسم';
  });

  function renderStatus(el, st) {
    const line = (ok, label, hint) => `<li><span><span class="ok-dot ${ok ? '' : 'off'}"></span>${label}</span><span class="mut" style="font-size:13px">${hint}</span></li>`;
    el.innerHTML = `<h3>حالة الربط</h3><ul class="list">
      ${line(st.apple.enabled || st.hosted.active, 'Apple Wallet', st.apple.enabled ? `${st.appleDevices} جهاز مسجّل` : st.hosted.active ? `عن طريق WalletWallet · ${st.hosted.passes} بطاقة` : 'اتبع خطوات «تشغيل Apple Wallet» بالإعدادات')}
      ${line(st.apple.https, 'تحديث تلقائي لبطاقات Apple', st.apple.https ? 'شغّال' : 'بدها رابط https')}
      ${line(st.google.enabled, 'Google Wallet', st.google.enabled ? st.google.classId : 'اتبع خطوات «تشغيل Google Wallet» بالإعدادات')}
      ${(() => { const all = S.branches || []; const geo = all.filter(b => b.lat != null && b.lng != null); return line(geo.length === all.length && geo.length > 0, 'إشعار قرب المحل', geo.length === all.length ? `${geo.length} فروع عليها موقع` : `${geo.length} من ${all.length} فروع عليها موقع. كمّل من "الفروع والموقع"`); })()}
      ${line(S.cashierPinSet, 'رمز الكاشير', S.cashierPinSet ? 'محدد' : 'لسا ما انحط')}
    </ul><p class="mut" style="font-size:12.5px;margin:10px 0 0">رابط التسجيل: <span class="ltr">${esc(st.publicUrl)}/join</span></p>`;
  }
  // ---------- staff accounts ----------
  function branchOptions(sel) {
    return '<option value="">أي فرع (بيختار لما يدخل)</option>' + (S.branches || []).map(b => `<option value="${esc(b.id)}" ${b.id === sel ? 'selected' : ''}>${esc(b.name)}</option>`).join('');
  }
  async function loadStaff() {
    const { staff } = await api('/api/admin/staff');
    $('#sfBranch').innerHTML = branchOptions('');
    $('#staffRows').innerHTML = staff.map(s => `
      <tr data-id="${s.id}">
        <td><b>${esc(s.name)}</b>${s.active ? '' : ' <span class="pill gray">موقوف</span>'}<div class="mut" style="font-size:12px">${s.last_login ? 'آخر دخول ' + esc(fmtDate(s.last_login)) : 'لسا ما دخل'}</div></td>
        <td><select class="input sf-branch" style="height:38px;font-size:14px">${branchOptions(s.branch)}</select></td>
        <td style="white-space:nowrap">
          <button class="btn sm ghost sf-pin" type="button">تغيير الرمز</button>
          <button class="btn sm ghost sf-toggle" type="button">${s.active ? 'إيقاف' : 'تفعيل'}</button>
          <button class="btn sm ghost sf-del" type="button" aria-label="حذف">✕</button>
        </td>
      </tr>`).join('') || '<tr><td class="mut">لسا ما في موظفين. حالياً الكاشير بيدخل بالرمز العام.</td></tr>';
  }
  $('#staffForm').addEventListener('submit', async e => {
    e.preventDefault();
    try {
      await api('/api/admin/staff', { method: 'POST', body: { name: $('#sfName').value, pin: $('#sfPin').value, branch: $('#sfBranch').value } });
      $('#sfName').value = ''; $('#sfPin').value = '';
      toast('انضاف الموظف ✓');
      loadStaff();
    } catch (err) { toast(err.message, 'bad'); }
  });
  $('#staffRows').addEventListener('click', async e => {
    const tr = e.target.closest('tr[data-id]'); if (!tr) return;
    const id = tr.dataset.id;
    try {
      if (e.target.closest('.sf-pin')) {
        const pin = prompt('الرمز الجديد (4-8 أرقام):'); if (!pin) return;
        await api(`/api/admin/staff/${id}`, { method: 'PATCH', body: { pin } }); toast('تغيّر الرمز ✓');
      } else if (e.target.closest('.sf-toggle')) {
        const on = e.target.textContent.trim() === 'تفعيل';
        await api(`/api/admin/staff/${id}`, { method: 'PATCH', body: { active: on } }); toast(on ? 'تفعّل ✓' : 'انوقف ✓');
      } else if (e.target.closest('.sf-del')) {
        if (!confirm('حذف الموظف؟ العمليات اللي عملها بتضل بالسجل باسمه.')) return;
        await api(`/api/admin/staff/${id}`, { method: 'DELETE', body: {} }); toast('انحذف');
      } else return;
      loadStaff();
    } catch (err) { toast(err.message, 'bad'); }
  });
  $('#staffRows').addEventListener('change', async e => {
    const sel = e.target.closest('.sf-branch'); if (!sel) return;
    try { await api(`/api/admin/staff/${sel.closest('tr').dataset.id}`, { method: 'PATCH', body: { branch: sel.value } }); toast('انحفظ ✓'); }
    catch (err) { toast(err.message, 'bad'); }
  });

  async function loadSetup() {
    loadStaff();
    const stx = await api('/api/admin/status');
    renderStatus($('#setupStatus'), stx);
    $('#publicUrl').value = stx.publicUrl;
    const [a, g, h] = await Promise.all([api('/api/admin/apple'), api('/api/admin/google'), api('/api/admin/hosted')]);
    renderHosted(h);
    $('#appleState').innerHTML = a.enabled
      ? `<span class="ok-dot"></span><b>شغّال</b> · ${esc(a.passTypeId)} · Team ${esc(a.teamId)}${a.validTo ? ` · الشهادة بتخلص ${esc(fmtDay(new Date(a.validTo).toISOString()))} (جددها قبلها)` : ''}${a.source === 'env' ? ' · من ملف الإعدادات على السيرفر' : ''}`
      : '<span class="ok-dot off"></span>لسا مش شغّال. اتبع الخطوات:';
    toggleSteps('appleCard', a);
    $('#googleState').innerHTML = g.enabled
      ? `<span class="ok-dot"></span><b>شغّال</b> · Issuer ${esc(g.issuerId)} · ${esc(g.serviceAccountEmail || '')}`
      : '<span class="ok-dot off"></span>لسا مش شغّال. لحد ما يشتغل، زبائن الأندرويد بيستخدموا بطاقة الويب.';
    toggleSteps('googleCard', g);
  }
  function renderHosted(h) {
    const parts = [];
    if (h.enabled) {
      parts.push(h.active ? '<b>شغّال</b>' : '<b>شهادتك الخاصة شغّالة</b>، وهاد بس بيحدّث البطاقات القديمة');
      if (h.plan) parts.push(`الخطة: ${esc(h.plan)}`, `استهلاك الشهر: ${esc(h.used)} من ${esc(h.limit)}`);
      if (h.trialExpiresAt) parts.push(`التجربة بتخلص ${esc(fmtDay(new Date(h.trialExpiresAt).toISOString()))}`);
      parts.push(`${h.passes} بطاقة`);
      if (h.pending) parts.push(`${h.pending} بانتظار التحديث`);
      if (h.usageError) parts.push('⚠ ما قدرنا نوصل للخدمة أو المفتاح موقوف');
      else if (h.plan === 'free') parts.push('⚠ الخطة المجانية ما بتدعم ألوان وشعار المحل، لازم Pro');
      if (h.lastError) parts.push(`⚠ آخر خطأ: ${esc(h.lastError.message || h.lastError.status)}`);
    }
    $('#hostedState').innerHTML = h.enabled ? `<span class="ok-dot"></span>${parts.join(' · ')}` : '<span class="ok-dot off"></span>مش شغّال.';
    $('#hostedForm').classList.toggle('hidden', h.enabled);
    $('#hostedOff').classList.toggle('hidden', h.source !== 'dashboard');
  }
  $('#hostedSave').addEventListener('click', async () => {
    const btn = $('#hostedSave'); btn.disabled = true;
    try {
      await api('/api/admin/hosted', { method: 'POST', body: { apiKey: $('#hostedKey').value } });
      $('#hostedKey').value = '';
      toast('🎉 Apple Wallet اشتغل!', 'ok', 5000);
      loadSetup();
    } catch (err) { toast(err.message, 'bad', 6000); } finally { btn.disabled = false; }
  });
  $('#hostedOff').addEventListener('click', async () => {
    if (!confirm('إذا وقفته، البطاقات اللي عند الزبائن ما بتعود تتحدّث. متأكد؟')) return;
    try { await api('/api/admin/hosted', { method: 'DELETE', body: {} }); loadSetup(); } catch (err) { toast(err.message, 'bad'); }
  });
  // When a wallet is already on, hide the setup steps behind a "change settings" button.
  function toggleSteps(cardId, st) {
    const card = $('#' + cardId);
    const ol = $('ol', card), details = $('details', card);
    let btn = $('.change-btn', card);
    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'btn sm ghost change-btn'; btn.textContent = 'تغيير الإعدادات';
      btn.addEventListener('click', () => { ol.classList.remove('hidden'); if (details) details.classList.remove('hidden'); btn.classList.add('hidden'); });
      ol.before(btn);
    }
    const hide = st.enabled || st.source === 'env';
    ol.classList.toggle('hidden', hide);
    if (details) details.classList.toggle('hidden', hide);
    btn.classList.toggle('hidden', !st.enabled || st.source === 'env');
  }
  const fileB64 = f => new Promise((ok, bad) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.onerror = bad; r.readAsDataURL(f); });
  $('#appleCsrBtn').addEventListener('click', async () => {
    try {
      const { csr } = await api('/api/admin/apple/csr', { method: 'POST', body: {} });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([csr], { type: 'application/pkcs10' }));
      a.download = 'pass.csr'; a.click();
      toast('تم تنزيل pass.csr');
    } catch (err) { toast(err.message, 'bad'); }
  });
  $('#appleCerBtn').addEventListener('click', async () => {
    const f = $('#appleCer').files[0];
    if (!f) return toast('اختار ملف pass.cer', 'bad');
    const btn = $('#appleCerBtn'); btn.disabled = true;
    try {
      const body = { cer: await fileB64(f) };
      if ($('#appleWwdr').files[0]) body.wwdr = await fileB64($('#appleWwdr').files[0]);
      await api('/api/admin/apple/cert', { method: 'POST', body });
      toast('🎉 Apple Wallet اشتغل!', 'ok', 5000);
      loadSetup();
    } catch (err) { toast(err.message, 'bad', 6000); } finally { btn.disabled = false; }
  });
  $('#gSaveBtn').addEventListener('click', async () => {
    const f = $('#gKey').files[0];
    if (!f) return toast('اختار ملف المفتاح JSON', 'bad');
    try {
      await api('/api/admin/google', { method: 'POST', body: { issuerId: $('#gIssuer').value, serviceAccount: await f.text() } });
      toast('🎉 Google Wallet اشتغل!', 'ok', 5000);
      loadSetup();
    } catch (err) { toast(err.message, 'bad', 6000); }
  });

  // ---------- customers ----------
  let custOffset = 0, custQ = '', searchTimer;
  async function loadCustomers(reset) {
    if (reset) { custOffset = 0; $('#custRows').innerHTML = ''; $('#custCards').innerHTML = ''; }
    const r = await api(`/api/admin/customers?q=${encodeURIComponent(custQ)}&offset=${custOffset}&limit=50`);
    $('#custTotal').textContent = `(${r.total})`;
    $('#custRows').insertAdjacentHTML('beforeend', r.customers.map(c => `
      <tr class="click" data-id="${c.id}">
        <td><b>${esc(c.name)}</b></td><td class="ltr num" style="text-align:right">${esc(c.phone)}</td>
        <td class="num">${c.stamps}/${S.stampsRequired}</td><td class="num">${c.rewards_available ? `<span class="pill">${c.rewards_available}</span>` : '0'}</td>
        <td class="num">${c.rewards_redeemed}</td><td class="mut">${esc(c.home_branch_name || '—')}</td>
        <td>${c.wallet_apple ? '<span class="wal">Apple</span>' : ''}${c.wallet_google ? '<span class="wal">Google</span>' : ''}</td>
        <td class="mut">${fmtDate(c.last_visit)}</td><td><button class="btn sm ghost">فتح</button></td>
      </tr>`).join('') || (reset ? '<tr><td colspan="9" class="mut">ما في نتائج</td></tr>' : ''));
    // Phone layout: one tappable card per customer (real <button>s so iOS Safari always registers the tap).
    $('#custCards').insertAdjacentHTML('beforeend', r.customers.map(c => `
      <button type="button" class="cust-card" data-id="${c.id}">
        <span class="cc-top"><b>${esc(c.name)}</b><span class="pill${c.rewards_available ? '' : ' gray'}">${c.stamps}/${S.stampsRequired}</span></span>
        <span class="cc-sub"><span class="ltr num">${esc(c.phone)}</span>${c.rewards_available ? ` · <b class="or">🎁 ${c.rewards_available} هدية جاهزة</b>` : ''}</span>
        <span class="cc-sub mut">آخر زيارة: ${fmtDate(c.last_visit)}${c.home_branch_name ? ' · ' + esc(c.home_branch_name) : ''}${c.wallet_apple ? ' · Apple' : ''}${c.wallet_google ? ' · Google' : ''}</span>
      </button>`).join('') || (reset ? '<p class="mut">ما في نتائج</p>' : ''));
    custOffset += r.customers.length;
    $('#custMore').classList.toggle('hidden', r.customers.length < 50);
  }
  $('#custRows').addEventListener('click', e => { const tr = e.target.closest('tr[data-id]'); if (tr) openCustomer(Number(tr.dataset.id)); });
  $('#custCards').addEventListener('click', e => { const c = e.target.closest('[data-id]'); if (c) openCustomer(Number(c.dataset.id)); });
  $('#custSearch').addEventListener('input', e => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { custQ = e.target.value; loadCustomers(true); }, 250); });
  $('#custMore').addEventListener('click', () => loadCustomers(false));

  let dc = null;
  async function openCustomer(id) {
    const r = await api(`/api/admin/customers/${id}`);
    dc = r.customer;
    $('#dName').textContent = dc.name;
    renderDots($('#dDots'), dc.stamps, S.stampsRequired, false);
    $('#dStatus').textContent = `${dc.stamps}/${S.stampsRequired} أختام · ${dc.rewards_available} هدايا جاهزة · ${dc.rewards_redeemed} مستلمة · سجّل ${fmtDay(dc.created_at)}${r.referral.broughtBy ? ` · جابه ${r.referral.broughtBy}` : ''}${r.referral.joined ? ` · جاب ${r.referral.joined} (اشترى منهم ${r.referral.bought})` : ''}`;
    const msg = `أهلاً ${dc.name} 👋\nهاي بطاقة الولاء تبعتك من سيل سنتر:\n${dc.card_url}`;
    $('#dWa').href = `https://wa.me/${dc.phone.replace(/^0/, '970')}?text=${encodeURIComponent(msg)}`;
    $('#dCard').href = dc.card_url;
    $('#dRedeem').disabled = dc.rewards_available < 1;
    $('#dfName').value = dc.name; $('#dfPhone').value = dc.phone; $('#dfNfc').value = dc.nfc || ''; $('#dfCode').value = dc.code; $('#dfNotes').value = dc.notes || '';
    $('#daStamps').value = dc.stamps; $('#daRewards').value = dc.rewards_available; $('#daNote').value = '';
    $('#dHistory').innerHTML = r.history.map(e => `<tr><td class="mut">${fmtDate(e.created_at)}</td><td>${esc(EVENT_LABEL[e.type] || e.type)}${e.undone ? ' <span class="mut">(ملغي)</span>' : ''}</td><td class="mut">${e.amount != null ? e.amount + ' ₪' : ''}</td><td class="mut">${esc(e.staff)}</td></tr>`).join('') || '<tr><td class="mut">—</td></tr>';
    if (!$('#custDlg').open) $('#custDlg').showModal();
  }
  $('#dClose').addEventListener('click', () => $('#custDlg').close());
  $('#custDlg').addEventListener('close', () => { if (!$('[data-view="customers"]').classList.contains('hidden')) loadCustomers(true); });
  $('#dProfile').addEventListener('submit', async e => {
    e.preventDefault();
    try { await api(`/api/admin/customers/${dc.id}`, { method: 'PATCH', body: { name: $('#dfName').value, phone: $('#dfPhone').value, nfc: $('#dfNfc').value, notes: $('#dfNotes').value } }); toast('انحفظ ✓'); openCustomer(dc.id); }
    catch (err) { toast(err.message, 'bad'); }
  });
  $('#dAdjust').addEventListener('submit', async e => {
    e.preventDefault();
    try { await api(`/api/admin/customers/${dc.id}/adjust`, { method: 'POST', body: { stamps: $('#daStamps').value, rewards_available: $('#daRewards').value, note: $('#daNote').value } }); toast('تم تعديل الرصيد ✓'); openCustomer(dc.id); }
    catch (err) { toast(err.message, 'bad'); }
  });
  $('#dRedeem').addEventListener('click', async () => {
    if (!confirm(`تسليم "${S.rewardTitle}" لـ ${dc.name}؟`)) return;
    try { await api('/api/cashier/redeem', { method: 'POST', body: { customerId: dc.id } }); toast('تم تسليم الهدية ✓'); openCustomer(dc.id); }
    catch (err) { toast(err.message, 'bad'); }
  });
  $('#dDelete').addEventListener('click', async () => {
    if (!confirm(`حذف ${dc.name} نهائياً؟ بطاقته رح توقف تشتغل.`)) return;
    try { await api(`/api/admin/customers/${dc.id}`, { method: 'DELETE', body: {} }); $('#custDlg').close(); toast('انحذف'); }
    catch (err) { toast(err.message, 'bad'); }
  });

  // ---------- friends ----------
  async function loadFriends() {
    const r = await api('/api/admin/referrals');
    const tile = (k, v, sub, accent) => `<div class="tile ${accent ? 'accent' : ''}"><div class="k">${k}</div><div class="v">${v}</div>${sub ? `<div class="s">${sub}</div>` : ''}</div>`;
    const cust = (id, name) => (id ? `<a href="#customers" data-cid="${id}">${esc(name || '')}</a>` : '—');
    $('#frHow').textContent = S.referralOn
      ? `الزبون بيبعت رابطه لصاحبه. بعد أول فاتورة للصاحب${S.referralMinPurchase > 0 ? ` بـ ${S.referralMinPurchase} ₪ أو أكثر` : ''}، بينزل ختم لكل واحد${S.referralMaxPerMonth > 0 ? `، لحد ${S.referralMaxPerMonth} أصحاب بالشهر` : ''}. بتغيّرها من «الجوائز والقواعد».`
      : 'الزر مطفي هلأ وما بيظهر للزبائن. بتشغّله من «الجوائز والقواعد».';
    $('#frTiles').innerHTML = [
      tile('أصحاب سجّلوا', r.joined, 'من رابط زبون', true),
      tile('منهم اشتروا', r.bought, 'ونزلت أختامهم'),
      tile('أول فواتيرهم', `${r.sales} ₪`, 'المجموع'),
      ...(r.review ? [tile('بدها مراجعة', r.review, 'البيعة انحذفت والختم مستعمل')] : []),
    ].join('');
    $('#frTop').innerHTML = r.top.map(t => `<tr><td>${cust(t.id, t.name)}</td><td class="ltr num" style="text-align:right">${esc(t.phone)}</td><td class="num">${t.joined}</td><td class="num">${t.bought}</td></tr>`).join('') || '<tr><td colspan="4" class="mut">لسا ما في</td></tr>';
    $('#frRows').innerHTML = r.rows.map(x => {
      const result = x.status === 'waiting' ? '<span class="mut">باقي أول فاتورة</span>' : x.status === 'review' ? '⚠ البيعة انحذفت، والختم صار هدية مستعملة' : x.referrer_event ? '✓ ختم لكل واحد' : x.referrer_id ? '✓ ختم للصاحب بس (وصل حد الشهر)' : '✓ ختم للصاحب بس';
      return `<tr><td>${cust(x.friend_id, x.friend)}</td><td class="ltr num" style="text-align:right">${esc(x.friend_phone)}</td><td>${x.referrer_id ? cust(x.referrer_id, x.referrer) : 'زبون محذوف'}</td><td class="mut">${fmtDate(x.created_at)}</td><td class="num">${x.amount != null ? `${x.amount} ₪${x.sale_id ? ` <span class="mut">#${x.sale_id}</span>` : ''}` : ''}</td><td>${result}</td></tr>`;
    }).join('') || '<tr><td colspan="6" class="mut">لسا ما في حدا سجّل من رابط زبون</td></tr>';
  }
  $('[data-view="friends"]').addEventListener('click', e => { const a = e.target.closest('a[data-cid]'); if (a) { e.preventDefault(); openCustomer(Number(a.dataset.cid)); } });

  // ---------- ratings ----------
  const starsTxt = n => '★'.repeat(n) + '☆'.repeat(5 - n);
  async function loadRatings() {
    const r = await api(`/api/admin/ratings?low=${$('#rLowOnly').checked ? 1 : 0}`);
    const s = r.summary;
    const tile = (k, v, sub, accent) => `<div class="tile ${accent ? 'accent' : ''}"><div class="k">${k}</div><div class="v">${v}</div>${sub ? `<div class="s">${sub}</div>` : ''}</div>`;
    $('#rTiles').innerHTML = [
      tile('متوسط التقييم', s.avg30 != null ? `${s.avg30} ★` : '—', 'آخر 30 يوم', true),
      tile('عدد التقييمات', s.count30, 'آخر 30 يوم'),
      tile('منخفضة (1-3)', s.low30, `${s.openLow} لسا بدها متابعة`),
      tile('5 نجوم', s.dist[5] || 0, `4 نجوم: ${s.dist[4] || 0}`),
    ].join('');
    $('#rBranches').innerHTML = s.branches.map(b => `<tr><td>${esc(b.name)}</td><td class="num">${b.avg} ★</td><td class="num">${b.count}</td></tr>`).join('') || '<tr><td colspan="3" class="mut">لسا ما في</td></tr>';
    $('#rStaff').innerHTML = s.staff.map(b => `<tr><td>${esc(b.name)}</td><td class="num">${b.avg} ★</td><td class="num">${b.count}</td></tr>`).join('') || '<tr><td colspan="3" class="mut">لسا ما في</td></tr>';
    $('#rList').innerHTML = r.ratings.map(x => {
      const low = x.stars <= 3;
      const wa = x.customer_phone ? `https://wa.me/${esc(x.customer_phone.replace(/^0/, '970'))}?text=${encodeURIComponent(`مرحبا ${x.customer_name || ''}، معك سيل سنتر 🧡 شكراً على تقييمك، حابين نسمع منك أكثر ونصلّح الموضوع.`)}` : '';
      return `<div class="r-item ${low ? 'low' : ''} ${x.handled ? 'handled' : ''}" data-id="${x.id}">
        <div class="r-top"><span class="r-stars">${starsTxt(x.stars)}</span><span class="mut" style="font-size:12.5px">${esc(fmtDate(x.created_at))}</span></div>
        <div><b>${esc(x.customer_name || 'زبون محذوف')}</b> <span class="mut ltr num">${esc(x.customer_phone || '')}</span></div>
        <div class="mut" style="font-size:13px">${esc(x.branch_name || '—')}${x.staff ? ' · الموظف: ' + esc(x.staff) : ''}</div>
        ${x.comment ? `<p class="r-comment">«${esc(x.comment)}»</p>` : ''}
        ${low ? `<div class="r-actions">${wa ? `<a class="btn sm" href="${wa}" target="_blank" rel="noopener">📲 تواصل واتساب</a>` : ''}<button type="button" class="btn sm ghost r-handle">${x.handled ? '↩ رجّعها' : '✓ تمت المتابعة'}</button></div>` : ''}
      </div>`;
    }).join('') || '<p class="mut">لسا ما في تقييمات.</p>';
  }
  $('#rLowOnly').addEventListener('change', loadRatings);
  $('#rList').addEventListener('click', async e => {
    const b = e.target.closest('.r-handle'); if (!b) return;
    const item = b.closest('[data-id]');
    try { await api(`/api/admin/ratings/${item.dataset.id}`, { method: 'PATCH', body: { handled: !item.classList.contains('handled') } }); loadRatings(); }
    catch (err) { toast(err.message, 'bad'); }
  });

  // ---------- store link ----------
  const SL_STATUS = {
    stamped: '✓ نزل ختم', would: '✓ كان بينزل ختم (تجربة)', below: 'أقل من الحد', no_phone: 'بدون رقم جوال', no_card: 'ما عنده بطاقة',
    already: 'أخذ ختم بنفس اليوم', wholesale: 'جملة', reversed: '↩ رجع الختم (مرتجع)', gift_sale: 'بيعة هدية، بدون ختم', review: '⚠ بدها مراجعة منك',
  };
  const SL_MODE = { off: 'مطفي', test: 'وضع التجربة: بيقرأ الفواتير وما بيعطي أختام', live: 'شغّال: الأختام بتنزل للزبائن' };
  const SG_WHY = {
    low: 'الهدية انحسبت، بس الفاتورة قبل الخصم أقل من حد الهدية', no_ready: 'الزبون ما عنده هدية جاهزة', early: 'البيعة نفسها كمّلت الأختام. الهدية من البيعة اللي بعدها', bigger: 'الخصم أكبر من الهدية، والزبون عنده هدية جاهزة ما انحسبت',
    no_card: 'رقم الجوال ما عنده بطاقة ولاء', no_phone: 'ما انكتب رقم جوال',
  };
  function renderGifts(g) {
    $('#sgHow').textContent = `الكاشير بيكتب ${g.value} بخانة «خصم خاص» مع رقم الجوال${g.min ? `، على فاتورة ${g.min} ₪ أو أكثر قبل الخصم` : ''}، والهدية بتتسجّل مستلمة لحالها. أي خصم بنفس القيمة وما في هدية جاهزة بيطلع هون للمراجعة، وما بيلمس البطاقة.`;
    $('#sgStamp').checked = g.stamp;
    $('#sgProblem').textContent = g.problem ? `⚠ الهدايا ما عم تنقرأ: ${g.problem.message}. الأختام ماشية عادي.` : '';
    $('#sgAlerts').innerHTML = g.alerts.length ? `<h3>⚠ بدها مراجعة</h3><table><tbody>${g.alerts.map(a => `<tr><td class="num">${a.id}</td><td class="mut">${esc(a.day)} ${esc(a.time)}</td><td>${esc(a.shop)}</td><td>${esc(a.customer || '—')}</td><td class="num">خصم ${a.discount} ₪</td><td>${esc(SG_WHY[a.gift] || a.gift)}</td><td><button class="btn sm ghost" type="button" data-seen="${a.id}">راجعتها</button></td></tr>`).join('')}</tbody></table>` : '';
    $('#sgMonths').innerHTML = g.months.map(m => `<tr><td class="num">${esc(m.month)}</td><td>${esc(m.shop)}</td><td class="num">${m.count}</td><td class="num">${m.discount} ₪</td><td class="num">${m.sales} ₪</td></tr>`).join('') || '<tr><td colspan="5" class="mut">لسا ما في هدايا من البيع</td></tr>';
    $('#sgRows').innerHTML = g.recent.map(r => `<tr><td class="num">${r.id}</td><td class="mut">${esc(r.day)} ${esc(r.time)}</td><td>${esc(r.shop)}</td><td>${esc(r.customer || '—')}</td><td class="num">${r.amount} ₪</td><td class="num">${r.discount} ₪</td></tr>`).join('') || '<tr><td colspan="6" class="mut">لسا فاضي</td></tr>';
  }
  $('#sgStamp').addEventListener('change', async e => {
    try { renderStore(await api('/api/admin/store-link/gift-stamp', { method: 'PUT', body: { on: e.target.checked } })); toast('انحفظ ✓'); } catch (err) { e.target.checked = !e.target.checked; toast(err.message, 'bad'); }
  });
  $('#sgAlerts').addEventListener('click', async e => {
    const b = e.target.closest('button[data-seen]'); if (!b) return;
    try { renderStore(await api(`/api/admin/store-link/gifts/${b.dataset.seen}/seen`, { method: 'POST', body: {} })); } catch (err) { toast(err.message, 'bad'); }
  });
  let slTimer = null, reached = false;
  function renderStore(l) {
    renderGifts(l.gifts);
    $('#slState').innerHTML = `<span class="ok-dot ${l.mode === 'off' || l.health !== 'ok' ? 'off' : ''}"></span><b>${l.connected ? esc(SL_MODE[l.mode]) : 'لسا مش مربوط'}</b>${l.lastOk ? ` <span class="mut">· آخر قراءة ${esc(fmtDate(new Date(l.lastOk).toISOString()))}</span>` : ''}`;
    $('#slProblem').textContent = l.problem ? `⚠ ${l.problem.message}` : !l.connected && l.lastTry ? `⚠ آخر محاولة ربط ما زبطت (${fmtDate(new Date(l.lastTry.at).toISOString())}): ${l.lastTry.message}` : '';
    if (!l.connected && !reached) { reached = true; api('/api/admin/store-link/reach').then(r => { $('#slReach').textContent = r.ok ? '✓ السيرفر واصل لموقع المتجر' : `⚠ السيرفر مش واصل للمتجر: ${r.message}`; }).catch(() => {}); }
    if (l.connected) $('#slReach').textContent = '';
    $('#slModes').classList.toggle('hidden', !l.connected);
    $$('#slModes button').forEach(b => { b.disabled = b.dataset.mode === l.mode; });
    $('#slOff').classList.toggle('hidden', !l.connected);
    if (document.activeElement !== $('#slEmail') && l.email) $('#slEmail').value = l.email;
    const shop = id => (l.warehouses.find(w => w.id === id) || {}).name || '';
    if (!$('#slBranches').contains(document.activeElement)) {
      $('#slBranches').innerHTML = l.warehouses.length ? '<p class="mut" style="font-size:13.5px">فرع المتجر، وشو هو بنظام الولاء:</p>' + l.warehouses.map(w => `<div class="field"><label for="slb${esc(w.id)}">${esc(w.name)}</label><select class="input" id="slb${esc(w.id)}" data-w="${esc(w.id)}"><option value="">بدون فرع</option>${(S.branches || []).map(b => `<option value="${esc(b.id)}" ${l.branches[w.id] === b.id ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></div>`).join('') : '';
    }
    $('#slCounts').textContent = Object.keys(l.counts).length ? 'آخر 7 أيام: ' + Object.entries(l.counts).map(([k, n]) => `${SL_STATUS[k] || k}: ${n}`).join(' · ') : '';
    $('#slRows').innerHTML = l.recent.map(r => `<tr><td class="num">${r.id}</td><td>${r.kind === 'pos' ? esc(shop(r.warehouse) || 'POS') : 'أونلاين'}</td><td class="num">${r.amount != null ? r.amount + ' ₪' : ''}</td><td>${r.customer ? esc(r.customer) : r.phoneEnd ? `<span class="mut ltr">…${esc(r.phoneEnd)}</span>` : '—'}</td><td>${esc(SL_STATUS[r.status] || r.status)}</td><td class="mut">${fmtDate(new Date(r.seen_at).toISOString())}</td></tr>`).join('') || '<tr><td colspan="6" class="mut">لسا ما في فواتير جديدة من وقت الربط</td></tr>';
  }
  async function loadStore() {
    renderStore(await api('/api/admin/store-link'));
    clearTimeout(slTimer);
    slTimer = setTimeout(() => { if (!$('[data-view="store"]').classList.contains('hidden')) loadStore().catch(() => {}); }, 20000);
  }
  $('#slForm button').disabled = false; // off in the HTML: without this script the browser would post the form itself
  $('#slForm').addEventListener('submit', async e => {
    e.preventDefault();
    const btn = $('#slForm button'); btn.disabled = true; btn.textContent = 'عم نجرّب الدخول…';
    try {
      renderStore(await api('/api/admin/store-link', { method: 'POST', body: { email: $('#slEmail').value, password: $('#slPass').value } }));
      $('#slPass').value = '';
      toast('انربط المتجر ✓', 'ok', 5000);
    } catch (err) { toast(err.message, 'bad', 7000); loadStore().catch(() => {}); } finally { btn.disabled = false; btn.textContent = 'ربط وتجربة'; }
  });
  $('#slModes').addEventListener('click', async e => {
    const b = e.target.closest('button[data-mode]'); if (!b) return;
    if (b.dataset.mode === 'live' && !confirm('من هلأ كل بيعة جديدة بتستحق ختم بينزل ختمها لحاله، والزبون بيوصله إشعار. نشغّل؟')) return;
    b.disabled = true;
    try { renderStore(await api('/api/admin/store-link/mode', { method: 'PUT', body: { mode: b.dataset.mode } })); toast('تمام ✓'); }
    catch (err) { b.disabled = false; toast(err.message, 'bad', 7000); }
  });
  $('#slBranches').addEventListener('change', async e => {
    const sel = e.target.closest('select[data-w]'); if (!sel) return;
    try { await api('/api/admin/store-link/branches', { method: 'PUT', body: { [sel.dataset.w]: sel.value } }); toast('انحفظ ✓'); } catch (err) { toast(err.message, 'bad'); }
  });
  $('#slOff').addEventListener('click', async () => {
    if (!confirm('الختم التلقائي بيوقف، وكلمة سر المستخدم بتنمسح من هون. متأكد؟')) return;
    try { $('#slEmail').value = ''; renderStore(await api('/api/admin/store-link', { method: 'DELETE', body: {} })); } catch (err) { toast(err.message, 'bad'); }
  });

  // ---------- log ----------
  async function loadLog() {
    const r = await api(`/api/admin/events?type=${encodeURIComponent($('#logType').value)}&branch=${encodeURIComponent($('#logBranch').value)}`);
    $('#logRows').innerHTML = r.events.map(e => `<tr><td class="mut">${fmtDate(e.created_at)}</td><td>${esc(EVENT_LABEL[e.type] || e.type)}${e.undone ? ' <span class="mut">(ملغي)</span>' : ''}</td><td class="mut">${esc(e.branch_name || '')}</td>
      <td>${e.customer_id ? `<a href="#customers" data-cid="${e.customer_id}">${esc(e.customer_name || '')}</a>` : '—'}</td><td class="num">${e.amount != null ? e.amount + ' ₪' : ''}</td><td>${esc(e.staff)}</td><td class="mut">${esc(e.note)}</td></tr>`).join('') || '<tr><td colspan="7" class="mut">لسا فاضي</td></tr>';
  }
  $('#logType').addEventListener('change', loadLog);
  $('#logBranch').addEventListener('change', loadLog);
  $('#logRows').addEventListener('click', e => { const a = e.target.closest('a[data-cid]'); if (a) { e.preventDefault(); openCustomer(Number(a.dataset.cid)); } });

  boot();
})();
