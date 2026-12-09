'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const CURVE = 'prime256v1';
const SALT = Buffer.from('yunshu-transport-v1');
const INFO = Buffer.from('aes-256-gcm');
const b64u = (buf) => Buffer.from(buf).toString('base64url');
const unb64u = (str) => Buffer.from(String(str || ''), 'base64url');

function loadTransportKey(dataDir) {
  const file = path.join(dataDir, 'transport-ecdh.key');
  let privateHex = '';
  try { privateHex = fs.readFileSync(file, 'utf8').trim(); } catch {}
  if (!/^[0-9a-f]{64}$/i.test(privateHex)) {
    const e = crypto.createECDH(CURVE);
    e.generateKeys();
    privateHex = e.getPrivateKey().toString('hex');
    fs.writeFileSync(file, privateHex, { mode: 0o600 });
  }
  const e = crypto.createECDH(CURVE);
  e.setPrivateKey(Buffer.from(privateHex, 'hex'));
  const pub = e.getPublicKey(); // uncompressed: 04 || x || y
  return {
    privateKey: e,
    publicPoint: pub,
    publicView: { x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) }
  };
}

function deriveKey(privateKey, point, aad) {
  if (!Buffer.isBuffer(point) || point.length !== 65 || point[0] !== 4) throw new Error('bad public point');
  const secret = privateKey.computeSecret(point);
  const key = Buffer.from(crypto.hkdfSync('sha256', secret, SALT, INFO, 32));
  return { key, aad: Buffer.from(String(aad || ''), 'utf8') };
}

function seal(key, aad, value) {
  const nonce = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, nonce);
  c.setAAD(aad);
  const enc = Buffer.concat([c.update(Buffer.from(value, 'utf8')), c.final()]);
  return { v: 1, n: b64u(nonce), d: b64u(Buffer.concat([enc, c.getAuthTag()])) };
}

function open(key, aad, env) {
  if (!env || env.v !== 1 || !env.n || !env.d) throw new Error('bad envelope');
  const nonce = unb64u(env.n);
  const raw = unb64u(env.d);
  if (nonce.length !== 12 || raw.length < 17) throw new Error('bad envelope');
  const tag = raw.subarray(raw.length - 16);
  const data = raw.subarray(0, raw.length - 16);
  const d = crypto.createDecipheriv('aes-256-gcm', key, nonce);
  d.setAAD(aad);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(data), d.final()]).toString('utf8');
}

function parseClientPoint(p) {
  const [xs, ys] = String(p || '').split('.');
  const x = unb64u(xs), y = unb64u(ys);
  if (x.length !== 32 || y.length !== 32) throw new Error('bad client key');
  return Buffer.concat([Buffer.from([4]), x, y]);
}

/**
 * 同步接口应用层加密中间件：
 * 请求头 X-Yunshu-Crypto: v1 时，请求体为 {v,p,n,d}，响应也加密为同结构。
 * 旧客户端不带此头，继续走明文，保证向后兼容。
 */
function middleware(transportKey) {
  return (req, res, next) => {
    if (String(req.headers['x-yunshu-crypto'] || '') !== 'v1') return next();
    try {
      let env = req.body || {};
      const packed = req.headers['x-yunshu-payload'];
      if (packed) {
        try { env = JSON.parse(Buffer.from(String(packed), 'base64url').toString('utf8')); }
        catch { throw new Error('bad header envelope'); }
      }
      const point = parseClientPoint(env.p);
      const aad = `${req.method} ${req.originalUrl}`;
      const derived = deriveKey(transportKey.privateKey, point, aad);
      const plain = open(derived.key, derived.aad, env);
      if (env.t) {
        const authAad = Buffer.from(aad + ' auth', 'utf8');
        const token = open(derived.key, authAad, env.t).trim();
        if (token) req.headers.authorization = 'Bearer ' + token;
      }
      req.body = JSON.parse(plain);
      req._ysCipher = derived;
      const originalJson = res.json.bind(res);
      let sent = false;
      res.json = (value) => {
        if (sent) return res;
        sent = true;
        const sealed = seal(derived.key, derived.aad, JSON.stringify(value));
        res.status(res.statusCode || 200);
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        return res.send(JSON.stringify(sealed));
      };
      next();
    } catch {
      res.status(400).json({ error: '加密请求校验失败' });
    }
  };
}

module.exports = { loadTransportKey, middleware };
