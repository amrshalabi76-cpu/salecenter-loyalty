'use strict';
(() => {
  let cfg = null;        // program config
  let cur = null;        // current customer
  let lastEventId = null;
  let nfcLinkMode = false;
  let busy = false;

  // ---------- auth ----------
  async function boot() {
    const me = await api('/api/me');
    if (!me.role) return showLogin();
    try { cfg = await api('/api/cashier/config'); } catch { return showLogin(); }
    $('#who').textContent = `${cfg.branchName ? cfg.branchName + ' · ' : ''}${cfg.staff}${cfg.role === 'admin' ? ' (مدير)' : ''}`;
    $('#logout').classList.remove('hidden');
    $('#loginView').classList.add('hidden');
    $('#app').classList.remove('hidden');
    loadLog();
    setInterval(loadLog, 30000);
  }
  let staffList = [], branchList = [];
  function syncBranchField() {
    const emp = staffList.find(s => String(s.id) === $('#lstaff').value);
    const fixed = emp && emp.branch;
    if (fixed) $('#lbranch').value = emp.branch;
    $('#lbranchField').classList.toggle('hidden', branchList.length < 2 || !!fixed);
  }
  async function showLogin() {
    $('#app').classList.add('hidden');
    $('#loginView').classList.remove('hidden');
    try {
      const [{ branches }, { staff }] = await Promise.all([api('/api/branches'), api('/api/staff-list')]);
      branchList = branches; staffList = staff;
      $('#lbranch').innerHTML = (branches.length > 1 ? '<option value="">اختار الفرع…</option>' : '') + branches.map(b => `<option value="${esc(b.id)}">${esc(b.name)}</option>`).join('');
      const last = localStorage.getItem('sc_branch');
      if (last && branches.some(b => b.id === last)) $('#lbranch').value = last;
      const useStaff = staff.length > 0;
      $('#lstaffField').classList.toggle('hidden', !useStaff);
      $('#lnameField').classList.toggle('hidden', useStaff);
      $('#lpinLabel').textContent = useStaff ? 'رمزك الشخصي' : 'رمز الكاشير';
      if (useStaff) {
        $('#lstaff').innerHTML = '<option value="">اختار اسمك…</option>' + staff.map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join('');
        const lastStaff = localStorage.getItem('sc_staff_id');
        if (lastStaff && staff.some(s => String(s.id) === lastStaff)) $('#lstaff').value = lastStaff;
      }
      syncBranchField();
    } catch { /* ignore */ }
    $('#lname').value = localStorage.getItem('sc_staff') || '';
    ($('#lstaff').value || $('#lname').value ? $('#lpin') : (staffList.length ? $('#lstaff') : $('#lname'))).focus();
  }
  $('#lstaff').addEventListener('change', () => { syncBranchField(); $('#lpin').focus(); });
  $('#loginForm').addEventListener('submit', async e => {
    e.preventDefault();
    $('#lerr').textContent = '';
    try {
      const body = staffList.length
        ? { role: 'cashier', staffId: $('#lstaff').value, pin: $('#lpin').value, branch: $('#lbranch').value }
        : { role: 'cashier', name: $('#lname').value, pin: $('#lpin').value, branch: $('#lbranch').value };
      if (staffList.length && !body.staffId) throw new Error('اختار اسمك من القائمة');
      await api('/api/login', { method: 'POST', body });
      localStorage.setItem('sc_staff', $('#lname').value);
      if (body.staffId) localStorage.setItem('sc_staff_id', body.staffId);
      localStorage.setItem('sc_branch', $('#lbranch').value);
      $('#lpin').value = '';
      boot();
    } catch (err) { $('#lerr').textContent = err.message; }
  });
  $('#logout').addEventListener('click', async () => { await api('/api/logout', { method: 'POST', body: {} }); location.reload(); });

  // ---------- scanner (keyboard-wedge: fast keystrokes ending with Enter) ----------
  let burst = '', burstStart = 0, lastKey = 0, burstTarget = null, burstValue = '';
  document.addEventListener('keydown', e => {
    if ($('#app').classList.contains('hidden') || $('#newDlg').open) return;
    const now = performance.now();
    if (e.key === 'Enter') {
      const fast = burst.length >= 6 && (now - burstStart) / burst.length < 45;
      if (fast && burstTarget !== $('#scanInput')) {
        e.preventDefault();
        if (burstTarget && 'value' in burstTarget) burstTarget.value = burstValue; // remove scanned chars from other inputs
        handleScan(burst);
      }
      burst = '';
      return;
    }
    if (e.key.length !== 1) return;
    if (now - lastKey > 100) { burst = ''; burstStart = now; burstTarget = document.activeElement; burstValue = burstTarget && 'value' in burstTarget ? burstTarget.value : ''; }
    burst += e.key;
    lastKey = now;
  }, true);

  $('#scanForm').addEventListener('submit', e => {
    e.preventDefault();
    const v = $('#scanInput').value.trim();
    $('#scanInput').value = '';
    if (v) handleScan(v);
  });

  function scanState(msg, wait) {
    $('#scanMsg').textContent = msg;
    $('#led').classList.toggle('wait', !!wait);
  }

  async function handleScan(raw) {
    if (busy) return;
    if (nfcLinkMode && cur) return linkNfc(raw);
    busy = true;
    scanState('جاري البحث…', true);
    try {
      const r = await api(`/api/cashier/lookup?q=${encodeURIComponent(raw)}`);
      if (r.customer) { showCustomer(r.customer); lastEventId = null; updateUndo(); scanState(`تمت القراءة: ${r.customer.name}`); beep(880); }
      else showMatches(r.matches);
    } catch (err) {
      if (err.data && err.data.matches && err.data.matches.length) showMatches(err.data.matches);
      else { scanState(err.message || 'ما لقينا الزبون', false); toast(err.message || 'ما لقينا الزبون', 'bad'); beep(220); }
    } finally { busy = false; }
  }

  function showMatches(list) {
    $('#empty').classList.add('hidden');
    $('#cust').classList.add('hidden');
    const box = $('#matches');
    box.classList.remove('hidden');
    box.innerHTML = '<h3 style="margin-bottom:6px">اختر الزبون</h3>' + list.map(c =>
      `<div class="match"><div><b>${esc(c.name)}</b><div class="mut ltr num" style="text-align:right">${esc(c.phone)}</div></div><button class="btn sm" data-id="${c.id}" data-code="${esc(c.code)}">اختيار</button></div>`).join('');
    $$('button', box).forEach(b => b.addEventListener('click', () => handleScan(b.dataset.code)));
    scanState(`لقينا ${list.length} نتائج`);
  }

  // ---------- customer panel ----------
  function showCustomer(c) {
    cur = c;
    $('#empty').classList.add('hidden');
    $('#matches').classList.add('hidden');
    $('#cust').classList.remove('hidden');
    const ready = c.rewards_available > 0;
    $('#cName').textContent = c.name;
    $('#cPhone').textContent = c.phone.replace(/^(\d{3})(\d{3})(\d{4})$/, '$1 $2 $3');
    $('#cCount').textContent = `${c.stamps}/${cfg.stampsRequired}`;
    $('#cVisits').textContent = `مجموع الأختام ${c.total_stamps}`;
    renderDots($('#cDots'), c.stamps, cfg.stampsRequired, false);
    const st = $('#cStatus');
    const remaining = cfg.stampsRequired - c.stamps;
    st.classList.toggle('ready', ready);
    st.textContent = ready
      ? `🎁 عنده ${c.rewards_available > 1 ? c.rewards_available + ' هدايا جاهزة' : 'هدية جاهزة'}: ${cfg.rewardTitle}${cfg.rewardMinPurchase > 0 ? ` (على فاتورة ${cfg.rewardMinPurchase} ₪ أو أكثر قبل الخصم)` : ''}`
      : `${c.stamps} من ${cfg.stampsRequired} · باقي ${remaining} للهدية`;
    const rb = $('#redeemBtn');
    rb.classList.toggle('hidden', !ready);
    rb.textContent = `سلّم الهدية: ${cfg.rewardTitle}`;
    $('#amountRow').classList.toggle('hidden', false);
    $('#amount').placeholder = cfg.minPurchase > 0 ? `الحد الأدنى ${cfg.minPurchase}` : 'اختياري';
    $('#cNotes').textContent = [c.home_branch_name ? `سجّل بـ${c.home_branch_name}` : '', c.nfc ? `بطاقة NFC مربوطة` : '', c.wallet_apple ? 'Apple Wallet ✓' : '', c.wallet_google ? 'Google Wallet ✓' : '', c.notes].filter(Boolean).join(' · ');
    $('#nfcBtn').textContent = c.nfc ? 'تغيير بطاقة NFC' : 'ربط بطاقة NFC';
    $('#custCard').classList.remove('flash'); void $('#custCard').offsetWidth; $('#custCard').classList.add('flash');
  }
  function updateUndo() { $('#undoBtn').disabled = !lastEventId; }

  $('#stampBtn').addEventListener('click', () => stamp(false));
  async function stamp(force) {
    if (!cur || busy) return;
    busy = true;
    $('#stampBtn').disabled = true;
    try {
      const amount = $('#amount').value.trim();
      const r = await api('/api/cashier/stamp', { method: 'POST', body: { customerId: cur.id, amount: amount === '' ? null : amount.replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)), force } });
      lastEventId = r.eventId; updateUndo();
      $('#amount').value = '';
      showCustomer(r.customer);
      if (r.completed) { toast(`🎁 كمّل البطاقة! ${cfg.rewardTitle} جاهزة`, 'ok', 5000); beep(1200); }
      else toast(`تم إضافة ختم ✓ (${r.customer.stamps}/${cfg.stampsRequired})`);
      loadLog();
    } catch (err) {
      if (cfg.role === 'admin' && (err.code === 'DAILY_LIMIT' || err.code === 'MIN_PURCHASE') && confirm(`${err.message}\n\nبدك تضيف الختم على مسؤوليتك؟`)) { busy = false; $('#stampBtn').disabled = false; return stamp(true); }
      toast(err.message, 'bad', 4000); beep(220);
    } finally { busy = false; $('#stampBtn').disabled = false; }
  }

  $('#redeemBtn').addEventListener('click', async () => {
    if (!cur || busy) return;
    if (!confirm(`تسليم "${cfg.rewardTitle}" لـ ${cur.name}؟`)) return;
    busy = true;
    try {
      const r = await api('/api/cashier/redeem', { method: 'POST', body: { customerId: cur.id } });
      lastEventId = r.eventId; updateUndo();
      showCustomer(r.customer);
      toast('تم تسليم الهدية ✓');
      loadLog();
    } catch (err) { toast(err.message, 'bad'); } finally { busy = false; }
  });

  $('#undoBtn').addEventListener('click', async () => {
    if (!lastEventId || busy) return;
    busy = true;
    try {
      const r = await api('/api/cashier/undo', { method: 'POST', body: { eventId: lastEventId } });
      lastEventId = null; updateUndo();
      showCustomer(r.customer);
      toast('تم التراجع');
      loadLog();
    } catch (err) { toast(err.message, 'bad'); } finally { busy = false; }
  });

  $('#waBtn').addEventListener('click', () => {
    if (!cur) return;
    const msg = `أهلاً ${cur.name} 👋\nهاي بطاقة الولاء تبعتك من سيل سنتر:\n${cur.card_url}\nاعرض الكود للكاشير مع كل شراء 🧡`;
    const phone = cur.phone.replace(/^0/, '970');
    window.open(`https://wa.me/${phone}?text=${encodeURIComponent(msg)}`, '_blank', 'noopener');
  });

  $('#nfcBtn').addEventListener('click', () => {
    if (!cur) return;
    nfcLinkMode = !nfcLinkMode;
    $('#nfcBtn').textContent = nfcLinkMode ? 'إلغاء الربط' : (cur.nfc ? 'تغيير بطاقة NFC' : 'ربط بطاقة NFC');
    scanState(nfcLinkMode ? `قرّب بطاقة NFC من القارئ لربطها مع ${cur.name}` : 'الماسح جاهز.', nfcLinkMode);
  });
  async function linkNfc(raw) {
    nfcLinkMode = false;
    try {
      const r = await api('/api/cashier/link-nfc', { method: 'POST', body: { customerId: cur.id, nfc: raw } });
      showCustomer(r.customer);
      toast('تم ربط البطاقة ✓');
      scanState('الماسح جاهز.');
    } catch (err) { toast(err.message, 'bad'); scanState('الماسح جاهز.'); }
  }

  // ---------- new customer ----------
  $('#newBtn').addEventListener('click', () => { $('#nErr').textContent = ''; $('#newDlg').showModal(); $('#nName').focus(); });
  $('#newForm').addEventListener('submit', async e => {
    if (e.submitter && e.submitter.value === 'cancel') return;
    e.preventDefault();
    try {
      const r = await api('/api/cashier/register', { method: 'POST', body: { name: $('#nName').value, phone: $('#nPhone').value } });
      $('#newDlg').close();
      $('#nName').value = ''; $('#nPhone').value = '';
      showCustomer(r.customer);
      toast(r.existing ? 'الزبون مسجّل من قبل، فتحنا بطاقته' : 'تم تسجيل الزبون ✓ ابعتله الرابط واتساب');
      loadLog();
    } catch (err) { $('#nErr').textContent = err.message; }
  });

  // ---------- log ----------
  async function loadLog() {
    try {
      const { events } = await api('/api/cashier/recent');
      $('#log').innerHTML = events.filter(e => e.customer_id).map(e =>
        `<li><span>${esc(e.customer_name || '—')}</span><span class="mut">${esc(EVENT_LABEL[e.type] || e.type)}${e.undone ? ' (ملغي)' : ''} · ${new Date(e.created_at).toLocaleTimeString('ar-PS-u-nu-latn', { hour: '2-digit', minute: '2-digit' })}</span></li>`).join('') || '<li class="mut">لسا ما في عمليات</li>';
    } catch (err) { if (err.status === 401) showLogin(); }
  }

  // ---------- camera ----------
  let stream = null, raf = 0;
  $('#camBtn').addEventListener('click', async () => {
    if (stream) return stopCam();
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      const v = $('#video');
      v.srcObject = stream; v.classList.remove('hidden'); await v.play();
      $('#camBtn').textContent = '✕ سكّر الكاميرا';
      const cv = $('#canvas'), ctx = cv.getContext('2d', { willReadFrequently: true });
      let lastHit = '';
      const tick = () => {
        if (!stream) return;
        if (v.readyState === v.HAVE_ENOUGH_DATA) {
          cv.width = v.videoWidth; cv.height = v.videoHeight;
          ctx.drawImage(v, 0, 0);
          const code = window.jsQR(ctx.getImageData(0, 0, cv.width, cv.height).data, cv.width, cv.height, { inversionAttempts: 'dontInvert' });
          if (code && code.data && code.data !== lastHit) { lastHit = code.data; handleScan(code.data); setTimeout(() => { lastHit = ''; }, 3000); }
        }
        raf = requestAnimationFrame(tick);
      };
      tick();
    } catch { toast('ما قدرنا نفتح الكاميرا', 'bad'); stopCam(); }
  });
  function stopCam() {
    cancelAnimationFrame(raf);
    if (stream) stream.getTracks().forEach(t => t.stop());
    stream = null;
    $('#video').classList.add('hidden');
    $('#camBtn').textContent = '📷 مسح بالكاميرا';
  }

  // ---------- beep ----------
  let actx = null;
  function beep(freq) {
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      const o = actx.createOscillator(), g = actx.createGain();
      o.frequency.value = freq; o.connect(g); g.connect(actx.destination);
      g.gain.setValueAtTime(0.12, actx.currentTime); g.gain.exponentialRampToValueAtTime(0.0001, actx.currentTime + 0.18);
      o.start(); o.stop(actx.currentTime + 0.2);
    } catch { /* no audio */ }
  }

  boot();
})();
