/* SFTP：按主机复用连接，支持列目录/读写/上传分块/下载 */
const fs = require('fs');
const path = require('path');
const { Client } = require('ssh2');

const pools = new Map();   // hostKey -> { client, sftp, timer }
const uploads = new Map(); // hostId|remote -> { sftp, handle }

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

const call = (sftp, method, ...args) => new Promise((resolve, reject) => {
  sftp[method](...args, (err, res) => (err ? reject(err) : resolve(res)));
});

async function list(host, dir) {
  const sftp = await getPool(host);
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
  const sftp = await getPool(host);
  const st = await call(sftp, 'stat', remote);
  if (st.size > (maxBytes || 2 * 1024 * 1024)) return null;
  const buf = await call(sftp, 'readFile', remote);
  if (buf.includes(0)) return null;
  return buf.toString('utf8');
}

async function writeText(host, remote, text) {
  const sftp = await getPool(host);
  await call(sftp, 'writeFile', remote, Buffer.from(text, 'utf8'));
  return { size: Buffer.byteLength(text) };
}

async function mkdir(host, remote) {
  const sftp = await getPool(host);
  await call(sftp, 'mkdir', remote);
}

async function rename(host, from, to) {
  const sftp = await getPool(host);
  await call(sftp, 'rename', from, to);
}

async function remove(host, remote, isDir) {
  const sftp = await getPool(host);
  if (isDir) await call(sftp, 'rmdir', remote);
  else await call(sftp, 'unlink', remote);
}

/* 上传：offset 0 打开并截断，后续追加写；done 时关闭 */
async function writeChunk(host, remote, base64, offset, done) {
  const sftp = await getPool(host);
  const key = host.id + '|' + remote;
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
  const sftp = await getPool(host);
  const st = await call(sftp, 'stat', remote);
  const dir = saveDir || '';
  const safe = String(name || path.basename(remote)).replace(/[\\/:*?"<>|]/g, '_');
  let target = path.join(dir, safe);
  if (fs.existsSync(target)) {
    const base = path.basename(safe, path.extname(safe));
    const ext = path.extname(safe);
    target = path.join(dir, `${base}-${Date.now().toString(36)}${ext}`);
  }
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
}

module.exports = { list, readText, writeText, mkdir, rename, remove, writeChunk, download, disposeAll };
