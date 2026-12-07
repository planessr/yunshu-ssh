'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

/** 主密钥：优先环境变量，否则落盘保存（0600），用于加密主机凭据 */
function loadMasterKey(dataDir) {
  const fromEnv = process.env.WEBSSH_MASTER_KEY;
  if (fromEnv && /^[0-9a-f]{64}$/i.test(fromEnv.trim())) return Buffer.from(fromEnv.trim(), 'hex');
  const p = path.join(dataDir, 'master.key');
  if (fs.existsSync(p)) {
    const raw = fs.readFileSync(p, 'utf8').trim();
    if (/^[0-9a-f]{64}$/i.test(raw)) return Buffer.from(raw, 'hex');
  }
  const k = crypto.randomBytes(32);
  fs.writeFileSync(p, k.toString('hex'), { mode: 0o600 });
  return k;
}

function encrypt(plain, key) {
  if (plain === null || plain === undefined || plain === '') return null;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return 'v1:' + Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
}

function decrypt(blob, key) {
  if (!blob) return null;
  if (!String(blob).startsWith('v1:')) return blob;
  const b = Buffer.from(String(blob).slice(3), 'base64');
  const iv = b.subarray(0, 12);
  const tag = b.subarray(12, 28);
  const enc = b.subarray(28);
  const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
}

function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const h = crypto.scryptSync(pw, salt, 64).toString('hex');
  return `scrypt$${salt}$${h}`;
}

function verifyPassword(pw, stored) {
  try {
    const parts = String(stored).split('$');
    if (parts.length !== 3) return false;
    const [, salt, h] = parts;
    const calc = crypto.scryptSync(pw, salt, 64).toString('hex');
    return crypto.timingSafeEqual(Buffer.from(h, 'hex'), Buffer.from(calc, 'hex'));
  } catch { return false; }
}

const randToken = (n = 32) => crypto.randomBytes(n).toString('hex');

module.exports = { loadMasterKey, encrypt, decrypt, hashPassword, verifyPassword, randToken };
