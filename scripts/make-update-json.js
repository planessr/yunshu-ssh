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

const manifest = {
  version,
  build: run,
  notes: (process.env.NOTES || '').trim(),
  publishedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
  android: Object.assign({ versionCode: run }, info(`yunshu-ssh-${version}.apk`)),
  windows: Object.assign({ build: run }, info(`yunshu-ssh-setup-${version}.exe`)),
};

fs.writeFileSync('update.json', JSON.stringify(manifest, null, 2) + '\n');
console.log('update.json', manifest);
