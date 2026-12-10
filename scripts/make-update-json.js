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
let commit = String(process.env.COMMIT || '').trim();
let commitMessage = String(process.env.COMMIT_MSG || '').trim();
if (!commit || !commitMessage) {
  try {
    const git = require('child_process').execSync;
    if (!commit) commit = String(git('git rev-parse --short=7 HEAD', { encoding: 'utf8' })).trim();
    if (!commitMessage) commitMessage = String(git('git log -1 --pretty=%s', { encoding: 'utf8' })).trim();
  } catch (e) {
    console.warn('读取当前提交信息失败：', e.message);
  }
}
const notes = ((process.env.NOTES || '').trim() || commitMessage).replace(/^##\s*更新内容\s*\n+/, '').trim();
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
try {
  const seedPath = require('path').join(__dirname, 'update-history-seed.json');
  if (fs.existsSync(seedPath)) {
    const seed = JSON.parse(fs.readFileSync(seedPath, 'utf8'));
    if (Array.isArray(seed)) history = history.concat(seed).filter((x) => Number(x && x.build) >= 60);
  }
} catch (e) {
  console.warn('读取历史更新种子失败：', e.message);
}

const seen = new Set();
history = history
  .filter((x) => x && Number(x.build) && x.commit && String(x.notes || '').trim() && Number(x.build) !== run)
  .filter((x) => { const b = Number(x.build); if (seen.has(b)) return false; seen.add(b); return true; })
  .slice(0, 5);
const current = { version, build: run, commit, commitMessage, notes, publishedAt: now };
const fullHistory = [current, ...history].slice(0, 6);

const manifest = {
  version,
  build: run,
  commit,
  commitMessage,
  notes,
  history: fullHistory,
  publishedAt: now,
  android: Object.assign({ versionCode: run }, info(`yunshu-ssh-${version}.apk`)),
  windows: Object.assign({ build: run }, info(`yunshu-ssh-setup-${version}.exe`)),
  macos: Object.assign({ build: run, arch: 'universal' }, info(`yunshu-ssh-${version}-mac-universal.dmg`)),
};

fs.writeFileSync('update.json', JSON.stringify(manifest, null, 2) + '\n');
console.log('update.json', manifest);
