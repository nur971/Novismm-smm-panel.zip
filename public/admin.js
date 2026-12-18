(() => {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const who = (u) => (u ? (u.username ? '@' + u.username : '') || u.telegramId || '-' : '-');
  const token = window.__token;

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
  // দুইবার চাপলে কাজ হবে (ভুলে চাপ পড়লে সমস্যা এড়াতে)
  function sure(btn, text) {
    if (btn.dataset.sure === '1') { btn.dataset.sure = ''; return true; }
    btn.dataset.sure = '1';
    const old = btn.textContent;
    btn.textContent = 'নিশ্চিত?';
    setTimeout(() => { btn.dataset.sure = ''; btn.textContent = old; }, 3000);
    return false;
  }

  // ----- tabs -----
  const loaders = { home: loadHome, set: loadSet, funds: loadFunds, orders: loadOrders, users: loadUsers, cast: () => {} };
  function showTab(t) {
    document.querySelectorAll('[data-tab]').forEach((e) => (e.hidden = e.dataset.tab !== t));
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.t === t));
    loaders[t]();
  }
  $('#tabs').addEventListener('click', (e) => { if (e.target.dataset.t) showTab(e.target.dataset.t); });
  $('#back').addEventListener('click', () => window.loadPage('app'));

  // ----- home -----
  async function loadHome() {
    try {
      const s = await api('/admin/stats');
      $('#stats').innerHTML = [
        ['ইউজার', s.users], ['মোট অর্ডার', s.orders], ['আজকের অর্ডার', s.todayOrders], ['পেন্ডিং ফান্ড', s.pendingFunds],
        ['ইউজারদের মোট ব্যালেন্স', s.totalBalance + ' ৳'], ['প্রোভাইডার ব্যালেন্স', s.providerBalance || '-'],
        ['সার্ভিস', s.services], ['লাভ %', s.markup],
      ].map(([k, v]) => `<div class="stat"><b>${esc(v)}</b>${k}</div>`).join('');
    } catch (e) { toast(e.message, true); }
  }
  $('#syncBtn').addEventListener('click', async () => {
    try { const d = await api('/admin/sync', {}); toast(d.services + ' টি সার্ভিস লোড হয়েছে'); loadHome(); } catch (e) { toast(e.message, true); }
  });

  // ----- settings -----
  function preview() {
    const m = parseFloat($('#mk').value), r = parseFloat($('#rm').value);
    $('#mkPrev').textContent = m >= 0 && r > 0
      ? `উদাহরণ: প্রোভাইডারে ১ ডলার রেট হলে ইউজারের কাছে প্রতি ১০০০ = ${(r * (1 + m / 100)).toFixed(2)} ৳`
      : '';
  }
  async function loadSet() {
    try {
      const c = await api('/admin/settings');
      $('#mk').value = c.markup;
      $('#rm').value = c.rateMult;
      $('#md').value = c.minDeposit;
      [1, 2, 3].forEach((n) => { $('#ag' + n).value = c.agents[n - 1] ? '@' + c.agents[n - 1] : ''; });
      $('#chn').value = c.channel;
      $('#swa').value = c.waNum;
      $('#hl').value = c.helpline;
      $('#pi').value = c.payInfo;
      $('#wl').value = c.welcome;
      $('#mt').value = c.maintenance ? '1' : '0';
      $('#mm').value = c.maintMsg;
      preview();
    } catch (e) { toast(e.message, true); }
  }
  $('#mk').addEventListener('input', preview);
  $('#rm').addEventListener('input', preview);
  $('#mkBtn').addEventListener('click', async () => {
    try {
      await api('/admin/settings', {
        markup: $('#mk').value, rateMult: $('#rm').value, minDeposit: $('#md').value,
        agents: [$('#ag1').value, $('#ag2').value, $('#ag3').value], channel: $('#chn').value, waNum: $('#swa').value, helpline: $('#hl').value,
        payInfo: $('#pi').value, welcome: $('#wl').value, maintenance: $('#mt').value === '1', maintMsg: $('#mm').value,
      });
      toast('সেভ হয়েছে');
      loadSet();
    } catch (e) { toast(e.message, true); }
  });

  // ----- funds -----
  async function loadFunds() {
    try {
      const f = await api('/admin/funds');
      $('#funds').innerHTML = f.length
        ? f.map((x) => `<div class="row"><div>${esc(who(x.user))} - ${esc(x.amount)} ৳<small>${esc(x.method)} / ${esc(x.trxId)}</small></div><div class="btns"><button class="small" data-act="approve" data-id="${esc(x._id)}">অনুমোদন</button><button class="small no" data-act="reject" data-id="${esc(x._id)}">বাতিল</button></div></div>`).join('')
        : '<p class="center">কোনো পেন্ডিং অনুরোধ নেই</p>';
    } catch (e) { toast(e.message, true); }
  }
  $('#funds').addEventListener('click', async (e) => {
    const { act, id } = e.target.dataset;
    if (!act) return;
    try { await api(`/admin/funds/${id}/${act}`, {}); toast('সম্পন্ন'); loadFunds(); } catch (er) { toast(er.message, true); }
  });

  // ----- orders -----
  async function loadOrders() {
    try {
      const list = await api('/admin/orders');
      $('#orders').innerHTML = list.length
        ? list.map((o) => `<div class="row"><div>#${esc(o._id.slice(-6))} ${esc(o.serviceName)}<small>${esc(who(o.user))} / ${esc(o.quantity)} টি, ${esc(o.charge)} ৳</small><small>${esc(o.link)}</small></div><div class="btns"><span class="tag ${esc(o.status)}">${esc(o.status)}</span>${o.refunded ? '' : `<button class="small no" data-refund="${esc(o._id)}">রিফান্ড</button>`}</div></div>`).join('')
        : '<p class="center">কোনো অর্ডার নেই</p>';
    } catch (e) { toast(e.message, true); }
  }
  $('#orders').addEventListener('click', async (e) => {
    const id = e.target.dataset.refund;
    if (!id || !sure(e.target)) return;
    try { await api(`/admin/orders/${id}/refund`, {}); toast('রিফান্ড হয়েছে'); loadOrders(); } catch (er) { toast(er.message, true); }
  });

  // ----- users -----
  async function loadUsers() {
    try {
      const u = await api('/admin/users?q=' + encodeURIComponent($('#uq').value.trim()));
      $('#users').innerHTML = u.length
        ? u.map((x) => `<div class="row"><div>${esc(x.name)} ${x.role === 'admin' ? '<span class="tag owner">মালিক</span>' : ''}${x.banned ? ' <span class="tag banned">ব্লক</span>' : ''}<small>${esc(who(x))}${x.telegramId ? ' / ' + esc(x.telegramId) : ''}</small><small>${Number(x.balance).toFixed(2)} ৳</small></div><div class="btns"><button class="small gray" data-pick="${esc(x.telegramId || '')}">ব্যালেন্স</button>${x.role === 'admin' ? '' : `<button class="small ${x.banned ? '' : 'no'}" data-ban="${esc(x._id)}">${x.banned ? 'আনব্লক' : 'ব্লক'}</button>`}</div></div>`).join('')
        : '<p class="center">কোনো ইউজার পাওয়া যায়নি</p>';
    } catch (e) { toast(e.message, true); }
  }
  let qt;
  $('#uq').addEventListener('input', () => { clearTimeout(qt); qt = setTimeout(loadUsers, 400); });
  $('#users').addEventListener('click', async (e) => {
    const { pick, ban } = e.target.dataset;
    if (pick) { $('#bEmail').value = pick; $('#bAmt').focus(); window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
    if (!ban || !sure(e.target)) return;
    try { const d = await api(`/admin/users/${ban}/ban`, {}); toast(d.banned ? 'ব্লক করা হয়েছে' : 'আনব্লক করা হয়েছে'); loadUsers(); } catch (er) { toast(er.message, true); }
  });
  $('#bBtn').addEventListener('click', async () => {
    try {
      const d = await api('/admin/balance', { email: $('#bEmail').value, amount: $('#bAmt').value });
      toast('নতুন ব্যালেন্স: ' + d.balance);
      $('#bAmt').value = '';
      loadUsers();
    } catch (e) { toast(e.message, true); }
  });

  // ----- broadcast -----
  $('#bcBtn').addEventListener('click', async (e) => {
    if (!$('#bc').value.trim()) return toast('মেসেজ লিখুন', true);
    if (!sure(e.target)) return;
    try { const d = await api('/admin/broadcast', { text: $('#bc').value }); toast(d.count + ' জনকে পাঠানো শুরু হয়েছে'); $('#bc').value = ''; } catch (er) { toast(er.message, true); }
  });

  loadHome();
})();
