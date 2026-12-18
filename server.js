require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const compression = require('compression');
const path = require('path');
const crypto = require('crypto');

const E = (k) => (process.env[k] || '').trim();
const MONGO_URI = E('MONGO_URI');
const JWT_SECRET = E('JWT_SECRET');
const PROVIDER_URL = E('PROVIDER_URL');
const PROVIDER_KEY = E('PROVIDER_KEY');
const BOT_TOKEN = E('BOT_TOKEN');
const WEBAPP_URL = E('WEBAPP_URL');
const ADMIN_TG_ID = E('ADMIN_TG_ID');
const PAY_MERCHANT_ID = E('PAY_MERCHANT_ID');
const PAY_SECRET = E('PAY_SECRET');
const PAY_BASE = 'https://bdtwit-terbd.com';
const HOOK_SECRET = BOT_TOKEN ? crypto.createHash('sha256').update('hook' + BOT_TOKEN).digest('hex').slice(0, 40) : '';
const PORT = process.env.PORT || 3000;
const RATE_MULT = parseFloat(E('RATE_MULT') || '1'); // provider rate -> your currency
const PAY_INFO = E('PAY_INFO') || 'bKash/Nagad: 01XXXXXXXXX (Send Money)';
let markup = parseFloat(E('MARKUP') || '30'); // percent
let botUsername = '';

if (!MONGO_URI || !JWT_SECRET || !PROVIDER_URL || !PROVIDER_KEY || !BOT_TOKEN) {
  console.error('Missing env: MONGO_URI, JWT_SECRET, PROVIDER_URL, PROVIDER_KEY, BOT_TOKEN');
  process.exit(1);
}

// ---------- Models ----------
const User = mongoose.model('User', new mongoose.Schema({
  name: String,
  telegramId: { type: Number, unique: true, sparse: true },
  username: String,
  balance: { type: Number, default: 0 },
  role: { type: String, default: 'user' },
  createdAt: { type: Date, default: Date.now },
}));
const Order = mongoose.model('Order', new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', index: true },
  service: String, serviceName: String, link: String, quantity: Number,
  charge: Number, providerOrder: String,
  status: { type: String, default: 'Pending', index: true },
  remains: { type: Number, default: 0 }, startCount: { type: Number, default: 0 },
  refunded: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now },
}));
const Fund = mongoose.model('Fund', new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', index: true },
  method: String, trxId: { type: String, unique: true }, amount: Number,
  auto: { type: Boolean, default: false },
  status: { type: String, default: 'pending' },
  createdAt: { type: Date, default: Date.now },
}));
const Setting = mongoose.model('Setting', new mongoose.Schema({ key: { type: String, unique: true }, value: mongoose.Schema.Types.Mixed }));

// ---------- Provider ----------
async function provider(params) {
  const body = new URLSearchParams({ key: PROVIDER_KEY, ...params });
  const r = await fetch(PROVIDER_URL, { method: 'POST', body, signal: AbortSignal.timeout(20000) });
  return r.json();
}

let services = [];
async function syncServices() {
  try {
    const d = await provider({ action: 'services' });
    if (Array.isArray(d) && d.length) services = d;
  } catch (e) { console.error('services sync:', e.message); }
}
const round = (n, p = 100) => Math.round(n * p) / p;
const per1000 = (s) => round(+s.rate * RATE_MULT * (1 + markup / 100));
const cost = (s, q) => round(+s.rate * RATE_MULT * (1 + markup / 100) * q / 1000, 10000);

async function syncOrders() {
  try {
    const open = await Order.find({ status: { $in: ['Pending', 'Processing', 'In progress'] } }).sort({ createdAt: 1 }).limit(100);
    if (!open.length) return;
    const d = await provider({ action: 'status', orders: open.map((o) => o.providerOrder).join(',') });
    for (const o of open) {
      const r = d && d[o.providerOrder];
      if (!r || r.error) continue;
      await Order.updateOne({ _id: o._id }, { status: r.status, remains: +r.remains || 0, startCount: +r.start_count || 0 });
      if (r.status !== o.status && ['Completed', 'Canceled', 'Partial'].includes(r.status)) notify(o.user, `অর্ডার #${String(o._id).slice(-6)}: ${r.status}`);
      let refund = 0;
      if (r.status === 'Canceled') refund = o.charge;
      else if (r.status === 'Partial') refund = o.charge * Math.min(1, (+r.remains || 0) / o.quantity);
      if (refund > 0) {
        const hit = await Order.findOneAndUpdate({ _id: o._id, refunded: false }, { refunded: true });
        if (hit) await User.updateOne({ _id: o.user }, { $inc: { balance: round(refund, 10000) } });
      }
    }
  } catch (e) { console.error('orders sync:', e.message); }
}

// ---------- App ----------
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(helmet({
  frameguard: false,
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", 'https://telegram.org', 'blob:'],
      styleSrc: ["'self'", 'blob:'],
      imgSrc: ["'self'", 'data:'],
      connectSrc: ["'self'"],
      frameAncestors: ["'self'", 'https://web.telegram.org', 'https://*.telegram.org'],
    },
  },
}));
app.use((req, res, next) => { res.set('X-Robots-Tag', 'noindex, nofollow'); next(); });
app.use(compression());
app.use(express.json({ limit: '20kb' }));
app.use('/api', rateLimit({ windowMs: 15 * 60 * 1000, max: 400 }));
const authLimit = rateLimit({ windowMs: 15 * 60 * 1000, max: 25 });

const sign = (u) => jwt.sign({ id: u._id }, JWT_SECRET, { expiresIn: '1d' });
const err = (res, code, msg) => res.status(code).json({ error: msg });

async function auth(req, res, next) {
  try {
    const t = (req.headers.authorization || '').replace('Bearer ', '');
    const { id } = jwt.verify(t, JWT_SECRET);
    const u = await User.findById(id);
    if (!u) return err(res, 401, 'টেলিগ্রাম থেকে আবার খুলুন');
    req.user = u; next();
  } catch { err(res, 401, 'টেলিগ্রাম থেকে আবার খুলুন'); }
}
const admin = (req, res, next) => (req.user.role === 'admin' ? next() : err(res, 403, 'অনুমতি নেই'));
const safe = (u) => ({ id: u._id, name: u.name, balance: u.balance, role: u.role });
const wrap = (fn) => (req, res) => fn(req, res).catch((e) => { console.error(e); err(res, 500, 'সার্ভারে সমস্যা হয়েছে'); });

// ---------- Hidden UI: only an empty shell is public ----------
const PUB = path.join(__dirname, 'public');
app.get('/', (req, res) => res.sendFile(path.join(PUB, 'index.html')));
app.get('/gate.js', (req, res) => res.sendFile(path.join(PUB, 'gate.js')));
app.get('/robots.txt', (req, res) => res.type('text/plain').send('User-agent: *\nDisallow: /\n'));
app.get('/healthz', (req, res) => res.send('ok'));

// real UI files are sent only to a verified Telegram session (admin files only to admin)
const UI = new Map([['app.html', false], ['app.js', false], ['style.css', false], ['admin.html', true], ['admin.js', true]]);
app.get('/ui/:file', auth, (req, res) => {
  const f = req.params.file;
  if (!UI.has(f)) return res.status(404).end();
  if (UI.get(f) && req.user.role !== 'admin') return res.status(403).end();
  res.set('Cache-Control', 'no-store');
  res.sendFile(path.join(PUB, f));
});

// ---------- Telegram ----------
function tgApi(method, body) {
  return fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000),
  }).then((r) => r.json()).catch((e) => ({ ok: false, error: e.message }));
}
async function notify(userId, text) {
  try {
    const u = await User.findById(userId).select('telegramId');
    if (u && u.telegramId) await tgApi('sendMessage', { chat_id: u.telegramId, text });
  } catch {}
}
function verifyInitData(initData) {
  const p = new URLSearchParams(initData);
  const hash = p.get('hash');
  if (!hash) return null;
  p.delete('hash');
  const str = [...p.entries()].map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  const calc = crypto.createHmac('sha256', secret).update(str).digest('hex');
  const a = Buffer.from(calc), b = Buffer.from(hash);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  if (Date.now() / 1000 - (+p.get('auth_date') || 0) > 86400) return null;
  try { return JSON.parse(p.get('user')); } catch { return null; }
}
app.post('/api/tg-auth', authLimit, wrap(async (req, res) => {
  const tu = verifyInitData(String(req.body.initData || ''));
  if (!tu || !tu.id) return err(res, 401, 'টেলিগ্রাম যাচাই ব্যর্থ হয়েছে');
  const name = [tu.first_name, tu.last_name].filter(Boolean).join(' ') || tu.username || 'User';
  let u = await User.findOne({ telegramId: tu.id });
  if (!u) u = await User.create({ telegramId: tu.id, username: tu.username, name: name.slice(0, 60) });
  if (ADMIN_TG_ID && String(tu.id) === ADMIN_TG_ID && u.role !== 'admin') { u.role = 'admin'; await u.save(); }
  res.json({ token: sign(u), user: safe(u) });
}));
app.post('/tg/webhook', (req, res) => {
  if (req.headers['x-telegram-bot-api-secret-token'] !== HOOK_SECRET) return res.sendStatus(403);
  res.sendStatus(200);
  const m = req.body && req.body.message;
  if (m && m.chat && m.chat.type === 'private' && WEBAPP_URL) {
    tgApi('sendMessage', {
      chat_id: m.chat.id,
      text: 'স্বাগতম! নিচের বাটনে চাপ দিয়ে প্যানেল খুলুন।',
      reply_markup: { inline_keyboard: [[{ text: 'প্যানেল খুলুন', web_app: { url: WEBAPP_URL } }]] },
    });
  }
});

// ---------- User API ----------
app.get('/api/config', auth, (req, res) => res.json({ payInfo: PAY_INFO }));
app.get('/api/me', auth, (req, res) => res.json(safe(req.user)));

app.get('/api/services', auth, (req, res) => {
  res.json(services.map((s) => ({ id: s.service, name: s.name, category: s.category, rate: per1000(s), min: +s.min, max: +s.max })));
});

app.post('/api/order', auth, wrap(async (req, res) => {
  const { service, link, quantity } = req.body;
  const q = parseInt(quantity, 10);
  const s = services.find((x) => String(x.service) === String(service));
  if (!s) return err(res, 400, 'সার্ভিস পাওয়া যায়নি');
  if (!link || String(link).length > 500) return err(res, 400, 'লিংক সঠিক নয়');
  if (!(q >= +s.min && q <= +s.max)) return err(res, 400, `পরিমাণ ${s.min} থেকে ${s.max} এর মধ্যে দিন`);
  const charge = cost(s, q);
  const u = await User.findOneAndUpdate({ _id: req.user._id, balance: { $gte: charge } }, { $inc: { balance: -charge } });
  if (!u) return err(res, 400, 'ব্যালেন্স যথেষ্ট নয়');
  let d;
  try { d = await provider({ action: 'add', service: s.service, link, quantity: q }); } catch { d = null; }
  if (!d || !d.order) {
    await User.updateOne({ _id: u._id }, { $inc: { balance: charge } });
    return err(res, 502, 'অর্ডার দেওয়া যায়নি, একটু পরে আবার চেষ্টা করুন');
  }
  const o = await Order.create({ user: u._id, service: s.service, serviceName: s.name, link, quantity: q, charge, providerOrder: String(d.order) });
  res.json({ ok: true, order: o, balance: round(u.balance - charge, 10000) });
}));

app.get('/api/orders', auth, wrap(async (req, res) => {
  res.json(await Order.find({ user: req.user._id }).sort({ createdAt: -1 }).limit(100).select('-providerOrder -refunded'));
}));

app.post('/api/fund', auth, wrap(async (req, res) => {
  const amount = parseFloat(req.body.amount);
  const trxId = String(req.body.trxId || '').trim().toUpperCase();
  if (!(amount > 0) || trxId.length < 6) return err(res, 400, 'পরিমাণ ও Transaction ID দিন');
  try { await Fund.create({ user: req.user._id, method: String(req.body.method || '').slice(0, 20), trxId, amount }); }
  catch { return err(res, 400, 'এই Transaction ID আগেই জমা দেওয়া হয়েছে'); }
  res.json({ ok: true });
}));
app.get('/api/funds', auth, wrap(async (req, res) => {
  await reconcile(req.user._id);
  res.json(await Fund.find({ user: req.user._id }).sort({ createdAt: -1 }).limit(50));
}));

// ---------- Payment gateway (Bdtwit) ----------
function gwSign(obj) {
  const str = Object.keys(obj)
    .filter((k) => k !== 'sign' && obj[k] !== '' && obj[k] != null)
    .sort()
    .map((k) => `${k}=${obj[k]}`)
    .join('&') + '&key=' + PAY_SECRET;
  return crypto.createHash('sha256').update(str).digest('hex');
}
async function settleGateway(orderNo, paidAmount) {
  const f = await Fund.findOne({ trxId: orderNo, auto: true, status: 'pending' });
  if (!f) return false;
  if (paidAmount != null && Math.abs(+paidAmount - f.amount) > 0.01) { console.error('pay amount mismatch', orderNo, paidAmount, f.amount); return false; }
  const hit = await Fund.findOneAndUpdate({ _id: f._id, status: 'pending' }, { status: 'approved' });
  if (!hit) return false;
  await User.updateOne({ _id: f.user }, { $inc: { balance: f.amount } });
  notify(f.user, `✅ ${f.amount} ৳ আপনার ব্যালেন্সে যোগ হয়েছে`);
  return true;
}
async function reconcile(userId) {
  if (!PAY_MERCHANT_ID) return;
  const list = await Fund.find({ user: userId, auto: true, status: 'pending', createdAt: { $gt: new Date(Date.now() - 2 * 864e5) } }).limit(5);
  for (const f of list) {
    try {
      const u = new URL(PAY_BASE + '/api/check_status.php');
      u.search = new URLSearchParams({ merchant_id: PAY_MERCHANT_ID, order_id: f.trxId }).toString();
      const d = await (await fetch(u, { signal: AbortSignal.timeout(8000) })).json();
      if (d && d.code === 0 && d.data && Number(d.data.status_code) === 2) await settleGateway(f.trxId, d.data.amount);
    } catch {}
  }
}
app.post('/api/pay/create', auth, wrap(async (req, res) => {
  const missing = [['PAY_MERCHANT_ID', PAY_MERCHANT_ID], ['PAY_SECRET', PAY_SECRET], ['WEBAPP_URL', WEBAPP_URL]].filter((x) => !x[1]).map((x) => x[0]);
  if (missing.length) return err(res, 400, req.user.role === 'admin' ? 'Render-এ এই ভ্যালু নেই: ' + missing.join(', ') : 'পেমেন্ট এখন চালু নেই, অ্যাডমিনকে জানান');
  const amount = Number(parseFloat(req.body.amount).toFixed(2));
  if (!(amount >= 10) || amount > 100000) return err(res, 400, 'সর্বনিম্ন ১০ টাকা দিন');
  const orderId = 'P' + Date.now() + crypto.randomBytes(3).toString('hex').toUpperCase();
  const back = botUsername ? 'https://t.me/' + botUsername : WEBAPP_URL.replace(/\/$/, '');
  const data = { merchant_id: PAY_MERCHANT_ID, order_id: orderId, amount, pay_method: 'select', return_url: back };
  data.sign = gwSign(data);
  let d;
  try {
    const r = await fetch(PAY_BASE + '/api/create_payment.php', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data), signal: AbortSignal.timeout(20000),
    });
    d = await r.json();
  } catch { return err(res, 502, 'গেটওয়ের সাথে সংযোগ হয়নি, আবার চেষ্টা করুন'); }
  if (!d || d.code !== 0 || !d.data || !d.data.payment_url) return err(res, 502, (d && d.msg) || 'পেমেন্ট তৈরি করা যায়নি');
  await Fund.create({ user: req.user._id, method: 'Gateway', trxId: orderId, amount, auto: true });
  res.json({ url: d.data.payment_url });
}));
app.post('/api/pay/webhook', async (req, res) => {
  try {
    const data = req.body || {};
    const got = Buffer.from(String(data.sign || ''));
    const exp = Buffer.from(PAY_SECRET ? gwSign(data) : '');
    if (!exp.length || got.length !== exp.length || !crypto.timingSafeEqual(got, exp)) return res.status(401).send('INVALID_SIGN');
    if (Number(data.status) === 2) await settleGateway(String(data.mer_order_no), data.amount);
    res.status(200).send('SUCCESS');
  } catch (e) { console.error('pay webhook:', e.message); res.status(500).send('FAIL'); }
});

// ---------- Admin API ----------
app.get('/api/admin/stats', auth, admin, wrap(async (req, res) => {
  let providerBalance = null;
  try { const b = await provider({ action: 'balance' }); providerBalance = `${b.balance} ${b.currency || ''}`; } catch {}
  res.json({
    users: await User.countDocuments(), orders: await Order.countDocuments(),
    pendingFunds: await Fund.countDocuments({ status: 'pending', auto: { $ne: true } }),
    providerBalance, markup, services: services.length,
  });
}));
app.get('/api/admin/funds', auth, admin, wrap(async (req, res) => {
  res.json(await Fund.find({ status: 'pending', auto: { $ne: true } }).sort({ createdAt: 1 }).populate('user', 'name username telegramId'));
}));
app.post('/api/admin/funds/:id/:action', auth, admin, wrap(async (req, res) => {
  const approve = req.params.action === 'approve';
  const f = await Fund.findOneAndUpdate({ _id: req.params.id, status: 'pending' }, { status: approve ? 'approved' : 'rejected' });
  if (!f) return err(res, 400, 'আগেই প্রসেস করা হয়েছে');
  if (approve) await User.updateOne({ _id: f.user }, { $inc: { balance: f.amount } });
  notify(f.user, approve ? `✅ ${f.amount} ৳ আপনার ব্যালেন্সে যোগ হয়েছে` : '❌ আপনার টাকা যোগের অনুরোধ বাতিল হয়েছে');
  res.json({ ok: true });
}));
app.get('/api/admin/users', auth, admin, wrap(async (req, res) => {
  res.json(await User.find().sort({ createdAt: -1 }).limit(100).select('name username telegramId balance role'));
}));
app.post('/api/admin/balance', auth, admin, wrap(async (req, res) => {
  const amount = parseFloat(req.body.amount);
  if (!amount) return err(res, 400, 'পরিমাণ দিন');
  const key = String(req.body.email || '').trim().replace(/^@/, '');
  const q = /^\d+$/.test(key) ? { telegramId: +key } : { username: key };
  const u = await User.findOneAndUpdate(q, { $inc: { balance: amount } }, { new: true });
  if (!u) return err(res, 404, 'ইউজার পাওয়া যায়নি');
  res.json({ ok: true, balance: u.balance });
}));
app.post('/api/admin/markup', auth, admin, wrap(async (req, res) => {
  const m = parseFloat(req.body.markup);
  if (!(m >= 0 && m <= 1000)) return err(res, 400, 'সঠিক শতাংশ দিন');
  markup = m;
  await Setting.updateOne({ key: 'markup' }, { value: m }, { upsert: true });
  res.json({ ok: true, markup });
}));
app.post('/api/admin/sync', auth, admin, wrap(async (req, res) => { await syncServices(); res.json({ services: services.length }); }));

// anything else: blank 404
app.use((req, res) => res.status(404).end());

// ---------- Start ----------
(async () => {
  await mongoose.connect(MONGO_URI);
  const m = await Setting.findOne({ key: 'markup' });
  if (m) markup = m.value;
  await syncServices();
  const me = await tgApi('getMe', {});
  if (me.ok) botUsername = me.result.username;
  if (WEBAPP_URL) {
    const base = WEBAPP_URL.replace(/\/$/, '');
    const w = await tgApi('setWebhook', { url: base + '/tg/webhook', secret_token: HOOK_SECRET, allowed_updates: ['message'] });
    console.log('Telegram webhook:', w.ok ? 'ok' : JSON.stringify(w));
    await tgApi('setChatMenuButton', { menu_button: { type: 'web_app', text: 'প্যানেল', web_app: { url: base } } });
  }
  console.log('Gateway env:', PAY_MERCHANT_ID && PAY_SECRET && WEBAPP_URL ? 'ok' : 'MISSING');
  setInterval(syncServices, 10 * 60 * 1000);
  setInterval(syncOrders, 2 * 60 * 1000);
  app.listen(PORT, () => console.log('Panel running on', PORT));
})();
