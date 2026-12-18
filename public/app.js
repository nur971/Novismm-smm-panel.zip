(() => {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const token = window.__token;
  const tg = window.Telegram && window.Telegram.WebApp;

  // সাপোর্ট লিংক: এখানে নিজের টেলিগ্রাম ও হোয়াটসঅ্যাপ লিংক বসান (ফাঁকা রাখলে বাটনে মেসেজ আসবে)
  const SUPPORT = { agents: [], channel: '', whatsapp: '', helpline: '' }; // অ্যাডমিন প্যানেল থেকে সেট হয়

  const PLATFORMS = {
    ig: /instagram/i, fb: /facebook|\bfb\b/i, yt: /youtube/i, tt: /tiktok/i,
    tgm: /telegram/i, x: /twitter|\bx\b|tweet/i, wa: /whatsapp/i,
  };
  let services = [];
  let platform = 'all';
  let query = '';

  async function api(path, body) {
    const r = await fetch('/api' + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: body ? JSON.stringify(body) : undefined,
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'ত্রুটি হয়েছে');
    return d;
  }
  function toast(m, bad) {
    const t = $('#toast');
    if (!t) return;
    t.textContent = m;
    t.className = 'show' + (bad ? ' bad' : '');
    clearTimeout(toast.h);
    toast.h = setTimeout(() => (t.className = ''), 3000);
  }
  function show(v) {
    document.querySelectorAll('[data-view]').forEach((e) => (e.hidden = e.dataset.view !== v));
    document.querySelectorAll('#nav button').forEach((b) => b.classList.toggle('on', b.dataset.go === v));
    if (v === 'orders') loadOrders();
    if (v === 'funds') loadFunds();
  }
  let balVal = 0;
  let balHidden = false;
  try { balHidden = localStorage.getItem('bh') === '1'; } catch {}
  function renderBal() {
    $('#stBal').textContent = balHidden ? '****' : balVal.toFixed(2);
    $('#eyeBtn').innerHTML = '<svg><use href="#' + (balHidden ? 'i-eyeoff' : 'i-eye') + '"/></svg>';
  }
  function setBalance(b) {
    balVal = Number(b) || 0;
    renderBal();
  }
  function setProfile(user) {
    const tu = (tg && tg.initDataUnsafe && tg.initDataUnsafe.user) || {};
    const name = user.name || [tu.first_name, tu.last_name].filter(Boolean).join(' ') || 'User';
    const uname = user.username || tu.username || '';
    const photo = user.photoUrl || tu.photo_url || '';
    const first = name.trim().charAt(0).toUpperCase() || 'U';
    $('#uName').textContent = name;
    const tid = user.telegramId || tu.id || '';
    $('#uUser').textContent = (uname ? '@' + uname + ' • ' : '') + (tid ? 'ID: ' + tid : '');
    $('#picTxt').textContent = first;
    $('#avTxt').textContent = first;
    [['#pic', '#picTxt'], ['#avImg', '#avTxt']].forEach(([i, t]) => {
      const img = $(i);
      img.onerror = () => { img.hidden = true; $(t).hidden = false; };
      img.onload = () => { img.hidden = false; $(t).hidden = true; };
      if (photo) img.src = photo;
    });
  }
  async function loadStats() {
    try {
      const list = await api('/orders');
      $('#stOrders').textContent = list.length;
      const spent = list.filter((o) => o.status !== 'Canceled').reduce((a, o) => a + (o.charge || 0), 0);
      $('#stSpent').textContent = spent.toFixed(2) + ' ৳';
    } catch {}
  }
  async function enter(user) {
    setProfile(user);
    if (user.role === 'admin' && !document.querySelector('#nav [data-go="admin"]')) {
      const b = document.createElement('button');
      b.dataset.go = 'admin';
      b.textContent = 'অ্যাডমিন';
      $('#nav').appendChild(b);
    }
    setBalance(user.balance);
    api('/config').then(applyConfig).catch(() => {});
    services = await api('/services');
    setPlatform('all');
    show('order');
    loadStats();
  }

  // ----- platform / search / category / service -----
  function matches(s) {
    if (platform === 'all') return true;
    const cat = String(s.category || '');
    if (platform === 'more') return !Object.values(PLATFORMS).some((re) => re.test(cat));
    return PLATFORMS[platform].test(cat);
  }
  function visible() {
    return services.filter((s) => matches(s) && (!query || `${s.id} ${s.name} ${s.category}`.toLowerCase().includes(query)));
  }
  function setPlatform(p) {
    platform = p;
    document.querySelectorAll('.pbtn').forEach((b) => b.classList.toggle('on', b.dataset.p === p));
    $('#platSel').value = p;
    fillCats();
  }
  function fillCats() {
    const cats = [...new Set(visible().map((s) => s.category))];
    $('#cat').innerHTML = cats.length
      ? cats.map((c) => `<option>${esc(c)}</option>`).join('')
      : '<option value="">কোনো সার্ভিস পাওয়া যায়নি</option>';
    fillServices();
  }
  function fillServices() {
    const list = visible().filter((s) => s.category === $('#cat').value);
    $('#svc').innerHTML = list.map((s) => `<option value="${esc(s.id)}">${esc(s.id)} - ${esc(s.name)}</option>`).join('');
    updateInfo();
  }
  function current() {
    return services.find((s) => String(s.id) === $('#svc').value);
  }
  function updateInfo() {
    const s = current();
    const box = $('#svcInfo');
    if (!s) { box.hidden = true; $('#total').hidden = true; return; }
    box.hidden = false;
    box.textContent = `প্রতি ১০০০: ${s.rate} ৳ | সর্বনিম্ন ${s.min} | সর্বোচ্চ ${s.max}`;
    const q = parseInt($('#qty').value, 10) || 0;
    const t = $('#total');
    if (!q) { t.hidden = true; return; }
    const price = ((s.rateRaw || s.rate) * q) / 1000;
    t.hidden = false;
    t.classList.toggle('bad', q < s.min || q > s.max);
    t.innerHTML = `<span>${q.toLocaleString('en-US')} টি</span><b>= ${price.toFixed(2)} ৳</b>` +
      (q < s.min || q > s.max ? `<small>পরিমাণ ${s.min} থেকে ${s.max} এর মধ্যে দিন</small>` : '');
  }

  $('#pgrid').addEventListener('click', (e) => {
    const b = e.target.closest('.pbtn');
    if (!b) return;
    setPlatform(platform === b.dataset.p ? 'all' : b.dataset.p);
  });
  $('#platSel').addEventListener('change', (e) => setPlatform(e.target.value));
  $('#search').addEventListener('input', (e) => { query = e.target.value.trim().toLowerCase(); fillCats(); });
  $('#cat').addEventListener('change', fillServices);
  $('#svc').addEventListener('change', updateInfo);
  $('#qty').addEventListener('input', updateInfo);
  $('#eyeBtn').addEventListener('click', () => {
    balHidden = !balHidden;
    try { localStorage.setItem('bh', balHidden ? '1' : '0'); } catch {}
    renderBal();
  });
  $('#addMoney').addEventListener('click', () => show('funds'));
  $('#myOrders').addEventListener('click', () => show('orders'));
  $('#massBtn').addEventListener('click', () => toast('মাস অর্ডার শীঘ্রই আসছে'));

  // ----- order -----
  $('#orderBtn').addEventListener('click', async () => {
    const btn = $('#orderBtn');
    btn.disabled = true;
    try {
      const d = await api('/order', { service: $('#svc').value, link: $('#link').value.trim(), quantity: $('#qty').value });
      setBalance(d.balance);
      $('#link').value = '';
      $('#qty').value = '';
      updateInfo();
      toast('অর্ডার হয়ে গেছে');
      loadStats();
    } catch (e) { toast(e.message, true); }
    btn.disabled = false;
  });

  async function loadOrders() {
    try {
      const list = await api('/orders');
      $('#orderList').innerHTML = list.length
        ? list.map((o) => `<div class="row"><div>#${esc(o._id.slice(-6))} ${esc(o.serviceName)}<small>${esc(o.link)}</small><small>${o.quantity} টি, ${o.charge} ৳</small></div><span class="tag ${esc(o.status)}">${esc(o.status)}</span></div>`).join('')
        : '<p class="center">এখনও কোনো অর্ডার নেই</p>';
    } catch (e) { toast(e.message, true); }
  }
  async function loadFunds() {
    try {
      const [cfg, list, me] = await Promise.all([api('/config'), api('/funds'), api('/me')]);
      setBalance(me.balance);
      applyConfig(cfg);
      $('#payInfo').textContent = cfg.payInfo;
      $('#fundList').innerHTML = list.length
        ? list.map((f) => `<div class="row"><div>${esc(f.method)} - ${f.amount} ৳<small>${esc(f.trxId)}</small></div><span class="tag ${esc(f.status)}">${esc(f.status)}</span></div>`).join('')
        : '<p class="center">কোনো অনুরোধ নেই</p>';
    } catch (e) { toast(e.message, true); }
  }
  $('#fundBtn').addEventListener('click', async () => {
    try {
      await api('/fund', { method: $('#method').value, amount: $('#amount').value, trxId: $('#trx').value });
      $('#amount').value = '';
      $('#trx').value = '';
      toast('জমা দেওয়া হয়েছে, অ্যাডমিন যাচাই করে ব্যালেন্স যোগ করবেন');
      loadFunds();
    } catch (e) { toast(e.message, true); }
  });
  $('#payBtn').addEventListener('click', async () => {
    const btn = $('#payBtn');
    btn.disabled = true;
    try {
      const d = await api('/pay/create', { amount: $('#payAmt').value });
      if (tg && tg.openLink) tg.openLink(d.url);
      else window.open(d.url, '_blank');
    } catch (e) { toast(e.message, true); }
    btn.disabled = false;
  });

  if (window.__vis) document.removeEventListener('visibilitychange', window.__vis);
  window.__vis = () => {
    const f = $('[data-view="funds"]');
    if (!document.hidden && f && !f.hidden) loadFunds();
  };
  document.addEventListener('visibilitychange', window.__vis);

  // ----- header: menu, support, dark mode -----
  $('#menuBtn').addEventListener('click', () => { $('#nav').hidden = !$('#nav').hidden; });
  $('#nav').addEventListener('click', (e) => {
    const go = e.target.dataset.go;
    if (!go) return;
    $('#nav').hidden = true;
    if (go === 'admin') { window.loadPage('admin'); return; }
    if (go === 'live') { openLive(); return; }
    show(go);
  });
  function applyConfig(cfg) {
    SUPPORT.agents = Array.isArray(cfg.supportAgents) ? cfg.supportAgents : [];
    SUPPORT.channel = cfg.channel || '';
    const live = SUPPORT.agents.length > 0 || !!SUPPORT.channel;
    $('#lsBtn').hidden = !live;
    $('#navLive').hidden = !live;
    SUPPORT.whatsapp = cfg.supportWhatsapp || '';
    SUPPORT.helpline = cfg.helpline || '';
    $('#supTg').hidden = !live;
    $('#supWa').hidden = !SUPPORT.whatsapp;
    $('#supHl').hidden = !SUPPORT.helpline;
    const mt = $('#maint');
    mt.hidden = !cfg.maintenance;
    mt.textContent = cfg.maintMsg || '';
    if (cfg.minDeposit) $('label[for="payAmt"]').textContent = `পরিমাণ (টাকা, সর্বনিম্ন ${cfg.minDeposit})`;
  }
  function openSupport(url) {
    if (!url) return toast('সাপোর্ট লিংক সেট করা নেই', true);
    if (tg && /^https:\/\/t\.me\//.test(url) && tg.openTelegramLink) tg.openTelegramLink(url);
    else if (tg && tg.openLink) tg.openLink(url);
    else window.open(url, '_blank');
  }
  function openLive() {
    $('#lsAgents').innerHTML = SUPPORT.agents.length
      ? SUPPORT.agents.map((a, i) => `<button class="agent" data-url="${esc(a.url)}"><span class="av">${esc(a.user.charAt(0).toUpperCase())}</span><span class="tx"><b>সাপোর্ট ${i + 1}</b><small>@${esc(a.user)}</small></span><span class="go">মেসেজ করুন</span></button>`).join('')
      : '';
    $('#lsChan').hidden = !SUPPORT.channel;
    $('#lsModal').hidden = false;
  }
  $('#supTg').addEventListener('click', openLive);
  $('#lsBtn').addEventListener('click', openLive);
  $('#lsClose').addEventListener('click', () => { $('#lsModal').hidden = true; });
  $('#lsModal').addEventListener('click', (e) => {
    if (e.target.id === 'lsModal') { $('#lsModal').hidden = true; return; }
    const b = e.target.closest('.agent');
    if (b) openSupport(b.dataset.url);
  });
  $('#lsChan').addEventListener('click', () => openSupport(SUPPORT.channel));
  $('#supWa').addEventListener('click', () => openSupport(SUPPORT.whatsapp));
  $('#supHl').addEventListener('click', () => {
    $('#hlNum').textContent = SUPPORT.helpline;
    $('#hlCall').href = 'tel:' + SUPPORT.helpline.replace(/[^\d+]/g, '');
    $('#hlModal').hidden = false;
  });
  $('#hlClose').addEventListener('click', () => { $('#hlModal').hidden = true; });
  $('#hlModal').addEventListener('click', (e) => { if (e.target.id === 'hlModal') $('#hlModal').hidden = true; });
  $('#hlCopy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(SUPPORT.helpline); toast('নাম্বার কপি হয়েছে'); }
    catch { toast(SUPPORT.helpline); }
  });

  let dark = false;
  try { dark = localStorage.getItem('dk') === '1'; } catch {}
  function applyDark(on) {
    document.body.classList.toggle('dark', on);
    try {
      if (tg) {
        tg.setHeaderColor(on ? '#14131C' : '#F2F4F8');
        tg.setBackgroundColor(on ? '#14131C' : '#F2F4F8');
      }
    } catch {}
  }
  applyDark(dark);
  $('#darkBtn').addEventListener('click', () => {
    dark = !dark;
    applyDark(dark);
    try { localStorage.setItem('dk', dark ? '1' : '0'); } catch {}
  });

  (async () => {
    try { await enter(await api('/me')); } catch (e) { toast(e.message, true); }
  })();
})();
