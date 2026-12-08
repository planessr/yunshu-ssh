'use strict';
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const express = require('express');
const { WebSocketServer } = require('ws');
const { open } = require('./db');
const { loadMasterKey, encrypt, decrypt, hashPassword, verifyPassword, randToken } = require('./crypto');
const { SSHManager, describeError } = require('./sshmanager');
const pkg = require('../package.json');

const DATA_DIR = process.env.WEBSSH_DATA || path.join(__dirname, '..', 'data');
const PORT = Number(process.env.PORT || 8022);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
/** 单文件上传上限（字节），默认 4GB */
const MAX_UPLOAD = Number(process.env.MAX_UPLOAD || 4 * 1024 * 1024 * 1024);
/** 套餐默认额度 */
const PLANS = { free: { hosts: 5, devices: 2 }, pro: { hosts: 50, devices: 5 } };
/** 是否开放邀请码注册，ALLOW_REGISTER=0 可整体关闭 */
const ALLOW_REGISTER = process.env.ALLOW_REGISTER !== '0';

fs.mkdirSync(DATA_DIR, { recursive: true });
const db = open(DATA_DIR);
const key = loadMasterKey(DATA_DIR);
const ssh = new SSHManager(db, key);

const now = () => new Date().toISOString();

/** 邀请码：去掉易混淆的 0/O/1/I */
function inviteCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 8; i++) out += alphabet[Math.floor(Math.random() * alphabet.length)];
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
  if (u.expires_at && Date.parse(u.expires_at) < Date.now()) return '账号已到期，请续费或联系管理员';
  return null;
}

function currentUser(req) {
  let tok = parseCookies(req).wt;
  const auth = req.headers.authorization || '';
  if (!tok && /^Bearer\s+/i.test(auth)) tok = auth.replace(/^Bearer\s+/i, '').trim();
  if (!tok) return null;
  const s = db.get('SELECT * FROM auth_sessions WHERE token = ?', tok);
  if (!s) return null;
  const u = db.get('SELECT * FROM users WHERE id = ?', s.user_id);
  if (!u || accountBlocked(u)) return null;
  if (Date.now() - Date.parse(s.last_seen) > 5 * 60 * 1000) {
    db.run('UPDATE auth_sessions SET last_seen = ? WHERE token = ?', now(), tok);
  }
  return {
    id: u.id, username: u.username, isAdmin: !!u.is_admin, token: tok, session: s,
    plan: u.plan || 'free', maxHosts: u.max_hosts || 5, maxDevices: u.max_devices || 2,
    disabled: !!u.disabled, expiresAt: u.expires_at || null,
    nickname: u.nickname || '', email: u.email || ''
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
/* 主机凭据                                                            */
/* ------------------------------------------------------------------ */

function hostPublic(row) {
  return {
    id: row.id, name: row.name, host: row.host, port: row.port, username: row.username,
    authType: row.auth_type, hasSecret: !!row.secret_enc, hasPassphrase: !!row.passphrase_enc,
    group: row.group_name, color: row.color, note: row.note,
    persistent: !!row.persistent, fingerprint: row.fingerprint || null,
    sort: row.sort, createdAt: row.created_at, updatedAt: row.updated_at, lastUsed: row.last_used,
  };
}

function persistFingerprint(userId, hostId, fp) {
  const row = db.get('SELECT * FROM hosts WHERE id = ? AND user_id = ?', hostId, userId);
  if (!row || row.fingerprint) return;
  db.run('UPDATE hosts SET fingerprint = ?, updated_at = ? WHERE id = ?', fp, now(), hostId);
  broadcast(userId, 'host.updated', { host: hostPublic(db.get('SELECT * FROM hosts WHERE id = ?', hostId)) });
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
app.use(express.static(PUBLIC_DIR, { etag: true, maxAge: '1h', index: false }));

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
  db.run('INSERT INTO users (username, pwd_hash, is_admin, plan, max_hosts, max_devices, created_at) VALUES (?,?,1,?,?,?,?)',
    username, hashPassword(password), 'pro', PLANS.pro.hosts, PLANS.pro.devices, now());
  const uid = Number(db.get('SELECT id FROM users WHERE username = ?', username).id);
  const tok = randToken();
  db.run('INSERT INTO auth_sessions (token,user_id,ip,ua,created_at,last_seen) VALUES (?,?,?,?,?,?)',
    tok, uid, req.ip, req.headers['user-agent'] || '', now(), now());
  setSessionCookie(res, tok, req);
  res.json({ ok: true });
});

app.get('/api/public/config', (req, res) => {
  const needSetup = db.get('SELECT COUNT(*) AS c FROM users').c === 0;
  res.json({ needSetup, allowRegister: ALLOW_REGISTER, plans: PLANS });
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

  const plan = PLANS.free;
  db.run('INSERT INTO users (username, pwd_hash, is_admin, plan, max_hosts, max_devices, created_at) VALUES (?,?,0,?,?,?,?)',
    username, hashPassword(password), 'free', plan.hosts, plan.devices, now());
  db.run('UPDATE invite_codes SET used = used + 1 WHERE code = ?', code);
  const u = db.get('SELECT * FROM users WHERE username = ?', username);
  const tok = randToken();
  db.run('INSERT INTO auth_sessions (token,user_id,device_id,ip,ua,created_at,last_seen) VALUES (?,?,?,?,?,?,?)',
    tok, u.id, String(req.body.deviceId || '').slice(0, 64), req.ip,
    `client:${String(req.body.deviceName || 'web').slice(0, 64)}`, now(), now());
  setSessionCookie(res, tok, req);
  res.json({ ok: true, token: tok, user: { id: u.id, username: u.username, plan: 'free' } });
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
  if (did && !u.is_admin) {
    const known = db.all(
      "SELECT DISTINCT device_id FROM auth_sessions WHERE user_id = ? AND ua LIKE 'client:%' AND device_id <> ''",
      u.id);
    const limit = u.max_devices || 2;
    if (!known.some((d) => d.device_id === did) && known.length >= limit) {
      return res.status(403).json({ error: `设备数已达上限（${limit} 台），请先在网页后台移除旧设备或升级套餐` });
    }
  }

  const tok = randToken();
  db.run('INSERT INTO auth_sessions (token,user_id,device_id,ip,ua,created_at,last_seen) VALUES (?,?,?,?,?,?,?)',
    tok, u.id, did, req.ip,
    `client:${String(deviceName || '').slice(0, 64)}`, now(), now());
  res.json({ ok: true, token: tok, user: { id: u.id, username: u.username } });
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
  res.json({ ok: true, user: { id: u.id, username: u.username } });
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
      plan: req.user.plan, maxHosts: req.user.maxHosts, maxDevices: req.user.maxDevices,
      expiresAt: req.user.expiresAt, nickname: req.user.nickname || '', email: req.user.email || ''
    },
    usage: userUsage(req.user.id),
    prefs: readPrefs(req.user.id),
  });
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

function userUsage(uid) {
  const hosts = db.get('SELECT COUNT(*) AS c FROM hosts WHERE user_id = ?', uid).c;
  const devices = db.get('SELECT COUNT(DISTINCT device_id) AS c FROM auth_sessions WHERE user_id = ? AND ua LIKE \'client:%\' AND device_id <> \'\'', uid).c;
  return { hosts, devices };
}

app.get('/api/users', requireAuth, (req, res) => {
  if (!req.user.isAdmin) return res.status(403).json({ error: '仅管理员可查看' });
  res.json(db.all(`SELECT id, username, is_admin, plan, max_hosts, max_devices, disabled, expires_at, created_at
                   FROM users ORDER BY id`).map((u) => ({ ...u, usage: userUsage(u.id) })));
});

app.post('/api/users', requireAuth, (req, res) => {
  if (!req.user.isAdmin) return res.status(403).json({ error: '仅管理员可添加成员' });
  const { username, password } = req.body || {};
  if (!username || !/^[\w.@-]{2,32}$/.test(username)) return res.status(400).json({ error: '用户名不合法' });
  if (!password || password.length < 8) return res.status(400).json({ error: '密码至少 8 位' });
  if (db.get('SELECT id FROM users WHERE username = ?', username)) return res.status(409).json({ error: '用户名已存在' });
  db.run('INSERT INTO users (username, pwd_hash, is_admin, plan, max_hosts, max_devices, created_at) VALUES (?,?,0,?,?,?,?)',
    username, hashPassword(password), 'free', PLANS.free.hosts, PLANS.free.devices, now());
  res.json({ ok: true });
});

app.patch('/api/users/:id', requireAuth, (req, res) => {
  if (!req.user.isAdmin) return res.status(403).json({ error: '仅管理员可操作' });
  const id = Number(req.params.id);
  const u = db.get('SELECT * FROM users WHERE id = ?', id);
  if (!u) return res.status(404).json({ error: '用户不存在' });
  const b = req.body || {};
  let plan = u.plan;
  let maxHosts = u.max_hosts;
  let maxDevices = u.max_devices;
  if (b.plan && PLANS[b.plan]) {
    plan = b.plan; maxHosts = PLANS[b.plan].hosts; maxDevices = PLANS[b.plan].devices;
  }
  if (b.plan === 'custom') plan = 'custom';
  if (b.maxHosts != null) maxHosts = Math.max(1, Math.min(500, Number(b.maxHosts) || 1));
  if (b.maxDevices != null) maxDevices = Math.max(1, Math.min(20, Number(b.maxDevices) || 1));
  const disabled = b.disabled == null ? u.disabled : (b.disabled ? 1 : 0);
  const expiresAt = b.expiresAt === undefined ? u.expires_at : (b.expiresAt || null);
  db.run('UPDATE users SET plan=?, max_hosts=?, max_devices=?, disabled=?, expires_at=? WHERE id=?',
    plan, maxHosts, maxDevices, disabled, expiresAt, id);
  if (disabled) db.run('DELETE FROM auth_sessions WHERE user_id = ?', id);
  res.json({ ok: true });
});

app.post('/api/users/:id/password', requireAuth, (req, res) => {
  if (!req.user.isAdmin) return res.status(403).json({ error: '仅管理员可操作' });
  const password = String((req.body || {}).password || '');
  if (password.length < 8) return res.status(400).json({ error: '密码至少 8 位' });
  db.run('UPDATE users SET pwd_hash = ? WHERE id = ?', hashPassword(password), Number(req.params.id));
  db.run('DELETE FROM auth_sessions WHERE user_id = ?', Number(req.params.id));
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
  db.run('UPDATE invite_codes SET revoked = 1 WHERE code = ?', String(req.params.code).toUpperCase());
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

/* ---------------------------- 主机 ---------------------------- */
app.get('/api/hosts', requireAuth, (req, res) => {
  res.json(db.all('SELECT * FROM hosts WHERE user_id = ? ORDER BY sort, id', req.user.id).map(hostPublic));
});

app.post('/api/hosts', requireAuth, (req, res) => {
  const b = req.body || {};
  const err = validateHost(b);
  if (err) return res.status(400).json({ error: err });
  const usedHosts = db.get('SELECT COUNT(*) AS c FROM hosts WHERE user_id = ?', req.user.id).c;
  if (!req.user.isAdmin && usedHosts >= (req.user.maxHosts || 5)) {
    return res.status(403).json({ error: `主机数量已达上限（${req.user.maxHosts || 5} 台），升级套餐或删除旧主机` });
  }
  const authType = ['password', 'key', 'agent'].includes(b.authType) ? b.authType : 'password';
  const secret = authType === 'password' ? (b.password || '') : (b.privateKey || '');
  const row = db.run(
    `INSERT INTO hosts (user_id,name,host,port,username,auth_type,secret_enc,passphrase_enc,group_name,color,note,persistent,created_at,updated_at,sort)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    req.user.id, String(b.name).trim(), String(b.host).trim(), Number(b.port) || 22, String(b.username).trim(),
    authType, encrypt(secret, key), encrypt(b.passphrase || '', key),
    String(b.group || '默认'), String(b.color || '#3ddc97'), String(b.note || ''), b.persistent === false ? 0 : 1,
    now(), now(), Number(b.sort || 0)
  );
  const host = db.get('SELECT * FROM hosts WHERE id = ?', Number(row.lastInsertRowid));
  broadcast(req.user.id, 'host.created', { host: hostPublic(host) });
  res.json(hostPublic(host));
});

app.put('/api/hosts/:id', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const cur = db.get('SELECT * FROM hosts WHERE id = ? AND user_id = ?', id, req.user.id);
  if (!cur) return res.status(404).json({ error: '主机不存在' });
  const b = req.body || {};
  const err = validateHost(b);
  if (err) return res.status(400).json({ error: err });
  const usedHosts = db.get('SELECT COUNT(*) AS c FROM hosts WHERE user_id = ?', req.user.id).c;
  if (!req.user.isAdmin && usedHosts >= (req.user.maxHosts || 5)) {
    return res.status(403).json({ error: `主机数量已达上限（${req.user.maxHosts || 5} 台），升级套餐或删除旧主机` });
  }
  const authType = ['password', 'key', 'agent'].includes(b.authType) ? b.authType : cur.auth_type;
  let secretEnc = cur.secret_enc;
  if (authType === 'password' && b.password !== undefined) secretEnc = encrypt(b.password || '', key);
  if (authType === 'key' && b.privateKey !== undefined) secretEnc = encrypt(b.privateKey || '', key);
  if (authType === 'agent') secretEnc = null;
  const passEnc = b.passphrase !== undefined ? encrypt(b.passphrase || '', key) : cur.passphrase_enc;
  db.run(
    `UPDATE hosts SET name=?, host=?, port=?, username=?, auth_type=?, secret_enc=?, passphrase_enc=?,
     group_name=?, color=?, note=?, persistent=?, updated_at=? WHERE id=?`,
    String(b.name).trim(), String(b.host).trim(), Number(b.port) || 22, String(b.username).trim(),
    authType, secretEnc, passEnc, String(b.group || '默认'), String(b.color || '#3ddc97'),
    String(b.note || ''), b.persistent === false ? 0 : 1, now(), id
  );
  const host = db.get('SELECT * FROM hosts WHERE id = ?', id);
  broadcast(req.user.id, 'host.updated', { host: hostPublic(host) });
  res.json(hostPublic(host));
});

app.delete('/api/hosts/:id', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const row = db.get('SELECT * FROM hosts WHERE id = ? AND user_id = ?', id, req.user.id);
  if (!row) return res.status(404).json({ error: '主机不存在' });
  db.run('DELETE FROM hosts WHERE id = ?', id);
  ssh.drop(req.user.id, id);
  broadcast(req.user.id, 'host.deleted', { id });
  res.json({ ok: true });
});

app.post('/api/hosts/:id/test', requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  const host = db.get('SELECT * FROM hosts WHERE id = ? AND user_id = ?', id, req.user.id);
  if (!host) return res.status(404).json({ error: '主机不存在' });
  const t0 = Date.now();
  try {
    const client = await ssh.connect(host, { onFingerprint: (fp) => persistFingerprint(req.user.id, id, fp), readyTimeout: 12000 });
    const ms = Date.now() - t0;
    client.end();
    db.run('UPDATE hosts SET last_used = ? WHERE id = ?', now(), id);
    res.json({ ok: true, latency: ms, fingerprint: db.get('SELECT fingerprint FROM hosts WHERE id=?', id).fingerprint });
  } catch (err) {
    res.status(400).json({ error: err.message || '连接失败', latency: Date.now() - t0 });
  }
});

app.post('/api/hosts/:id/fingerprint', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const fp = String((req.body || {}).fingerprint || '');
  const row = db.get('SELECT * FROM hosts WHERE id = ? AND user_id = ?', id, req.user.id);
  if (!row) return res.status(404).json({ error: '主机不存在' });
  db.run('UPDATE hosts SET fingerprint = ?, updated_at = ? WHERE id = ?', fp || null, now(), id);
  broadcast(req.user.id, 'host.updated', { host: hostPublic(db.get('SELECT * FROM hosts WHERE id = ?', id)) });
  res.json({ ok: true });
});

function validateHost(b) {
  if (!b || !String(b.name || '').trim()) return '请填写主机名称';
  if (!String(b.host || '').trim()) return '请填写主机地址';
  if (!/^[^\s]+$/.test(String(b.host).trim())) return '主机地址格式不正确';
  const port = Number(b.port || 22);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return '端口需在 1-65535 之间';
  if (!String(b.username || '').trim()) return '请填写用户名';
  return null;
}

/* -------------------- 导入 ~/.ssh/config 文本 -------------------- */
app.post('/api/hosts/import', requireAuth, (req, res) => {
  const text = String((req.body || {}).config || '');
  if (!text.trim()) return res.status(400).json({ error: '请粘贴 ssh config 内容' });
  const parsed = parseSSHConfig(text);
  if (!parsed.length) return res.status(400).json({ error: '未解析到有效的 Host 配置' });
  let added = 0;
  for (const h of parsed) {
    const exists = db.get('SELECT id FROM hosts WHERE user_id = ? AND host = ? AND username = ? AND port = ?',
      req.user.id, h.host, h.username, h.port);
    if (exists) continue;
    const id = Number(db.run(
      `INSERT INTO hosts (user_id,name,host,port,username,auth_type,secret_enc,group_name,color,note,persistent,created_at,updated_at,sort)
       VALUES (?,?,?,?,?,'agent',NULL,'导入',?,?,1,?,?,0)`,
      req.user.id, h.name, h.host, h.port, h.username, h.note || '', now(), now()
    ).lastInsertRowid);
    added += 1;
    broadcast(req.user.id, 'host.created', { host: hostPublic(db.get('SELECT * FROM hosts WHERE id = ?', id)) });
  }
  res.json({ ok: true, added, total: parsed.length, needAuth: true });
});

function parseSSHConfig(text) {
  const lines = text.split(/\r?\n/);
  const hosts = [];
  let cur = null;
  const flush = () => { if (cur && cur.host) hosts.push(cur); cur = null; };
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^(\S+)\s*(?:[=\s]\s*)(.*)$/);
    if (!m) continue;
    const k = m[1].toLowerCase();
    const v = m[2].replace(/"/g, '').trim();
    if (k === 'host') {
      flush();
      const patterns = v.split(/\s+/).filter((p) => !p.includes('*') && !p.includes('?'));
      if (patterns.length) cur = { name: patterns[0], host: '', port: 22, username: '', note: '' };
    } else if (cur) {
      if (k === 'hostname') cur.host = v.split(/\s+/)[0];
      else if (k === 'user') cur.username = v.split(/\s+/)[0];
      else if (k === 'port') cur.port = Number(v) || 22;
      else if (k === 'identityfile') cur.note = 'IdentityFile: ' + v;
    }
  }
  flush();
  return hosts.map((h) => ({
    name: h.name,
    host: h.host || h.name,
    port: h.port,
    username: h.username || 'root',
    note: h.note,
  }));
}

/* ---------------------------- 历史 / 传输 / 设备 ---------------------------- */
app.get('/api/history', requireAuth, (req, res) => {
  const limit = Math.min(Number(req.query.limit || 200), 1000);
  const q = String(req.query.q || '').trim();
  const rows = q
    ? db.all('SELECT * FROM history WHERE user_id = ? AND command LIKE ? ORDER BY id DESC LIMIT ?', req.user.id, `%${q}%`, limit)
    : db.all('SELECT * FROM history WHERE user_id = ? ORDER BY id DESC LIMIT ?', req.user.id, limit);
  res.json(rows);
});
app.delete('/api/history', requireAuth, (req, res) => {
  db.run('DELETE FROM history WHERE user_id = ?', req.user.id);
  broadcast(req.user.id, 'history.cleared', {});
  res.json({ ok: true });
});

app.get('/api/transfers', requireAuth, (req, res) => {
  res.json(db.all('SELECT * FROM transfers WHERE user_id = ? ORDER BY id DESC LIMIT 300', req.user.id));
});
app.delete('/api/transfers', requireAuth, (req, res) => {
  db.run('DELETE FROM transfers WHERE user_id = ? AND status <> ?', req.user.id, 'running');
  broadcast(req.user.id, 'transfers.cleared', {});
  res.json({ ok: true });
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
      const ua = String(r.ua || '');
      const platform = ua.replace(/^client:/, '') || 'unknown';
      const name = /android/i.test(platform) ? '安卓设备' : /win/i.test(platform) ? 'Windows 客户端' : /mac/i.test(platform) ? 'macOS 客户端' : /ios/i.test(platform) ? 'iPhone' : '未命名设备';
      map.set(r.device_id, { id: r.device_id, name, platform, lastSeen: r.last_seen, createdAt: r.created_at, ip: r.ip, online: 0, current: r.device_id === current });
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
  if (!row) return res.json({ updatedAt: null, blob: null });
  res.json({ updatedAt: row.updated_at, blob: decrypt(row.data, key) });
});

app.put('/api/sync', requireAuth, (req, res) => {
  const { blob, baseUpdatedAt } = req.body || {};
  if (typeof blob !== 'string' || blob.length > 8 * 1024 * 1024) {
    return res.status(400).json({ error: '同步数据为空或超过 8MB' });
  }
  const row = db.get('SELECT * FROM sync_blobs WHERE user_id = ?', req.user.id);
  if (row && baseUpdatedAt && row.updated_at !== baseUpdatedAt) {
    return res.status(409).json({ error: '版本冲突', updatedAt: row.updated_at, blob: decrypt(row.data, key) });
  }
  const stamp = now();
  db.run(`INSERT INTO sync_blobs (user_id, data, updated_at) VALUES (?,?,?)
          ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
    req.user.id, encrypt(blob, key), stamp);
  res.json({ ok: true, updatedAt: stamp });
});

/* ---------------------------- 备份导出/导入 ---------------------------- */
app.get('/api/export', requireAuth, (req, res) => {
  const withSecret = String(req.query.secrets || '') === '1';
  const hosts = db.all('SELECT * FROM hosts WHERE user_id = ?', req.user.id).map((h) => ({
    name: h.name, host: h.host, port: h.port, username: h.username, authType: h.auth_type,
    password: withSecret ? decrypt(h.secret_enc, key) : undefined,
    privateKey: withSecret && h.auth_type === 'key' ? decrypt(h.secret_enc, key) : undefined,
    passphrase: withSecret ? decrypt(h.passphrase_enc, key) : undefined,
    group: h.group_name, color: h.color, note: h.note, persistent: !!h.persistent,
  }));
  res.setHeader('Content-Disposition', `attachment; filename="webssh-hosts-${new Date().toISOString().slice(0, 10)}.json"`);
  res.json({ version: 1, exportedAt: now(), secrets: withSecret, hosts });
});

app.post('/api/import', requireAuth, (req, res) => {
  const data = req.body || {};
  const list = Array.isArray(data.hosts) ? data.hosts : [];
  if (!list.length) return res.status(400).json({ error: '文件中没有主机数据' });
  let added = 0;
  for (const h of list) {
    if (!h || !h.host || !h.name) continue;
    const id = Number(db.run(
      `INSERT INTO hosts (user_id,name,host,port,username,auth_type,secret_enc,passphrase_enc,group_name,color,note,persistent,created_at,updated_at,sort)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,0)`,
      req.user.id, h.name, h.host, Number(h.port) || 22, h.username || 'root',
      ['password', 'key', 'agent'].includes(h.authType) ? h.authType : 'password',
      encrypt(h.password || h.privateKey || '', key), encrypt(h.passphrase || '', key),
      h.group || '默认', h.color || '#3ddc97', h.note || '', h.persistent === false ? 0 : 1, now(), now()
    ).lastInsertRowid);
    added += 1;
    broadcast(req.user.id, 'host.created', { host: hostPublic(db.get('SELECT * FROM hosts WHERE id = ?', id)) });
  }
  res.json({ ok: true, added });
});

/* ------------------------------------------------------------------ */
/* SFTP                                                               */
/* ------------------------------------------------------------------ */

const posix = path.posix;
function safePath(p) {
  const s = String(p || '/');
  if (!s.startsWith('/')) return '/' + s;
  return s.replace(/\/+/g, '/');
}

function sftpGuard(req, res, next) {
  const hostId = Number(req.query.hostId || (req.body && req.body.hostId));
  if (!hostId) return res.status(400).json({ error: '缺少 hostId' });
  req.hostId = hostId;
  next();
}

function hostNameOf(userId, hostId) {
  const h = db.get('SELECT name FROM hosts WHERE id = ? AND user_id = ?', hostId, userId);
  return h ? h.name : 'unknown';
}

app.get('/api/sftp/list', requireAuth, sftpGuard, async (req, res) => {
  const target = safePath(req.query.path);
  try {
    const sftp = await ssh.sftpOf(req.user.id, req.hostId, (fp) => persistFingerprint(req.user.id, req.hostId, fp));
    const entries = await new Promise((resolve, reject) => {
      sftp.readdir(target, (err, list) => (err ? reject(err) : resolve(list)));
    });
    const items = entries.map((e) => ({
      name: e.filename,
      path: posix.join(target, e.filename),
      type: e.longname.startsWith('d') ? 'dir' : (e.longname.startsWith('l') ? 'link' : 'file'),
      size: e.attrs.size,
      mtime: e.attrs.mtime * 1000,
      mode: e.attrs.mode,
      uid: e.attrs.uid, gid: e.attrs.gid,
    })).sort((a, b) => (a.type === 'dir' ? -1 : 0) - (b.type === 'dir' ? -1 : 0) || a.name.localeCompare(b.name));
    let stat = null;
    try {
      stat = await new Promise((resolve) => sftp.stat(target, (err, s) => resolve(err ? null : s)));
    } catch {}
    res.json({ path: target, entries: items, stat: stat ? { size: stat.size, mode: stat.mode, mtime: stat.mtime * 1000 } : null });
  } catch (err) {
    res.status(400).json({ error: describeError(err) });
  }
});

app.post('/api/sftp/mkdir', requireAuth, async (req, res) => {
  const hostId = Number(req.body.hostId);
  const p = safePath(req.body.path);
  try {
    const sftp = await ssh.sftpOf(req.user.id, hostId, (fp) => persistFingerprint(req.user.id, hostId, fp));
    await new Promise((resolve, reject) => sftp.mkdir(p, (err) => (err ? reject(err) : resolve())));
    res.json({ ok: true });
  } catch (err) { res.status(400).json({ error: describeError(err) }); }
});

app.post('/api/sftp/rename', requireAuth, async (req, res) => {
  const { hostId, from, to } = req.body;
  try {
    const sftp = await ssh.sftpOf(req.user.id, Number(hostId), (fp) => persistFingerprint(req.user.id, Number(hostId), fp));
    await new Promise((resolve, reject) => sftp.rename(safePath(from), safePath(to), (err) => (err ? reject(err) : resolve())));
    res.json({ ok: true });
  } catch (err) { res.status(400).json({ error: describeError(err) }); }
});

app.post('/api/sftp/remove', requireAuth, async (req, res) => {
  const { hostId, path: p, isDir } = req.body;
  try {
    const sftp = await ssh.sftpOf(req.user.id, Number(hostId), (fp) => persistFingerprint(req.user.id, Number(hostId), fp));
    const full = safePath(p);
    const removeOne = (target) => new Promise((resolve, reject) => {
      (isDir ? sftp.rmdir(target, cb) : sftp.unlink(target, cb));
      function cb(err) { err ? reject(err) : resolve(); }
    });
    await removeOne(full);
    res.json({ ok: true });
  } catch (err) { res.status(400).json({ error: describeError(err) }); }
});

app.post('/api/sftp/chmod', requireAuth, async (req, res) => {
  const { hostId, path: p, mode } = req.body;
  try {
    const sftp = await ssh.sftpOf(req.user.id, Number(hostId), (fp) => persistFingerprint(req.user.id, Number(hostId), fp));
    await new Promise((resolve, reject) => sftp.chmod(safePath(p), parseInt(mode, 8), (err) => (err ? reject(err) : resolve())));
    res.json({ ok: true });
  } catch (err) { res.status(400).json({ error: describeError(err) }); }
});

app.get('/api/sftp/read', requireAuth, sftpGuard, async (req, res) => {
  const limit = Math.min(Number(req.query.max || 2 * 1024 * 1024), 8 * 1024 * 1024);
  try {
    const sftp = await ssh.sftpOf(req.user.id, req.hostId, (fp) => persistFingerprint(req.user.id, req.hostId, fp));
    const p = safePath(req.query.path);
    const pre = await new Promise((resolve) => sftp.stat(p, (err, s2) => resolve(err ? null : s2)));
    const end = pre ? Math.min(pre.size, limit) - 1 : limit - 1;
    const buf = await new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      if (end < 0) return resolve(Buffer.alloc(0));
      const rs = sftp.createReadStream(p, { start: 0, end });
      rs.on('data', (c) => { chunks.push(c); total += c.length; });
      rs.on('end', () => resolve(Buffer.concat(chunks, total)));
      rs.on('error', reject);
    });
    const stat = await new Promise((resolve) => sftp.stat(p, (err, s) => resolve(err ? null : s)));
    const bin = buf.includes(0);
    res.json({ path: p, text: bin ? null : buf.toString('utf8'), binary: bin, size: stat ? stat.size : buf.length, truncated: stat ? stat.size > buf.length : false });
  } catch (err) { res.status(400).json({ error: describeError(err) }); }
});

app.put('/api/sftp/file', express.json({ limit: '16mb' }), requireAuth, async (req, res) => {
  const { hostId, path: p, text } = req.body || {};
  try {
    const sftp = await ssh.sftpOf(req.user.id, Number(hostId), (fp) => persistFingerprint(req.user.id, Number(hostId), fp));
    await new Promise((resolve, reject) => {
      const ws = sftp.createWriteStream(safePath(p));
      ws.on('close', resolve); ws.on('error', reject);
      ws.end(String(text ?? ''));
    });
    res.json({ ok: true });
  } catch (err) { res.status(400).json({ error: describeError(err) }); }
});

app.put('/api/sftp/upload', requireAuth, sftpGuard, async (req, res) => {
  const name = String(req.query.name || 'upload.bin');
  const remote = safePath(posix.join(String(req.query.path || '/'), name));
  const device = String(req.query.device || '').slice(0, 64);
  const size = Number(req.headers['content-length'] || 0);
  const id = Number(db.run(
    `INSERT INTO transfers (user_id,host_id,host_name,direction,name,remote_path,size,status,device,started_at)
     VALUES (?,?,?,?,?,?,?,'running',?,?)`,
    req.user.id, req.hostId, hostNameOf(req.user.id, req.hostId), 'upload', name, remote, size, device, now()
  ).lastInsertRowid);
  broadcast(req.user.id, 'transfer.started', { transfer: transferRow(id) });

  let received = 0;
  const finish = (status, error) => {
    db.run('UPDATE transfers SET status=?, error=?, size=?, finished_at=? WHERE id=?', status, error || null, received || size, now(), id);
    broadcast(req.user.id, 'transfer.finished', { transfer: transferRow(id) });
  };
  try {
    const sftp = await ssh.sftpOf(req.user.id, req.hostId, (fp) => persistFingerprint(req.user.id, req.hostId, fp));
    await new Promise((resolve, reject) => {
      const ws = sftp.createWriteStream(remote, { flags: 'w' });
      let done = false;
      const ok = () => { if (!done) { done = true; resolve(); } };
      const bad = (e) => { if (!done) { done = true; reject(e); } };
      ws.on('close', ok);
      ws.on('error', bad);
      req.on('data', (c) => { received += c.length; });
      req.on('error', bad);
      req.pipe(ws);
      req.resume();
    });
    finish('done');
    res.json({ ok: true, path: remote, size: received });
  } catch (err) {
    finish('failed', describeError(err));
    res.status(400).json({ error: errorOf(err) });
  }
});

app.get('/api/sftp/download', requireAuth, sftpGuard, async (req, res) => {
  const remote = safePath(req.query.path);
  const name = posix.basename(remote);
  const device = String(req.query.device || '').slice(0, 64);
  let size = 0; let id = null;
  try {
    const sftp = await ssh.sftpOf(req.user.id, req.hostId, (fp) => persistFingerprint(req.user.id, req.hostId, fp));
    const st = await new Promise((resolve, reject) => sftp.stat(remote, (err, s) => (err ? reject(err) : resolve(s))));
    size = st.size;
    id = Number(db.run(
      `INSERT INTO transfers (user_id,host_id,host_name,direction,name,remote_path,size,status,device,started_at)
       VALUES (?,?,?,?,?,?,?,'running',?,?)`,
      req.user.id, req.hostId, hostNameOf(req.user.id, req.hostId), 'download', name, remote, size, device, now()
    ).lastInsertRowid);
    broadcast(req.user.id, 'transfer.started', { transfer: transferRow(id) });
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(name)}"; filename*=UTF-8''${encodeURIComponent(name)}`);
    if (size) res.setHeader('Content-Length', size);
    const rs = sftp.createReadStream(remote);
    let sent = 0;
    rs.on('data', (c) => { sent += c.length; });
    rs.on('error', (err) => {
      if (!res.headersSent) res.status(400).json({ error: describeError(err) });
      else res.destroy(err);
      db.run('UPDATE transfers SET status=?, error=?, finished_at=? WHERE id=?', 'failed', describeError(err), now(), id);
      broadcast(req.user.id, 'transfer.finished', { transfer: transferRow(id) });
    });
    rs.pipe(res);
    res.on('close', () => {
      const okDone = sent >= size;
      db.run('UPDATE transfers SET status=?, size=?, finished_at=? WHERE id=?', okDone ? 'done' : 'failed', sent, now(), id);
      broadcast(req.user.id, 'transfer.finished', { transfer: transferRow(id) });
    });
  } catch (err) {
    const msg = errorOf(err);
    if (id) db.run('UPDATE transfers SET status=?,error=?,finished_at=? WHERE id=?', 'failed', msg, now(), id);
    if (!res.headersSent) res.status(400).json({ error: msg }); else res.destroy();
  }
});

function transferRow(id) {
  return db.get('SELECT * FROM transfers WHERE id = ?', id);
}
function errorOf(err) { return (err && (err.message || describeError(err))) || '操作失败'; }

/* ------------------------------------------------------------------ */
/* WebSocket：终端 + 实时同步                                          */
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

const termSessions = new Map(); // sid -> {client, stream, userId, hostId, hostName, device}

wss.on('connection', (ws) => {
  const clientRec = { ws, userId: ws.userId, deviceId: '', deviceName: '' };
  wsClients.add(clientRec);
  const termIds = new Set();

  const send = (obj) => { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); };
  const fail = (sid, message) => send({ t: 'term.status', sid, status: 'error', message });

  send({ t: 'hello', userId: ws.userId, username: ws.username, serverTime: now() });

  ws.on('message', async (buf) => {
    let m;
    try { m = JSON.parse(buf.toString()); } catch { return; }
    if (m.t === 'ping') return send({ t: 'pong' });

    if (m.t === 'device') {
      clientRec.deviceId = String(m.id || '').slice(0, 64);
      clientRec.deviceName = String(m.name || '').slice(0, 64);
      if (!clientRec.deviceId) return;
      upsertDevice(ws.userId, m, ws);
      broadcast(ws.userId, 'device.online', { id: clientRec.deviceId, name: clientRec.deviceName });
      return;
    }

    if (m.t === 'term.open') {
      const sid = String(m.sid || randToken(8));
      const hostId = Number(m.hostId);
      termIds.add(sid);
      send({ t: 'term.status', sid, status: 'connecting', message: '正在连接…' });
      let host;
      try {
        host = db.get('SELECT * FROM hosts WHERE id = ? AND user_id = ?', hostId, ws.userId);
        if (!host) throw new Error('主机不存在');
        const opened = await ssh.openTerminal({
          userId: ws.userId, hostId, cols: Number(m.cols) || 100, rows: Number(m.rows) || 30,
          persistent: m.persistent !== false,
          onFingerprint: (fp) => persistFingerprint(ws.userId, hostId, fp),
        });
        termSessions.set(sid, {
          client: opened.client, stream: opened.stream, userId: ws.userId, hostId,
          hostName: host.name, device: clientRec.deviceName || '未命名设备', persistent: opened.wantsTmux,
        });
        opened.stream.on('data', (data) => send({ t: 'term.data', sid, data: data.toString('utf8') }));
        opened.stream.stderr && opened.stream.stderr.on('data', (data) => send({ t: 'term.data', sid, data: data.toString('utf8') }));
        opened.stream.on('close', (code) => {
          send({ t: 'term.exit', sid, code: code || 0 });
          const s = termSessions.get(sid);
          if (s) { try { s.client.end(); } catch {} }
          termSessions.delete(sid);
          ws.send(JSON.stringify({ t: 'sync', event: 'session.closed', payload: { sid, hostId }, at: now() }));
        });
        db.run('UPDATE hosts SET last_used = ? WHERE id = ?', now(), hostId);
        const msg = opened.wantsTmux
          ? '已连接（tmux 持久会话，可在其他设备继续）'
          : '已连接';
        send({ t: 'term.status', sid, status: 'connected', message: msg, hostId, hostName: host.name, persistent: opened.wantsTmux });
        if (opened.wantsTmux) {
          // 让多客户端共享时跟随最小尺寸
          opened.client.exec(`tmux set-option -g aggressive-resize on 2>/dev/null; tmux display-message -p '#{session_name}'`, () => {});
        }
        broadcast(ws.userId, 'session.opened', {
          sid, hostId, hostName: host.name, device: clientRec.deviceName || '未命名设备',
          deviceId: clientRec.deviceId, persistent: opened.wantsTmux, at: now(),
        });
      } catch (err) {
        const message = (err && err.message) || '连接失败';
        fail(sid, message);
      }
      return;
    }

    if (m.t === 'term.input') {
      const s = termSessions.get(m.sid);
      if (s && s.stream && s.stream.writable) s.stream.write(String(m.data ?? ''));
      return;
    }

    if (m.t === 'term.resize') {
      const s = termSessions.get(m.sid);
      if (s && s.stream && s.stream.setWindow) {
        try { s.stream.setWindow(Number(m.rows) || 30, Number(m.cols) || 100, 0, 0); } catch {}
      }
      return;
    }

    if (m.t === 'term.close') {
      const s = termSessions.get(m.sid);
      if (s) { try { s.stream.close(); s.client.end(); } catch {} termSessions.delete(m.sid); }
      termIds.delete(m.sid);
      return;
    }

    if (m.t === 'history') {
      const command = String(m.command || '').trim();
      if (!command) return;
      db.run('INSERT INTO history (user_id,host_id,host_name,command,cwd,device,created_at) VALUES (?,?,?,?,?,?,?)',
        ws.userId, m.hostId || null, m.hostName || '', command.slice(0, 2000), String(m.cwd || '').slice(0, 300),
        clientRec.deviceName || '', now());
      broadcast(ws.userId, 'history.added', { command: command.slice(0, 200), hostId: m.hostId || null, at: now() });
      return;
    }

    if (m.t === 'title') return;
  });

  ws.on('close', () => {
    wsClients.delete(clientRec);
    if (clientRec.deviceId) broadcast(ws.userId, 'device.offline', { id: clientRec.deviceId, name: clientRec.deviceName });
    for (const sid of termIds) {
      const s = termSessions.get(sid);
      if (s) { try { s.stream.close(); s.client.end(); } catch {} termSessions.delete(sid); }
    }
  });
});

function upsertDevice(userId, m, ws) {
  const id = String(m.id || '').slice(0, 64);
  if (!id) return;
  const existing = db.get('SELECT * FROM devices WHERE id = ?', id);
  if (existing) {
    db.run('UPDATE devices SET user_id = ?, name = ?, platform = ?, ua = ?, last_seen = ? WHERE id = ?',
      userId, String(m.name || '').slice(0, 64), String(m.platform || '').slice(0, 32), ws.upgradeReq ? '' : '', now(), id);
  } else {
    db.run('INSERT INTO devices (id,user_id,name,platform,ua,last_seen,created_at) VALUES (?,?,?,?,?,?,?)',
      id, userId, String(m.name || '').slice(0, 64), String(m.platform || '').slice(0, 32), '', now(), now());
  }
}

/* ------------------------------------------------------------------ */
/* 启动                                                               */
/* ------------------------------------------------------------------ */

app.get(['/', '/login', '/app'], (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'index.html')));
app.use((req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: '接口不存在' });
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

server.listen(PORT, HOST, () => {
  console.log(`⚡ 云枢 SSH 已启动: http://${HOST}:${PORT}  (数据目录 ${DATA_DIR})`);
});

module.exports = { app, server };
