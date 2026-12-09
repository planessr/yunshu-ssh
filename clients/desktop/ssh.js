/* SSH 会话管理：终端会话 + 连接测试 */
const { Client } = require('ssh2');
const hostkeys = require('./hostkeys');

const sessions = new Map();
let seq = 0;

function buildAuth(host, sid) {
  const base = {
    host: host.host,
    port: Number(host.port) || 22,
    username: host.username,
    readyTimeout: 20000,
    keepaliveInterval: 15000,
    keepaliveCountMax: 4
  };
  base.hostVerifier = hostkeys.verifierFor(base.host, base.port, sid || '');
  if (host.authType === 'key' && host.privateKey && host.privateKey.trim()) {
    base.privateKey = host.privateKey;
    if (host.passphrase) base.passphrase = host.passphrase;
    base.tryKeyboard = true;
  } else {
    base.password = host.password || '';
    base.tryKeyboard = true;
  }
  return base;
}

function tmuxSafeName(hostId) {
  return 'yunshu-' + String(hostId || 'host').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
}

function parseOsText(raw) {
  const s = String(raw || '').toLowerCase();
  if (!s) return '';
  const id = (s.match(/^id\s*=\s*["']?([a-z0-9._-]+)/m) || [])[1] || '';
  const text = id + ' ' + s;
  if (text.includes('ubuntu')) return 'ubuntu';
  if (text.includes('debian') || text.includes('raspbian')) return 'debian';
  if (text.includes('rocky')) return 'rocky';
  if (text.includes('almalinux') || text.includes('alma')) return 'almalinux';
  if (text.includes('centos')) return 'centos';
  if (text.includes('fedora')) return 'fedora';
  if (text.includes('alpine')) return 'alpine';
  if (text.includes('arch') || text.includes('manjaro')) return 'arch';
  if (text.includes('opensuse') || text.includes('suse')) return 'opensuse';
  if (text.includes('openwrt') || text.includes('lede')) return 'openwrt';
  if (text.includes('kali')) return 'kali';
  if (text.includes('freebsd')) return 'freebsd';
  if (text.includes('darwin')) return 'macos';
  if (text.includes('windows')) return 'windows';
  if (text.includes('linux')) return 'linux';
  return '';
}

function detectOs(client, sid, emit) {
  try {
    client.exec("sh -lc '(cat /etc/os-release 2>/dev/null; cat /etc/openwrt_release 2>/dev/null; uname -s 2>/dev/null)'", (err, stream) => {
      if (err || !stream) return;
      let out = '';
      stream.on('data', (c) => { out += c.toString('utf8'); });
      stream.on('close', () => {
        const os = parseOsText(out);
        if (os) emit({ type: 'os', sid, os });
      });
      stream.stderr && stream.stderr.on('data', () => {});
    });
  } catch {}
}

function startSession(opts, emit) {
  const host = opts.host || {};
  const sid = host.sid || 's' + ++seq;
  const client = new Client();
  const started = Date.now();
  const rec = { client, stream: null, host, sid, closed: false };
  sessions.set(sid, rec);

  let settled = false;
  const fail = (err) => {
    if (settled && rec.stream) return;
    settled = true;
    emit({ type: 'status', sid, status: 'error', message: friendly(err) });
  };

  client.on('banner', (msg) => emit({ type: 'banner', sid, message: String(msg).trim() }));
  client.on('error', (err) => {
    fail(err);
    try { client.end(); } catch {}
    sessions.delete(sid);
  });
  client.on('close', () => {
    if (!rec.closed) {
      rec.closed = true;
      if (rec.stream) emit({ type: 'status', sid, status: 'closed' });
    }
    sessions.delete(sid);
  });

  client.on('ready', () => {
    const pty = { term: 'xterm-256color', cols: opts.cols || 100, rows: opts.rows || 30, width: 0, height: 0 };
    const attach = (err, stream) => {
      if (err) return fail(err);
      rec.stream = stream;
      settled = true;
      emit({ type: 'status', sid, status: 'connected', latency: Date.now() - started, terminal: pty.term });
      detectOs(client, sid, emit);

      stream.on('data', (chunk) => emit({ type: 'data', sid, data: chunk.toString('utf8') }));
      stream.stderr && stream.stderr.on('data', (chunk) => emit({ type: 'data', sid, data: chunk.toString('utf8') }));
      stream.on('close', () => {
        emit({ type: 'status', sid, status: 'closed' });
        try { client.end(); } catch {}
      });
      stream.on('exit', (code, signal) => emit({ type: 'exit', sid, code: code == null ? 0 : code, signal }));
    };

    if (host.persistent) {
      const name = tmuxSafeName(host.id);
      // 没有 tmux 时退回登录 shell，保证仍然可用
      client.exec(`sh -lc 'command -v tmux >/dev/null 2>&1 && exec tmux new-session -A -s ${name} || exec "$SHELL" -l'`, { pty }, attach);
    } else {
      client.shell(pty, attach);
    }
  });

  client.connect(buildAuth(host, sid));
  return sid;
}

function write(sid, data) {
  const rec = sessions.get(sid);
  if (rec && rec.stream) rec.stream.write(data);
}

function resize(sid, cols, rows) {
  const rec = sessions.get(sid);
  if (!rec || !rec.stream) return;
  try { rec.stream.setWindow(Math.max(2, rows), Math.max(20, cols), 0, 0); } catch {}
}

function close(sid) {
  const rec = sessions.get(sid);
  if (!rec) return;
  rec.closed = true;
  try { rec.stream && rec.stream.close(); } catch {}
  try { rec.client.end(); } catch {}
  sessions.delete(sid);
}

function testConnection(host) {
  return new Promise((resolve, reject) => {
    const client = new Client();
    const started = Date.now();
    let banner = '';
    let done = false;
    const finish = (err) => {
      if (done) return; done = true;
      try { client.end(); } catch {}
      if (err) reject(new Error(friendly(err)));
      else resolve({ latency: Date.now() - started, banner: banner || 'SSH-2.0' });
    };
    client.on('banner', (m) => { banner = String(m).split('\n')[0].slice(0, 120); });
    client.on('ready', () => finish(null));
    client.on('error', (e) => finish(e));
    client.on('close', () => { if (!done) finish(new Error('连接被关闭')); });
    setTimeout(() => finish(new Error('连接超时（20 秒）')), 22000);
    try { client.connect(buildAuth(host, 'test-' + (host.id || 'host'))); } catch (e) { finish(e); }
  });
}

function friendly(err) {
  const msg = (err && (err.message || String(err))) || '未知错误';
  if (/All configured authentication methods failed/i.test(msg)) return '认证失败：用户名、密码或私钥不正确';
  if (/ECONNREFUSED/i.test(msg)) return '连接被拒绝：端口未开放或被防火墙拦截';
  if (/ENOTFOUND|EAI_AGAIN/i.test(msg)) return '地址解析失败：检查主机地址或 DNS';
  if (/ETIMEDOUT|timeout/i.test(msg)) return '连接超时：检查网络或端口';
  if (/Cannot parse privateKey|bad passphrase|integrity check failed/i.test(msg)) return '私钥格式或口令不正确';
  if (/Host key verification failed/i.test(msg)) return '主机密钥校验失败';
  return msg;
}

module.exports = { startSession, write, resize, close, testConnection };
