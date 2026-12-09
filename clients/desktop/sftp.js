/* SFTP：优先走标准文件通道；软路由没有 sftp-server 时自动改用 SSH 命令通道 */
const fs = require('fs');
const path = require('path');
const { Client } = require('ssh2');
const hostkeys = require('./hostkeys');

const pools = new Map();      // hostKey -> { client, sftp, ready, timer }
const shellPools = new Map(); // hostKey -> { client, ready, timer }
const shellOnly = new Map();  // hostKey -> 失败时间：5 分钟内直接走命令通道，之后重试 SFTP
const uploads = new Map();    // hostId|remote -> { sftp, handle } 或 { shell: true }

function hostKey(host) {
  return [host.id, host.host, host.port, host.username, host.updatedAt || '', host.authType, host.password ? 'p' : 'k'].join('|');
}

function buildAuth(host) {
  const base = {
    host: host.host, port: Number(host.port) || 22, username: host.username,
    readyTimeout: 20000, keepaliveInterval: 15000
  };
  if (host.authType === 'key' && host.privateKey && host.privateKey.trim()) {
    base.privateKey = host.privateKey;
    if (host.passphrase) base.passphrase = host.passphrase;
  } else {
    base.password = host.password || '';
  }
  base.tryKeyboard = true;
  base.hostVerifier = hostkeys.verifierFor(base.host, base.port, 'sftp-' + (host.id || 'host'));
  return base;
}

function getPool(host) {
  const key = hostKey(host);
  const cur = pools.get(key);
  if (cur) {
    clearTimeout(cur.timer);
    cur.timer = setTimeout(() => drop(key), 5 * 60 * 1000);
    return cur.ready;
  }
  const client = new Client();
  const entry = { client, sftp: null, ready: null, timer: null };
  pools.set(key, entry);
  entry.ready = new Promise((resolve, reject) => {
    client.on('ready', () => {
      client.sftp((err, sftp) => {
        if (err) return reject(err);
        entry.sftp = sftp;
        resolve(sftp);
      });
    });
    client.on('error', reject);
    client.on('close', () => { entry.sftp = null; });
    client.connect(buildAuth(host));
  });
  entry.ready.catch(() => drop(key));
  entry.timer = setTimeout(() => drop(key), 5 * 60 * 1000);
  return entry.ready;
}

function drop(key) {
  const entry = pools.get(key);
  if (!entry) return;
  clearTimeout(entry.timer);
  try { entry.client.end(); } catch {}
  pools.delete(key);
}

function getShell(host) {
  const key = hostKey(host);
  const cur = shellPools.get(key);
  if (cur) {
    clearTimeout(cur.timer);
    cur.timer = setTimeout(() => dropShell(key), 5 * 60 * 1000);
    return cur.ready;
  }
  const client = new Client();
  const entry = { client, ready: null, timer: null };
  shellPools.set(key, entry);
  entry.ready = new Promise((resolve, reject) => {
    client.on('ready', () => resolve(client));
    client.on('error', reject);
    client.connect(buildAuth(host));
  });
  entry.ready.catch(() => dropShell(key));
  entry.timer = setTimeout(() => dropShell(key), 5 * 60 * 1000);
  return entry.ready;
}

function dropShell(key) {
  const entry = shellPools.get(key);
  if (!entry) return;
  clearTimeout(entry.timer);
  try { entry.client.end(); } catch {}
  shellPools.delete(key);
}

async function getSftp(host) {
  const key = hostKey(host);
  const failedAt = shellOnly.get(key);
  if (failedAt && Date.now() - failedAt < 5 * 60 * 1000) return null;
  if (failedAt) shellOnly.delete(key);
  try {
    return await getPool(host);
  } catch {
    shellOnly.set(key, Date.now());
    drop(key);
    return null;
  }
}

/* ---------------- SSH 命令通道兜底（适合 OpenWrt / 精简 SSH 服务） ---------------- */
function shQuote(value) {
  return "'" + String(value == null ? '' : value).replace(/'/g, "'\\''") + "'";
}

function shPath(remote) {
  const p = String(remote == null ? '' : remote).trim() || '.';
  if (p === '~') return '"$HOME"';
  if (p.startsWith('~/')) return '"$HOME"/' + shQuote(p.slice(2));
  return shQuote(p);
}

function runShell(host, command, input, limit = 32 * 1024 * 1024) {
  return getShell(host).then((client) => new Promise((resolve, reject) => {
    client.exec(command, (err, stream) => {
      if (err) return reject(err);
      const outChunks = [];
      const errChunks = [];
      let outLen = 0;
      let code = null;
      stream.on('data', (chunk) => {
        outChunks.push(chunk);
        outLen += chunk.length;
        if (outLen > limit) { try { stream.destroy(); } catch {} reject(new Error('文件内容过大')); }
      });
      stream.stderr.on('data', (chunk) => { errChunks.push(chunk); });
      stream.on('exit', (c) => { code = c; });
      stream.on('close', () => {
        if (code === null || code === undefined) code = 0;
        resolve({ code, stdout: Buffer.concat(outChunks).toString('utf8'), stderr: Buffer.concat(errChunks).toString('utf8') });
      });
      stream.on('error', reject);
      if (input && input.length) stream.end(input); else stream.end();
    });
  }));
}

function shellError(result) {
  const msg = (result.stderr || result.stdout || '').trim();
  if (/base64: not found|base64: not found/i.test(msg)) return new Error('服务器缺少 base64 命令，暂时无法传输文件');
  return new Error(msg || ('文件操作失败（退出码 ' + result.code + '）'));
}

async function shellList(host, dir) {
  const command = `export LC_ALL=C; cd ${shPath(dir)} || exit 4; printf 'PWD\\t%s\\n' "$PWD"; for f in * .[!.]*; do [ -e "$f" ] || continue; if [ -d "$f" ]; then t=d; s=0; elif [ -f "$f" ]; then t=f; s=$(wc -c < "$f" 2>/dev/null | tr -d ' '); else t=o; s=0; fi; m=$(date -r "$f" +%s 2>/dev/null || echo 0); printf '%s\\t%s\\t%s\\t%s\\n' "$t" "$s" "$m" "$f"; done`;
  const result = await runShell(host, command);
  if (result.code !== 0) throw shellError(result);
  const lines = result.stdout.split('\n').filter(Boolean);
  const pwdLine = lines.shift() || '';
  if (!pwdLine.startsWith('PWD\t')) throw new Error('目录读取失败');
  const real = pwdLine.slice(4);
  const entries = lines.map((line) => {
    const [type, size, mtime, ...nameParts] = line.split('\t');
    const name = nameParts.join('\t');
    return { name, dir: type === 'd', size: Number(size) || 0, mtime: Number(mtime) || 0 };
  }).filter((e) => e.name && e.name !== '.' && e.name !== '..')
    .sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1));
  return { path: real, entries };
}

async function shellReadBuffer(host, remote, maxBytes) {
  const sizeRes = await runShell(host, `wc -c < ${shPath(remote)} 2>/dev/null`);
  const size = Number(String(sizeRes.stdout).trim()) || 0;
  if (maxBytes && size > maxBytes) return null;
  const res = await runShell(host, `base64 < ${shPath(remote)}`, undefined, maxBytes ? maxBytes * 2 : undefined);
  if (res.code !== 0) throw shellError(res);
  const clean = res.stdout.replace(/\s+/g, '');
  return Buffer.from(clean, 'base64');
}

const call = (sftp, method, ...args) => new Promise((resolve, reject) => {
  sftp[method](...args, (err, res) => (err ? reject(err) : resolve(res)));
});

async function list(host, dir) {
  const sftp = await getSftp(host);
  if (!sftp) return shellList(host, dir);
  let target = dir && dir.trim() ? dir.trim() : '.';
  if (target === '~' || target === '.' || target === '') {
    target = await call(sftp, 'realpath', '.');
  }
  const raw = await call(sftp, 'readdir', target);
  const entries = raw
    .map((e) => ({
      name: e.filename,
      dir: !!(e.attrs && (e.attrs.isDirectory() || (e.longname || '').startsWith('d'))),
      size: e.attrs ? e.attrs.size : 0,
      mtime: e.attrs ? e.attrs.mtime : 0
    }))
    .filter((e) => e.name !== '.' && e.name !== '..')
    .sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1));
  return { path: target, entries };
}

async function readText(host, remote, maxBytes) {
  const sftp = await getSftp(host);
  if (!sftp) {
    const buf = await shellReadBuffer(host, remote, maxBytes || 2 * 1024 * 1024);
    if (!buf) return null;
    if (buf.includes(0)) return null;
    return buf.toString('utf8');
  }
  const st = await call(sftp, 'stat', remote);
  if (st.size > (maxBytes || 2 * 1024 * 1024)) return null;
  const buf = await call(sftp, 'readFile', remote);
  if (buf.includes(0)) return null;
  return buf.toString('utf8');
}

async function writeText(host, remote, text) {
  const sftp = await getSftp(host);
  if (!sftp) {
    const res = await runShell(host, `base64 -d > ${shPath(remote)}`, Buffer.from(String(text), 'utf8').toString('base64'));
    if (res.code !== 0) throw shellError(res);
    return { size: Buffer.byteLength(String(text), 'utf8') };
  }
  await call(sftp, 'writeFile', remote, Buffer.from(text, 'utf8'));
  return { size: Buffer.byteLength(text, 'utf8') };
}

async function mkdir(host, remote) {
  const sftp = await getSftp(host);
  if (!sftp) {
    const res = await runShell(host, `mkdir -p ${shPath(remote)} 2>/dev/null`);
    if (res.code !== 0) throw shellError(res);
    return;
  }
  await call(sftp, 'mkdir', remote);
}

async function rename(host, from, to) {
  const sftp = await getSftp(host);
  if (!sftp) {
    const res = await runShell(host, `mv -f ${shPath(from)} ${shPath(to)} 2>/dev/null`);
    if (res.code !== 0) throw shellError(res);
    return;
  }
  await call(sftp, 'rename', from, to);
}

async function remove(host, remote, isDir) {
  const sftp = await getSftp(host);
  if (!sftp) {
    const res = await runShell(host, isDir ? `rm -rf ${shPath(remote)}` : `rm -f ${shPath(remote)}`);
    if (res.code !== 0) throw shellError(res);
    return;
  }
  if (isDir) await call(sftp, 'rmdir', remote);
  else await call(sftp, 'unlink', remote);
}

/* 上传：offset 0 打开并截断，后续追加写；done 时关闭 */
async function writeChunk(host, remote, base64, offset, done) {
  const sftp = await getSftp(host);
  const key = host.id + '|' + remote;
  if (!sftp) {
    if (offset === 0) {
      const res = await runShell(host, `: > ${shPath(remote)}`);
      if (res.code !== 0) throw shellError(res);
      uploads.set(key, { shell: true });
    }
    if (!uploads.get(key)) throw new Error('上传会话已失效，请重试');
    if (base64) {
      const res = await runShell(host, `base64 -d >> ${shPath(remote)}`, Buffer.from(base64, 'base64').toString('base64'));
      if (res.code !== 0) throw shellError(res);
    }
    if (done) uploads.delete(key);
    return;
  }
  let up = uploads.get(key);
  if (offset === 0) {
    if (up) { try { await call(up.sftp, 'close', up.handle); } catch {} uploads.delete(key); }
    const handle = await call(sftp, 'open', remote, 'w');
    up = { sftp, handle };
    uploads.set(key, up);
  }
  if (!up) throw new Error('上传会话已失效，请重试');
  const buf = Buffer.from(base64, 'base64');
  await call(up.sftp, 'write', up.handle, buf, 0, buf.length, offset);
  if (done) {
    try { await call(up.sftp, 'close', up.handle); } catch {}
    uploads.delete(key);
  }
}

async function download(host, remote, name, saveDir) {
  const sftp = await getSftp(host);
  const dir = saveDir || '';
  const safe = String(name || path.basename(remote)).replace(/[\\/:*?"<>|]/g, '_');
  let target = path.join(dir, safe);
  if (fs.existsSync(target)) {
    const base = path.basename(safe, path.extname(safe));
    const ext = path.extname(safe);
    target = path.join(dir, `${base}-${Date.now().toString(36)}${ext}`);
  }
  if (!sftp) {
    const sizeRes = await runShell(host, `wc -c < ${shPath(remote)} 2>/dev/null`);
    const size = Number(String(sizeRes.stdout).trim()) || 0;
    const res = await runShell(host, `base64 < ${shPath(remote)}`, undefined, Math.max(64 * 1024 * 1024, size * 2));
    if (res.code !== 0) throw shellError(res);
    const buf = Buffer.from(res.stdout.replace(/\s+/g, ''), 'base64');
    fs.writeFileSync(target, buf);
    return { path: target, size: buf.length };
  }
  const st = await call(sftp, 'stat', remote);
  await new Promise((resolve, reject) => {
    const rs = sftp.createReadStream(remote);
    const ws = fs.createWriteStream(target);
    rs.on('error', reject);
    ws.on('error', reject);
    ws.on('close', resolve);
    rs.pipe(ws);
  });
  return { path: target, size: st.size };
}

function disposeAll() {
  for (const key of [...pools.keys()]) drop(key);
  for (const key of [...shellPools.keys()]) dropShell(key);
}

module.exports = { list, readText, writeText, mkdir, rename, remove, writeChunk, download, disposeAll };
