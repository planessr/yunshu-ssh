const { app, BrowserWindow, ipcMain, dialog, clipboard, Menu, shell } = require('electron');
const transportCrypto = require('./transport-crypto');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const ssh = require('./ssh');
const sftp = require('./sftp');
const hostkeys = require('./hostkeys');
const updater = require('./updater');
const authStore = require('./auth-store');

const VERSION = require('./package.json').version;
let win = null;

// 应用显示名从“云枢 SSH”改为“云枢”后，迁移旧版本本地数据，避免主机、密钥和设置丢失
function prepareUserData() {
  try {
    const base = app.getPath('appData');
    const oldDir = path.join(base, '云枢 SSH');
    const newDir = path.join(base, '云枢');
    if (fs.existsSync(oldDir) && !fs.existsSync(newDir)) {
      try { fs.renameSync(oldDir, newDir); }
      catch { try { fs.cpSync(oldDir, newDir, { recursive: true }); } catch {} }
    }
    if (fs.existsSync(newDir)) app.setPath('userData', newDir);
    else if (fs.existsSync(oldDir)) app.setPath('userData', oldDir);
  } catch {}
}
prepareUserData();
const desktopAuth = authStore.create(path.join(app.getPath('userData'), 'account-session.json'));

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 560,
    backgroundColor: '#070a0e',
    title: '云枢',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      additionalArguments: ['--app-version=' + VERSION]
    }
  });

  const localUi = path.join(__dirname, 'renderer', 'ui', 'index.html');
  const sharedUi = path.join(__dirname, '..', 'shared', 'ui', 'index.html');
  win.loadFile(fs.existsSync(localUi) ? localUi : sharedUi);
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
  win.on('closed', () => { win = null; });

  // 仅用于自动化截图验证：YUNSHU_SHOT=/path/to.png
  if (process.env.YUNSHU_SHOT) {
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          const img = await win.webContents.capturePage();
          fs.writeFileSync(process.env.YUNSHU_SHOT, img.toPNG());
        } catch (e) { console.error(e); }
        app.quit();
      }, 2200);
    });
  }
}

function emit(event) {
  if (win && !win.isDestroyed()) win.webContents.send('ssh:event', event);
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{
      label: '云枢',
      submenu: [
        { role: 'about', label: '关于云枢' },
        { type: 'separator' },
        { role: 'hide', label: '隐藏云枢' },
        { role: 'hideOthers', label: '隐藏其他' },
        { role: 'unhide', label: '显示全部' },
        { type: 'separator' },
        { role: 'quit', label: '退出云枢' }
      ]
    }] : []),
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' }, { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切', registerAccelerator: false },
        { role: 'copy', label: '复制', registerAccelerator: false },
        { role: 'paste', label: '粘贴', registerAccelerator: false },
        { role: 'selectAll', label: '全选', registerAccelerator: false }
      ]
    },
    {
      label: '视图',
      submenu: [{ role: 'reload', label: '重新加载' }, { role: 'toggleDevTools', label: '开发者工具' },
        { type: 'separator' }, { role: 'resetZoom', label: '实际大小' }, { role: 'zoomIn', label: '放大' }, { role: 'zoomOut', label: '缩小' },
        { type: 'separator' }, { role: 'togglefullscreen', label: '全屏' }]
    }
  ]));

  hostkeys.init(path.join(app.getPath('userData'), 'known-hosts.json'));
  hostkeys.setEmitter(emit);
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', () => { try { sftp.disposeAll(); } catch {} });

/* ----------------------------- IPC ----------------------------- */
ipcMain.handle('app:info', () => ({ version: VERSION, platform: process.platform, build: updater.buildInfo().build || 0 }));
ipcMain.on('auth:read', (e) => { e.returnValue = desktopAuth.read(); });
ipcMain.handle('auth:write', (e, data) => { desktopAuth.write(data || {}); return { ok: true }; });
ipcMain.handle('auth:clear', () => { desktopAuth.clear(); return { ok: true }; });
ipcMain.handle('update:check', () => updater.check());
ipcMain.handle('update:install', async () => updater.install((p) => emit(p)));

ipcMain.handle('ssh:connect', (e, opts) => {
  const sid = ssh.startSession(opts, emit);
  return { sid };
});
ipcMain.on('ssh:write', (e, { sid, data }) => ssh.write(sid, data));
ipcMain.on('ssh:resize', (e, { sid, cols, rows }) => ssh.resize(sid, cols, rows));
ipcMain.on('ssh:close', (e, { sid }) => ssh.close(sid));
ipcMain.handle('ssh:test', (e, host) => ssh.testConnection(host));
ipcMain.handle('ssh:hostkey', (e, { id, accept }) => hostkeys.answer(id, !!accept));
ipcMain.handle('hostkeys:list', () => hostkeys.list());
ipcMain.handle('hostkeys:delete', (e, id) => hostkeys.remove(String(id || '')));
ipcMain.handle('hostkeys:clear', () => hostkeys.clear());

/* 本地终端：Windows 用 PowerShell，其它平台用 $SHELL */
const localSessions = new Map();
ipcMain.handle('local:start', (e, { sid }) => {
  const isWin = process.platform === 'win32';
  const shellPath = isWin ? 'powershell.exe' : (process.env.SHELL || '/bin/bash');
  const shellArgs = isWin ? ['-NoLogo'] : ['-i'];
  const child = spawn(shellPath, shellArgs, {
    cwd: os.homedir(),
    env: { ...process.env, TERM: 'xterm-256color' },
    windowsHide: true
  });
  localSessions.set(sid, child);
  const push = (data) => emit({ type: 'data', sid, data: String(data) });
  child.stdout.on('data', push);
  child.stderr.on('data', push);
  child.on('error', (err) => emit({ type: 'status', sid, status: 'error', message: '本地终端启动失败：' + err.message }));
  child.on('close', () => {
    localSessions.delete(sid);
    emit({ type: 'status', sid, status: 'closed' });
  });
  emit({ type: 'status', sid, status: 'connected', latency: 0 });
  return { sid };
});
ipcMain.on('local:write', (e, { sid, data }) => {
  const child = localSessions.get(sid);
  if (child && child.stdin.writable) child.stdin.write(data);
});
ipcMain.on('local:resize', () => {});
ipcMain.on('local:close', (e, { sid }) => {
  const child = localSessions.get(sid);
  if (child) { try { child.kill(); } catch {} }
  localSessions.delete(sid);
});

ipcMain.handle('sftp:list', (e, { host, dir }) => sftp.list(host, dir));
ipcMain.handle('sftp:read-text', (e, { host, remote, max }) => sftp.readText(host, remote, max));
ipcMain.handle('sftp:write-text', (e, { host, remote, text }) => sftp.writeText(host, remote, text));
ipcMain.handle('sftp:mkdir', (e, { host, remote }) => sftp.mkdir(host, remote));
ipcMain.handle('sftp:rename', (e, { host, from, to }) => sftp.rename(host, from, to));
ipcMain.handle('sftp:remove', (e, { host, remote, isDir }) => sftp.remove(host, remote, isDir));
ipcMain.handle('sftp:write-chunk', (e, { host, remote, base64, offset, done }) => sftp.writeChunk(host, remote, base64, offset, done));
ipcMain.handle('sftp:download', async (e, { host, remote, name }) => {
  const dir = app.getPath('downloads');
  return sftp.download(host, remote, name, dir);
});

ipcMain.handle('sync:request', async (e, { url, method, path: p, token, body }) => {
  try {
    return await transportCrypto.request(String(url || '').replace(/\/+$/, ''), p, method || 'GET', body, token);
  } catch (err) {
    return { status: 0, data: { error: '无法连接同步服务：' + (err.message || err) } };
  }
});

ipcMain.handle('clipboard:read', () => clipboard.readText());
ipcMain.handle('clipboard:write', (e, text) => { clipboard.writeText(String(text || '')); });

ipcMain.handle('terminal:menu', (e, opts = {}) => {
  const target = BrowserWindow.fromWebContents(e.sender);
  const menu = Menu.buildFromTemplate([
    { label: '复制', enabled: !!opts.hasSelection, click: () => e.sender.send('terminal:action', 'copy') },
    { label: '粘贴', click: () => e.sender.send('terminal:action', 'paste') },
    { type: 'separator' },
    { label: '全选', click: () => e.sender.send('terminal:action', 'selectAll') }
  ]);
  menu.popup({ window: target });
});

ipcMain.handle('backup:export', async (e, json) => {
  const stamp = new Date().toISOString().slice(0, 10);
  const r = await dialog.showSaveDialog(win, {
    title: '导出备份',
    defaultPath: path.join(app.getPath('documents'), `yunshu-ssh-backup-${stamp}.json`),
    filters: [{ name: 'JSON', extensions: ['json'] }]
  });
  if (r.canceled || !r.filePath) return { canceled: true };
  fs.writeFileSync(r.filePath, json, 'utf8');
  return { path: r.filePath };
});

ipcMain.handle('backup:import', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: '导入备份',
    properties: ['openFile'],
    filters: [{ name: 'JSON', extensions: ['json'] }]
  });
  if (r.canceled || !r.filePaths[0]) return null;
  return fs.readFileSync(r.filePaths[0], 'utf8');
});
