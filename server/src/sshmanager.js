'use strict';
const { Client } = require('ssh2');
const crypto = require('node:crypto');

const HOSTKEY = (raw) => 'SHA256:' + crypto.createHash('sha256').update(raw).digest('base64').replace(/=+$/, '');

function describeError(err) {
  const code = err && (err.code || err.level);
  const msg = (err && err.message) || String(err);
  if (/All configured authentication methods failed/i.test(msg)) return '认证失败：用户名、密码或密钥不正确';
  if (/Unable to exec/i.test(msg)) return '服务器拒绝了交互终端（可能只提供 SFTP，或禁止了 shell）';
  if (/Unable to start subsystem/i.test(msg)) return '这台服务器没有开启 SFTP 子系统（检查 /etc/ssh/sshd_config 的 Subsystem sftp）';
  if (/No such file|ENOENT/i.test(msg)) return '路径不存在';
  if (/Permission denied/i.test(msg)) return '权限不足';
  if (/Host denied|verification failed/i.test(msg)) return '主机密钥与已记录的指纹不一致（服务器可能重装过）。确认是本人的服务器后，在主机设置里点「重置指纹」再连。';
  if (/Cannot parse privateKey/i.test(msg)) return '私钥格式无法解析（支持 OpenSSH / PEM / PKCS#8）';
  if (/Encrypted private OpenSSH key detected, but no passphrase given/i.test(msg)) return '私钥有密码保护，请填写私钥口令';
  if (/Timed out while waiting for handshake/i.test(msg)) return '握手超时：网络不通或被防火墙拦截';
  switch (code) {
    case 'ECONNREFUSED': return '连接被拒绝：目标端口未开放或 sshd 未运行';
    case 'ENOTFOUND': return '找不到该主机地址（DNS 解析失败）';
    case 'EHOSTUNREACH': return '主机不可达，请检查网络或路由';
    case 'ETIMEDOUT': return '连接超时';
    case 'ECONNRESET': return '连接被对方重置';
    case 'ENETUNREACH': return '网络不可达';
    default: return msg;
  }
}

class SSHManager {
  constructor(db, key) {
    this.db = db;
    this.key = key;
    this.pool = new Map();          // userId:hostId -> { client, sftp, idleTimer }
    this.sessions = new Map();      // sid -> terminal session
    setInterval(() => this.sweep(), 60_000).unref();
  }

  hostRow(userId, hostId) {
    const h = this.db.get('SELECT * FROM hosts WHERE id = ? AND user_id = ?', hostId, userId);
    if (!h) throw Object.assign(new Error('主机不存在或无权访问'), { status: 404 });
    return h;
  }

  buildConfig(host, onFingerprint) {
    const { decrypt } = require('./crypto');
    const cfg = {
      host: host.host,
      port: host.port || 22,
      username: host.username,
      readyTimeout: 25_000,
      keepaliveInterval: 15_000,
      keepaliveCountMax: 3,
      tryKeyboard: true,
      hostVerifier: (rawKey) => {
        const fp = HOSTKEY(rawKey);
        if (!host.fingerprint) { onFingerprint && onFingerprint(fp); return true; }
        return fp === host.fingerprint;
      },
    };
    if (host.auth_type === 'password') {
      cfg.password = decrypt(host.secret_enc, this.key) || '';
    } else if (host.auth_type === 'key') {
      const secret = decrypt(host.secret_enc, this.key) || '';
      if (!secret) throw new Error('该主机未保存私钥');
      cfg.privateKey = secret;
      const pp = decrypt(host.passphrase_enc, this.key);
      if (pp) cfg.passphrase = pp;
    } else {
      // agent：使用服务端（本程序所在机器）的 ssh-agent
      cfg.agent = process.env.SSH_AUTH_SOCK || undefined;
    }
    return cfg;
  }

  connect(host, { onFingerprint, readyTimeout } = {}) {
    const cfg = this.buildConfig(host, onFingerprint);
    if (readyTimeout) cfg.readyTimeout = readyTimeout;
    return new Promise((resolve, reject) => {
      const client = new Client();
      let settled = false;
      const done = (err) => { if (settled) return; settled = true; if (err) { try { client.end(); } catch {} reject(err); } else resolve(client); };
      client.once('ready', () => done(null));
      client.once('error', (err) => {
        if (!settled) return done(Object.assign(new Error(describeError(err)), { cause: err }));
        // 已建立后的错误仅广播，不影响连接池持有者
      });
      client.on('keyboard-interactive', (name, instr, lang, prompts, finish) => {
        finish(prompts.map(() => cfg.password || ''));
      });
      try { client.connect(cfg); } catch (err) { done(err); }
    });
  }

  async acquire(userId, hostId, onFingerprint) {
    const key = `${userId}:${hostId}`;
    const cached = this.pool.get(key);
    if (cached && cached.alive) {
      clearTimeout(cached.idleTimer);
      cached.idleTimer = setTimeout(() => this.drop(userId, hostId), 90_000).unref?.();
      return cached;
    }
    this.drop(userId, hostId);
    const host = this.hostRow(userId, hostId);
    const client = await this.connect(host, { onFingerprint });
    const entry = { client, sftp: null, idleTimer: null, key, alive: true };
    client.on('close', () => { entry.alive = false; this.pool.delete(key); });
    entry.idleTimer = setTimeout(() => this.drop(userId, hostId), 90_000).unref?.();
    this.pool.set(key, entry);
    return entry;
  }

  async sftpOf(userId, hostId, onFingerprint) {
    const entry = await this.acquire(userId, hostId, onFingerprint);
    if (entry.sftp) return entry.sftp;
    entry.sftp = await new Promise((resolve, reject) => {
      entry.client.sftp((err, sftp) => (err ? reject(new Error(describeError(err))) : resolve(sftp)));
    });
    return entry.sftp;
  }

  drop(userId, hostId) {
    const key = `${userId}:${hostId}`;
    const e = this.pool.get(key);
    if (!e) return;
    this.pool.delete(key);
    clearTimeout(e.idleTimer);
    try { e.client.end(); } catch {}
  }

  sweep() {
    const now = Date.now();
    for (const [key, e] of this.pool) {
      // 空闲连接由 idleTimer 负责回收，这里兜底处理异常连接
      if (!e.client || e.client._readyState === 'closed') this.pool.delete(key);
    }
  }

  /** 打开终端会话（可选 tmux 持久化，实现换端接管） */
  async openTerminal({ userId, hostId, cols, rows, persistent, onFingerprint }) {
    const host = this.hostRow(userId, hostId);
    const client = await this.connect(host, { onFingerprint });
    const pty = { term: 'xterm-256color', cols: cols || 100, rows: rows || 30 };
    let stream;
    const tmuxName = `wssh-${userId}-${hostId}`;
    const wantsTmux = !!persistent;
    if (wantsTmux) {
      const cmd = `if command -v tmux >/dev/null 2>&1; then tmux new-session -A -s ${tmuxName} 2>/dev/null; else "\${SHELL:-/bin/bash}" -l; fi`;
      stream = await new Promise((resolve, reject) => {
        client.exec(cmd, { pty }, (err, ch) => (err ? reject(new Error(describeError(err))) : resolve(ch)));
      });
    } else {
      stream = await new Promise((resolve, reject) => {
        client.shell(pty, (err, ch) => (err ? reject(new Error(describeError(err))) : resolve(ch)));
      });
    }
    return { client, stream, tmuxName, wantsTmux, host };
  }
}

module.exports = { SSHManager, describeError, HOSTKEY };
