const { contextBridge, ipcRenderer } = require('electron');

const versionArg = process.argv.find((a) => a.startsWith('--app-version=')) || '';
const appVersion = versionArg.split('=')[1] || '';

const onEvent = (cb) => {
  const handler = (_e, payload) => cb(payload);
  ipcRenderer.on('ssh:event', handler);
  return () => ipcRenderer.off('ssh:event', handler);
};

contextBridge.exposeInMainWorld('yunshu', {
  platform: 'desktop',
  os: process.platform,
  appVersion,
  capabilities: { sftp: true, downloads: true, persistent: true },

  connect: (opts) => ipcRenderer.invoke('ssh:connect', opts),
  answerHostKey: (id, accept) => ipcRenderer.invoke('ssh:hostkey', { id, accept }),
  hostKeysList: () => ipcRenderer.invoke('hostkeys:list'),
  hostKeyDelete: (id) => ipcRenderer.invoke('hostkeys:delete', id),
  hostKeyClear: () => ipcRenderer.invoke('hostkeys:clear'),
  testConnection: (host) => ipcRenderer.invoke('ssh:test', host),
  localStart: (sid) => ipcRenderer.invoke('local:start', { sid }),
  localWrite: (sid, data) => ipcRenderer.send('local:write', { sid, data }),
  localResize: (sid, cols, rows) => ipcRenderer.send('local:resize', { sid, cols, rows }),
  localClose: (sid) => ipcRenderer.send('local:close', { sid }),
  write: (sid, data) => ipcRenderer.send('ssh:write', { sid, data }),
  resize: (sid, cols, rows) => ipcRenderer.send('ssh:resize', { sid, cols, rows }),
  close: (sid) => ipcRenderer.send('ssh:close', { sid }),
  onEvent,

  setSelection: () => {},
  clipboardRead: () => ipcRenderer.invoke('clipboard:read'),
  clipboardWrite: (text) => ipcRenderer.invoke('clipboard:write', text),
  showTerminalMenu: (opts) => ipcRenderer.invoke('terminal:menu', opts),
  onTerminalAction: (cb) => {
    const handler = (_e, action) => cb(action);
    ipcRenderer.on('terminal:action', handler);
    return () => ipcRenderer.off('terminal:action', handler);
  },

  sftp: {
    list: (host, dir) => ipcRenderer.invoke('sftp:list', { host, dir }),
    readText: (host, remote, max) => ipcRenderer.invoke('sftp:read-text', { host, remote, max }),
    writeText: (host, remote, text) => ipcRenderer.invoke('sftp:write-text', { host, remote, text }),
    mkdir: (host, remote) => ipcRenderer.invoke('sftp:mkdir', { host, remote }),
    rename: (host, from, to) => ipcRenderer.invoke('sftp:rename', { host, from, to }),
    remove: (host, remote, isDir) => ipcRenderer.invoke('sftp:remove', { host, remote, isDir }),
    writeChunk: (host, remote, base64, offset, done) => ipcRenderer.invoke('sftp:write-chunk', { host, remote, base64, offset, done }),
    download: (host, remote, name) => ipcRenderer.invoke('sftp:download', { host, remote, name })
  },

  syncRequest: (opts) => ipcRenderer.invoke('sync:request', opts),
  desktopAuth: {
    readSync: () => ipcRenderer.sendSync('auth:read'),
    write: (data) => ipcRenderer.invoke('auth:write', data),
    clear: () => ipcRenderer.invoke('auth:clear')
  },
  exportBackup: (json) => ipcRenderer.invoke('backup:export', json),
  importBackup: () => ipcRenderer.invoke('backup:import'),

  updateCheck: () => ipcRenderer.invoke('update:check'),
  updateInstall: () => ipcRenderer.invoke('update:install')
});
