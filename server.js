require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const compression = require('compression');
const path = require('path');
const crypto = require('crypto');

process.on('unhandledRejection', (e) => console.error('unhandled:', e && e.message));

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
let rateMult = parseFloat(E('RATE_MULT') || '1'); // provider rate -> your currency (admin panel থেকে বদলানো যায়)
let payInfo = E('PAY_INFO') || 'bKash/Nagad: 01XXXXXXXXX (Send Money)';
let markup = parseFloat(E('MARKUP') || '30'); // percent (admin panel থেকে বদলানো যায়)
let minDeposit = 10;
let supportAgents = []; // লাইভ সাপোর্ট: সর্বোচ্চ ৩টি টেলিগ্রাম ইউজারনেম (@ ছাড়া)
let channelLink = ''; // অফিসিয়াল টেলিগ্রাম চ্যানেলের লিংক
let supportWa = ''; // হোয়াটসঅ্যাপ নাম্বার (দেশের কোডসহ, শুধু সংখ্যা)
let helpline = '';
let welcomeText = 'স্বাগতম! নিচের বাটনে চাপ দিয়ে প্যানেল খুলুন।';
let maintenance = false;
let maintMsg = 'প্যানেল সাময়িকভাবে বন্ধ আছে, একটু পরে চেষ্টা করুন।';

// ইউজারনেম / নাম্বার দিলেই লিংক বানিয়ে নেয়। ফাঁকা = '', ভুল = null
function parseTg(v) {
  v = String(v || '').trim();
  if (!v) return '';
  v = v.replace(/^https?:\/\/(www\.)?(t|telegram)\.me\//i, '').replace(/^@/, '').split(/[/?#]/)[0];
  return /^[A-Za-z0-9_]{4,32}$/.test(v) ? v : null;
}
// চ্যানেল: @name, name, t.me/name বা t.me/+invite সব চলে। ফাঁকা = '', ভুল = null
function parseChannel(v) {
  v = String(v || '').trim();
  if (!v) return '';
  if (/^@?[A-Za-z0-9_]{4,32}$/.test(v)) return 'https://t.me/' + v.replace(/^@/, '');
  v = v.replace(/^http:\/\//i, 'https://').replace(/^https:\/\/(www\.)?(telegram\.me|t\.me)\//i, 'https://t.me/').replace(/^(t|telegram)\.me\//i, 'https://t.me/');
  return /^https:\/\/t\.me\/[A-Za-z0-9_+\-\/]{3,100}$/.test(v) ? v : null;
}
function parseWa(v) {
  v = String(v || '').trim();
  if (!v) return '';
  let d = v.replace(/\D/g, '');
  if (/^01\d{9}$/.test(d)) d = '88' + d;
  else if (/^1\d{9}$/.test(d)) d = '880' + d;
  return d.length >= 8 && d.length <= 15 ? d : null;
}
function parseHelpline(v) {
  v = String(v || '').trim();
  if (!v) return '';
  return /^[0-9+\-() ]{5,20}$/.test(v) ? v : null;
}
const escRe = (x) => String(x).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
let botUsername = '';

if (!MONGO_URI || !JWT_SECRET || !PROVIDER_URL || !PROVIDER_KEY || !BOT_TOKEN) {
  console.error('Missing env: MONGO_URI, JWT_SECRET, PROVIDER_URL, PROVIDER_KEY, BOT_TOKEN');
  process.exit(1);
}

if (JWT_SECRET.length < 24) console.warn('WARNING: JWT_SECRET ছোট। কমপক্ষে ৩২ অক্ষরের র‍্যান্ডম লেখা দিন।');
if (!/^\d+$/.test(ADMIN_TG_ID)) console.warn('WARNING: ADMIN_TG_ID ঠিক নেই, তাই কেউ অ্যাডমিন হতে পারবে না।');

// ---------- Models ----------
const User = mongoose.model('User', new mongoose.Schema({
  name: String,
  telegramId: { type: Number, unique: true, sparse: true },
  username: String,
  photoUrl: String,
  balance: { type: Number, default: 0 },
  role: { type: String, default: 'user' },
  banned: { type: Boolean, default: false },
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
const rawRate = (s) => +s.rate * rateMult * (1 + markup / 100);
const per1000 = (s) => round(rawRate(s));
const cost = (s, q) => round(rawRate(s) * q / 1000, 10000);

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
      imgSrc: ["'self'", 'data:', 'https://t.me', 'https://*.t.me', 'https://*.telegram.org', 'https://*.cdn-telegram.org', 'https://*.telesco.pe'],
      connectSrc: ["'self'"],
      frameAncestors: ["'self'", 'https://web.telegram.org', 'https://*.telegram.org'],
    },
  },
}));
app.use((req, res, next) => { res.set('X-Robots-Tag', 'noindex, nofollow'); next(); });
app.use(compression());
app.use(express.json({ limit: '20kb' }));
// মোবাইল নেটওয়ার্কে অনেকে একই IP শেয়ার করে, তাই IP-সীমা বেশি রাখা; আসল সুরক্ষা প্রতি-ইউজার সীমা + টেলিগ্রাম সাইন
app.use('/api', rateLimit({ windowMs: 15 * 60 * 1000, max: 1000 }));
app.use('/api', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
const authLimit = rateLimit({ windowMs: 15 * 60 * 1000, max: 120 });
const byUser = (req) => String(req.user._id);
const orderLimit = rateLimit({ windowMs: 60 * 1000, max: 15, keyGenerator: byUser, message: { error: 'অনেক দ্রুত চেষ্টা করছেন, একটু অপেক্ষা করুন' } });
const slowLimit = rateLimit({ windowMs: 10 * 60 * 1000, max: 20, keyGenerator: byUser, message: { error: 'অনেকবার চেষ্টা হয়েছে, কিছুক্ষণ পরে আবার করুন' } });

const sign = (u) => jwt.sign({ id: u._id }, JWT_SECRET, { expiresIn: '1d' });
const err = (res, code, msg) => res.status(code).json({ error: msg });

// অ্যাডমিন = শুধু ADMIN_TG_ID; ডাটাবেসের role-এর উপর ভরসা নেই
const isOwner = (u) => !!ADMIN_TG_ID && String(u.telegramId) === ADMIN_TG_ID;
async function auth(req, res, next) {
  try {
    const t = (req.headers.authorization || '').replace('Bearer ', '');
    const { id } = jwt.verify(t, JWT_SECRET);
    const u = await User.findById(id);
    if (!u) return err(res, 401, 'টেলিগ্রাম থেকে আবার খুলুন');
    if (u.banned && !isOwner(u)) return err(res, 403, 'আপনার অ্যাকাউন্ট ব্লক করা হয়েছে');
    req.user = u; next();
  } catch { err(res, 401, 'টেলিগ্রাম থেকে আবার খুলুন'); }
}
const admin = (req, res, next) => (isOwner(req.user) ? next() : err(res, 403, 'অনুমতি নেই'));
const safe = (u) => ({ id: u._id, name: u.name, telegramId: u.telegramId, username: u.username || '', photoUrl: u.photoUrl || '', balance: u.balance, role: isOwner(u) ? 'admin' : 'user' });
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
  if (UI.get(f) && !isOwner(req.user)) return res.status(403).end();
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
  const photo = /^https:\/\//.test(String(tu.photo_url || '')) ? String(tu.photo_url).slice(0, 500) : '';
  let u = await User.findOne({ telegramId: tu.id });
  if (!u) u = await User.create({ telegramId: tu.id, username: tu.username, name: name.slice(0, 60), photoUrl: photo });
  else if (u.name !== name.slice(0, 60) || (u.username || '') !== (tu.username || '') || (u.photoUrl || '') !== photo) {
    u.name = name.slice(0, 60); u.username = tu.username || ''; u.photoUrl = photo; await u.save();
  }
  const owner = !!ADMIN_TG_ID && String(tu.id) === ADMIN_TG_ID;
  if (u.banned && !owner) return err(res, 403, 'আপনার অ্যাকাউন্ট ব্লক করা হয়েছে');
  const wantRole = owner ? 'admin' : 'user';
  if (u.role !== wantRole) { u.role = wantRole; await u.save(); }
  res.json({ token: sign(u), user: safe(u) });
}));
app.post('/tg/webhook', (req, res) => {
  const got = Buffer.from(String(req.headers['x-telegram-bot-api-secret-token'] || ''));
  const exp = Buffer.from(HOOK_SECRET);
  if (!exp.length || got.length !== exp.length || !crypto.timingSafeEqual(got, exp)) return res.sendStatus(403);
  res.sendStatus(200);
  const m = req.body && req.body.message;
  if (m && m.chat && m.chat.type === 'private' && WEBAPP_URL) {
    tgApi('sendMessage', {
      chat_id: m.chat.id,
      text: welcomeText,
      reply_markup: { inline_keyboard: [[{ text: 'প্যানেল খুলুন', web_app: { url: WEBAPP_URL } }]] },
    });
  }
});

// ---------- User API ----------
const links = () => ({
  supportAgents: supportAgents.map((u) => ({ user: u, url: 'https://t.me/' + u })),
  channel: channelLink,
  supportWhatsapp: supportWa ? 'https://wa.me/' + supportWa : '',
  helpline, maintenance, maintMsg,
});
app.get('/api/config', auth, (req, res) => res.json({ payInfo, minDeposit, ...links() }));
app.get('/api/me', auth, (req, res) => res.json(safe(req.user)));

app.get('/api/services', auth, (req, res) => {
  res.json(services.map((s) => ({ id: s.service, name: s.name, category: s.category, rate: per1000(s), rateRaw: rawRate(s), min: +s.min, max: +s.max })));
});

app.post('/api/order', auth, orderLimit, wrap(async (req, res) => {
  if (maintenance && !isOwner(req.user)) return err(res, 503, maintMsg);
  const service = String(req.body.service || '');
  const link = String(req.body.link || '').trim();
  const q = parseInt(req.body.quantity, 10);
  const s = services.find((x) => String(x.service) === String(service));
  if (!s) return err(res, 400, 'সার্ভিস পাওয়া যায়নি');
  if (!link || link.length > 500) return err(res, 400, 'লিংক সঠিক নয়');
  if (!(q >= +s.min && q <= +s.max)) return err(res, 400, `পরিমাণ ${s.min} থেকে ${s.max} এর মধ্যে দিন`);
  const charge = cost(s, q);
  if (!(charge > 0)) return err(res, 400, 'দাম নির্ধারণ করা যায়নি');
  const u = await User.findOneAndUpdate({ _id: req.user._id, balance: { $gte: charge } }, { $inc: { balance: -charge } });
  if (!u) return err(res, 400, 'ব্যালেন্স যথেষ্ট নয়');
  let d;
  try { d = await provider({ action: 'add', service: s.service, link, quantity: q }); } catch { d = null; }
  if (!d || !d.order) {
    await User.updateOne({ _id: u._id }, { $inc: { balance: charge } });
    return err(res, 502, 'অর্ডার দেওয়া যায়নি, একটু পরে আবার চেষ্টা করুন');
  }
  let o;
  try {
    o = await Order.create({ user: u._id, service: s.service, serviceName: s.name, link, quantity: q, charge, providerOrder: String(d.order) });
  } catch (e) {
    console.error('ORDER SAVE FAILED provider#', d.order, 'user', String(u._id), 'charge', charge, e.message);
    return err(res, 500, 'অর্ডার গেছে কিন্তু সেভ হয়নি, অ্যাডমিনকে জানান');
  }
  res.json({ ok: true, order: o, balance: round(u.balance - charge, 10000) });
}));

app.get('/api/orders', auth, wrap(async (req, res) => {
  res.json(await Order.find({ user: req.user._id }).sort({ createdAt: -1 }).limit(100).select('-providerOrder -refunded'));
}));

app.post('/api/fund', auth, slowLimit, wrap(async (req, res) => {
  if (maintenance && !isOwner(req.user)) return err(res, 503, maintMsg);
  const amount = parseFloat(req.body.amount);
  const trxId = String(req.body.trxId || '').trim().toUpperCase();
  const method = ['bKash', 'Nagad', 'Rocket'].includes(req.body.method) ? req.body.method : '';
  if (!method) return err(res, 400, 'মাধ্যম বেছে নিন');
  if (!(amount >= minDeposit && amount <= 100000)) return err(res, 400, `সর্বনিম্ন ${minDeposit} টাকা দিন`);
  if (!/^[A-Z0-9]{6,20}$/.test(trxId)) return err(res, 400, 'Transaction ID সঠিক নয়');
  if (await Fund.countDocuments({ user: req.user._id, status: 'pending', auto: { $ne: true } }) >= 5) return err(res, 400, 'আগের অনুরোধগুলো পেন্ডিং আছে, অ্যাডমিনের যাচাইয়ের অপেক্ষা করুন');
  try { await Fund.create({ user: req.user._id, method, trxId, amount }); }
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
app.post('/api/pay/create', auth, slowLimit, wrap(async (req, res) => {
  if (maintenance && !isOwner(req.user)) return err(res, 503, maintMsg);
  const missing = [['PAY_MERCHANT_ID', PAY_MERCHANT_ID], ['PAY_SECRET', PAY_SECRET], ['WEBAPP_URL', WEBAPP_URL]].filter((x) => !x[1]).map((x) => x[0]);
  if (missing.length) return err(res, 400, isOwner(req.user) ? 'Render-এ এই ভ্যালু নেই: ' + missing.join(', ') : 'পেমেন্ট এখন চালু নেই, অ্যাডমিনকে জানান');
  const amount = Number(parseFloat(req.body.amount).toFixed(2));
  if (!(amount >= minDeposit) || amount > 100000) return err(res, 400, `সর্বনিম্ন ${minDeposit} টাকা দিন`);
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

// ---------- Admin API (শুধু মালিক = ADMIN_TG_ID) ----------
const oid = (v) => typeof v === 'string' && /^[a-f0-9]{24}$/i.test(v);

app.get('/api/admin/stats', auth, admin, wrap(async (req, res) => {
  let providerBalance = null;
  try { const b = await provider({ action: 'balance' }); providerBalance = `${b.balance} ${b.currency || ''}`; } catch {}
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const [users, orders, pendingFunds, todayOrders, bal] = await Promise.all([
    User.countDocuments(), Order.countDocuments(),
    Fund.countDocuments({ status: 'pending', auto: { $ne: true } }),
    Order.countDocuments({ createdAt: { $gte: today } }),
    User.aggregate([{ $group: { _id: null, t: { $sum: '$balance' } } }]),
  ]);
  res.json({ users, orders, todayOrders, pendingFunds, totalBalance: bal[0] ? round(bal[0].t) : 0, providerBalance, markup, services: services.length });
}));

app.get('/api/admin/settings', auth, admin, (req, res) => res.json({
  markup, rateMult, minDeposit, payInfo, agents: supportAgents, channel: channelLink, waNum: supportWa, helpline,
  welcome: welcomeText, maintenance, maintMsg,
}));
app.post('/api/admin/settings', auth, admin, wrap(async (req, res) => {
  const b = req.body || {};
  const m = parseFloat(b.markup), r = parseFloat(b.rateMult), d = parseFloat(b.minDeposit);
  if (!(m >= 0 && m <= 1000)) return err(res, 400, 'লাভের শতাংশ ০ থেকে ১০০০ এর মধ্যে দিন');
  if (!(r > 0 && r <= 100000)) return err(res, 400, 'ডলার রেট সঠিক নয়');
  if (!(d >= 1 && d <= 100000)) return err(res, 400, 'সর্বনিম্ন টাকা যোগের পরিমাণ সঠিক নয়');
  const wa = parseWa(b.waNum), hl = parseHelpline(b.helpline), ch = parseChannel(b.channel);
  const agents = [];
  const raw = Array.isArray(b.agents) ? b.agents.slice(0, 3) : [];
  for (let i = 0; i < raw.length; i++) {
    const a = parseTg(raw[i]);
    if (a === null) return err(res, 400, `সাপোর্ট ${i + 1} এর টেলিগ্রাম ইউজারনেম সঠিক নয় (ইংরেজি অক্ষর, সংখ্যা বা _, ৪-৩২ অক্ষর)`);
    if (a && !agents.some((x) => x.toLowerCase() === a.toLowerCase())) agents.push(a);
  }
  if (ch === null) return err(res, 400, 'চ্যানেল লিংক সঠিক নয় (যেমন https://t.me/yourchannel)');
  if (wa === null) return err(res, 400, 'হোয়াটসঅ্যাপ নাম্বার সঠিক নয় (যেমন 01XXXXXXXXX)');
  if (hl === null) return err(res, 400, 'হেল্পলাইন নাম্বার সঠিক নয়');
  markup = m; rateMult = r; minDeposit = d;
  payInfo = String(b.payInfo || '').trim().slice(0, 300) || payInfo;
  supportAgents = agents; channelLink = ch; supportWa = wa; helpline = hl;
  welcomeText = String(b.welcome || '').trim().slice(0, 500) || 'স্বাগতম! নিচের বাটনে চাপ দিয়ে প্যানেল খুলুন।';
  maintenance = b.maintenance === true || b.maintenance === '1' || b.maintenance === 1;
  maintMsg = String(b.maintMsg || '').trim().slice(0, 300) || 'প্যানেল সাময়িকভাবে বন্ধ আছে, একটু পরে চেষ্টা করুন।';
  await Setting.updateOne({ key: 'markup' }, { value: m }, { upsert: true });
  await Setting.updateOne({ key: 'cfg' }, { value: { rateMult, minDeposit, payInfo, agents, channel: ch, wa, helpline, welcome: welcomeText, maintenance, maintMsg } }, { upsert: true });
  res.json({ ok: true });
}));

app.get('/api/admin/funds', auth, admin, wrap(async (req, res) => {
  res.json(await Fund.find({ status: 'pending', auto: { $ne: true } }).sort({ createdAt: 1 }).populate('user', 'name username telegramId'));
}));
app.post('/api/admin/funds/:id/:action', auth, admin, wrap(async (req, res) => {
  const { id, action } = req.params;
  if (!oid(id) || !['approve', 'reject'].includes(action)) return err(res, 400, 'অনুরোধ সঠিক নয়');
  const approve = action === 'approve';
  const f = await Fund.findOneAndUpdate({ _id: id, status: 'pending' }, { status: approve ? 'approved' : 'rejected' });
  if (!f) return err(res, 400, 'আগেই প্রসেস করা হয়েছে');
  if (approve) await User.updateOne({ _id: f.user }, { $inc: { balance: f.amount } });
  notify(f.user, approve ? `✅ ${f.amount} ৳ আপনার ব্যালেন্সে যোগ হয়েছে` : '❌ আপনার টাকা যোগের অনুরোধ বাতিল হয়েছে');
  res.json({ ok: true });
}));

app.get('/api/admin/orders', auth, admin, wrap(async (req, res) => {
  res.json(await Order.find().sort({ createdAt: -1 }).limit(50).populate('user', 'name username telegramId'));
}));
app.post('/api/admin/orders/:id/refund', auth, admin, wrap(async (req, res) => {
  if (!oid(req.params.id)) return err(res, 400, 'অনুরোধ সঠিক নয়');
  const o = await Order.findOneAndUpdate({ _id: req.params.id, refunded: false }, { refunded: true, status: 'Refunded' });
  if (!o) return err(res, 400, 'আগেই রিফান্ড হয়েছে বা অর্ডার পাওয়া যায়নি');
  await User.updateOne({ _id: o.user }, { $inc: { balance: round(o.charge, 10000) } });
  notify(o.user, `↩️ অর্ডার #${String(o._id).slice(-6)} এর ${o.charge} ৳ ব্যালেন্সে ফেরত দেওয়া হয়েছে`);
  res.json({ ok: true });
}));

app.get('/api/admin/users', auth, admin, wrap(async (req, res) => {
  const q = String(req.query.q || '').trim().replace(/^@/, '').slice(0, 40);
  let filter = {};
  if (q) filter = /^\d+$/.test(q) ? { telegramId: +q } : { $or: [{ username: new RegExp(escRe(q), 'i') }, { name: new RegExp(escRe(q), 'i') }] };
  res.json(await User.find(filter).sort({ createdAt: -1 }).limit(50).select('name username telegramId balance role banned'));
}));
app.post('/api/admin/users/:id/ban', auth, admin, wrap(async (req, res) => {
  if (!oid(req.params.id)) return err(res, 400, 'অনুরোধ সঠিক নয়');
  const u = await User.findById(req.params.id);
  if (!u) return err(res, 404, 'ইউজার পাওয়া যায়নি');
  if (isOwner(u)) return err(res, 400, 'নিজেকে ব্লক করা যায় না');
  u.banned = !u.banned;
  await u.save();
  res.json({ ok: true, banned: u.banned });
}));
app.post('/api/admin/balance', auth, admin, wrap(async (req, res) => {
  const amount = parseFloat(req.body.amount);
  if (!amount || !isFinite(amount)) return err(res, 400, 'পরিমাণ দিন');
  const key = String(req.body.email || '').trim().replace(/^@/, '').slice(0, 40);
  if (!key) return err(res, 400, 'টেলিগ্রাম আইডি বা ইউজারনেম দিন');
  const q = /^\d+$/.test(key) ? { telegramId: +key } : { username: new RegExp('^' + escRe(key) + '$', 'i') };
  if (amount < 0) q.balance = { $gte: -amount };
  const u = await User.findOneAndUpdate(q, { $inc: { balance: round(amount, 10000) } }, { new: true });
  if (!u) return err(res, 404, amount < 0 ? 'ইউজার পাওয়া যায়নি বা ব্যালেন্স কম' : 'ইউজার পাওয়া যায়নি');
  notify(u._id, amount > 0 ? `✅ ${amount} ৳ আপনার ব্যালেন্সে যোগ হয়েছে` : `ℹ️ আপনার ব্যালেন্স থেকে ${-amount} ৳ কাটা হয়েছে`);
  res.json({ ok: true, balance: u.balance });
}));

let broadcasting = false;
app.post('/api/admin/broadcast', auth, admin, wrap(async (req, res) => {
  const text = String(req.body.text || '').trim().slice(0, 1000);
  if (!text) return err(res, 400, 'মেসেজ লিখুন');
  if (broadcasting) return err(res, 400, 'আগের ব্রডকাস্ট এখনও চলছে');
  const ids = (await User.find({ telegramId: { $ne: null }, banned: { $ne: true } }).select('telegramId')).map((x) => x.telegramId);
  broadcasting = true;
  res.json({ ok: true, count: ids.length });
  (async () => {
    for (const id of ids) { await tgApi('sendMessage', { chat_id: id, text }); await new Promise((ok) => setTimeout(ok, 60)); }
  })().catch(() => {}).finally(() => { broadcasting = false; });
}));

app.post('/api/admin/sync', auth, admin, wrap(async (req, res) => { await syncServices(); res.json({ services: services.length }); }));

// anything else: blank 404
app.use((req, res) => res.status(404).end());

// ---------- Start ----------
(async () => {
  await mongoose.connect(MONGO_URI, { serverSelectionTimeoutMS: 15000 });
  const m = await Setting.findOne({ key: 'markup' });
  if (m) markup = m.value;
  const c = await Setting.findOne({ key: 'cfg' });
  if (c && c.value) {
    const v = c.value;
    if (v.rateMult > 0) rateMult = v.rateMult;
    if (v.minDeposit >= 1) minDeposit = v.minDeposit;
    if (v.payInfo) payInfo = v.payInfo;
    const list = Array.isArray(v.agents) ? v.agents : [v.tg != null ? v.tg : v.supportTg];
    supportAgents = list.map((x) => parseTg(x)).filter(Boolean).slice(0, 3);
    channelLink = parseChannel(v.channel) || '';
    supportWa = parseWa(v.wa != null ? v.wa : v.supportWa) || '';
    helpline = parseHelpline(v.helpline) || '';
    if (v.welcome) welcomeText = v.welcome;
    maintenance = !!v.maintenance;
    if (v.maintMsg) maintMsg = v.maintMsg;
  }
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
})().catch((e) => { console.error('START FAILED:', e.message); process.exit(1); });
