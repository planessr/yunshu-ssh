const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const RELEASE_API = 'https://api.github.com/repos/planessr/yunshu-ssh/releases/tags/v1.1.0';

function buildInfo() {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, 'build-info.json'), 'utf8'));
  } catch {
    return { version: require('./package.json').version, build: 0 };
  }
}

async function getJson(url, accept) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'YunshuSSH-Windows/1.1.0',
      Accept: accept || 'application/json'
    }
  });
  if (!res.ok) throw new Error('检查更新失败 HTTP ' + res.status);
  return res.json();
}

async function fetchManifest() {
  const release = await getJson(RELEASE_API, 'application/vnd.github+json');
  const assets = (release && release.assets) || [];
  const asset = assets.find((a) => a.name === 'update.json');
  if (!asset || !asset.browser_download_url) throw new Error('Release 里没有 update.json，暂时无法检查更新');
  let url = asset.browser_download_url;
  if (asset.updated_at) url += '?t=' + encodeURIComponent(asset.updated_at);
  return getJson(url);
}

async function check() {
  const manifest = await fetchManifest();
  const current = buildInfo();
  const remoteBuild = Number(manifest.build || 0);
  return {
    available: remoteBuild > Number(current.build || 0),
    currentBuild: Number(current.build || 0),
    build: remoteBuild,
    version: manifest.version || '',
    notes: manifest.notes || '',
    size: manifest.windows && manifest.windows.size || 0,
    publishedAt: manifest.publishedAt || ''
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
  const manifest = await fetchManifest();
  const win = manifest.windows || {};
  if (!win.url) throw new Error('更新清单缺少 Windows 安装包');
  const file = path.join(app.getPath('temp'), `yunshu-ssh-setup-${manifest.build || Date.now()}.exe`);
  await download(win.url, file, win.size, win.sha256, onProgress);
  const child = spawn(file, ['/S'], { detached: true, stdio: 'ignore', windowsHide: false });
  child.unref();
  setTimeout(() => app.quit(), 600);
  return { installing: true };
}

module.exports = { check, install, buildInfo };
