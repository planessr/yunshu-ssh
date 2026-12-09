const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { once } = require('events');

const MANIFEST_URL = 'https://github.com/planessr/yunshu-ssh/releases/download/v1.1.0/update.json';
// GitHub API 容易被加速站限流，这里直接读固定 Release 的 update.json；多条线路同时抢，谁先通用谁。
const UPDATE_SOURCES = ['https://gh-proxy.org/', 'https://ghfast.top/', 'https://gh-proxy.com/', ''];
const MANIFEST_TIMEOUT = 12000;
const DOWNLOAD_IDLE_TIMEOUT = 30000;

let cachedFound = null;
let cachedAt = 0;

function buildInfo() {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, 'build-info.json'), 'utf8'));
  } catch {
    return { version: require('./package.json').version, build: 0 };
  }
}

function withSource(source, url) {
  if (!source || url.startsWith(source)) return url;
  return source + url;
}

function stamp(url) {
  return url + (url.includes('?') ? '&' : '?') + 't=' + Date.now();
}

async function getJson(url, accept, timeout = MANIFEST_TIMEOUT) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'YunshuSSH-Windows/1.1.0',
      Accept: accept || 'application/json',
      'Cache-Control': 'no-cache'
    },
    signal: AbortSignal.timeout(timeout)
  });
  if (!res.ok) throw new Error('检查更新失败 HTTP ' + res.status);
  return res.json();
}

async function fetchFrom(source) {
  const manifest = await getJson(stamp(withSource(source, MANIFEST_URL)), 'application/json');
  if (!manifest || (!manifest.android && !manifest.windows)) throw new Error('更新清单格式不正确');
  return { manifest, source };
}

async function fetchManifest() {
  if (cachedFound && Date.now() - cachedAt < 120000) return cachedFound;
  const jobs = UPDATE_SOURCES.map((source) => fetchFrom(source));
  try {
    const found = await Promise.any(jobs);
    cachedFound = found;
    cachedAt = Date.now();
    return found;
  } catch (e) {
    const errors = (e && e.errors) || [];
    const reason = errors.map((x) => x && x.message).filter(Boolean).sort((a, b) => a.length - b.length)[0] || '';
    throw new Error('连不上更新服务器，已同时尝试多条加速线路' + (reason ? `（${reason}）` : '，请检查网络后重试'));
  }
}

async function check() {
  const found = await fetchManifest();
  const manifest = found.manifest;
  const current = buildInfo();
  const remoteBuild = Number(manifest.build || 0);
  const target = process.platform === 'darwin' ? (manifest.macos || {}) : (manifest.windows || {});
  return {
    available: remoteBuild > Number(current.build || 0),
    currentBuild: Number(current.build || 0),
    build: remoteBuild,
    version: manifest.version || '',
    commit: manifest.commit || '',
    commitMessage: manifest.commitMessage || '',
    notes: manifest.notes || '',
    size: target.size || 0,
    publishedAt: manifest.publishedAt || '',
    history: Array.isArray(manifest.history) ? manifest.history : []
  };
}

async function download(url, target, expectedSize, expectedSha, onProgress) {
  const controller = new AbortController();
  let timer = setTimeout(() => controller.abort(new Error('连接更新线路超时')), 15000);
  const touch = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(new Error('下载更新包超时')), DOWNLOAD_IDLE_TIMEOUT);
  };
  let out = null;
  const temp = target + '.part';
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'YunshuSSH-Windows/1.1.0' },
      signal: controller.signal
    });
    if (!res.ok) throw new Error('下载安装包失败 HTTP ' + res.status);
    touch();
    const total = Number(res.headers.get('content-length')) || expectedSize || 0;
    const hash = crypto.createHash('sha256');
    out = fs.createWriteStream(temp);
    let done = 0;
    let lastPct = -1;
    const reader = res.body.getReader();
    while (true) {
      const { done: finished, value } = await reader.read();
      if (finished) break;
      touch();
      const buf = Buffer.from(value);
      hash.update(buf);
      if (!out.write(buf)) await once(out, 'drain');
      done += buf.length;
      const pct = total ? Math.floor(done * 100 / total) : 0;
      if (pct !== lastPct) {
        lastPct = pct;
        onProgress && onProgress({ type: 'update', phase: 'download', percent: pct, done, total });
      }
    }
    await new Promise((resolve, reject) => {
      out.end((err) => (err ? reject(err) : resolve()));
      out.on('error', reject);
    });
    out = null;
    const actual = hash.digest('hex');
    if (expectedSha && actual.toLowerCase() !== String(expectedSha).toLowerCase()) {
      throw new Error('安装包校验失败，已停止安装');
    }
    try { fs.unlinkSync(target); } catch {}
    fs.renameSync(temp, target);
  } catch (e) {
    clearTimeout(timer);
    if (out) {
      try { out.destroy(); } catch {}
    }
    try { fs.unlinkSync(temp); } catch {}
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

async function downloadAny(url, target, size, sha, preferred, onProgress) {
  const preferredKey = preferred || '';
  const order = [...new Set([preferredKey, ...UPDATE_SOURCES])];
  let lastError = null;
  for (const source of order) {
    try {
      await download(withSource(source, url), target, size, sha, onProgress);
      return;
    } catch (e) {
      lastError = e;
      try { fs.unlinkSync(target + '.part'); } catch {}
    }
  }
  throw new Error('安装包下载失败，已尝试多条线路' + (lastError && lastError.message ? `（${lastError.message}）` : ''));
}

async function install(onProgress) {
  const found = await fetchManifest();
  const manifest = found.manifest;
  if (process.platform === 'darwin') {
    const mac = manifest.macos || {};
    if (!mac.url) throw new Error('更新清单缺少 macOS 安装包');
    const file = path.join(app.getPath('temp'), `yunshu-ssh-${manifest.build || Date.now()}-mac-${mac.arch || 'universal'}.dmg`);
    await downloadAny(mac.url, file, mac.size, mac.sha256, found.source, onProgress);
    const child = spawn('open', [file], { detached: true, stdio: 'ignore' });
    child.unref();
    setTimeout(() => app.quit(), 600);
    return { installing: true, manual: true };
  }
  if (process.platform !== 'win32') throw new Error('当前系统暂不支持自动安装更新');
  const win = manifest.windows || {};
  if (!win.url) throw new Error('更新清单缺少 Windows 安装包');
  const file = path.join(app.getPath('temp'), `yunshu-ssh-setup-${manifest.build || Date.now()}.exe`);
  await downloadAny(win.url, file, win.size, win.sha256, found.source, onProgress);
  const child = spawn(file, ['/S'], { detached: true, stdio: 'ignore', windowsHide: false });
  child.unref();
  setTimeout(() => app.quit(), 600);
  return { installing: true };
}

module.exports = { check, install, buildInfo };
