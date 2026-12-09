/* SSH 主机密钥校验（TOFU：首次使用即信任） */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let storePath = '';
let entries = {};
let emitter = () => {};
let seq = 0;
const pending = new Map();

function init(file) {
  storePath = file;
  try {
    const raw = fs.readFileSync(storePath, 'utf8');
    const data = JSON.parse(raw);
    entries = data && typeof data === 'object' && data.entries ? data.entries : {};
  } catch {
    entries = {};
  }
}

function setEmitter(fn) {
  emitter = typeof fn === 'function' ? fn : () => {};
}

function keyId(host, port) {
  return String(host || '').toLowerCase() + '|' + (Number(port) || 22);
}

function parseKeyType(key) {
  try {
    const buf = Buffer.isBuffer(key) ? key : Buffer.from(key);
    if (buf.length < 4) return 'ssh-host-key';
    const len = buf.readUInt32BE(0);
    if (!len || len > 64 || buf.length < 4 + len) return 'ssh-host-key';
    return buf.slice(4, 4 + len).toString('utf8');
  } catch {
    return 'ssh-host-key';
  }
}

function fingerprint(key) {
  const buf = Buffer.isBuffer(key) ? key : Buffer.from(key);
  const digest = crypto.createHash('sha256').update(buf).digest('base64').replace(/=+$/g, '');
  return 'SHA256:' + digest;
}

function save() {
  if (!storePath) return;
  try {
    fs.mkdirSync(path.dirname(storePath), { recursive: true });
    const data = JSON.stringify({ v: 1, entries }, null, 2);
    const tmp = storePath + '.tmp';
    fs.writeFileSync(tmp, data, { mode: 0o600 });
    try {
      fs.renameSync(tmp, storePath);
    } catch {
      fs.writeFileSync(storePath, data, { mode: 0o600 });
      try { fs.unlinkSync(tmp); } catch {}
    }
    try { fs.chmodSync(storePath, 0o600); } catch {}
  } catch {}
}

function ask(event, timeoutMs) {
  return new Promise((resolve) => {
    const id = 'hk_' + Date.now().toString(36) + '_' + (++seq);
    const timer = setTimeout(() => {
      pending.delete(id);
      resolve(false);
    }, timeoutMs || 60000);
    pending.set(id, { resolve, timer });
    try {
      emitter(Object.assign({ type: 'hostkey', challengeId: id }, event));
    } catch {
      pending.delete(id);
      clearTimeout(timer);
      resolve(false);
    }
  });
}

function answer(id, accept) {
  const p = pending.get(id);
  if (!p) return false;
  pending.delete(id);
  clearTimeout(p.timer);
  p.resolve(!!accept);
  return true;
}

async function verify(opts) {
  const host = String(opts.host || '');
  const port = Number(opts.port) || 22;
  const fp = fingerprint(opts.key);
  const type = parseKeyType(opts.key);
  const id = keyId(host, port);
  const known = entries[id];
  const now = new Date().toISOString();

  if (known && known.fingerprint === fp) {
    known.lastSeen = now;
    known.keyType = type;
    save();
    return true;
  }

  const changed = !!known && known.fingerprint !== fp;
  const accepted = await ask({
    sid: opts.sid || '',
    host,
    port,
    status: changed ? 'changed' : 'unknown',
    fingerprint: fp,
    keyType: type,
    oldFingerprint: changed ? known.fingerprint : '',
    oldKeyType: changed ? known.keyType || '' : ''
  });

  if (!accepted) return false;

  entries[id] = {
    host,
    port,
    fingerprint: fp,
    keyType: type,
    firstSeen: known ? known.firstSeen || now : now,
    lastSeen: now
  };
  save();
  return true;
}

function verifierFor(host, port, sid) {
  return (key, verifyCb) => {
    verify({ host, port, key, sid })
      .then((ok) => verifyCb(!!ok))
      .catch(() => verifyCb(false));
  };
}

function list() {
  return Object.keys(entries)
    .map((k) => Object.assign({ id: k }, entries[k]))
    .sort((a, b) => String(b.lastSeen || '').localeCompare(String(a.lastSeen || '')));
}

function remove(id) {
  if (!Object.prototype.hasOwnProperty.call(entries, id)) return false;
  delete entries[id];
  save();
  return true;
}

function clear() {
  entries = {};
  save();
  return true;
}

module.exports = { init, setEmitter, verify, verifierFor, answer, list, remove, clear };
