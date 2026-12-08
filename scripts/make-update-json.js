const fs = require('fs');
const crypto = require('crypto');

const version = process.env.VERSION || '1.1.0';
const run = Number(process.env.RUN || 0);
const repo = process.env.REPO || 'planessr/yunshu-ssh';
const tag = process.env.TAG || ('v' + version);
const base = `https://github.com/${repo}/releases/download/${tag}`;

function info(name) {
  const data = fs.readFileSync(name);
  return {
    url: `${base}/${encodeURIComponent(name)}?v=${run}`,
    size: data.length,
    sha256: crypto.createHash('sha256').update(data).digest('hex'),
  };
}

const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
const notes = (process.env.NOTES || '').trim();
let history = [];
try {
  const oldPath = process.env.OLD_MANIFEST || '';
  if (oldPath && fs.existsSync(oldPath)) {
    const old = JSON.parse(fs.readFileSync(oldPath, 'utf8'));
    if (Array.isArray(old.history)) history = old.history;
    else if (old.build && old.notes && String(old.notes).trim()) {
      history = [{ version: old.version || version, build: old.build, notes: old.notes, publishedAt: old.publishedAt || '' }];
    }
  }
} catch (e) {
  console.warn('读取旧更新清单失败，历史更新从本次开始记录：', e.message);
}
history = history
  .filter((x) => x && Number(x.build) && String(x.notes || '').trim() && Number(x.build) !== run)
  .slice(0, 5);
const current = { version, build: run, notes, publishedAt: now };
const fullHistory = [current, ...history].slice(0, 6);

const manifest = {
  version,
  build: run,
  notes,
  history: fullHistory,
  publishedAt: now,
  android: Object.assign({ versionCode: run }, info(`yunshu-ssh-${version}.apk`)),
  windows: Object.assign({ build: run }, info(`yunshu-ssh-setup-${version}.exe`)),
};

fs.writeFileSync('update.json', JSON.stringify(manifest, null, 2) + '\n');
console.log('update.json', manifest);
