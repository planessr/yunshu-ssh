/* 打包前把共用界面拷进 desktop/renderer/ui，保证 asar 内含完整资源 */
const fs = require('fs');
const path = require('path');
const src = path.join(__dirname, '..', '..', 'shared', 'ui');
const dest = path.join(__dirname, '..', 'renderer', 'ui');
fs.rmSync(path.join(__dirname, '..', 'renderer'), { recursive: true, force: true });
fs.mkdirSync(dest, { recursive: true });
for (const f of fs.readdirSync(src)) {
  fs.copyFileSync(path.join(src, f), path.join(dest, f));
}
console.log('ui copied to renderer/ui:', fs.readdirSync(dest).length, 'files');
