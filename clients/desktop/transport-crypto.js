'use strict';
const crypto = require('node:crypto');

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const unb64u = (str) => Buffer.from(String(str || ''), 'base64url');
const SALT = Buffer.from('yunshu-transport-v1');
const INFO = Buffer.from('aes-256-gcm');
const keyCache = new Map();

async function serverKey(base) {
  const clean = String(base || '').replace(/\/+$/, '');
  const cached = keyCache.get(clean);
  if (cached) return cached;
  const res = await fetch(clean + '/api/crypto/public-key', { signal: AbortSignal.timeout(15000) });
  const data = await res.json();
  if (!res.ok || data.v !== 1 || !data.x || !data.y) throw new Error('同步服务加密公钥读取失败');
  const point = Buffer.concat([Buffer.from([4]), unb64u(data.x), unb64u(data.y)]);
  if (point.length !== 65) throw new Error('同步服务加密公钥格式错误');
  keyCache.set(clean, point);
  return point;
}

function derive(privateKey, serverPoint, aad) {
  const secret = privateKey.computeSecret(serverPoint);
  const key = Buffer.from(crypto.hkdfSync('sha256', secret, SALT, INFO, 32));
  return { key, aad: Buffer.from(aad, 'utf8') };
}

function open(key, aad, env) {
  const nonce = unb64u(env.n);
  const raw = unb64u(env.d);
  if (nonce.length !== 12 || raw.length < 17) throw new Error('加密响应格式错误');
  const d = crypto.createDecipheriv('aes-256-gcm', key, nonce);
  d.setAAD(aad);
  d.setAuthTag(raw.subarray(raw.length - 16));
  return Buffer.concat([d.update(raw.subarray(0, raw.length - 16)), d.final()]).toString('utf8');
}

async function requestOnce(base, path, method, body, token) {
  const clean = String(base || '').replace(/\/+$/, '');
  const sp = await serverKey(clean);
  const e = crypto.createECDH('prime256v1');
  e.generateKeys();
  const clientPoint = e.getPublicKey();
  const aadText = `${method || 'GET'} ${path}`;
  const derived = derive(e, sp, aadText);
  const plain = JSON.stringify(body === undefined || body === null ? {} : body);
  const nonce = crypto.randomBytes(12);
  const reqCipher = crypto.createCipheriv('aes-256-gcm', derived.key, nonce);
  reqCipher.setAAD(derived.aad);
  const reqData = Buffer.concat([reqCipher.update(Buffer.from(plain, 'utf8')), reqCipher.final()]);
  const env = {
    v: 1,
    p: b64u(clientPoint.subarray(1, 33)) + '.' + b64u(clientPoint.subarray(33, 65)),
    n: b64u(nonce),
    d: b64u(Buffer.concat([reqData, reqCipher.getAuthTag()]))
  };

  const httpMethod = method || 'GET';
  let authEnvelope = null;
  if (token) {
    const authNonce = crypto.randomBytes(12);
    const authCipher = crypto.createCipheriv('aes-256-gcm', derived.key, authNonce);
    authCipher.setAAD(Buffer.from(aadText + ' auth', 'utf8'));
    const authData = Buffer.concat([authCipher.update(Buffer.from(token, 'utf8')), authCipher.final(), authCipher.getAuthTag()]);
    authEnvelope = { v: 1, n: b64u(authNonce), d: b64u(authData) };
  }
  if (authEnvelope) env.t = authEnvelope;

  const headers = {
    'Content-Type': 'application/json',
    'X-Yunshu-Crypto': 'v1'
  };
  if (httpMethod === 'GET' || httpMethod === 'HEAD') {
    headers['X-Yunshu-Payload'] = b64u(Buffer.from(JSON.stringify(env), 'utf8'));
  }
  const res = await fetch(clean + path, {
    method: httpMethod,
    headers,
    ...(httpMethod === 'GET' || httpMethod === 'HEAD' ? {} : { body: JSON.stringify(env) }),
    signal: AbortSignal.timeout(20000)
  });
  const text = await res.text();
  let data = null;
  try {
    const parsed = text ? JSON.parse(text) : null;
    if (parsed && parsed.v === 1 && parsed.n && parsed.d) {
      data = JSON.parse(open(derived.key, derived.aad, parsed));
    } else {
      data = parsed;
    }
  } catch (err) {
    const e = new Error('加密响应校验失败');
    e.code = 'YUNSHU_TRANSPORT_DECRYPT';
    throw e;
  }
  return { status: res.status, data };
}

async function request(base, path, method, body, token) {
  const clean = String(base || '').replace(/\/+$/, '');
  try {
    const r = await requestOnce(clean, path, method, body, token);
    if (r.status === 400 && r.data && String(r.data.error || '').includes('加密请求校验失败')) {
      keyCache.delete(clean);
      return requestOnce(clean, path, method, body, token);
    }
    return r;
  } catch (err) {
    if (err && err.code === 'YUNSHU_TRANSPORT_DECRYPT') {
      keyCache.delete(clean);
      return requestOnce(clean, path, method, body, token);
    }
    throw err;
  }
}

module.exports = { request };
