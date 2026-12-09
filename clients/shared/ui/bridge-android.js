/* 安卓原生桥接：把 AndroidSsh (Java/JSch) 适配成与桌面端一致的 window.yunshu 接口 */
(function () {
  if (!window.AndroidSsh) return;

  const listeners = [];
  const pending = new Map();
  let seq = 0;

  window.__yunshuEmit = function (json) {
    let ev;
    try { ev = JSON.parse(json); } catch (e) { return; }
    if (ev && ev.type === 'res') {
      const p = pending.get(ev.reqId);
      if (!p) return;
      pending.delete(ev.reqId);
      clearTimeout(p.timer);
      if (ev.ok) p.resolve(ev.data === undefined ? null : ev.data);
      else p.reject(new Error(ev.error || '操作失败'));
      return;
    }
    for (const fn of listeners) { try { fn(ev); } catch (e) {} }
  };

  function call(action, payload, timeout) {
    return new Promise((resolve, reject) => {
      const reqId = 'q' + (++seq);
      const timer = setTimeout(() => {
        if (pending.has(reqId)) { pending.delete(reqId); reject(new Error('操作超时')); }
      }, timeout || 45000);
      pending.set(reqId, { resolve, reject, timer });
      try { window.AndroidSsh.call(action, JSON.stringify(Object.assign({}, payload, { reqId }))); }
      catch (e) { pending.delete(reqId); clearTimeout(timer); reject(e); }
    });
  }

  function send(action, payload) {
    try { window.AndroidSsh.call(action, JSON.stringify(payload)); } catch (e) {}
  }

  window.yunshu = {
    platform: 'android',
    appVersion: '1.1.0',
    capabilities: { sftp: true, downloads: true, persistent: true },

    connect: (opts) => call('connect', opts, 60000),
    answerHostKey: (id, accept) => { send('hostkey.answer', { id, accept }); return Promise.resolve(); },
    hostKeysList: () => call('hostkeys.list', {}, 30000),
    hostKeyDelete: (id) => call('hostkeys.delete', { id }, 30000),
    hostKeyClear: () => call('hostkeys.clear', {}, 30000),
    testConnection: (host) => call('test', { host }, 60000),
    write: (sid, data) => send('write', { sid, data }),
    resize: (sid, cols, rows) => send('resize', { sid, cols, rows }),
    close: (sid) => send('close', { sid }),
    onEvent: (cb) => { listeners.push(cb); return () => {}; },

    setSelection: () => {},
    clipboardRead: () => call('clipboard.read', {}, 15000),
    clipboardWrite: (text) => call('clipboard.write', { text: String(text == null ? '' : text) }, 15000),

    sftp: {
      list: (host, dir) => call('sftp.list', { host, dir }),
      readText: (host, remote, max) => call('sftp.readText', { host, remote, max }, 60000),
      writeText: (host, remote, text) => call('sftp.writeText', { host, remote, text }, 60000),
      mkdir: (host, remote) => call('sftp.mkdir', { host, remote }),
      rename: (host, from, to) => call('sftp.rename', { host, from, to }),
      remove: (host, remote, isDir) => call('sftp.remove', { host, remote, isDir }),
      writeChunk: (host, remote, base64, offset, done) => call('sftp.writeChunk', { host, remote, base64, offset, done }, 90000),
      download: (host, remote, name) => call('sftp.download', { host, remote, name }, 180000)
    },

    syncRequest: (opts) => call('sync', opts, 30000),
    exportBackup: () => call('backup.export', {}).then((r) => r).catch(() => ({ canceled: true })),
    importBackup: () => call('backup.import', {}).catch(() => null),

    updateCheck: () => call('update.check', {}, 60000),
    updateInstall: () => call('update.install', {}, 180000)
  };
})();
