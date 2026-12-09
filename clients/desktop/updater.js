const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const RELEASE_API = 'https://api.github.com/repos/planessr/yunshu-ssh/releases/tags/v1.1.0';
// GitHub 国内经常连不上：按顺序走加速线路，最后再回退直连。加速站就是在原地址前拼域名。
const UPDATE_SOURCES = ['https://gh-proxy.org/', 'https://gh-proxy.com/', ''];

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

async function getJson(url, accept) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'YunshuSSH-Windows/1.1.0',
      Accept: accept || 'application/json'
    },
    signal: AbortSignal.timeout(9000)
  });
  if (!res.ok) throw new Error('检查更新失败 HTTP ' + res.status);
  return res.json();
}

async function fetchManifest() {
  let lastError = null;
  for (const source of UPDATE_SOURCES) {
    try {
      const release = await getJson(withSource(source, RELEASE_API), 'application/vnd.github+json');
      const assets = (release && release.assets) || [];
      const asset = assets.find((a) => a.name === 'update.json');
      if (!asset || !asset.browser_download_url) throw new Error('Release 里没有 update.json，暂时无法检查更新');
      let url = asset.browser_download_url;
      if (asset.updated_at) url += '?t=' + encodeURIComponent(asset.updated_at);
      const manifest = await getJson(withSource(source, url));
      if (!manifest || (!manifest.android && !manifest.windows)) throw new Error('更新清单格式不正确');
      return { manifest, source };
    } catch (error) {
      lastError = error;
    }
  }
  if (lastError && /update\.json/.test(lastError.message || '')) throw lastError;
  throw new Error('连不上更新服务器，已自动尝试加速线路，请检查网络后重试');
}

async function check() {
  const found = await fetchManifest();
  const manifest = found.manifest;
  const current = buildInfo();
  const remoteBuild = Number(manifest.build || 0);
  return {
    available: remoteBuild > Number(current.build || 0),
    currentBuild: Number(current.build || 0),
    build: remoteBuild,
    version: manifest.version || '',
    commit: manifest.commit || '',
    commitMessage: manifest.commitMessage || '',
    notes: manifest.notes || '',
    size: manifest.windows && manifest.windows.size || 0,
    publishedAt: manifest.publishedAt || '',
    history: Array.isArray(manifest.history) ? manifest.history : []
  };
}

async function download(url, target, expectedSize, expectedSha, onProgress) {
  const res = await fetch(url, { headers: { 'User-Agent': 'YunshuSSH-Windows/1.1.0' } });
  if (!res.ok) throw new Error('下载安装包失败 HTTP ' + res.status);
  const total = Number(res.headers.get('content-length')) || expectedSize || 0;
  const hash = crypto.createHash('sha256');
  const temp = target + '.part';
  const out = fs.createWriteStream(temp);
  let done = 0;
  let lastPct = -1;
  const reader = res.body.getReader();
  try {
    while (true) {
      const { done: finished, value } = await reader.read();
      if (finished) break;
      const buf = Buffer.from(value);
      hash.update(buf);
      out.write(buf);
      done += buf.length;
      const pct = total ? Math.floor(done * 100 / total) : 0;
      if (pct !== lastPct) {
        lastPct = pct;
        onProgress && onProgress({ type: 'update', phase: 'download', percent: pct, done, total });
      }
    }
  } finally {
    await new Promise((resolve) => out.end(resolve));
  }
  const actual = hash.digest('hex');
  if (expectedSha && actual.toLowerCase() !== String(expectedSha).toLowerCase()) {
    try { fs.unlinkSync(temp); } catch {}
    throw new Error('安装包校验失败，已停止安装');
  }
  try { fs.unlinkSync(target); } catch {}
  fs.renameSync(temp, target);
}

async function install(onProgress) {
  const found = await fetchManifest();
  const manifest = found.manifest;
  const win = manifest.windows || {};
  if (!win.url) throw new Error('更新清单缺少 Windows 安装包');
  const file = path.join(app.getPath('temp'), `yunshu-ssh-setup-${manifest.build || Date.now()}.exe`);
  await download(withSource(found.source, win.url), file, win.size, win.sha256, onProgress);
  const child = spawn(file, ['/S'], { detached: true, stdio: 'ignore', windowsHide: false });
  child.unref();
  setTimeout(() => app.quit(), 600);
  return { installing: true };
}

module.exports = { check, install, buildInfo };
