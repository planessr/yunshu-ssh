#!/usr/bin/env node
/* 把当前发布提交的短哈希写入客户端与后台，构建产物运行时读取 */
const fs = require('fs');
const path = require('path');
const cp = require('child_process');

const root = path.resolve(__dirname, '..');
let sha = String(process.env.GITHUB_SHA || process.env.YUNSHU_RELEASE_COMMIT || '').trim();
if (!sha) {
  try { sha = cp.execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(); } catch {}
}
sha = (sha || 'dev').slice(0, 7);

const config = path.join(root, 'clients/shared/ui/config.js');
if (fs.existsSync(config)) {
  const text = fs.readFileSync(config, 'utf8');
  const next = text.replace(/release:\s*'[^']*'/, `release: '${sha}'`);
  fs.writeFileSync(config, next);
}

const version = path.join(root, 'server/public/version.json');
fs.writeFileSync(version, JSON.stringify({ commit: sha }, null, 2) + '\n');
console.log('release commit:', sha);
