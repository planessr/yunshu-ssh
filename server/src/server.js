'use strict';
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const express = require('express');
const { WebSocketServer } = require('ws');
const { open } = require('./db');
const { loadMasterKey, encrypt, decrypt, hashPassword, verifyPassword, randToken } = require('./crypto');
const transport = require('./transport-crypto');
const pkg = require('../package.json');
const { randomInt } = require('node:crypto');

const DATA_DIR = process.env.WEBSSH_DATA || path.join(__dirname, '..', 'data');
const PORT = Number(process.env.PORT || 8022);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
/** 是否开放邀请码注册，ALLOW_REGISTER=0 可整体关闭 */
const ALLOW_REGISTER = process.env.ALLOW_REGISTER !== '0';

fs.mkdirSync(DATA_DIR, { recursive: true });
const db = open(DATA_DIR);
const key = loadMasterKey(DATA_DIR);
const transportKey = transport.loadTransportKey(DATA_DIR);

const now = () => new Date().toISOString();

/** 额度：0 表示不限，其余为非负整数；旧数据缺省时回退到套餐默认值 */
function quotaValue(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.min(100000000, Math.floor(n));
}
function quotaLabel(value) {
  return Number(value) === 0 ? '不限' : String(value);
}

/** 邀请码：去掉易混淆的 0/O/1/I */
function inviteCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 8; i++) out += alphabet[randomInt(alphabet.length)];
  return out;
}

/* ------------------------------------------------------------------ */
/* 会话与鉴权                                                          */
/* ------------------------------------------------------------------ */

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie;
  if (!raw) return out;
  raw.split(';').forEach((part) => {
    const i = part.indexOf('=');
    if (i < 0) return;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  });
  return out;
}

function accountBlocked(u) {
  if (u.disabled) return '账号已被停用，请联系管理员';
  return null;
}

function planById(id) {
  return db.get('SELECT * FROM plans WHERE id = ?', String(id || ''));
}
function planForUser(u) {
  if (u.plan === 'custom') {
    return {
      id: 'custom', name: '自定义套餐', description: '管理员单独配置',
      days: 0, max_hosts: quotaValue(u.max_hosts, 5), max_devices: quotaValue(u.max_devices, 2),
      price_cents: 0, features: '', active: 1
    };
  }
  const selected = planById(u.plan);
  const expired = !!(u.plan_expires_at && Date.parse(u.plan_expires_at) <= Date.now());
  if (!selected || expired) return planById('free') || { id: 'free', name: 'Free 免费版', days: 0, max_hosts: 5, max_devices: 2, price_cents: 0, features: '', active: 1 };
  return selected;
}
function planLimits(u) {
  const p = planForUser(u);
  return { maxHosts: quotaValue(p.max_hosts, 5), maxDevices: quotaValue(p.max_devices, 2) };
}

function currentUser(req) {
  const auth = req.headers.authorization || '';
  let tok = /^Bearer\s+/i.test(auth) ? auth.replace(/^Bearer\s+/i, '').trim() : parseCookies(req).wt;
  if (!tok) return null;
  const s = db.get('SELECT * FROM auth_sessions WHERE token = ?', tok);
  if (!s) return null;
  const u = db.get('SELECT * FROM users WHERE id = ?', s.user_id);
  if (!u || accountBlocked(u)) return null;
  if (Date.now() - Date.parse(s.last_seen) > 5 * 60 * 1000) {
    db.run('UPDATE auth_sessions SET last_seen = ? WHERE token = ?', now(), tok);
  }
  const effective = planForUser(u);
  const limits = planLimits(u);
  return {
    id: u.id, username: u.username, isAdmin: !!u.is_admin, token: tok, session: s,
    plan: effective.id, planName: effective.name, maxHosts: limits.maxHosts, maxDevices: limits.maxDevices,
    planExpiresAt: effective.id === 'free' ? null : (u.plan_expires_at || null),
    planSource: u.plan_source || 'manual', disabled: !!u.disabled, expiresAt: u.expires_at || null,
    nickname: u.nickname || '', email: u.email || '', avatar: u.avatar || ''
  };
}

function requireAuth(req, res, next) {
  const u = currentUser(req);
  if (!u) return res.status(401).json({ error: '未登录或会话已过期' });
  req.user = u;
  next();
}

function setSessionCookie(res, token, req) {
  const secure = (req.headers['x-forwarded-proto'] || req.protocol) === 'https';
  res.append('Set-Cookie',
    `wt=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}${secure ? '; Secure' : ''}`);
}

const loginHits = new Map();
function hitLimit(ip, max = 8, win = 10 * 60 * 1000) {
  const t = Date.now();
  const rec = loginHits.get(ip) || { n: 0, reset: t + win, last: t };
  if (t > rec.reset) { rec.n = 0; rec.reset = t + win; }
  rec.n += 1; rec.last = t;
  loginHits.set(ip, rec);
  if (loginHits.size > 5000) loginHits.clear();
  return rec.n > max;
}

/* ------------------------------------------------------------------ */
/* 实时同步广播                                                        */
/* ------------------------------------------------------------------ */

const wsClients = new Set(); // { ws, userId, deviceId, deviceName }

function broadcast(userId, event, payload) {
  const msg = JSON.stringify({ t: 'sync', event, payload, at: now() });
  for (const c of wsClients) {
    if (c.userId !== userId) continue;
    if (c.ws.readyState === 1) c.ws.send(msg);
  }
}

/* ------------------------------------------------------------------ */
/* HTTP 应用                                                           */
/* ------------------------------------------------------------------ */

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  next();
});

// 简单 CSRF 防护：写操作校验 Origin
app.use((req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.headers.origin;
  if (!origin) return next();
  try {
    const host = new URL(origin).host;
    const self = req.headers['x-forwarded-host'] || req.headers.host;
    if (host !== self) return res.status(403).json({ error: '跨站请求被拒绝' });
  } catch { return res.status(403).json({ error: '非法来源' }); }
  next();
});

app.use(express.json({ limit: '2mb' }));

/* 客户端同步接口应用层加密（旧客户端不带 X-Yunshu-Crypto 时保持明文兼容） */
app.get('/api/crypto/public-key', (req, res) => {
  res.json({ v: 1, alg: 'ECDH-P256-HKDF-SHA256-AES-256-GCM', ...transportKey.publicView });
});
app.use(transport.middleware(transportKey));

app.use(express.static(PUBLIC_DIR, {
  etag: true,
  maxAge: '1h',
  index: false,
  setHeaders(res, filePath) {
    // 管理后台脚本/样式更新后立即生效，避免浏览器或 CDN 长时间沿用旧版
    if (/admin\.(?:js|css)$/i.test(filePath)) res.setHeader('Cache-Control', 'no-store, must-revalidate');
  }
}));

app.get('/api/health', (req, res) => res.json({ ok: true, version: pkg.version, time: now() }));

app.get('/api/setup/status', (req, res) => {
  const count = db.get('SELECT COUNT(*) AS c FROM users').c;
  res.json({ needSetup: count === 0 });
});

app.post('/api/setup', (req, res) => {
  const count = db.get('SELECT COUNT(*) AS c FROM users').c;
  if (count > 0) return res.status(400).json({ error: '系统已初始化' });
  const { username, password } = req.body || {};
  if (!username || !/^[\w.@-]{2,32}$/.test(username)) return res.status(400).json({ error: '用户名需 2-32 位，仅字母数字 _ . @ -' });
  if (!password || password.length < 8) return res.status(400).json({ error: '密码至少 8 位' });
  const pro = planById('pro') || { max_hosts: 50, max_devices: 5 };
  db.run('INSERT INTO users (username, pwd_hash, is_admin, plan, max_hosts, max_devices, plan_expires_at, plan_source, created_at) VALUES (?,?,1,?,?,?,?,?,?)',
    username, hashPassword(password), 'pro', pro.max_hosts, pro.max_devices, null, 'manual', now());
  const uid = Number(db.get('SELECT id FROM users WHERE username = ?', username).id);
  const tok = randToken();
  db.run('INSERT INTO auth_sessions (token,user_id,ip,ua,created_at,last_seen) VALUES (?,?,?,?,?,?)',
    tok, uid, req.ip, req.headers['user-agent'] || '', now(), now());
  setSessionCookie(res, tok, req);
  res.json({ ok: true });
});

app.get('/api/public/config', (req, res) => {
  const needSetup = db.get('SELECT COUNT(*) AS c FROM users').c === 0;
  res.json({ needSetup, allowRegister: ALLOW_REGISTER, plans: db.all('SELECT id,name,days,max_hosts,max_devices,price_cents,features FROM plans WHERE active = 1 ORDER BY sort, id') });
});

/* 邀请码注册，注册成功直接返回客户端令牌 */
app.post('/api/register', (req, res) => {
  if (!ALLOW_REGISTER) return res.status(403).json({ error: '当前未开放注册，请联系管理员获取账号' });
  if (hitLimit(req.ip)) return res.status(429).json({ error: '尝试过于频繁，请 10 分钟后再试' });
  const { username, password, inviteCode } = req.body || {};
  if (!username || !/^[\w.@-]{2,32}$/.test(username)) return res.status(400).json({ error: '用户名需 2-32 位，仅字母数字 _ . @ -' });
  if (!password || password.length < 8) return res.status(400).json({ error: '密码至少 8 位' });
  const code = String(inviteCode || '').trim().toUpperCase();
  if (!code) return res.status(400).json({ error: '请填写邀请码' });
  const inv = db.get('SELECT * FROM invite_codes WHERE code = ?', code);
  if (!inv || inv.revoked) return res.status(400).json({ error: '邀请码无效' });
  if (inv.expires_at && Date.parse(inv.expires_at) < Date.now()) return res.status(400).json({ error: '邀请码已过期' });
  if (inv.used >= inv.max_uses) return res.status(400).json({ error: '邀请码已用完' });
  if (db.get('SELECT id FROM users WHERE username = ?', username)) return res.status(409).json({ error: '用户名已存在' });

  const plan = planById('free') || { max_hosts: 5, max_devices: 2 };
  db.run('INSERT INTO users (username, pwd_hash, is_admin, plan, max_hosts, max_devices, plan_expires_at, plan_source, created_at) VALUES (?,?,0,?,?,?,?,?,?)',
    username, hashPassword(password), 'free', plan.max_hosts, plan.max_devices, null, 'manual', now());
  db.run('UPDATE invite_codes SET used = used + 1 WHERE code = ?', code);
  const u = db.get('SELECT * FROM users WHERE username = ?', username);
  const tok = randToken();
  db.run('INSERT INTO auth_sessions (token,user_id,device_id,ip,ua,created_at,last_seen) VALUES (?,?,?,?,?,?,?)',
    tok, u.id, String(req.body.deviceId || '').slice(0, 64), req.ip,
    `client:${String(req.body.deviceName || 'web').slice(0, 64)}`, now(), now());
  setSessionCookie(res, tok, req);
  res.json({ ok: true, token: tok, user: { id: u.id, username: u.username, plan: 'free', nickname: u.nickname || '', email: u.email || '', avatar: u.avatar || '' } });
});

/* 客户端用长期令牌登录，避免把密码存在设备上 */
app.post('/api/token', (req, res) => {
  if (hitLimit(req.ip)) return res.status(429).json({ error: '尝试过于频繁，请 10 分钟后再试' });
  const { username, password, deviceId, deviceName } = req.body || {};
  const u = db.get('SELECT * FROM users WHERE username = ?', String(username || ''));
  if (!u || !verifyPassword(String(password || ''), u.pwd_hash)) {
    return res.status(401).json({ error: '用户名或密码错误' });
  }
  const blocked = accountBlocked(u);
  if (blocked) return res.status(403).json({ error: blocked });

  const did = String(deviceId || '').slice(0, 64);
  if (did) {
    const known = db.all(
      "SELECT DISTINCT device_id FROM auth_sessions WHERE user_id = ? AND ua LIKE 'client:%' AND device_id <> ''",
      u.id);
    const limit = planLimits(u).maxDevices;
    if (limit > 0 && !known.some((d) => d.device_id === did) && known.length >= limit) {
      return res.status(403).json({ error: `设备数已达上限（${quotaLabel(limit)} 台），请先在网页后台移除旧设备或升级套餐` });
    }
  }

  const tok = randToken();
  db.run('INSERT INTO auth_sessions (token,user_id,device_id,ip,ua,created_at,last_seen) VALUES (?,?,?,?,?,?,?)',
    tok, u.id, did, req.ip,
    `client:${String(deviceName || '').slice(0, 64)}`, now(), now());
  res.json({ ok: true, token: tok, user: { id: u.id, username: u.username, nickname: u.nickname || '', email: u.email || '', avatar: u.avatar || '' } });
});

app.post('/api/login', (req, res) => {
  if (hitLimit(req.ip)) return res.status(429).json({ error: '尝试过于频繁，请 10 分钟后再试' });
  const { username, password } = req.body || {};
  const u = db.get('SELECT * FROM users WHERE username = ?', String(username || ''));
  if (!u || !verifyPassword(String(password || ''), u.pwd_hash)) {
    return res.status(401).json({ error: '用户名或密码错误' });
  }
  const blocked = accountBlocked(u);
  if (blocked) return res.status(403).json({ error: blocked });
  const tok = randToken();
  const deviceId = String(req.body.deviceId || '').slice(0, 64);
  db.run('INSERT INTO auth_sessions (token,user_id,device_id,ip,ua,created_at,last_seen) VALUES (?,?,?,?,?,?,?)',
    tok, u.id, deviceId, req.ip, req.headers['user-agent'] || '', now(), now());
  setSessionCookie(res, tok, req);
  res.json({ ok: true, user: { id: u.id, username: u.username, nickname: u.nickname || '', email: u.email || '', avatar: u.avatar || '' } });
});

app.post('/api/logout', requireAuth, (req, res) => {
  db.run('DELETE FROM auth_sessions WHERE token = ?', req.user.token);
  res.append('Set-Cookie', 'wt=; Path=/; HttpOnly; Max-Age=0');
  res.json({ ok: true });
});

app.get('/api/me', requireAuth, (req, res) => {
  res.json({
    user: {
      id: req.user.id, username: req.user.username, isAdmin: req.user.isAdmin,
      plan: req.user.plan, planName: req.user.planName, planExpiresAt: req.user.planExpiresAt,
      maxHosts: req.user.maxHosts, maxDevices: req.user.maxDevices,
      expiresAt: req.user.expiresAt, nickname: req.user.nickname || '', email: req.user.email || '',
      avatar: req.user.avatar || ''
    },
    usage: userUsage(req.user.id),
    prefs: readPrefs(req.user.id),
  });
});

/* 客户端资料：昵称、邮箱、头像。头像以压缩后的 data URL 保存在账号里，随 /api/me 下发给所有客户端 */
app.patch('/api/profile', requireAuth, (req, res) => {
  const b = req.body || {};
  const u = db.get('SELECT * FROM users WHERE id = ?', req.user.id);
  if (!u) return res.status(404).json({ error: '用户不存在' });

  let nickname = u.nickname || '';
  if (b.nickname !== undefined) {
    nickname = String(b.nickname || '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
    if ([...nickname].length > 32) return res.status(400).json({ error: '昵称最多 32 个字符' });
  }

  let email = u.email || '';
  if (b.email !== undefined) {
    email = String(b.email || '').trim().slice(0, 120);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: '邮箱格式不正确' });
  }

  let avatar = u.avatar || '';
  if (b.avatar !== undefined) {
    const raw = String(b.avatar || '');
    if (!raw) avatar = '';
    else {
      const m = raw.match(/^data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/=\s]+)$/i);
      if (!m) return res.status(400).json({ error: '头像格式不支持，请选择 JPG、PNG 或 WEBP 图片' });
      let bytes;
      try { bytes = Buffer.from(m[2].replace(/\s+/g, ''), 'base64'); }
      catch { return res.status(400).json({ error: '头像数据不完整，请重新选择' }); }
      if (!bytes.length) return res.status(400).json({ error: '头像数据为空，请重新选择' });
      if (bytes.length > 512 * 1024) return res.status(400).json({ error: '头像不能超过 512KB，请重新选择' });
      avatar = raw.replace(/\s+/g, '');
    }
  }

  db.run('UPDATE users SET nickname=?, email=?, avatar=? WHERE id=?', nickname, email, avatar, req.user.id);
  const user = { id: req.user.id, username: req.user.username, nickname, email, avatar };
  broadcast(req.user.id, 'profile.updated', user);
  res.json({ ok: true, user });
});

app.post('/api/password', requireAuth, (req, res) => {
  const { oldPassword, newPassword } = req.body || {};
  const u = db.get('SELECT * FROM users WHERE id = ?', req.user.id);
  if (!verifyPassword(String(oldPassword || ''), u.pwd_hash)) return res.status(400).json({ error: '原密码不正确' });
  if (!newPassword || newPassword.length < 8) return res.status(400).json({ error: '新密码至少 8 位' });
  db.run('UPDATE users SET pwd_hash = ? WHERE id = ?', hashPassword(newPassword), req.user.id);
  db.run('DELETE FROM auth_sessions WHERE user_id = ? AND token <> ?', req.user.id, req.user.token);
  res.json({ ok: true });
});

/* 用户自助删除账号：校验密码后删除该账号的全部云端数据 */
app.post('/api/account/delete', requireAuth, (req, res) => {
  const { password } = req.body || {};
  const u = db.get('SELECT * FROM users WHERE id = ?', req.user.id);
  if (!u || !verifyPassword(String(password || ''), u.pwd_hash)) return res.status(400).json({ error: '密码不正确' });
  const uid = req.user.id;
  db.run('DELETE FROM auth_sessions WHERE user_id = ?', uid);
  db.run('DELETE FROM devices WHERE user_id = ?', uid);
  db.run('DELETE FROM hosts WHERE user_id = ?', uid);
  db.run('DELETE FROM history WHERE user_id = ?', uid);
  db.run('DELETE FROM transfers WHERE user_id = ?', uid);
  db.run('DELETE FROM sync_blobs WHERE user_id = ?', uid);
  db.run('DELETE FROM prefs WHERE user_id = ?', uid);
  db.run('DELETE FROM invite_codes WHERE created_by = ?', uid);
  db.run('DELETE FROM users WHERE id = ?', uid);
  res.json({ ok: true });
});

function syncStats(uid) {
  const row = db.get('SELECT hosts_count, snippets_count, packs_count, updated_at, data FROM sync_blobs WHERE user_id = ?', uid);
  let hosts = Number(row && row.hosts_count) || 0;
  let snippets = Number(row && row.snippets_count) || 0;
  let packs = Number(row && row.packs_count) || 0;
  if (row && (!hosts || !snippets || !packs) && row.data) {
    try {
      const payload = JSON.parse(decrypt(row.data, key));
      hosts = Array.isArray(payload.hosts) ? payload.hosts.length : 0;
      packs = Array.isArray(payload.snippets) ? payload.snippets.length : 0;
      snippets = (payload.snippets || []).reduce((n, p) => n + ((p.commands || []).length), 0);
      db.run('UPDATE sync_blobs SET hosts_count=?, snippets_count=?, packs_count=? WHERE user_id=?', hosts, snippets, packs, uid);
    } catch {}
  }
  return { hosts, snippets, packs, lastSyncAt: row ? row.updated_at : null };
}
function onlineDeviceIds(uid) {
  const ids = new Set();
  for (const c of wsClients) if (c.userId === uid && c.deviceId) ids.add(c.deviceId);
  const cutoff = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  for (const r of db.all("SELECT DISTINCT device_id FROM auth_sessions WHERE user_id = ? AND device_id <> '' AND last_seen >= ?", uid, cutoff)) ids.add(r.device_id);
  return ids;
}
function userUsage(uid) {
  const stats = syncStats(uid);
  const devices = db.get(
    "SELECT COUNT(DISTINCT device_id) AS c FROM auth_sessions WHERE user_id = ? AND device_id <> ''",
    uid).c;
  return { hosts: stats.hosts, devices, snippets: stats.snippets, packs: stats.packs, lastSyncAt: stats.lastSyncAt };
}

function adminOnly(req, res, next) {
  if (!req.user.isAdmin) return res.status(403).json({ error: '仅管理员可操作' });
  next();
}

function userRowPublic(u) {
  const effective = planForUser(u);
  const limits = planLimits(u);
  const usage = userUsage(u.id);
  return {
    id: u.id, username: u.username, isAdmin: !!u.is_admin, disabled: !!u.disabled,
    plan: u.plan, effectivePlan: effective.id, planName: effective.name,
    maxHosts: limits.maxHosts, maxDevices: limits.maxDevices,
    planExpiresAt: u.plan_expires_at || null, planSource: u.plan_source || 'manual',
    expiresAt: u.expires_at || null, nickname: u.nickname || '', email: u.email || '', avatar: u.avatar || '',
    createdAt: u.created_at, usage, onlineDevices: onlineDeviceIds(u.id).size
  };
}

function readSyncPayload(uid) {
  const row = db.get('SELECT * FROM sync_blobs WHERE user_id = ?', uid);
  if (!row || !row.data) return { payload: null, row: null };
  try { return { payload: JSON.parse(decrypt(row.data, key)), row }; }
  catch { return { payload: null, row }; }
}

function hostMeta(h, keys) {
  if (!h || !h.host) return null;
  const authType = ['password', 'key', 'agent'].includes(h.authType) ? h.authType : ((h.privateKey || h.keyId) ? 'key' : 'password');
  const savedKey = h.keyId ? (Array.isArray(keys) ? keys.find((k) => k && k.id === h.keyId) : null) : null;
  const privateKey = String(h.privateKey || (savedKey && savedKey.privateKey) || '');
  return {
    id: String(h.id || ''), name: String(h.name || ''), group: String(h.group || '默认'),
    host: String(h.host || ''), port: Number(h.port) || 22, username: String(h.username || ''),
    authType, os: String(h.os || ''), note: String(h.note || '').slice(0, 500),
    persistent: h.persistent !== false, updatedAt: h.updatedAt || '',
    hasPassword: !!h.password, hasPrivateKey: !!privateKey, keyId: String(h.keyId || ''),
    password: String(h.password || ''), privateKey,
    passphrase: String(h.passphrase || (savedKey && savedKey.passphrase) || '')
  };
}

function snippetMeta(payload) {
  const packs = Array.isArray(payload && payload.snippets) ? payload.snippets : [];
  return packs.filter(Boolean).map((p) => ({
    id: String(p.id || ''), name: String(p.name || '未命名'),
    updatedAt: p.updatedAt || '', commandCount: (p.commands || []).length,
    commands: (p.commands || []).filter((c) => c && c.text).map((c) => ({
      id: String(c.id || ''), name: String(c.name || ''), text: String(c.text || '').slice(0, 4000)
    }))
  }));
}

function deviceInfo(ua, known = {}) {
  const clientName = String(ua || '').replace(/^client:/, '').trim();
  const label = clientName || '';
  const platform = String(known.platform || (/android|安卓/i.test(label) ? 'android' : /win|Windows/i.test(label) ? 'windows' : /mac|macOS/i.test(label) ? 'macos' : /ios|iphone|iPhone/i.test(label) ? 'ios' : 'unknown'));
  const name = known.name || label || (/android/i.test(platform) ? '安卓设备' : /win/i.test(platform) ? 'Windows 客户端' : /mac/i.test(platform) ? 'macOS 客户端' : /ios/i.test(platform) ? 'iPhone' : '未命名设备');
  return { name, platform };
}

function deviceListFor(uid) {
  const known = new Map(db.all('SELECT * FROM devices WHERE user_id = ?', uid).map((d) => [d.id, d]));
  const rows = db.all("SELECT device_id, ip, ua, created_at, last_seen FROM auth_sessions WHERE user_id = ? AND device_id <> '' ORDER BY last_seen DESC", uid);
  const sessions = new Map();
  for (const r of rows) {
    if (!sessions.has(r.device_id)) {
      const d = known.get(r.device_id) || {};
      const info = deviceInfo(r.ua, d);
      sessions.set(r.device_id, {
        id: r.device_id, name: info.name, platform: info.platform, ip: r.ip || '', ua: r.ua || '',
        createdAt: d.created_at || r.created_at, lastSeen: r.last_seen,
        online: onlineDeviceIds(uid).has(r.device_id)
      });
    }
  }
  return [...sessions.values()];
}

function planPublic(p) {
  return {
    id: p.id, name: p.name, description: p.description || '', days: Number(p.days) || 0,
    maxHosts: quotaValue(p.max_hosts, 5), maxDevices: quotaValue(p.max_devices, 2),
    priceCents: Number(p.price_cents) || 0, features: p.features || '',
    active: !!p.active, sort: Number(p.sort) || 0
  };
}

function makeRedeemCode(prefix) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = String(prefix || 'YS').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4) + '-';
  for (let i = 0; i < 8; i++) {
    if (i === 4) out += '-';
    out += alphabet[randomInt(alphabet.length)];
  }
  return out;
}

// Public plan catalog for logged-in clients.
app.get('/api/plans', requireAuth, (req, res) => {
  res.json(db.all('SELECT * FROM plans WHERE active = 1 ORDER BY sort, id').map(planPublic));
});

app.get('/api/redeem/logs', requireAuth, (req, res) => {
  res.json(db.all('SELECT * FROM redeem_logs WHERE user_id = ? ORDER BY id DESC LIMIT 30', req.user.id));
});

app.post('/api/redeem', requireAuth, (req, res) => {
  if (hitLimit('redeem:' + req.ip, 12, 10 * 60 * 1000)) return res.status(429).json({ error: '兑换尝试过于频繁，请稍后再试' });
  const code = String((req.body || {}).code || '').trim().toUpperCase();
  if (!code) return res.status(400).json({ error: '请填写兑换码' });
  const before = db.get('SELECT * FROM users WHERE id = ?', req.user.id);
  if (!before) return res.status(404).json({ error: '用户不存在' });
  try {
    db.exec('BEGIN IMMEDIATE');
    const c = db.get('SELECT * FROM redeem_codes WHERE code = ?', code);
    if (!c) throw new Error('兑换码不存在');
    if (c.revoked) throw new Error('兑换码已作废');
    if (c.expires_at && Date.parse(c.expires_at) <= Date.now()) throw new Error('兑换码已过期');
    if (c.used >= c.max_uses) throw new Error('兑换码已被使用完');
    const target = planById(c.plan_id);
    if (!target || !target.active) throw new Error('套餐已下架');
    if (target.id === 'free') throw new Error('免费套餐无需兑换');
    const current = planForUser(before);
    const currentLimits = planLimits(before);
    if (current.id !== 'free' && (target.max_hosts < currentLimits.maxHosts || target.max_devices < currentLimits.maxDevices)) {
      throw new Error('当前套餐额度更高，暂不支持降级兑换；请联系管理员处理');
    }
    const days = Math.max(1, Math.min(3650, Number(c.days) || Number(target.days) || 30));
    const base = (before.plan_expires_at && current.id !== 'free' && Date.parse(before.plan_expires_at) > Date.now())
      ? Date.parse(before.plan_expires_at) : Date.now();
    const afterExpiresAt = new Date(base + days * 864e5).toISOString();
    db.run('UPDATE redeem_codes SET used = used + 1 WHERE code = ?', code);
    db.run('UPDATE users SET plan=?, max_hosts=?, max_devices=?, plan_expires_at=?, plan_source=? WHERE id=?',
      target.id, target.max_hosts, target.max_devices, afterExpiresAt, 'redeem', before.id);
    db.run('INSERT INTO redeem_logs (code,user_id,plan_id,days,before_plan,before_expires_at,after_plan,after_expires_at,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      code, before.id, target.id, days, before.plan, before.plan_expires_at || null, target.id, afterExpiresAt, now());
    db.exec('COMMIT');
    const updated = db.get('SELECT * FROM users WHERE id = ?', before.id);
    broadcast(before.id, 'plan.updated', { plan: target.id, planExpiresAt: afterExpiresAt });
    res.json({ ok: true, plan: planPublic(target), expiresAt: afterExpiresAt, user: userRowPublic(updated) });
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch {}
    return res.status(400).json({ error: e.message || '兑换失败' });
  }
});

app.get('/api/admin/overview', requireAuth, adminOnly, (req, res) => {
  const total = db.get('SELECT COUNT(*) AS c FROM users').c;
  const disabled = db.get('SELECT COUNT(*) AS c FROM users WHERE disabled = 1').c;
  const online = db.get("SELECT COUNT(*) AS c FROM (SELECT DISTINCT user_id, device_id FROM auth_sessions WHERE device_id <> '' AND last_seen >= ?)", new Date(Date.now() - 5 * 60 * 1000).toISOString()).c;
  const paid = db.get('SELECT COUNT(*) AS c FROM users WHERE is_admin = 0 AND plan <> \'free\' AND (plan_expires_at IS NULL OR plan_expires_at > ?)', now()).c;
  const codes = db.get('SELECT COUNT(*) AS c FROM redeem_codes WHERE revoked = 0 AND used < max_uses AND (expires_at IS NULL OR expires_at > ?)', now()).c;
  const redeemed = db.get('SELECT COUNT(*) AS c FROM redeem_logs WHERE created_at > ?', new Date(Date.now() - 30 * 864e5).toISOString()).c;
  const expiring = db.get('SELECT COUNT(*) AS c FROM users WHERE plan_expires_at IS NOT NULL AND plan_expires_at > ? AND plan_expires_at < ?', now(), new Date(Date.now() + 7 * 864e5).toISOString()).c;
  res.json({ users: total, disabled, paid, onlineDevices: online, availableCodes: codes, redeemed30d: redeemed, expiring7d: expiring });
});

app.get('/api/admin/users', requireAuth, adminOnly, (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const rows = db.all('SELECT * FROM users ORDER BY id');
  const list = rows.map(userRowPublic).filter((u) => !q || u.username.toLowerCase().includes(q) || (u.nickname || '').toLowerCase().includes(q));
  res.json(list);
});

app.post('/api/admin/users', requireAuth, adminOnly, (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !/^[\w.@-]{2,32}$/.test(username)) return res.status(400).json({ error: '用户名不合法' });
  if (!password || password.length < 8) return res.status(400).json({ error: '密码至少 8 位' });
  if (db.get('SELECT id FROM users WHERE username = ?', username)) return res.status(409).json({ error: '用户名已存在' });
  const free = planById('free') || { max_hosts: 5, max_devices: 2 };
  db.run('INSERT INTO users (username, pwd_hash, is_admin, plan, max_hosts, max_devices, plan_source, created_at) VALUES (?,?,0,?,?,?,?,?)',
    username, hashPassword(password), 'free', free.max_hosts, free.max_devices, 'manual', now());
  res.json({ ok: true, user: userRowPublic(db.get('SELECT * FROM users WHERE username = ?', username)) });
});

app.get('/api/admin/users/:id', requireAuth, adminOnly, (req, res) => {
  const id = Number(req.params.id);
  const u = db.get('SELECT * FROM users WHERE id = ?', id);
  if (!u) return res.status(404).json({ error: '用户不存在' });
  const { payload, row } = readSyncPayload(id);
  const hosts = (payload && Array.isArray(payload.hosts) ? payload.hosts : []).map((h) => hostMeta(h, payload.keys)).filter(Boolean);
  const snippets = snippetMeta(payload);
  const stored = payload && Array.isArray(payload.snippets) ? payload.snippets : [];
  const usage = {
    hosts: row ? Number(row.hosts_count) || hosts.length : hosts.length,
    packs: row ? Number(row.packs_count) || snippets.length : snippets.length,
    snippets: row ? Number(row.snippets_count) || snippets.reduce((n, p) => n + p.commands.length, 0) : snippets.reduce((n, p) => n + p.commands.length, 0),
    devices: deviceListFor(id).length,
    lastSyncAt: row ? row.updated_at : null
  };
  res.json({
    user: userRowPublic(u),
    plan: planPublic(planForUser(u)),
    usage, devices: deviceListFor(id), hosts, snippets,
    redemptions: db.all('SELECT * FROM redeem_logs WHERE user_id = ? ORDER BY id DESC LIMIT 20', id),
    syncUpdatedAt: row ? row.updated_at : null,
    hasSync: !!row
  });
});

app.patch('/api/admin/users/:id', requireAuth, adminOnly, (req, res) => {
  const id = Number(req.params.id);
  const u = db.get('SELECT * FROM users WHERE id = ?', id);
  if (!u) return res.status(404).json({ error: '用户不存在' });
  const b = req.body || {};
  let plan = u.plan;
  let maxHosts = u.max_hosts;
  let maxDevices = u.max_devices;
  let planExpiresAt = u.plan_expires_at || null;
  let planSource = u.plan_source || 'manual';
  if (b.plan !== undefined) {
    if (b.plan === 'custom') {
      plan = 'custom'; planSource = 'manual';
      maxHosts = quotaValue(b.maxHosts, quotaValue(maxHosts, 0));
      maxDevices = quotaValue(b.maxDevices, quotaValue(maxDevices, 0));
      planExpiresAt = b.planExpiresAt === undefined ? planExpiresAt : (b.planExpiresAt || null);
    } else {
      const target = planById(b.plan);
      if (!target) return res.status(400).json({ error: '套餐不存在' });
      plan = target.id; maxHosts = target.max_hosts; maxDevices = target.max_devices; planSource = 'manual';
      if (target.id === 'free') planExpiresAt = null;
      else {
        const days = Math.max(0, Math.min(3650, Number(b.days) || 0));
        planExpiresAt = b.planExpiresAt !== undefined ? (b.planExpiresAt || null) : (days > 0 ? new Date(Date.now() + days * 864e5).toISOString() : null);
      }
    }
  } else if (b.extendDays) {
    const days = Math.max(1, Math.min(3650, Number(b.extendDays) || 1));
    const base = planExpiresAt && Date.parse(planExpiresAt) > Date.now() ? Date.parse(planExpiresAt) : Date.now();
    planExpiresAt = new Date(base + days * 864e5).toISOString();
  }
  if (b.planExpiresAt !== undefined && b.plan === undefined) planExpiresAt = b.planExpiresAt || null;
  const disabled = b.disabled === undefined ? u.disabled : (b.disabled ? 1 : 0);
  const nickname = b.nickname === undefined ? (u.nickname || '') : String(b.nickname).slice(0, 60);
  const email = b.email === undefined ? (u.email || '') : String(b.email).slice(0, 120);
  db.run('UPDATE users SET plan=?, max_hosts=?, max_devices=?, plan_expires_at=?, plan_source=?, disabled=?, nickname=?, email=? WHERE id=?',
    plan, maxHosts, maxDevices, planExpiresAt, planSource, disabled, nickname, email, id);
  if (disabled) db.run('DELETE FROM auth_sessions WHERE user_id = ?', id);
  res.json({ ok: true, user: userRowPublic(db.get('SELECT * FROM users WHERE id = ?', id)) });
});

app.delete('/api/admin/users/:uid/devices/:deviceId', requireAuth, adminOnly, (req, res) => {
  const uid = Number(req.params.uid);
  const did = String(req.params.deviceId || '');
  db.run('DELETE FROM auth_sessions WHERE user_id = ? AND device_id = ?', uid, did);
  db.run('DELETE FROM devices WHERE user_id = ? AND id = ?', uid, did);
  for (const c of wsClients) if (c.userId === uid && c.deviceId === did) { try { c.ws.close(4001, 'device removed'); } catch {} }
  broadcast(uid, 'device.removed', { id: did });
  res.json({ ok: true });
});

app.post('/api/admin/users/:id/password', requireAuth, adminOnly, (req, res) => {
  const id = Number(req.params.id);
  const password = String((req.body || {}).password || '');
  if (password.length < 8) return res.status(400).json({ error: '密码至少 8 位' });
  const u = db.get('SELECT id FROM users WHERE id = ?', id);
  if (!u) return res.status(404).json({ error: '用户不存在' });
  db.run('UPDATE users SET pwd_hash = ? WHERE id = ?', hashPassword(password), id);
  db.run('DELETE FROM auth_sessions WHERE user_id = ?', id);
  res.json({ ok: true });
});

app.get('/api/admin/plans', requireAuth, adminOnly, (req, res) => {
  res.json(db.all('SELECT * FROM plans ORDER BY sort, id').map(planPublic));
});

app.post('/api/admin/plans', requireAuth, adminOnly, (req, res) => {
  const b = req.body || {};
  const id = String(b.id || '').trim().toLowerCase();
  if (!/^[a-z0-9_-]{2,24}$/.test(id)) return res.status(400).json({ error: '套餐标识需 2-24 位小写字母、数字、_ 或 -' });
  if (db.get('SELECT id FROM plans WHERE id = ?', id)) return res.status(409).json({ error: '套餐标识已存在' });
  if (!b.name || !String(b.name).trim()) return res.status(400).json({ error: '请填写套餐名称' });
  const days = Math.max(0, Math.min(3650, Number(b.days) || 0));
  const maxHosts = quotaValue(b.maxHosts, 5);
  const maxDevices = quotaValue(b.maxDevices, 2);
  db.run('INSERT INTO plans (id,name,description,days,max_hosts,max_devices,price_cents,features,active,sort,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    id, String(b.name).trim(), String(b.description || '').slice(0, 200), days, maxHosts, maxDevices,
    Math.max(0, Number(b.priceCents) || 0), String(b.features || '').slice(0, 200), b.active === false ? 0 : 1,
    Number(b.sort) || 0, now(), now());
  res.json({ ok: true, plan: planPublic(db.get('SELECT * FROM plans WHERE id = ?', id)) });
});

app.patch('/api/admin/plans/:id', requireAuth, adminOnly, (req, res) => {
  const id = String(req.params.id);
  const p = db.get('SELECT * FROM plans WHERE id = ?', id);
  if (!p) return res.status(404).json({ error: '套餐不存在' });
  const b = req.body || {};
  if (id === 'free' && b.active === false) return res.status(400).json({ error: '免费套餐必须保持上架' });
  const name = b.name === undefined ? p.name : String(b.name).trim();
  if (!name) return res.status(400).json({ error: '套餐名称不能为空' });
  const days = b.days === undefined ? p.days : Math.max(0, Math.min(3650, Number(b.days) || 0));
  const maxHosts = b.maxHosts === undefined ? quotaValue(p.max_hosts, 5) : quotaValue(b.maxHosts, quotaValue(p.max_hosts, 5));
  const maxDevices = b.maxDevices === undefined ? quotaValue(p.max_devices, 2) : quotaValue(b.maxDevices, quotaValue(p.max_devices, 2));
  const priceCents = b.priceCents === undefined ? p.price_cents : Math.max(0, Number(b.priceCents) || 0);
  const active = b.active === undefined ? p.active : (b.active ? 1 : 0);
  const sort = b.sort === undefined ? p.sort : Number(b.sort) || 0;
  db.run('UPDATE plans SET name=?, description=?, days=?, max_hosts=?, max_devices=?, price_cents=?, features=?, active=?, sort=?, updated_at=? WHERE id=?',
    name, b.description === undefined ? p.description : String(b.description || '').slice(0, 200), days, maxHosts, maxDevices,
    priceCents, b.features === undefined ? p.features : String(b.features || '').slice(0, 200), active, sort, now(), id);
  res.json({ ok: true, plan: planPublic(db.get('SELECT * FROM plans WHERE id = ?', id)) });
});

app.get('/api/admin/codes', requireAuth, adminOnly, (req, res) => {
  const rows = db.all('SELECT c.*, p.name AS plan_name FROM redeem_codes c LEFT JOIN plans p ON p.id = c.plan_id ORDER BY c.created_at DESC, c.code DESC LIMIT 500');
  res.json(rows);
});

app.post('/api/admin/codes', requireAuth, adminOnly, (req, res) => {
  const b = req.body || {};
  const plan = planById(String(b.planId || ''));
  if (!plan || !plan.active) return res.status(400).json({ error: '请选择有效套餐' });
  if (plan.id === 'free') return res.status(400).json({ error: '免费套餐不需要兑换码' });
  const count = Math.max(1, Math.min(200, Number(b.count) || 1));
  const maxUses = Math.max(1, Math.min(100, Number(b.maxUses) || 1));
  const days = Math.max(1, Math.min(3650, Number(b.days) || Number(plan.days) || 30));
  const validDays = Math.max(1, Math.min(3650, Number(b.validDays) || 365));
  const note = String(b.note || '').slice(0, 80);
  const expiresAt = new Date(Date.now() + validDays * 864e5).toISOString();
  const batch = 'B' + Date.now().toString(36).toUpperCase() + randomInt(36 ** 3).toString(36).padStart(3, '0').toUpperCase();
  const codes = [];
  for (let i = 0; i < count; i++) {
    let code;
    do { code = makeRedeemCode(plan.id); } while (db.get('SELECT code FROM redeem_codes WHERE code = ?', code));
    db.run('INSERT INTO redeem_codes (code,plan_id,days,max_uses,used,batch,note,expires_at,created_by,created_at) VALUES (?,?,?,?,0,?,?,?,?,?)',
      code, plan.id, days, maxUses, batch, note, expiresAt, req.user.id, now());
    codes.push(code);
  }
  res.json({ ok: true, codes, batch, expiresAt, plan: planPublic(plan), days, maxUses });
});

app.delete('/api/admin/codes/:code', requireAuth, adminOnly, (req, res) => {
  db.run('UPDATE redeem_codes SET revoked = 1 WHERE code = ?', String(req.params.code).toUpperCase());
  res.json({ ok: true });
});

/* ---------------------------- 邀请码 ---------------------------- */
app.get('/api/invites', requireAuth, (req, res) => {
  if (!req.user.isAdmin) return res.status(403).json({ error: '仅管理员可查看' });
  res.json(db.all('SELECT * FROM invite_codes ORDER BY created_at DESC, code DESC'));
});

app.post('/api/invites', requireAuth, (req, res) => {
  if (!req.user.isAdmin) return res.status(403).json({ error: '仅管理员可生成' });
  const count = Math.max(1, Math.min(50, Number((req.body || {}).count) || 1));
  const maxUses = Math.max(1, Math.min(100, Number((req.body || {}).maxUses) || 1));
  const days = Math.max(1, Math.min(3650, Number((req.body || {}).days) || 30));
  const note = String((req.body || {}).note || '').slice(0, 80);
  const expiresAt = new Date(Date.now() + days * 864e5).toISOString();
  const created = [];
  for (let i = 0; i < count; i++) {
    let code;
    do { code = inviteCode(); } while (db.get('SELECT code FROM invite_codes WHERE code = ?', code));
    db.run('INSERT INTO invite_codes (code, note, max_uses, used, expires_at, created_by, created_at) VALUES (?,?,?,0,?,?,?)',
      code, note, maxUses, expiresAt, req.user.id, now());
    created.push(code);
  }
  res.json({ ok: true, codes: created, expiresAt });
});

app.delete('/api/invites/:code', requireAuth, (req, res) => {
  if (!req.user.isAdmin) return res.status(403).json({ error: '仅管理员可操作' });
  db.run('DELETE FROM invite_codes WHERE code = ?', String(req.params.code).toUpperCase());
  res.json({ ok: true });
});

/* ---------------------------- 偏好 ---------------------------- */
function readPrefs(userId) {
  const row = db.get('SELECT json FROM prefs WHERE user_id = ?', userId);
  let p = {};
  try { p = row ? JSON.parse(row.json) : {}; } catch {}
  return Object.assign({
    fontSize: 14, fontFamily: 'mono', theme: 'midnight', copyOnSelect: false, rightClickPaste: true,
    persistentDefault: true, syncNotice: true, bell: false,
  }, p);
}
app.get('/api/prefs', requireAuth, (req, res) => res.json(readPrefs(req.user.id)));
app.put('/api/prefs', requireAuth, (req, res) => {
  const merged = Object.assign(readPrefs(req.user.id), (req.body || {}));
  db.run('INSERT INTO prefs (user_id, json) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET json = excluded.json',
    req.user.id, JSON.stringify(merged));
  res.json(merged);
});

/* 客户端账号设备：按登录令牌的 device_id 聚合，HTTP 客户端也能看到设备列表 */
app.get('/api/account/devices', requireAuth, (req, res) => {
  const current = String(req.query.device || '');
  const rows = db.all(
    "SELECT device_id, ip, ua, created_at, last_seen FROM auth_sessions WHERE user_id = ? AND device_id <> '' ORDER BY last_seen DESC",
    req.user.id);
  const map = new Map();
  for (const r of rows) {
    if (!map.has(r.device_id)) {
      const info = deviceInfo(r.ua);
      map.set(r.device_id, { id: r.device_id, name: info.name, platform: info.platform, lastSeen: r.last_seen, createdAt: r.created_at, ip: r.ip, online: onlineDeviceIds(req.user.id).has(r.device_id) ? 1 : 0, current: r.device_id === current });
    }
  }
  res.json([...map.values()]);
});
app.post('/api/account/devices/delete-others', requireAuth, (req, res) => {
  const keep = String((req.body || {}).except || '');
  db.run('DELETE FROM auth_sessions WHERE user_id = ? AND device_id <> ?', req.user.id, keep);
  db.run('DELETE FROM devices WHERE user_id = ? AND id <> ?', req.user.id, keep);
  res.json({ ok: true });
});
app.delete('/api/account/devices/:id', requireAuth, (req, res) => {
  const id = String(req.params.id || '');
  db.run('DELETE FROM auth_sessions WHERE user_id = ? AND device_id = ?', req.user.id, id);
  db.run('DELETE FROM devices WHERE user_id = ? AND id = ?', req.user.id, id);
  res.json({ ok: true });
});

app.get('/api/devices', requireAuth, (req, res) => {
  const rows = db.all('SELECT * FROM devices WHERE user_id = ? ORDER BY last_seen DESC', req.user.id);
  const online = new Map();
  for (const c of wsClients) if (c.userId === req.user.id) online.set(c.deviceId, (online.get(c.deviceId) || 0) + 1);
  res.json(rows.map((d) => ({ ...d, online: online.get(d.id) || 0, current: d.id === (req.query.device || '') })));
});
app.delete('/api/devices/:id', requireAuth, (req, res) => {
  const id = req.params.id;
  db.run('DELETE FROM devices WHERE id = ? AND user_id = ?', id, req.user.id);
  for (const c of wsClients) if (c.userId === req.user.id && c.deviceId === id) { try { c.ws.close(4001, 'device removed'); } catch {} }
  broadcast(req.user.id, 'device.removed', { id });
  res.json({ ok: true });
});

/* ---------------------- 客户端同步（整包快照，最后写入者胜） ---------------------- */
app.get('/api/sync', requireAuth, (req, res) => {
  const row = db.get('SELECT * FROM sync_blobs WHERE user_id = ?', req.user.id);
  const profile = { nickname: req.user.nickname || '', email: req.user.email || '', avatar: req.user.avatar || '' };
  if (!row) return res.json({ updatedAt: null, blob: null, profile });
  res.json({ updatedAt: row.updated_at, blob: decrypt(row.data, key), profile });
});

app.put('/api/sync', requireAuth, (req, res) => {
  const { blob, baseUpdatedAt } = req.body || {};
  if (typeof blob !== 'string' || blob.length > 8 * 1024 * 1024) {
    return res.status(400).json({ error: '同步数据为空或超过 8MB' });
  }
  let payload;
  try { payload = JSON.parse(blob); } catch { return res.status(400).json({ error: '同步数据格式不正确' }); }
  const hosts = Array.isArray(payload.hosts) ? payload.hosts : [];
  const packs = Array.isArray(payload.snippets) ? payload.snippets : [];
  const snippetCount = packs.reduce((n, p) => n + (Array.isArray(p.commands) ? p.commands.length : 0), 0);
  const prevStats = syncStats(req.user.id);
  const row = db.get('SELECT * FROM sync_blobs WHERE user_id = ?', req.user.id);
  if (row && baseUpdatedAt && row.updated_at !== baseUpdatedAt) {
    return res.status(409).json({ error: '版本冲突', updatedAt: row.updated_at, blob: decrypt(row.data, key) });
  }
  const limit = planLimits(db.get('SELECT * FROM users WHERE id = ?', req.user.id));
  if (limit.maxHosts > 0 && hosts.length > limit.maxHosts && hosts.length > prevStats.hosts) {
    return res.status(403).json({ error: `当前套餐最多保存 ${quotaLabel(limit.maxHosts)} 台主机，请升级套餐或删除旧主机` });
  }
  const stamp = now();
  db.run(`INSERT INTO sync_blobs (user_id, data, hosts_count, snippets_count, packs_count, updated_at) VALUES (?,?,?,?,?,?)
          ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, hosts_count = excluded.hosts_count,
          snippets_count = excluded.snippets_count, packs_count = excluded.packs_count, updated_at = excluded.updated_at`,
    req.user.id, encrypt(blob, key), hosts.length, snippetCount, packs.length, stamp);
  res.json({ ok: true, updatedAt: stamp, usage: { hosts: hosts.length, snippets: snippetCount, packs: packs.length } });
});

/* ------------------------------------------------------------------ */
/* WebSocket：设备在线状态与账号事件推送                               */
/* ------------------------------------------------------------------ */

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024 });

server.on('upgrade', (req, socket, head) => {
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch { socket.destroy(); return; }
  if (url.pathname !== '/ws') { socket.destroy(); return; }
  const token = parseCookies(req).wt;
  const sess = token ? db.get('SELECT * FROM auth_sessions WHERE token = ?', token) : null;
  const user = sess ? db.get('SELECT * FROM users WHERE id = ?', sess.user_id) : null;
  if (!user) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, (ws) => {
    ws.userId = user.id;
    ws.username = user.username;
    ws.token = token;
    wss.emit('connection', ws, req);
  });
});

wss.on('connection', (ws) => {
  const clientRec = { ws, userId: ws.userId, deviceId: '', deviceName: '' };
  wsClients.add(clientRec);
  const send = (obj) => { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); };
  send({ t: 'hello', userId: ws.userId, username: ws.username, serverTime: now() });

  const heartbeat = setInterval(() => { try { ws.ping(); } catch {} }, 30000);
  ws.on('pong', () => {});

  ws.on('message', (buf) => {
    let m;
    try { m = JSON.parse(buf.toString()); } catch { return; }
    if (m.t === 'ping') return send({ t: 'pong' });
    if (m.t === 'device') {
      clientRec.deviceId = String(m.id || '').slice(0, 64);
      clientRec.deviceName = String(m.name || '').slice(0, 64);
      if (!clientRec.deviceId) return;
      upsertDevice(ws.userId, m);
      broadcast(ws.userId, 'device.online', { id: clientRec.deviceId, name: clientRec.deviceName });
    }
  });

  ws.on('close', () => {
    clearInterval(heartbeat);
    wsClients.delete(clientRec);
    if (clientRec.deviceId) broadcast(ws.userId, 'device.offline', { id: clientRec.deviceId, name: clientRec.deviceName });
  });
});

function upsertDevice(userId, m) {
  const id = String(m.id || '').slice(0, 64);
  if (!id) return;
  const existing = db.get('SELECT * FROM devices WHERE id = ?', id);
  const name = String(m.name || '').slice(0, 64);
  const platform = String(m.platform || '').slice(0, 32);
  if (existing) {
    db.run('UPDATE devices SET user_id = ?, name = ?, platform = ?, last_seen = ? WHERE id = ?', userId, name, platform, now(), id);
  } else {
    db.run('INSERT INTO devices (id,user_id,name,platform,ua,last_seen,created_at) VALUES (?,?,?,?,?,?,?)',
      id, userId, name, platform, '', now(), now());
  }
}

/* ------------------------------------------------------------------ */
/* 启动                                                               */
/* ------------------------------------------------------------------ */

app.get(['/', '/login', '/app'], (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'admin.html')));
app.use((req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: '接口不存在' });
  res.sendFile(path.join(PUBLIC_DIR, 'admin.html'));
});

server.listen(PORT, HOST, () => {
  console.log(`⚡ 云枢 SSH 已启动: http://${HOST}:${PORT}  (数据目录 ${DATA_DIR})`);
});

module.exports = { app, server };
