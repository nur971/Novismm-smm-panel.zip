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

  async function load() {
    try {
      const [s, f, u] = await Promise.all([api('/admin/stats'), api('/admin/funds'), api('/admin/users')]);
      $('#stats').innerHTML = [
        ['ইউজার', s.users], ['অর্ডার', s.orders], ['পেন্ডিং ফান্ড', s.pendingFunds],
        ['প্রোভাইডার ব্যালেন্স', s.providerBalance || '-'], ['সার্ভিস', s.services], ['লাভ %', s.markup],
      ].map(([k, v]) => `<div class="stat"><b>${esc(v)}</b>${k}</div>`).join('');
      $('#mk').value = s.markup;
      $('#funds').innerHTML = f.length
        ? f.map((x) => `<div class="row"><div>${esc(who(x.user))} - ${x.amount} ৳<small>${esc(x.method)} / ${esc(x.trxId)}</small></div><div><button class="small" data-act="approve" data-id="${x._id}">অনুমোদন</button> <button class="small no" data-act="reject" data-id="${x._id}">বাতিল</button></div></div>`).join('')
        : '<p class="center">কোনো পেন্ডিং অনুরোধ নেই</p>';
      $('#users').innerHTML = u.map((x) => `<div class="row"><div>${esc(x.name)}<small>${esc(who(x))}${x.telegramId ? ' / ' + x.telegramId : ''}</small></div><span>${Number(x.balance).toFixed(2)} ৳</span></div>`).join('');
    } catch (e) { toast(e.message, true); }
  }

  $('#back').addEventListener('click', () => window.loadPage('app'));
  $('#funds').addEventListener('click', async (e) => {
    const { act, id } = e.target.dataset;
    if (!act) return;
    try { await api(`/admin/funds/${id}/${act}`, {}); toast('সম্পন্ন'); load(); } catch (er) { toast(er.message, true); }
  });
  $('#bBtn').addEventListener('click', async () => {
    try {
      const d = await api('/admin/balance', { email: $('#bEmail').value, amount: $('#bAmt').value });
      toast('নতুন ব্যালেন্স: ' + d.balance);
      load();
    } catch (e) { toast(e.message, true); }
  });
  $('#mkBtn').addEventListener('click', async () => {
    try { await api('/admin/markup', { markup: $('#mk').value }); toast('সেভ হয়েছে'); load(); } catch (e) { toast(e.message, true); }
  });
  $('#syncBtn').addEventListener('click', async () => {
    try { const d = await api('/admin/sync', {}); toast(d.services + ' টি সার্ভিস লোড হয়েছে'); load(); } catch (e) { toast(e.message, true); }
  });
  load();
})();
