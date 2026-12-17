const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let token = localStorage.getItem('t');
let services = [];
let registerMode = false;

async function api(path, body) {
  const r = await fetch('/api' + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'ত্রুটি হয়েছে');
  return d;
}
function toast(m, bad) {
  const t = $('#toast');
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
function setBalance(b) {
  $('#bal').textContent = 'ব্যালেন্স: ' + Number(b).toFixed(2) + ' ৳';
}
async function enter(user) {
  $('#nav').hidden = false;
  $('#bal').hidden = false;
  if (user.role === 'admin' && !document.querySelector('#nav [data-go="admin"]')) {
    const b = document.createElement('button');
    b.dataset.go = 'admin';
    b.textContent = 'অ্যাডমিন';
    $('#nav').insertBefore(b, document.querySelector('#nav [data-go="out"]'));
  }
  setBalance(user.balance);
  services = await api('/services');
  const cats = [...new Set(services.map((s) => s.category))];
  $('#cat').innerHTML = cats.map((c) => `<option>${esc(c)}</option>`).join('');
  fillServices();
  show('order');
}
function fillServices() {
  const list = services.filter((s) => s.category === $('#cat').value);
  $('#svc').innerHTML = list.map((s) => `<option value="${esc(s.id)}">${esc(s.id)} - ${esc(s.name)}</option>`).join('');
  updateInfo();
}
function current() {
  return services.find((s) => String(s.id) === $('#svc').value);
}
function updateInfo() {
  const s = current();
  const box = $('#svcInfo');
  if (!s) { box.hidden = true; return; }
  box.hidden = false;
  box.textContent = `প্রতি ১০০০: ${s.rate} ৳ | সর্বনিম্ন ${s.min} | সর্বোচ্চ ${s.max}`;
  const q = parseInt($('#qty').value, 10) || 0;
  $('#total').textContent = q ? 'মোট: ' + ((s.rate * q) / 1000).toFixed(2) + ' ৳' : '';
}

$('#cat').addEventListener('change', fillServices);
$('#svc').addEventListener('change', updateInfo);
$('#qty').addEventListener('input', updateInfo);

$('#authSwitch').addEventListener('click', () => {
  registerMode = !registerMode;
  $('#nameBox').hidden = !registerMode;
  $('#authTitle').textContent = registerMode ? 'রেজিস্ট্রেশন' : 'লগইন করুন';
  $('#authBtn').textContent = registerMode ? 'অ্যাকাউন্ট খুলুন' : 'লগইন';
  $('#authAsk').textContent = registerMode ? 'আগেই অ্যাকাউন্ট আছে?' : 'অ্যাকাউন্ট নেই?';
  $('#authSwitch').textContent = registerMode ? 'লগইন করুন' : 'রেজিস্ট্রেশন করুন';
});
$('#authBtn').addEventListener('click', async () => {
  const btn = $('#authBtn');
  btn.disabled = true;
  try {
    const d = await api(registerMode ? '/register' : '/login', { name: $('#name').value, email: $('#email').value, password: $('#pass').value });
    token = d.token;
    localStorage.setItem('t', token);
    await enter(d.user);
  } catch (e) { toast(e.message, true); }
  btn.disabled = false;
});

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
    else location.href = d.url;
  } catch (e) { toast(e.message, true); }
  btn.disabled = false;
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && token && !$('[data-view="funds"]').hidden) loadFunds();
});

$('#nav').addEventListener('click', (e) => {
  const go = e.target.dataset.go;
  if (!go) return;
  if (go === 'admin') { location.href = '/admin.html'; return; }
  if (go === 'out') { localStorage.removeItem('t'); location.reload(); return; }
  show(go);
});

const tg = window.Telegram && window.Telegram.WebApp;
(async () => {
  if (tg && tg.initData) {
    tg.ready();
    tg.expand();
    document.querySelector('[data-go="out"]').hidden = true;
    try {
      const d = await api('/tg-auth', { initData: tg.initData });
      token = d.token;
      localStorage.setItem('t', token);
      return await enter(d.user);
    } catch (e) { toast(e.message, true); }
  }
  if (!token) return show('auth');
  try { await enter(await api('/me')); } catch { localStorage.removeItem('t'); show('auth'); }
})();
