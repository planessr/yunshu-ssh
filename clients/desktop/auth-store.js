'use strict';
const fs = require('fs');
const path = require('path');

/**
 * 同步账号的本地凭证文件。和 Chromium 的 Local Storage 分开存放，
 * 避免客户端升级、缓存清理或站点数据重置后丢失登录态。
 */
function create(file) {
  function read() {
    try {
      const raw = fs.readFileSync(file, 'utf8');
      const data = JSON.parse(raw);
      if (!data || typeof data !== 'object' || !data.token) return null;
      return {
        token: String(data.token || ''),
        username: String(data.username || ''),
        url: String(data.url || ''),
        deviceId: String(data.deviceId || '')
      };
    } catch {
      return null;
    }
  }

  function write(input) {
    const data = {
      token: String((input && input.token) || ''),
      username: String((input && input.username) || ''),
      url: String((input && input.url) || ''),
      deviceId: String((input && input.deviceId) || '')
    };
    if (!data.token) return clear();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const json = JSON.stringify(data);
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, json, { mode: 0o600 });
    try {
      fs.renameSync(tmp, file);
    } catch {
      fs.writeFileSync(file, json, { mode: 0o600 });
      try { fs.unlinkSync(tmp); } catch {}
    }
  }

  function clear() {
    try { fs.unlinkSync(file); } catch {}
    try { fs.unlinkSync(file + '.tmp'); } catch {}
  }

  return { read, write, clear };
}

module.exports = { create };
