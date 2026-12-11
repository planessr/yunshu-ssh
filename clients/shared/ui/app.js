/* 云枢客户端 —— Windows(Electron) / Android(Capacitor) 共用界面层 */
(() => {
'use strict';

const native = window.yunshu || null;
const desktopShell = !!(native && native.platform === 'desktop');
const isMacDesktop = desktopShell && native.os === 'darwin';
const desktopNavMode = false;
const $ = (s) => document.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const KEY = 'yunshu.client.v1';
/** 打包时写死官方同步地址，用户看不到也可不改 */
const BUILTIN_SYNC_URL = String((window.YUNSHU_CONFIG || {}).syncUrl || '').replace(/\/+$/, '');
const RELEASE_COMMIT = String((window.YUNSHU_CONFIG || {}).release || 'dev');
const SHOW_SERVER_FIELD = !BUILTIN_SYNC_URL || !!(window.YUNSHU_CONFIG || {}).showServerField;
const OFFICIAL_SERVER = !!BUILTIN_SYNC_URL && !SHOW_SERVER_FIELD;
const OFFICIAL_HOST = BUILTIN_SYNC_URL.replace(/^https?:\/\//i, '').split('/')[0];

/** 同步提示里不出现服务地址 */
function scrubServerText(value) {
  let text = String(value == null ? '' : value);
  if (BUILTIN_SYNC_URL) text = text.split(BUILTIN_SYNC_URL).join('同步服务');
  if (OFFICIAL_HOST) text = text.split(OFFICIAL_HOST).join('同步服务');
  return text.replace(/https?:\/\/[^\s，。；'"<>）)]+/gi, '同步服务');
}

function syncErrorMessage(err) {
  const raw = String((err && err.message) || '');
  if ((OFFICIAL_HOST && raw.includes(OFFICIAL_HOST)) || /https?:\/\//i.test(raw) ||
      /无法连接同步服务|Failed to fetch|fetch failed|ECONN|ENOTFOUND|ETIMEDOUT|NetworkError/i.test(raw)) {
    return '无法连接同步服务，请检查网络后重试';
  }
  return scrubServerText(raw) || '无法连接同步服务';
}

async function syncNativeRequest(payload) {
  let res;
  try { res = await native.syncRequest(payload); }
  catch (err) { throw new Error(syncErrorMessage(err)); }
  if (res && res.status === 0) throw new Error('无法连接同步服务，请检查网络后重试');
  return res;
}

function serverLabel(url) {
  return OFFICIAL_SERVER ? '官方同步服务' : (url || '未配置');
}

if (!native) {
  document.body.innerHTML = '<div style="height:100%;display:grid;place-items:center;color:#7d8b99;font:14px sans-serif;text-align:center;line-height:2">' +
    '这是云枢客户端界面。<br>请使用 Windows 客户端或安卓 App 打开。</div>';
  return;
}
if (desktopShell) document.body.classList.add('desktop-shell');

/* ------------------------------ 状态 ------------------------------ */
/** 快捷键栏默认显示：常用编辑键 + 方向键 + 常用组合键 + 文件操作 */
const DEFAULT_KEYBAR_KEYS = [
  0, 1, 12, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11,
  13, 14, 15, 16, 17,
  18, 19, 20, 21, 22, 23, 24, 25, 26, 27,
  30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51,
  52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71
];
const DEFAULTS = () => ({
  hosts: [], deletedHosts: [], history: [], transfers: [], snippets: [], deletedPacks: [], keys: [], deletedKeys: [], sideView: 'hosts', recent: {}, recentHidden: {},
  deviceId: 'dev-' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36),
  settings: {
    fontSize: 10, theme: 'classic', textColor: '', cursorStyle: 'block', scrollback: 1000,
    heartbeat: 30, backgroundRefresh: true, autoUpdate: true, keybarKeys: [...DEFAULT_KEYBAR_KEYS],
    sync: { url: '', token: '', username: '', lastSyncAt: '', serverUpdatedAt: '' }
  }
});

let historyNeedsSave = false;
let state = load();

/* 清理粘贴/终端控制序列，避免把 ESC[200~、ESC[201~ 等标记记进命令历史 */
function stripTerminalControls(value) {
  return String(value == null ? '' : value)
    .replace(/\x1b\[20[01]~/g, '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b[()][A-Za-z0-9]/g, '')
    .replace(/\[20[01]~/g, '');
}

function sanitizeCommandText(value) {
  return stripTerminalControls(value)
    .replace(/\r\n?/g, '\n')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .trim();
}

function load() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (!raw) return DEFAULTS();
    const d = DEFAULTS();
    const out = {
      ...d, ...raw,
      settings: { ...d.settings, ...(raw.settings || {}), sync: { ...d.settings.sync, ...((raw.settings||{}).sync||{}) } }
    };
    if (OFFICIAL_SERVER) out.settings.sync.url = '';
    if (!out.settings.keybarV3) {
      const oldKeys = Array.isArray(raw.settings && raw.settings.keybarKeys) ? raw.settings.keybarKeys : null;
      const isOldDefault = oldKeys && oldKeys.length === 12 && oldKeys.every((v, i) => Number(v) === i);
      if (!oldKeys || isOldDefault) out.settings.keybarKeys = [...DEFAULT_KEYBAR_KEYS];
      out.settings.keybarV3 = true;
    }
    if (!out.settings.fontScaleV2) {
      const oldFS = [12, 13, 14, 15, 16];
      const newFS = [9, 10, 11, 12, 13];
      const idx = oldFS.indexOf(Number(out.settings.fontSize));
      out.settings.fontSize = idx >= 0 ? newFS[idx] : Math.max(9, Math.min(13, Number(out.settings.fontSize) || 10));
      out.settings.fontScaleV2 = true;
    }
    out.snippets = normalizePacks(out.snippets);
    if (!Array.isArray(out.deletedPacks)) out.deletedPacks = [];
    out.keys = Array.isArray(out.keys) ? out.keys : [];
    out.deletedKeys = Array.isArray(out.deletedKeys) ? out.deletedKeys : [];
    out.recent = out.recent && typeof out.recent === 'object' && !Array.isArray(out.recent) ? out.recent : {};
    out.recentHidden = out.recentHidden && typeof out.recentHidden === 'object' && !Array.isArray(out.recentHidden) ? out.recentHidden : {};
    if (!['hosts', 'packs', 'keys', 'hostkeys'].includes(out.sideView)) out.sideView = 'hosts';
    if (!Array.isArray(out.history)) out.history = [];
    out.history = out.history.map((h) => {
      if (!h || typeof h !== 'object') return h;
      const command = sanitizeCommandText(h.command);
      if (command !== String(h.command == null ? '' : h.command)) historyNeedsSave = true;
      return { ...h, command };
    });
    return out;
  } catch { return DEFAULTS(); }
}
let persistTimer = null;
function persist(immediate) {
  clearTimeout(persistTimer);
  const write = () => localStorage.setItem(KEY, JSON.stringify(state));
  if (immediate) write(); else persistTimer = setTimeout(write, 300);
}

/** 桌面端登录凭证单独存一份，避免缓存清理或升级后只剩 localStorage 时丢失登录态 */
function desktopAuthBridge() {
  return (desktopShell && native && native.desktopAuth && typeof native.desktopAuth.readSync === 'function')
    ? native.desktopAuth : null;
}
function rememberDesktopAuth() {
  const bridge = desktopAuthBridge();
  const cfg = state.settings.sync || {};
  if (!bridge || !cfg.token) return;
  try {
    Promise.resolve(bridge.write({
      token: cfg.token,
      username: cfg.username || '',
      url: BUILTIN_SYNC_URL || cfg.url || '',
      deviceId: state.deviceId
    })).catch(() => {});
  } catch {}
}
function forgetDesktopAuth() {
  const bridge = desktopAuthBridge();
  if (!bridge) return;
  try { Promise.resolve(bridge.clear()).catch(() => {}); } catch {}
}
function restoreDesktopAuth() {
  const bridge = desktopAuthBridge();
  if (!bridge) return false;
  let saved = null;
  try { saved = bridge.readSync(); } catch { return false; }
  if (!saved || !saved.token) return false;
  const cfg = state.settings.sync;
  if (!cfg.token) {
    cfg.token = String(saved.token || '');
    cfg.username = cfg.username || String(saved.username || '');
    if (SHOW_SERVER_FIELD && saved.url) cfg.url = String(saved.url || '');
    if (saved.deviceId) state.deviceId = String(saved.deviceId);
    persist(true);
    return true;
  }
  return false;
}
restoreDesktopAuth();
if (historyNeedsSave) persist(true);
const uid = () => 'h_' + Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);
const nowIso = () => new Date().toISOString();
const hexToRgba = (hex, alpha = 1) => {
  const h = String(hex || '#3ddc97').replace('#', '');
  const v = h.length === 3 ? h.split('').map((x) => x + x).join('') : h;
  const n = parseInt(v, 16);
  if (Number.isNaN(n)) return `rgba(61,220,151,${alpha})`;
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
};
const isLightColor = (hex) => {
  const h = String(hex || '#000000').replace('#', '');
  const v = h.length === 3 ? h.split('').map((x) => x + x).join('') : h;
  const n = parseInt(v, 16);
  if (Number.isNaN(n)) return false;
  return ((n >> 16) & 255) * 0.299 + ((n >> 8) & 255) * 0.587 + (n & 255) * 0.114 > 150;
};
const TERM_THEMES = {
  classic: { label: '经典黑绿', bg: '#05080b', fg: '#d7e2ea', cursor: '#3ddc97', selection: '#1f3a2e', bars: ['#3ddc97','#58a6ff','#e3b341','#ff7b72'] },
  abyss: {
    label: '深黑墨绿', bg: '#000302', fg: '#35c98c', cursor: '#00ff9c', selection: '#06251b',
    bars: ['#35c98c','#1f7a5a','#0f4a36','#a7e3c6'],
    ansi: {
      black: '#03120c', red: '#2f8f6c', green: '#35c98c', yellow: '#7fd6a2',
      blue: '#2c9c78', magenta: '#4fbf9a', cyan: '#58d6b8', white: '#b8e6ce',
      brightBlack: '#1b3b2e', brightRed: '#4fbf95', brightGreen: '#63e6b2', brightYellow: '#a7e3c6',
      brightBlue: '#4fd1a5', brightMagenta: '#7fe0bd', brightCyan: '#8af0d5', brightWhite: '#d9f5e9'
    }
  },
  matrix: {
    label: '矩阵荧光', bg: '#000200', fg: '#2bff7a', cursor: '#b6ff3b', selection: '#03260e',
    bars: ['#2bff7a','#00c853','#0b6b34','#9dffbe'],
    ansi: {
      black: '#001a08', red: '#00a844', green: '#2bff7a', yellow: '#7dffab',
      blue: '#00d96a', magenta: '#4dff9a', cyan: '#66ffb0', white: '#c2ffd8',
      brightBlack: '#00521f', brightRed: '#3dff8c', brightGreen: '#62ffa1', brightYellow: '#b6ffc8',
      brightBlue: '#4dff9a', brightMagenta: '#8cffba', brightCyan: '#a6ffd0', brightWhite: '#e8fff0'
    }
  },
  pine: {
    label: '松针灰绿', bg: '#04100c', fg: '#a9c8b6', cursor: '#52d6a3', selection: '#123328',
    bars: ['#52d6a3','#86c6a0','#c6b87a','#7ba8b8'],
    ansi: {
      black: '#0a1712', red: '#c27b72', green: '#86c6a0', yellow: '#c6b87a',
      blue: '#7ba8b8', magenta: '#9c9ac2', cyan: '#80c6bc', white: '#cfe2d7',
      brightBlack: '#314a40', brightRed: '#d99a92', brightGreen: '#a9d8bd', brightYellow: '#ded29a',
      brightBlue: '#9cc1cf', brightMagenta: '#bab8d8', brightCyan: '#a3dbd2', brightWhite: '#f0faf5'
    }
  },
  moss: {
    label: '苔藓橄榄', bg: '#060b04', fg: '#c2d49a', cursor: '#9ee55b', selection: '#1c2c12',
    bars: ['#9ee55b','#6f8f4a','#c6b87a','#b39a9a'],
    ansi: {
      black: '#14180d', red: '#b8846a', green: '#a9c47a', yellow: '#cfc07a',
      blue: '#8aa88c', magenta: '#b39a9a', cyan: '#9cc4b0', white: '#dbe4c8',
      brightBlack: '#3b4632', brightRed: '#d0a085', brightGreen: '#c4dc95', brightYellow: '#e5d89a',
      brightBlue: '#aec4b0', brightMagenta: '#d1b8b8', brightCyan: '#bfe0cf', brightWhite: '#f2f7e6'
    }
  },
  midnight: { label: '深海蓝', bg: '#07101d', fg: '#d5e4f7', cursor: '#60a5fa', selection: '#17335a', bars: ['#60a5fa','#a78bfa','#34d399','#fbbf24'] },
  paper: { label: '纸张白', bg: '#f4f2ec', fg: '#30363b', cursor: '#167d5a', selection: '#cfe3d8', bars: ['#0f766e','#2563eb','#b45309','#dc2626'] },
  amber: { label: '琥珀', bg: '#120d06', fg: '#f0d8a8', cursor: '#f5b84d', selection: '#3a2a12', bars: ['#f5b84d','#fb923c','#f87171','#a3e635'] },
  ocean: { label: '青蓝', bg: '#04141a', fg: '#c9edf5', cursor: '#22d3ee', selection: '#0e3a45', bars: ['#22d3ee','#38bdf8','#818cf8','#f472b6'] }
};
const FS_LEVELS = [9, 10, 11, 12, 13];
const CURSOR_STYLES = [['block','方块'],['underline','下划线'],['bar','竖线']];
const SCROLLBACKS = [1000, 2000, 5000];
const HEARTBEATS = [15, 30, 60];
const TEXT_COLORS = [
  ['终端绿', '#3ddc97'], ['墨绿', '#35c98c'], ['荧光绿', '#2bff7a'],
  ['灰绿', '#a9c8b6'], ['青色', '#67e8f9'], ['琥珀', '#fbbf24'],
  ['粉色', '#f472b6'], ['天蓝', '#93c5fd'], ['冷白', '#d7e2ea']
];
function termTheme() {
  const t = TERM_THEMES[state.settings.theme] || TERM_THEMES.classic;
  const fg = state.settings.textColor || t.fg;
  return Object.assign({
    background: t.bg, foreground: fg, cursor: t.cursor, cursorAccent: t.bg,
    selectionBackground: t.selection,
    black: '#1f2933', red: '#f87171', green: '#4ade80', yellow: '#fbbf24',
    blue: '#60a5fa', magenta: '#c084fc', cyan: '#22d3ee', white: fg,
    brightBlack: '#6b7a89', brightRed: '#fca5a5', brightGreen: '#86efac',
    brightYellow: '#fde68a', brightBlue: '#93c5fd', brightMagenta: '#d8b4fe',
    brightCyan: '#67e8f9', brightWhite: '#ffffff'
  }, t.ansi || {}, { white: fg });
}
function currentKeybarKeys() {
  const raw = state.settings.keybarKeys;
  if (!Array.isArray(raw)) return KEYS.map((_, i) => i);
  const valid = raw.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n < KEYS.length);
  return valid.length ? [...new Set(valid)] : [...DEFAULT_KEYBAR_KEYS];
}

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtSize = (n) => {
  if (n == null || isNaN(n)) return '';
  const u = ['B', 'K', 'M', 'G', 'T']; let i = 0; n = Number(n);
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return (i === 0 ? n : n.toFixed(1)) + u[i];
};
const fmtTime = (t) => {
  if (!t) return '';
  const d = new Date(t);
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getMonth() + 1}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

/* ------------------------------ 通用的轻提示 / 弹窗 ------------------------------ */
function toast(msg, kind) {
  const el = document.createElement('div');
  el.className = 'toast' + (kind ? ' ' + kind : '');
  el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .2s'; setTimeout(() => el.remove(), 220); }, 2600);
}

let modalCloser = null;
function enhancePasswordFields(root) {
  if (!root) return;
  root.querySelectorAll('input[type="password"]').forEach((input) => {
    if (input.dataset.pwReady || !input.id) return;
    const wrap = document.createElement('div');
    wrap.className = 'pw-wrap';
    input.parentNode.insertBefore(wrap, input);
    wrap.appendChild(input);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pw-eye';
    btn.dataset.pwEye = input.id;
    btn.title = '显示密码';
    btn.setAttribute('aria-label', '显示密码');
    btn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path class="eye-open" d="M2.6 12s3.4-6 9.4-6 9.4 6 9.4 6-3.4 6-9.4 6S2.6 12 2.6 12Z"/><circle class="eye-pupil" cx="12" cy="12" r="2.7"/><path class="eye-closed" d="M3 12.6c2.9 2.9 6 4.3 9 4.3s6.1-1.4 9-4.3"/></svg>';
    wrap.appendChild(btn);
    input.dataset.pwReady = '1';
  });
}

let termActionClose = null;
function closeTermActionMenu() {
  if (termActionClose) { const fn = termActionClose; termActionClose = null; fn(); }
}
function showTermActionMenu(x, y, actions) {
  closeTermActionMenu();
  const layer = document.createElement('div');
  layer.className = 'term-action-layer';
  const mask = document.createElement('div');
  mask.className = 'term-action-mask';
  const menu = document.createElement('div');
  menu.className = 'term-action-menu';
  menu.innerHTML = '<div class="tam-title">终端操作</div>' + actions.map((a, i) =>
    `<button type="button" data-term-action="${i}">${a.icon || ''}<span>${esc(a.label)}</span></button>`
  ).join('');
  layer.append(mask, menu);
  document.body.appendChild(layer);
  const close = () => { layer.remove(); if (termActionClose === close) termActionClose = null; };
  termActionClose = close;
  mask.addEventListener('pointerdown', close);
  menu.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-term-action]');
    if (!btn) return;
    const act = actions[Number(btn.dataset.termAction)];
    close();
    if (act && act.run) act.run();
  });
 requestAnimationFrame(() => {
    const pad = 8;
    const w = menu.offsetWidth;
    const h = menu.offsetHeight;
    let left = Math.min(Math.max(pad, x - 20), window.innerWidth - w - pad);
    let top = y + 10;
    if (top + h > window.innerHeight - pad) top = y - h - 10;
    top = Math.max(pad, Math.min(top, window.innerHeight - h - pad));
    menu.style.left = left + 'px';
    menu.style.top = top + 'px';
  });
}

function openModal(html, onMount, className) {
  const box = $('#modalBox');
  box.className = 'modal' + (className ? ` ${className}` : '');
  box.innerHTML = html;
  enhancePasswordFields(box);
  $('#modalRoot').hidden = false;
  const close = () => { $('#modalRoot').hidden = true; $('#modalBox').innerHTML = ''; modalCloser = null; };
  modalCloser = close;
  $('#modalRoot .modal-mask').onclick = close;
  if (onMount) onMount(close);
  const first = $('#modalBox input, #modalBox textarea');
  if (first) setTimeout(() => first.focus(), 30);
  return close;
}
function closeModal() { if (modalCloser) modalCloser(); }

let desktopPage = null;
function hideDesktopPages() {
  ['settingsPage', 'accountPage', 'aboutPage'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.hidden = true;
  });
}
function openDesktopPage(page) {
  if (!desktopShell) return false;
  desktopPage = page;
  document.body.classList.remove('term-focus');
  hideDesktopPages();
  const el = document.getElementById(page + 'Page');
  if (!el) return false;
  if (page === 'settings') renderSettingsPage();
  if (page === 'about') renderAboutPage();
  if (page === 'account') { renderAccountPage(); refreshAccountPage(); }
  el.hidden = false;
  $('#welcome').hidden = true;
  $('#tabs').hidden = true;
  $('#statusbar').hidden = true;
  for (const t of tabs.values()) t.wrap.classList.add('hidden');
  closeAccountPopover();
  return true;
}
function closeDesktopPage() {
  hideDesktopPages();
  desktopPage = null;
  showHomeView('hosts');
}
function openAccountPopover() {
  if (!desktopShell) return;
  const p = $('#accountPopover');
  if (!p) return;
  renderAccountPopover();
  p.hidden = false;
  const anchor = $('#termAccount') || $('#btnAccount');
  if (!anchor) return;
  const r = anchor.getBoundingClientRect();
  const width = p.offsetWidth || 360;
  const height = p.offsetHeight || 420;
  let left = Math.max(12, r.left);
  if (left + width > window.innerWidth - 12) left = window.innerWidth - width - 12;
  let top = r.bottom + 10;
  if (top + height > window.innerHeight - 12) top = Math.max(12, r.top - height - 10);
  p.style.left = left + 'px';
  p.style.top = top + 'px';
  if (syncApi.usable()) refreshAccountPage();
}
function closeAccountPopover() {
  const p = $('#accountPopover');
  if (p) p.hidden = true;
}
function toggleAccountPopover() {
  const p = $('#accountPopover');
  if (!p) return;
  if (p.hidden) openAccountPopover(); else closeAccountPopover();
}
function renderAccountPopover() {
  if (!desktopShell) return;
  const cfg = state.settings.sync || {};
  const logged = !!cfg.token;
  const a = accountDisplayData();
  const name = $('#acpName'), email = $('#acpEmail'), plan = $('#acpPlan'), logout = $('#acpLogout');
  if (!name || !email || !plan) return;
  name.textContent = logged ? a.nickname : '未登录';
  email.textContent = logged ? a.email : '登录后同步主机、私钥与历史';
  const av = $('#acpAvatar');
  if (av) {
    av.innerHTML = logged && a.avatar
      ? `<img src="${esc(a.avatar)}" alt="头像" />`
      : '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8.2" r="4.6"/><path d="M4.2 20c.9-4.3 4-6.6 7.8-6.6s6.9 2.3 7.8 6.6"/></svg>';
  }
  plan.textContent = logged ? a.planLabel.toUpperCase() : '本地模式';
  plan.className = 'acp-plan ' + (logged ? (a.isPro ? 'pro' : 'free') : 'local');
  if (logout) logout.hidden = !logged;
  const acp = $('#acpAccount');
  if (acp) acp.title = logged ? '我的账户' : '登录云枢';
}

document.addEventListener('click', (e) => {
  const btn = e.target.closest('.pw-eye');
  if (!btn) return;
  e.preventDefault();
  const input = document.getElementById(btn.dataset.pwEye || '');
  if (!input) return;
  const show = input.type === 'password';
  input.type = show ? 'text' : 'password';
  btn.classList.toggle('on', show);
  btn.setAttribute('aria-pressed', show ? 'true' : 'false');
  const label = show ? '隐藏密码' : '显示密码';
  btn.title = label;
  btn.setAttribute('aria-label', label);
  btn.classList.remove('blink');
  void btn.offsetWidth;
  btn.classList.add('blink');
  setTimeout(() => btn.classList.remove('blink'), 280);
  try { input.focus({ preventScroll: true }); } catch {}
});

function confirmBox(title, text, okText) {
  return new Promise((resolve) => {
    openModal(`<h2>${esc(title)}</h2><div class="sub">${esc(text)}</div>
      <div class="modal-actions"><button class="ghost" id="mNo">取消</button><button class="primary" id="mYes">${esc(okText || '确定')}</button></div>`,
      (close) => {
        $('#mNo').onclick = () => { close(); resolve(false); };
        $('#mYes').onclick = () => { close(); resolve(true); };
      });
  });
}

function promptBox(title, label, value = '', placeholder = '') {
  return new Promise((resolve) => {
    openModal(`<h2>${esc(title)}</h2>
      <div class="field"><label>${esc(label)}</label><input id="pbVal" value="${esc(value)}" placeholder="${esc(placeholder)}"></div>
      <div class="modal-actions"><button class="ghost" id="pbNo">取消</button><button class="primary" id="pbYes">确定</button></div>`,
      (close) => {
        const val = () => $('#pbVal').value.trim();
        $('#pbNo').onclick = () => { close(); resolve(null); };
        $('#pbYes').onclick = () => { const v = val(); close(); resolve(v); };
        $('#pbVal').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); const v = val(); close(); resolve(v); } };
      });
  });
}

/* ------------------------------ 主机指纹 ------------------------------ */
let hostKeyPromptId = '';
function hideHostKeyPrompt() {
  const root = $('#hostKeyRoot');
  if (root) root.hidden = true;
  hostKeyPromptId = '';
}
function answerHostKey(accept) {
  const id = hostKeyPromptId;
  hideHostKeyPrompt();
  if (!id) return;
  try {
    if (native.answerHostKey) native.answerHostKey(id, !!accept).catch(() => {});
  } catch {}
}
function showHostKeyPrompt(ev) {
  const changed = ev.status === 'changed';
  hostKeyPromptId = ev.challengeId || '';
  const hostText = `${ev.host || ''}:${ev.port || 22}`;
  $('#hostKeyBox').innerHTML = `
    <h2>${changed ? '服务器指纹已变化' : '确认服务器指纹'}</h2>
    <div class="sub">${changed
      ? '这台服务器出示的主机密钥和上次记录不一致。可能是重装系统或更换了 SSH 服务，也可能是有人冒充服务器。请先核对指纹，再决定是否继续。'
      : '这是第一次连接这台服务器。请通过服务器控制台或管理员核对下面的指纹，确认后才会建立连接。'}</div>
    <div class="hostkey-row"><span>${esc(hostText)}</span><span>${esc(ev.keyType || 'SSH 主机密钥')}</span></div>
    <div class="hostkey-fp ${changed ? 'hostkey-warn' : ''}">${esc(ev.fingerprint || '')}</div>
    ${changed ? `<div class="hostkey-row"><span>上次记录</span><span>${esc(ev.oldFingerprint || '')}</span></div>` : ''}
    <div class="modal-actions">
      <button class="ghost" id="hkCancel">取消连接</button>
      <button class="primary" id="hkAccept">${changed ? '仍然信任并更新' : '信任并连接'}</button>
    </div>`;
  const root = $('#hostKeyRoot');
  root.hidden = false;
  $('#hostKeyMask').onclick = () => answerHostKey(false);
  $('#hkCancel').onclick = () => answerHostKey(false);
  $('#hkAccept').onclick = () => answerHostKey(true);
}

/* ------------------------------ 同步 ------------------------------ */
const syncApi = {
  manualStatus: 'idle',
  get cfg() { return state.settings.sync; },
  baseUrl() { return BUILTIN_SYNC_URL || this.cfg.url; },
  usable() { return !!(this.baseUrl() && this.cfg.token); },
  async request(path, method, body) {
    const res = await syncNativeRequest({ url: this.baseUrl(), method, path, token: this.cfg.token, body });
    if (res && typeof res.data === 'string') {
      try {
        const parsed = JSON.parse(res.data);
        if (parsed && typeof parsed === 'object') res.data = parsed;
      } catch {}
    }
    if (res.status === 401) {
      this.cfg.token = ''; persist(true); forgetDesktopAuth(); this.badge();
      throw new Error('同步登录已失效，请在设置里重新登录');
    }
    if (res.status >= 400 && res.status !== 409) {
      const err = new Error((res.data && res.data.error) || ('同步失败 HTTP ' + res.status));
      err.status = res.status;
      throw err;
    }
    return res;
  },
  async register(url, username, password, inviteCode) {
    const clean = (url || BUILTIN_SYNC_URL).replace(/\/+$/, '');
    const res = await syncNativeRequest({ url: clean, method: 'POST', path: '/api/register', body: { username, password, inviteCode, deviceId: state.deviceId, deviceName: native.platform } });
    if (res.status !== 200 || !res.data || !res.data.token) throw new Error(scrubServerText((res.data && res.data.error) || '注册失败'));
    this.cfg.url = SHOW_SERVER_FIELD ? clean : ''; this.cfg.token = res.data.token; this.cfg.username = username; this.cfg.serverUpdatedAt = '';
    persist(true); rememberDesktopAuth(); this.badge();
  },
  async login(url, username, password) {
    const clean = (url || BUILTIN_SYNC_URL).replace(/\/+$/, '');
    const res = await syncNativeRequest({ url: clean, method: 'POST', path: '/api/token', body: { username, password, deviceId: state.deviceId, deviceName: native.platform } });
    if (res.status !== 200 || !res.data || !res.data.token) throw new Error(scrubServerText((res.data && res.data.error) || '登录失败'));
    this.cfg.url = SHOW_SERVER_FIELD ? clean : ''; this.cfg.token = res.data.token; this.cfg.username = username; this.cfg.serverUpdatedAt = '';
    persist(true); rememberDesktopAuth(); this.badge();
  },
  async pull(silent) {
    if (!this.usable() || this._pulling) return;
    this._pulling = true;
    try {
      const res = await this.request('/api/sync', 'GET');
      this.cfg.serverUpdatedAt = res.data.updatedAt || '';
      if (res.data.profile) applyAccountProfile(res.data.profile, true);
      if (res.data.blob) mergeSnapshot(JSON.parse(res.data.blob));
      persist(true); rememberDesktopAuth();
      renderSide();
      renderSnippets();
      this.badge('ok');
      if (!silent) toast('已同步最新数据', 'ok');
    } finally {
      this._pulling = false;
    }
  },
  async push() {
    if (!this.usable()) return;
    const payload = snapshot();
    const res = await this.request('/api/sync', 'PUT', { blob: JSON.stringify(payload), baseUpdatedAt: this.cfg.serverUpdatedAt || null });
    if (res.status === 409) {
      if (res.data.blob) mergeSnapshot(JSON.parse(res.data.blob));
      this.cfg.serverUpdatedAt = res.data.updatedAt || '';
      persist(true); renderSide(); renderSnippets();
      return this.push();
    }
    this.cfg.serverUpdatedAt = res.data.updatedAt || this.cfg.serverUpdatedAt;
    this.cfg.lastSyncAt = nowIso();
    persist(true); this.badge('ok');
  },
  schedule() {
    clearTimeout(this._t);
    if (!this.usable() || this.cfg.auto === false) return;
    this._t = setTimeout(() => { this.push().catch((e) => { this.badge('err'); console.warn(e.message); }); }, 1500);
  },
  /** 自动同步：启动后每 15 秒拉一次，回到前台/恢复联网立即拉；手动按钮仍然保留 */
  startAuto() {
    this.stopAuto();
    if (!this.usable() || this.cfg.auto === false) return;
    const tick = () => {
      if (document.visibilityState !== 'visible') return;
      this.pull(true).catch((e) => { this.badge('err'); console.warn('自动同步失败', e.message); });
    };
    this._poll = setInterval(tick, 15000);
    setTimeout(tick, 1500);
  },
  stopAuto() {
    if (this._poll) clearInterval(this._poll);
    this._poll = null;
    clearTimeout(this._t);
    this._t = null;
  },
  setManualStatus(status) {
    this.manualStatus = status;
    clearTimeout(this._manualTimer);
    if (status === 'ok' || status === 'err') {
      this._manualTimer = setTimeout(() => {
        this.manualStatus = 'idle';
        this.refreshManualUI();
      }, 2600);
    }
    this.refreshManualUI();
  },
  refreshManualUI() {
    renderAccount();
    const desktopAccount = desktopShell && desktopPage === 'account' && !$('#accountPage').hidden;
    if (desktopAccount || mobilePage === 'account') {
      const body = $('#accountBody');
      const top = body ? body.scrollTop : 0;
      renderAccountPage();
      if (body) body.scrollTop = top;
    }
  },
  async full() {
    if (!this.usable()) { openSyncModal(); return false; }
    if (this._manualBusy) return false;
    this._manualBusy = true;
    const started = Date.now();
    this.setManualStatus('busy');
    try {
      this.badge('busy');
      await this.pull(true);
      await this.push();
      // 同步太快时也留出一点动画时间，避免图标一闪而过
      const remain = 720 - (Date.now() - started);
      if (remain > 0) await new Promise((r) => setTimeout(r, remain));
      this.badge('ok');
      this.setManualStatus('ok');
      toast('同步完成', 'ok');
      return true;
    } catch (e) {
      this.badge('err');
      this.setManualStatus('err');
      toast(e.message, 'err');
      return false;
    } finally {
      this._manualBusy = false;
    }
  },
  badge(mode) {
    const el = $('#syncBadge');
    if (!this.usable()) {
      el.className = 'badge off'; el.textContent = '本地模式';
      const side = $('#btnSideSync'); if (side) side.disabled = true;
      renderAccount();
      return;
    }
    const side = $('#btnSideSync'); if (side) side.disabled = false;
    if (mode === 'busy') { el.className = 'badge'; el.textContent = '同步中…'; renderAccount(); return; }
    if (mode === 'err') { el.className = 'badge warn'; el.textContent = '同步异常'; renderAccount(); return; }
    if (this.cfg.auto === false) { el.className = 'badge off'; el.textContent = '手动同步'; renderAccount(); return; }
    el.className = 'badge on'; el.textContent = '自动同步';
    renderAccount();
  }
};

/* ------------------------------ 客户端更新 ------------------------------ */
const UPDATE_CHECK_KEY = 'yunshu.update.checkedAt';
const updateState = { status: 'idle', info: null, progress: 0, error: '', modalOpen: false };
const hasUpdater = () => !!(native && native.updateCheck && native.updateInstall);
const fmtBytesShort = (n) => {
  const v = Number(n || 0);
  if (!v) return '';
  if (v < 1024 * 1024) return Math.round(v / 1024) + ' KB';
  return (v / 1024 / 1024).toFixed(1) + ' MB';
};
function updateSummary() {
  const st = updateState.status;
  if (!hasUpdater()) return '当前平台不支持自动更新';
  if (st === 'checking') return '正在检查新版本…';
  if (st === 'download') return '正在下载安装包 ' + updateState.progress + '%';
  if (st === 'installing') return '安装器已打开，请按系统提示完成安装';
  if (st === 'available') {
    const i = updateState.info || {};
    return '发现新版本' + (i.commit ? ' ' + i.commit : (i.version ? ' v' + i.version : '')) + (i.build ? ' · 构建 ' + i.build : '') + (i.size ? ' · ' + fmtBytesShort(i.size) : '') + '，点击查看';
  }
  if (st === 'latest') return '已是最新版本';
  if (st === 'error') return '检查失败：' + (updateState.error || '请检查网络');
  return state.settings.autoUpdate === false ? '自动检查已关闭，可手动检查' : '进入 APP 时自动检查，也可以手动检查';
}
function updateExtra() {
  if (updateState.status === 'checking' || updateState.status === 'download') return '<span class="sync-spin"></span>';
  if (updateState.status === 'available') return '<span class="update-arrow" title="有新版本">↑</span>';
  return '<span class="set-chev">›</span>';
}
function renderAboutPage() {
  const body = $('#aboutBody');
  if (!body) return;
  const rel = RELEASE_COMMIT || 'dev';
  body.innerHTML = `
    <div class="about-brand">
      <img class="about-logo" src="logo.png" alt="云枢" />
      <span class="about-brand-text"><b>云枢</b><span>${esc(rel)}</span></span>
    </div>
    <section class="settings-section">
      <div class="set-title">更新</div>
      <div class="set-group">
        ${settingsRow('autoUpdate', 'green', '↻', '每次启动自动检查', state.settings.autoUpdate === false ? '已关闭，只能手动检查' : '已开启，进入 APP 时检查，并每 12 小时检查一次', `<span class="set-switch ${state.settings.autoUpdate === false ? '' : 'on'}"></span>`)}
        ${settingsRow('update', 'green', '⇪', '检查更新', updateSummary(), updateExtra())}
      </div>
    </section>
    <div class="about-tip">更新会在 APP 内下载并校验安装包，完成后调用系统安装器，不会跳到浏览器。安装包覆盖安装，主机、私钥和设置都会保留。</div>`;
}
function refreshUpdateUI() {
  renderAccount();
  const dot = $('#meAboutDot');
  if (dot) dot.hidden = updateState.status !== 'available';
  if (mobilePage === 'settings') {
    const body = $('#settingsBody'); const top = body ? body.scrollTop : 0;
    renderSettingsPage();
    if (body) body.scrollTop = top;
  }
  if (mobilePage === 'about') {
    const body = $('#aboutBody'); const top = body ? body.scrollTop : 0;
    renderAboutPage();
    if (body) body.scrollTop = top;
  }
  syncUpdateProgress();
}
function formatUpdateNotes(notes) {
  const clean = String(notes || '')
    .replace(/^##\s*更新内容\s*$/gm, '')
    .replace(/^###\s*/gm, '')
    .replace(/^##\s*/gm, '')
    .trim();
  return esc(clean)
    .replace(/^\s*- /gm, '• ')
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
}

function updateHistoryEntries(info) {
  const raw = Array.isArray(info && info.history) ? info.history : [];
  const entries = raw
    .filter((x) => x && String(x.notes || x.commitMessage || '').trim())
    .map((x) => ({
      version: String(x.version || info.version || ''),
      build: Number(x.build || 0),
      commit: String(x.commit || ''),
      notes: String(x.notes || x.commitMessage || ''),
      publishedAt: x.publishedAt || ''
    }));
  const current = info && String(info.notes || info.commitMessage || '').trim()
    ? [{ version: String(info.version || ''), build: Number(info.build || 0), commit: String(info.commit || ''), notes: String(info.notes || info.commitMessage || ''), publishedAt: info.publishedAt || '' }]
    : [];
  const all = current.concat(entries);
  const seen = new Set();
  return all.filter((x) => { const b = x.build; if (!b || seen.has(b)) return false; seen.add(b); return true; });
}

function updateNoteCard(entry, latest, currentBuild) {
  const current = Number(entry.build || 0) === Number(currentBuild || 0);
  const tag = latest
    ? '<span class="up-tag latest">最新版本</span>'
    : (current ? '<span class="up-tag history">当前使用</span>' : '<span class="up-tag history">历史版本</span>');
  const build = entry.build ? `<span class="up-ver">构建 ${esc(String(entry.build))}</span>` : '';
  const title = entry.commit ? `<b class="up-commit">${esc(entry.commit)}</b>` : `<b>构建 ${esc(String(entry.build || '—'))}</b>`;
  return `<div class="up-note-card ${latest ? 'latest' : 'history'}">
    <div class="up-note-head">
      <div class="up-note-title">${title}${build}</div>
      ${tag}
    </div>
    <div class="up-note-body">${formatUpdateNotes(entry.notes).replace(/\n/g, '<br>')}</div>
  </div>`;
}

function showUpdateModal(info) {
  if (updateState.modalOpen || updateState.status === 'download' || updateState.status === 'installing') return;
  updateState.modalOpen = true;
  const i = info || updateState.info || {};
  const entries = updateHistoryEntries(i);
  if (!entries.length) entries.push({ version: i.version || '', build: i.build || 0, commit: i.commit || '', notes: '本次更新优化了客户端体验，建议尽快安装。' });
  const latest = entries[0];
  const older = entries.slice(1);
  const currentBuild = Number(i.currentVersionCode || i.currentBuild || 0);
  const olderHtml = older.length
    ? `<div class="up-section-title history">历史更新 <span>${older.length}</span></div>
       <div class="up-history-list">${older.map((entry) => updateNoteCard(entry, false, currentBuild)).join('')}</div>`
    : '';
  openModal(`<div class="up-head-row">
      <h2>发现新版本${i.commit ? ' ' + esc(i.commit) : (i.version ? ' v' + esc(i.version) : '')}</h2>
      <div class="up-legend"><span><i class="up-dot latest"></i>最新版本</span><span><i class="up-dot history"></i>当前 / 历史版本</span></div>
    </div>
    <div class="sub">${i.size ? esc(fmtBytesShort(i.size)) + ' · ' : ''}先下载并校验，再交给系统安装器；覆盖安装会保留现有数据。</div>
    <div class="up-section-title latest">本次更新</div>
    <div class="up-latest-wrap">${updateNoteCard(latest, true, currentBuild)}</div>
    ${olderHtml}
    <div class="modal-actions"><button class="ghost" id="upLater">稍后</button><button class="primary" id="upNow">立即更新</button></div>`,
  (close) => {
    updateState.modalOpen = false;
    const later = $('#upLater'); const now = $('#upNow');
    if (later) later.onclick = () => close();
    if (now) now.onclick = () => { close(); installAppUpdate(); };
  });
}
function showUpdateProgress() {
  if (updateState.modalOpen) { syncUpdateProgress(); return; }
  updateState.modalOpen = true;
  openModal(`<h2>正在更新云枢</h2>
    <div class="sub" id="upStage">正在连接更新服务器…</div>
    <div class="update-progress"><i id="upBar"></i></div>
    <div class="update-pct" id="upPct">0%</div>
    <div class="modal-actions"><button class="ghost" id="upHide">收起</button></div>`,
  (close) => {
    updateState.modalOpen = false;
    const hide = $('#upHide');
    if (hide) hide.onclick = () => close();
  });
  syncUpdateProgress();
}
function syncUpdateProgress() {
  const bar = $('#upBar'); const pct = $('#upPct'); const stage = $('#upStage');
  if (bar) bar.style.width = Math.max(0, Math.min(100, Number(updateState.progress || 0))) + '%';
  if (pct) pct.textContent = Math.round(Number(updateState.progress || 0)) + '%';
  if (stage) {
    if (updateState.status === 'installing') stage.textContent = '下载完成，正在打开安装器…';
    else if (updateState.status === 'download') stage.textContent = updateState.progress > 0 ? '正在下载安装包，请保持 APP 打开…' : '正在连接更新服务器…';
  }
}
async function checkAppUpdate(silent) {
  if (!hasUpdater() || updateState.status === 'checking' || updateState.status === 'download') return;
  updateState.status = 'checking';
  updateState.error = '';
  refreshUpdateUI();
  try {
    const info = await native.updateCheck();
    updateState.info = info || {};
    updateState.status = info && info.available ? 'available' : 'latest';
    localStorage.setItem(UPDATE_CHECK_KEY, String(Date.now()));
    if (info && info.available) {
      if (!silent) toast('发现新版本 ' + (info.version || ''), 'ok');
      showUpdateModal(info);
    }
  } catch (e) {
    updateState.status = 'error';
    updateState.error = e.message || '检查失败';
    if (!silent) toast('检查更新失败：' + updateState.error, 'err');
  }
  refreshUpdateUI();
}
async function installAppUpdate() {
  if (!hasUpdater()) return toast('当前平台不支持自动更新', 'err');
  if (!updateState.info || !updateState.info.available) return checkAppUpdate(false);
  updateState.status = 'download';
  updateState.progress = 0;
  refreshUpdateUI();
  showUpdateProgress();
  try {
    await native.updateInstall();
    updateState.status = 'installing';
    updateState.progress = 100;
    refreshUpdateUI();
  } catch (e) {
    const msg = e.message || '安装失败';
    if (updateState.modalOpen) closeModal();
    updateState.modalOpen = false;
    if (msg.indexOf('允许') >= 0 && msg.indexOf('安装') >= 0) {
      updateState.status = 'available';
      updateState.error = msg;
      toast(msg, 'err');
    } else {
      updateState.status = 'error';
      updateState.error = msg;
      toast('更新失败：' + msg, 'err');
    }
    refreshUpdateUI();
  }
}
let updateTimer = null;
function scheduleUpdateTimer() {
  if (updateTimer) { clearTimeout(updateTimer); updateTimer = null; }
  if (!hasUpdater() || state.settings.autoUpdate === false) return;
  const last = Number(localStorage.getItem(UPDATE_CHECK_KEY) || 0);
  const delay = Math.max(1000, 12 * 3600 * 1000 - (Date.now() - last));
  updateTimer = setTimeout(async () => {
    updateTimer = null;
    await checkAppUpdate(true);
    scheduleUpdateTimer();
  }, delay);
}
function maybeAutoCheckUpdate() {
  if (!hasUpdater() || state.settings.autoUpdate === false) return;
  setTimeout(() => checkAppUpdate(true), 1800);
  scheduleUpdateTimer();
}

function snapshot() {
  return {
    v: 1, updatedAt: nowIso(),
    hosts: state.hosts,
    deletedHosts: state.deletedHosts.filter((d) => Date.now() - new Date(d.updatedAt).getTime() < 90 * 864e5),
    history: state.history.slice(0, 500),
    snippets: state.snippets,
    deletedPacks: state.deletedPacks.filter((d) => Date.now() - new Date(d.updatedAt).getTime() < 90 * 864e5),
    keys: state.keys,
    deletedKeys: state.deletedKeys.filter((d) => Date.now() - new Date(d.updatedAt).getTime() < 90 * 864e5),
    transfers: state.transfers.slice(0, 200)
  };
}

function mergeSnapshot(remote) {
  if (!remote || typeof remote !== 'object') return;
  const hosts = new Map(state.hosts.map((h) => [h.id, h]));
  const dels = new Map(state.deletedHosts.map((d) => [d.id, d]));
  for (const rh of remote.hosts || []) {
    if (!rh || !rh.id) continue;
    const local = hosts.get(rh.id), del = dels.get(rh.id);
    if (del && !local) {
      if ((rh.updatedAt || '') > (del.updatedAt || '')) { dels.delete(rh.id); hosts.set(rh.id, rh); }
      continue;
    }
    if (!local || (rh.updatedAt || '') >= (local.updatedAt || '')) hosts.set(rh.id, rh);
  }
  for (const rd of remote.deletedHosts || []) {
    const local = hosts.get(rd.id);
    if (local && (rd.updatedAt || '') > (local.updatedAt || '')) { hosts.delete(rd.id); dels.set(rd.id, rd); }
    const cur = dels.get(rd.id);
    if (!cur || (rd.updatedAt || '') > (cur.updatedAt || '')) dels.set(rd.id, rd);
  }
  state.hosts = [...hosts.values()];
  state.deletedHosts = [...dels.values()];
  state.history = mergeList(state.history, remote.history, 500).map((h) => (
    h && typeof h === 'object' ? { ...h, command: sanitizeCommandText(h.command) } : h
  ));
  mergePacks(normalizePacks(remote.snippets), remote.deletedPacks);
  mergeKeys(remote.keys, remote.deletedKeys);
  state.transfers = mergeList(state.transfers, remote.transfers, 200);
}
function normalizePacks(list) {
  const arr = Array.isArray(list) ? list.filter(Boolean) : [];
  if (arr.every((p) => Array.isArray(p.commands))) {
    return arr.map((p) => ({
      ...p,
      name: p.name || '未命名',
      commands: (p.commands || []).filter((c) => c && c.text).map((c, i) => ({
        id: c.id || ('c_' + i + '_' + Math.random().toString(36).slice(2, 6)),
        text: String(c.text),
        ...(c.name ? { name: String(c.name) } : {})
      }))
    }));
  }
  const flat = arr.filter((s) => s && s.text);
  if (!flat.length) return [];
  const at = new Date().toISOString();
  return [{
    id: 'p_legacy',
    name: '常用指令',
    commands: flat.map((s, i) => ({ id: s.id || 'c_' + i, text: s.text, ...(s.name ? { name: s.name } : {}) })),
    createdAt: at, updatedAt: at
  }];
}

function mergePacks(remotePacks, remoteDeleted) {
  const local = new Map(state.snippets.map((p) => [p.id, p]));
  const dels = new Map((state.deletedPacks || []).map((d) => [d.id, d]));
  for (const rp of remotePacks || []) {
    if (!rp || !rp.id || !Array.isArray(rp.commands)) continue;
    const cur = local.get(rp.id), del = dels.get(rp.id);
    if (del && (rp.updatedAt || '') > (del.updatedAt || '')) { dels.delete(rp.id); local.set(rp.id, rp); continue; }
    if (!cur || (rp.updatedAt || '') >= (cur.updatedAt || '')) local.set(rp.id, rp);
  }
  for (const rd of remoteDeleted || []) {
    if (!rd || !rd.id) continue;
    const cur = local.get(rd.id);
    if (cur && (rd.updatedAt || '') > (cur.updatedAt || '')) { local.delete(rd.id); dels.set(rd.id, rd); }
    const d = dels.get(rd.id);
    if (!d || (rd.updatedAt || '') > (d.updatedAt || '')) dels.set(rd.id, rd);
  }
  state.snippets = [...local.values()].sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || '')).slice(0, 100);
  state.deletedPacks = [...dels.values()];
}

function mergeKeys(remoteKeys, remoteDeleted) {
  const local = new Map((state.keys || []).map((k) => [k.id, k]));
  const dels = new Map((state.deletedKeys || []).map((d) => [d.id, d]));
  for (const rk of remoteKeys || []) {
    if (!rk || !rk.id || !rk.privateKey) continue;
    const cur = local.get(rk.id), del = dels.get(rk.id);
    if (del && (rk.updatedAt || '') > (del.updatedAt || '')) { dels.delete(rk.id); local.set(rk.id, rk); continue; }
    if (!cur || (rk.updatedAt || '') >= (cur.updatedAt || '')) local.set(rk.id, rk);
  }
  for (const rd of remoteDeleted || []) {
    if (!rd || !rd.id) continue;
    const cur = local.get(rd.id);
    if (cur && (rd.updatedAt || '') > (cur.updatedAt || '')) { local.delete(rd.id); dels.set(rd.id, rd); }
    const d = dels.get(rd.id);
    if (!d || (rd.updatedAt || '') > (d.updatedAt || '')) dels.set(rd.id, rd);
  }
  state.keys = [...local.values()].sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || '')).slice(0, 100);
  state.deletedKeys = [...dels.values()];
}

function mergeList(a, b, cap) {
  const map = new Map();
  for (const x of [...(b || []), ...(a || [])]) if (x && x.id) map.set(x.id, x);
  return [...map.values()].sort((x, y) => (y.createdAt || y.at || '').localeCompare(x.createdAt || x.at || '')).slice(0, cap);
}

/* ------------------------------ 主机 ------------------------------ */
let activeFilter = '';
let hostKeyItems = [];
let hostKeyLoading = false;
function clearFilter() {
  activeFilter = '';
  const input = $('#search');
  if (input) input.value = '';
}

function setSideView(view) {
  state.sideView = ['hosts', 'packs', 'keys', 'hostkeys'].includes(view) ? view : 'hosts';
  $('.side-nav').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.side === state.sideView));
  const map = {
    hosts: ['主机', '请输入要搜索的主机、IP 地址或分组', '新建主机'],
    packs: ['快捷指令', '搜索指令包 / 指令昵称 / 命令', '新建指令包'],
    keys: ['私钥', '搜索私钥名称', '添加私钥'],
    hostkeys: ['主机指纹', '搜索主机、IP 或指纹', '添加主机']
  };
  const cur = map[state.sideView];
  $('#homeTitle').textContent = cur[0];
  $('#search').placeholder = cur[1];
  $('#homeToolbar').hidden = false;
  $('#btnLocalTerminal').hidden = native.platform !== 'desktop' || state.sideView !== 'hosts';
  $('#hostList').className = 'home-body' + (state.sideView === 'keys' || state.sideView === 'hostkeys' ? ' key-list' : '');
  $('#btnWelcomeAdd').hidden = state.sideView === 'hostkeys';
  $('#btnWelcomeAdd').innerHTML = state.sideView === 'hosts' ? '＋ 添加主机' : (state.sideView === 'packs' ? '＋ 新建指令包' : '＋ 添加私钥');
  $('#btnHostKeyClear').hidden = state.sideView !== 'hostkeys';
  persist();
}
function renderSide() {
  setSideView(state.sideView);
  if (state.sideView === 'packs') renderPacks();
  else if (state.sideView === 'keys') renderKeys();
  else if (state.sideView === 'hostkeys') renderHostKeys();
  else renderHosts();
}
function recentAt(h) {
  const local = state.recent && state.recent[h.id];
  if (local) return local;
  if (state.recentHidden && state.recentHidden[h.id]) return '';
  return h.lastConnectedAt || '';
}
function filteredHosts() {
  const q = activeFilter.trim().toLowerCase();
  if (!q) return state.hosts;
  return state.hosts.filter((h) => [h.name, h.host, h.username, h.group, h.os, h.detectedOs].some((v) => String(v || '').toLowerCase().includes(q)));
}
function renderHosts() {
  if (state.sideView !== 'hosts') return;
  const list = $('#hostList');
  const items = filteredHosts();
  if (!state.hosts.length) {
    list.innerHTML = `<div class="empty-panel">
      <div class="empty-art">🖥️</div>
      <b>还没有主机</b>
      <span>点上方「添加主机」，填上 IP、用户名和密码就能连。<br>也可以先登录左上角账号，把其他设备的主机同步过来。</span>
    </div>`;
    return;
  }
  if (!items.length) {
    list.innerHTML = '<div class="empty-panel"><div class="empty-art">🔎</div><b>没有匹配的主机</b><span>换个名称、IP 或分组再搜一下。</span></div>';
    return;
  }

  const recentRows = items
    .map((h) => ({ h, at: recentAt(h) }))
    .filter((x) => x.at)
    .sort((a, b) => String(b.at).localeCompare(String(a.at)))
    .slice(0, 6);
  const recent = recentRows.map((x) => x.h);
  const groupMap = new Map();
  for (const h of items) {
    const g = (h.group || '').trim();
    if (!g || g === '默认') continue;
    if (!groupMap.has(g)) groupMap.set(g, []);
    groupMap.get(g).push(h);
  }

  const hostCard = (h, isRecent) => {
    const osKey = hostOsKey(h);
    const connected = connectedHostIds().has(h.id);
    return `<div class="host-card ${isRecent ? 'recent' : ''}" data-host="${esc(h.id)}">
      ${connected ? '<span class="host-conn"></span>' : ''}
      ${osIcon(osKey)}
      <div class="host-card-main">
        <div class="host-card-name">${esc(h.name || h.host)}</div>
        <div class="host-card-sub">ssh ${esc(h.username || 'root')}${h.port && Number(h.port) !== 22 ? ' · ' + esc(h.port) : ''}</div>
      </div>
      ${isRecent
        ? `<button class="host-card-more ${connected ? 'disconnect-x' : ''}" data-recent-clear="${esc(h.id)}" title="${connected ? '断开连接' : '从最近连接移除'}">✕</button>`
        : (connected
          ? `<button class="host-card-more disconnect-x" data-host-disconnect="${esc(h.id)}" title="断开连接">✕</button>`
          : `<button class="host-card-more" data-more="${esc(h.id)}" title="更多">⋯</button>`)}
    </div>`;
  };

  list.innerHTML = `
    <section>
      <div class="section-head"><span class="section-title">最近连接</span><span class="section-count">${recent.length}</span><span class="spacer"></span></div>
      ${recent.length ? `<div class="recent-grid">${recent.map((h) => hostCard(h, true)).join('')}</div>` : '<div class="empty-recent">连接过的主机会出现在这里；已连接时点 ✕ 断开，未连接时点 ✕ 移除记录。</div>'}
    </section>
    <section>
      <div class="section-head"><span class="section-title">分组</span><span class="section-count">${groupMap.size}</span><span class="spacer"></span></div>
      ${groupMap.size ? `<div class="group-grid">${[...groupMap.entries()].map(([g, arr]) => `<div class="group-card" data-group="${esc(g)}"><span class="folder">▣</span><b>${esc(g)}</b><span>${arr.length} 台</span></div>`).join('')}</div>`
        : `<div class="empty-panel" style="padding:26px 16px"><div class="empty-art">🗂️</div><b>暂无分组</b><span>编辑主机时填一个分组名，就会自动出现在这里。</span></div>`}
    </section>
    <section>
      <div class="section-head"><span class="section-title">主机</span><span class="section-count">${items.length}</span><span class="spacer"></span></div>
      <div class="host-grid">${items.map((h) => hostCard(h, false)).join('')}</div>
    </section>`;
}
function connectedHostIds() {
  const s = new Set();
  for (const t of tabs.values()) if (t.status === 'connected') s.add(t.hostId);
  return s;
}

/** 断开某台主机的所有会话，保留最近连接记录。 */
function disconnectHost(hostId) {
  const sessions = [...tabs.values()].filter((t) => t.hostId === hostId);
  if (!sessions.length) return false;
  const host = state.hosts.find((h) => h.id === hostId);
  const count = sessions.length;
  for (const t of sessions) closeTab(t.sid, true);
  renderHosts();
  renderMobileConnect();
  toast(count > 1 ? `已断开「${host ? (host.name || host.host) : '主机'}」的 ${count} 个会话` : `已断开「${host ? (host.name || host.host) : '主机'}」`);
  return true;
}

/* ------------------------------ 系统图标 ------------------------------ */
const OS_ICONS = {
  ubuntu: { label: 'Ubuntu', svg: '<circle cx="12" cy="12" r="9" fill="#e95420"/><circle cx="7.4" cy="12" r="1.6" fill="#fff"/><circle cx="13.4" cy="7.3" r="1.6" fill="#fff"/><circle cx="13.4" cy="16.7" r="1.6" fill="#fff"/><circle cx="12" cy="12" r="5.2" fill="none" stroke="#fff" stroke-width="1.2"/>' },
  debian: { label: 'Debian', svg: '<circle cx="12" cy="12" r="9" fill="#a80030"/><path d="M14.8 6.2c3 .6 4.1 3.2 3.1 5.8-1 2.6-3.8 4.3-6.9 4.3-2.2 0-4.4-.9-5.8-2.6 2.3 2.6 6.6 3.2 9.6-.9 1.2-1.7 1.4-4 .2-6.6z" fill="#fff"/><circle cx="8.2" cy="8.6" r=".9" fill="#fff"/>' },
  centos: { label: 'CentOS', svg: '<circle cx="12" cy="12" r="9" fill="#932279"/><text x="12" y="16" text-anchor="middle" font-size="11" font-weight="700" fill="#fff">C</text>' },
  rocky: { label: 'Rocky Linux', svg: '<circle cx="12" cy="12" r="9" fill="#10b981"/><path d="M4.8 16.2L9 8.2l3 4.2 3-4.2 4.2 8z" fill="#fff"/>' },
  almalinux: { label: 'AlmaLinux', svg: '<circle cx="12" cy="12" r="9" fill="#f0522b"/><text x="12" y="16" text-anchor="middle" font-size="11" font-weight="700" fill="#fff">A</text>' },
  fedora: { label: 'Fedora', svg: '<circle cx="12" cy="12" r="9" fill="#294172"/><path d="M12.4 5.8c-2.6 0-4.6 1.9-4.6 4.4v4.4c0 1.8 1.4 3.2 3.2 3.2h3.5" fill="none" stroke="#fff" stroke-width="1.6"/><circle cx="12" cy="10.2" r="3" fill="#fff"/>' },
  alpine: { label: 'Alpine', svg: '<circle cx="12" cy="12" r="9" fill="#0d597f"/><path d="M4.5 16.5L9 9l2.6 4 2-3 4.8 7.5z" fill="#fff"/>' },
  arch: { label: 'Arch Linux', svg: '<circle cx="12" cy="12" r="9" fill="#1793d1"/><path d="M12 4.4l6.2 13.2-3.2-1.2-3 1.4-3-1.4-3.2 1.2z" fill="#fff"/><path d="M12 8.8l2.3 5.4-2.3-.9-2.3.9z" fill="#1793d1"/>' },
  opensuse: { label: 'openSUSE', svg: '<circle cx="12" cy="12" r="9" fill="#73ba25"/><text x="12" y="16" text-anchor="middle" font-size="11" font-weight="700" fill="#fff">S</text>' },
  openwrt: { label: 'OpenWrt', svg: '<circle cx="12" cy="12" r="9" fill="#00b5e2"/><path d="M6.5 14.5c3-3 8-3 11 0M8.5 16.5c2-2 5-2 7 0" fill="none" stroke="#fff" stroke-width="1.5"/><circle cx="12" cy="9.2" r="1.2" fill="#fff"/>' },
  kali: { label: 'Kali Linux', svg: '<circle cx="12" cy="12" r="9" fill="#268bce"/><path d="M6 12h4l2-3 2 6 2-3h2" fill="none" stroke="#fff" stroke-width="1.4"/>' },
  freebsd: { label: 'FreeBSD', svg: '<circle cx="12" cy="12" r="9" fill="#ab2b28"/><text x="12" y="16" text-anchor="middle" font-size="11" font-weight="700" fill="#fff">B</text>' },
  linux: { label: 'Linux', svg: '<circle cx="12" cy="12" r="9" fill="#1c2b33"/><ellipse cx="12" cy="13.2" rx="5" ry="5.7" fill="#f5f7fa"/><ellipse cx="12" cy="14.2" rx="3" ry="3.9" fill="#26343d"/><circle cx="10.2" cy="9.6" r=".7" fill="#fff"/><circle cx="13.8" cy="9.6" r=".7" fill="#fff"/><path d="M10.7 10.2l1.3-1.1 1.3 1.1-1.3.9z" fill="#f6a623"/><path d="M9 18.8l1.4-1 1.6 1.4 1.6-1.4 1.4 1" fill="none" stroke="#f6a623" stroke-width="1.3"/>' },
  windows: { label: 'Windows', svg: '<rect x="4" y="4" width="7" height="7" rx="1" fill="#00a4ef"/><rect x="13" y="4" width="7" height="7" rx="1" fill="#00a4ef"/><rect x="4" y="13" width="7" height="7" rx="1" fill="#00a4ef"/><rect x="13" y="13" width="7" height="7" rx="1" fill="#00a4ef"/>' },
  macos: { label: 'macOS', svg: '<circle cx="12" cy="12" r="9" fill="#1c1c1e"/><path d="M14.2 7.2c-.8.5-1.4 1.4-1.4 2.4 1.1.1 2 .7 2.3 1.7-.9.5-1.5 1.4-1.5 2.5 0 1.9 1.6 2.7 3.1 2.7.7 0 1.4-.2 2-.6-1.3-1.7-2-4.1-1.4-6.2.2-.7.6-1.3 1-1.7-.6-.5-1.3-.8-2.1-.8z" fill="#fff"/><path d="M12.2 7.4c.5-.6 1.2-.9 1.8-.8 0 .6-.2 1.2-.7 1.6-.5.5-1.1.8-1.7.7 0-.6.2-1.1.6-1.5z" fill="#fff"/>' },
  unknown: { label: '服务器', svg: '<rect x="4" y="5" width="16" height="6" rx="2" fill="none" stroke="#3ddc97" stroke-width="1.4"/><rect x="4" y="13" width="16" height="6" rx="2" fill="none" stroke="#3ddc97" stroke-width="1.4"/><circle cx="7.5" cy="8" r=".9" fill="#3ddc97"/><circle cx="7.5" cy="16" r=".9" fill="#3ddc97"/>' }
};

function hostOsKey(h) {
  const raw = String((h && h.os && h.os !== 'auto' ? h.os : (h && h.detectedOs)) || '').toLowerCase();
  if (!raw) return 'unknown';
  if (raw.includes('ubuntu')) return 'ubuntu';
  if (raw.includes('debian') || raw.includes('raspbian')) return 'debian';
  if (raw.includes('rocky')) return 'rocky';
  if (raw.includes('alma')) return 'almalinux';
  if (raw.includes('centos')) return 'centos';
  if (raw.includes('fedora')) return 'fedora';
  if (raw.includes('alpine')) return 'alpine';
  if (raw.includes('arch') || raw.includes('manjaro')) return 'arch';
  if (raw.includes('opensuse') || raw.includes('suse')) return 'opensuse';
  if (raw.includes('openwrt') || raw.includes('lede')) return 'openwrt';
  if (raw.includes('kali')) return 'kali';
  if (raw.includes('freebsd')) return 'freebsd';
  if (raw.includes('windows')) return 'windows';
  if (raw.includes('macos') || raw.includes('darwin') || raw.includes('apple')) return 'macos';
  return 'linux';
}
function osIcon(key) {
  const k = OS_ICONS[key] ? key : 'unknown';
  const d = OS_ICONS[k];
  return `<span class="os-ico os-${k}" title="${esc(d.label)}"><svg viewBox="0 0 24 24" aria-hidden="true">${d.svg}</svg></span>`;
}

/* ------------------------------ 快捷指令包 ------------------------------ */
const packCollapsed = new Set();

function filteredPacks() {
  const q = activeFilter.trim().toLowerCase();
  const packs = state.snippets;
  if (!q) return packs;
  return packs.filter((p) => (p.name || '').toLowerCase().includes(q)
    || (p.commands || []).some((c) => (c.text || '').toLowerCase().includes(q) || (c.name || '').toLowerCase().includes(q)));
}

function renderPacks() {
  if (state.sideView !== 'packs') return;
  const list = $('#hostList');
  const packs = filteredPacks();
  if (!packs.length) {
    list.innerHTML = state.snippets.length
      ? '<div class="empty-panel"><div class="empty-art">🔎</div><b>没有匹配的指令包</b><span>换个昵称或命令再搜一下。</span></div>'
      : `<div class="empty-panel"><div class="empty-art">⌘</div><b>还没有指令包</b><span>点上方「新建指令包」，把常用命令存进去。<br>点一下指令会直接执行；点右侧「⋯」可改成先粘贴到输入行。</span></div>`;
    return;
  }
  list.innerHTML = packs.map((p) => {
    const open = !packCollapsed.has(p.id);
    return `<div class="pack-card">
      <div class="pack-head" data-pack-toggle="${esc(p.id)}">
        <span class="pack-caret">${open ? '▾' : '▸'}</span>
        <span class="pack-name">${esc(p.name || '未命名')}</span>
        <span class="pack-count">${(p.commands || []).length}</span>
        <button class="pack-tool" data-pack-rename="${esc(p.id)}" title="重命名">✎</button>
        <button class="pack-tool" data-pack-del="${esc(p.id)}" title="删除">✕</button>
      </div>
      ${open ? `<div class="pack-body">
        ${(p.commands || []).length ? p.commands.map((c) => `<div class="pack-cmd" data-run-cmd="${esc(c.id)}" data-pack="${esc(p.id)}">
          <span class="cmd-text ${c.name ? '' : 'solo'}">${c.name ? `<span class="cmd-name">${esc(c.name)}</span><span class="cmd-sub">${esc(c.text)}</span>` : esc(c.text)}</span>
          <button class="history-act" data-snippet-act="${esc(c.id)}" data-pack="${esc(p.id)}" title="执行或粘贴">⋯</button>
          <button class="pack-tool" data-cmd-edit="${esc(c.id)}" data-pack="${esc(p.id)}" title="编辑昵称 / 命令">✎</button>
          <button class="pack-tool" data-cmd-del="${esc(c.id)}" data-pack="${esc(p.id)}" title="删除指令">✕</button>
        </div>`).join('') : '<div class="pack-empty">还没有指令，点下面添加</div>'}
        <button class="pack-add" data-add-cmd="${esc(p.id)}">＋ 添加指令</button>
      </div>` : ''}
    </div>`;
  }).join('');
}

async function addPack() {
  const name = await promptBox('新建指令包', '例如：Nginx 运维、数据库巡检', '', '指令包名称');
  if (!name) return;
  const p = { id: 'p_' + Date.now().toString(36), name, commands: [], createdAt: nowIso(), updatedAt: nowIso() };
  state.snippets.unshift(p);
  state.sideView = 'packs';
  clearFilter();
  persist(); setSideView('packs'); renderSide(); syncApi.schedule();
  toast('已创建，点「添加指令」往里加命令', 'ok');
}

async function addCommand(packId) {
  const pack = state.snippets.find((p) => p.id === packId);
  if (!pack) return;
  commandModal(pack, null);
}

function commandModal(pack, cmd) {
  const isEdit = !!cmd;
  const packId = pack && pack.id;
  const cmdId = cmd && cmd.id;
  openModal(`<h2>${isEdit ? '编辑指令' : '添加指令'}</h2>
    <div class="sub">昵称会显示在快捷指令列表里；命令可直接执行，也可先粘贴到终端输入行再修改。</div>
    <div class="field"><label>昵称（可留空）</label><input id="cmdName" value="${esc(cmd && cmd.name ? cmd.name : '')}" placeholder="例如：重启 Docker" /></div>
    <div class="field"><label>执行的命令</label><textarea id="cmdText" style="height:92px" placeholder="例如：docker-compose restart">${esc(cmd ? cmd.text : '')}</textarea></div>
    <div class="modal-actions"><button class="ghost" id="cmdCancel">取消</button><button class="primary" id="cmdSave">${isEdit ? '保存' : '添加'}</button></div>`, (close) => {
    const save = () => {
      const name = $('#cmdName').value.trim();
      const text = $('#cmdText').value.trim();
      if (!text) return toast('请填写要执行的命令', 'err');
      const livePack = state.snippets.find((p) => p.id === packId);
      if (!livePack) return toast('这个指令包已不存在，请刷新后重试', 'err');
      livePack.commands = livePack.commands || [];
      if (isEdit) {
        const liveCmd = livePack.commands.find((c) => c.id === cmdId);
        if (!liveCmd) return toast('这条指令已不存在，请刷新后重试', 'err');
        liveCmd.name = name;
        liveCmd.text = text;
      } else {
        livePack.commands.push({ id: 'c_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), text, ...(name ? { name } : {}) });
      }
      livePack.updatedAt = nowIso();
      packCollapsed.delete(livePack.id);
      clearFilter();
      persist(); renderPacks(); renderSnippets(); syncApi.schedule();
      close();
      toast(isEdit ? '指令已更新' : '指令已添加，已清空搜索条件', 'ok');
    };
    $('#cmdCancel').onclick = close;
    $('#cmdSave').onclick = save;
    $('#cmdText').onkeydown = (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); save(); } };
  });
}

function termWrite(tab, data) {
  if (!tab) return;
  if (tab.local && native.localWrite) native.localWrite(tab.sid, data);
  else native.write(tab.sid, data);
}

function snippetTarget() {
  const t = activeTab();
  if (!t) { toast('请先连接一台主机，再选指令', 'err'); return null; }
  if (t.status !== 'connected') { toast('终端还没连上，稍等一下', 'err'); return null; }
  return t;
}

function runSnippet(text) {
  const t = snippetTarget(); if (!t) return;
  const command = String(text).replace(/\r?\n/g, '\r');
  termWrite(t, command + '\r');
  const host = activeHost();
  if (host) addHistory(host, command.replace(/\r/g, '\n'));
  try { t.term.focus(); } catch {}
  toast('已执行', 'ok');
}

function pasteSnippet(text) {
  const t = snippetTarget(); if (!t) return;
  termWrite(t, String(text).replace(/\r?\n/g, '\r'));
  try { t.term.focus(); } catch {}
  toast('已粘贴到终端，按回车执行', 'ok');
}

function openSnippetActions(cmd, packId) {
  if (!cmd) return;
  const pack = state.snippets.find((p) => p.id === packId)
    || state.snippets.find((p) => (p.commands || []).some((c) => c.id === cmd.id));
  openModal(`<h2>${esc(cmd.name || '快捷指令')}</h2>
    <div class="sub">管理或执行这条指令；批量执行可以选择多条指令发送到多台主机。</div>
    <div class="history-preview">${esc(cmd.text)}</div>
    <button class="snippet-batch-entry" id="spBatch">
      <span class="snippet-batch-ico">▦</span>
      <span class="snippet-batch-main"><b>批量指令执行</b><em>选择多条指令，一次发送到多台主机</em></span>
      <span class="snippet-batch-arrow">›</span>
    </button>
    <div class="modal-actions"><button class="ghost" id="spCancel">取消</button><button class="ghost" id="spPaste">粘贴指令</button><button class="primary" id="spRun">执行指令</button></div>`,
    (close) => {
      $('#spCancel').onclick = close;
      $('#spPaste').onclick = () => { close(); pasteSnippet(cmd.text); };
      $('#spRun').onclick = () => { close(); runSnippet(cmd.text); };
      $('#spBatch').onclick = () => { close(); openBatchCommandPicker(pack && pack.id, cmd.id); };
    });
}

/* ------------------------------ 批量指令 ------------------------------ */
let batchJob = null;
const batchSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const snippetCmdKey = (packId, cmdId) => `${packId}::${cmdId}`;

function snippetCommandEntries() {
  return (state.snippets || []).flatMap((pack) => (pack.commands || []).map((cmd) => ({
    packId: pack.id, packName: pack.name || '未命名', cmd, key: snippetCmdKey(pack.id, cmd.id)
  })));
}

function openBatchCommandPicker(seedPackId, seedCmdId) {
  const entries = snippetCommandEntries();
  if (!entries.length) return toast('还没有快捷指令，先添加一条', 'err');
  const selected = new Set();
  const seedKey = seedPackId && seedCmdId ? snippetCmdKey(seedPackId, seedCmdId) : '';
  if (seedKey && entries.some((x) => x.key === seedKey)) selected.add(seedKey);
  const groups = (state.snippets || []).map((pack) => {
    const cmds = (pack.commands || []);
    if (!cmds.length) return '';
    return `<div class="batch-pick-group">
      <div class="batch-pick-title">${esc(pack.name || '未命名')}<span>${cmds.length} 条</span></div>
      ${cmds.map((cmd) => {
        const key = snippetCmdKey(pack.id, cmd.id);
        return `<button class="batch-pick-row ${selected.has(key) ? 'on' : ''}" data-batch-key="${esc(key)}">
          <span class="batch-check">${selected.has(key) ? '✓' : ''}</span>
          <span class="batch-pick-main"><b>${esc(cmd.name || cmd.text)}</b>${cmd.name ? `<em>${esc(cmd.text)}</em>` : ''}</span>
        </button>`;
      }).join('')}
    </div>`;
  }).join('');
  openModal(`<h2>批量指令执行</h2>
    <div class="sub">选择要发送的指令，下一步再选择目标主机。勾选和编辑指令都不需要先连接主机。</div>
    <div class="batch-pick-tools"><span>共 ${entries.length} 条指令</span><button class="ghost small" id="batchPickAll">全选</button></div>
    <div class="batch-pick-list">${groups}</div>
    <div class="batch-pick-foot"><span id="batchPickCount">已选 ${selected.size} 条</span><div><button class="ghost" id="batchPickCancel">取消</button><button class="primary" id="batchPickNext" ${selected.size ? '' : 'disabled'}>选择主机</button></div></div>`,
    (close) => {
      const sync = () => {
        $$('.batch-pick-row').forEach((row) => {
          const on = selected.has(row.dataset.batchKey);
          row.classList.toggle('on', on);
          const check = row.querySelector('.batch-check');
          if (check) check.textContent = on ? '✓' : '';
        });
        $('#batchPickCount').textContent = `已选 ${selected.size} 条`;
        $('#batchPickNext').disabled = !selected.size;
        $('#batchPickAll').textContent = selected.size === entries.length ? '取消全选' : '全选';
      };
      $$('.batch-pick-row').forEach((row) => {
        row.onclick = () => {
          const key = row.dataset.batchKey;
          if (selected.has(key)) selected.delete(key); else selected.add(key);
          sync();
        };
      });
      $('#batchPickAll').onclick = () => {
        if (selected.size === entries.length) selected.clear();
        else entries.forEach((x) => selected.add(x.key));
        sync();
      };
      $('#batchPickCancel').onclick = close;
      $('#batchPickNext').onclick = () => {
        const chosen = entries.filter((x) => selected.has(x.key));
        if (!chosen.length) return;
        close();
        openBatchHostPicker(chosen);
      };
    });
}

function openBatchHostPicker(entries) {
  const hosts = state.hosts || [];
  if (!hosts.length) return toast('还没有主机，请先在「主机」里添加', 'err');
  const selected = new Set();
  const hostStatus = (host) => {
    const tab = [...tabs.values()].find((t) => t.hostId === host.id && t.status === 'connected');
    const connecting = [...tabs.values()].find((t) => t.hostId === host.id && t.status === 'connecting');
    return tab ? '已连接' : connecting ? '连接中' : '未连接';
  };
  const rows = hosts.map((host) => `<button class="batch-host-row" data-batch-host="${esc(host.id)}">
      <span class="batch-check"></span>
      <span class="batch-host-main"><b>${esc(host.name || host.host)}</b><em>${esc(host.username || 'root')}@${esc(host.host)}:${esc(host.port || 22)}</em></span>
      <span class="batch-host-state">${esc(hostStatus(host))}</span>
    </button>`).join('');
  const names = entries.slice(0, 3).map((x) => x.cmd.name || x.cmd.text).join('、') + (entries.length > 3 ? ` 等 ${entries.length} 条` : '');
  openModal(`<h2>选择目标主机</h2>
    <div class="sub">将 ${entries.length} 条指令发送到选中的主机；已连接的会直接复用终端，未连接的临时连接。</div>
    <div class="batch-command-preview"><b>将发送：</b>${esc(names)}</div>
    <div class="batch-pick-tools"><span>共 ${hosts.length} 台主机</span><button class="ghost small" id="batchHostAll">全选</button></div>
    <div class="batch-host-list">${rows}</div>
    <div class="batch-pick-foot"><span id="batchHostCount">已选 0 台</span><div><button class="ghost" id="batchHostCancel">取消</button><button class="primary" id="batchRunStart" disabled>开始执行</button></div></div>`,
    (close) => {
      const sync = () => {
        $$('.batch-host-row').forEach((row) => {
          const on = selected.has(row.dataset.batchHost);
          row.classList.toggle('on', on);
          const check = row.querySelector('.batch-check');
          if (check) check.textContent = on ? '✓' : '';
        });
        $('#batchHostCount').textContent = `已选 ${selected.size} 台`;
        $('#batchRunStart').disabled = !selected.size;
        $('#batchHostAll').textContent = selected.size === hosts.length ? '取消全选' : '全选';
      };
      $$('.batch-host-row').forEach((row) => {
        row.onclick = () => {
          const id = row.dataset.batchHost;
          if (selected.has(id)) selected.delete(id); else selected.add(id);
          sync();
        };
      });
      $('#batchHostAll').onclick = () => {
        if (selected.size === hosts.length) selected.clear();
        else hosts.forEach((h) => selected.add(h.id));
        sync();
      };
      $('#batchHostCancel').onclick = close;
      $('#batchRunStart').onclick = () => {
        const chosen = hosts.filter((h) => selected.has(h.id));
        if (!chosen.length) return;
        close();
        runBatchCommands(entries, chosen);
      };
      sync();
    });
}

function batchTabForHost(hostId) {
  return [...tabs.values()].find((t) => t.hostId === hostId && t.status === 'connected')
    || [...tabs.values()].find((t) => t.hostId === hostId && t.status === 'connecting');
}

function waitForBatchTab(tab, timeout = 18000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (!tabs.has(tab.sid)) return reject(new Error('连接已关闭'));
      if (tab.status === 'connected') return resolve(tab);
      if (tab.status === 'error' || tab.status === 'closed') return reject(new Error('连接失败'));
      if (Date.now() - started > timeout) return reject(new Error('连接超时，请先在终端手动连接一次'));
      setTimeout(tick, 250);
    };
    tick();
  });
}

async function ensureBatchTab(host) {
  let tab = [...tabs.values()].find((t) => t.hostId === host.id && t.status === 'connected');
  if (tab) return tab;
  tab = [...tabs.values()].find((t) => t.hostId === host.id && t.status === 'connecting');
  if (!tab) {
    const dead = [...tabs.values()].find((t) => t.hostId === host.id && (t.status === 'error' || t.status === 'closed'));
    if (dead) { try { closeTab(dead.sid, true); } catch {} }
    tab = await connectHost(host, { label: host.name || host.host });
  }
  if (!tab) throw new Error('无法创建终端标签');
  return waitForBatchTab(tab);
}

function runBatchCommands(entries, hosts) {
  if (batchJob) return toast('已有批量任务正在执行', 'err');
  const job = { stop: false, running: false, sids: new Map() };
  batchJob = job;
  const rows = hosts.map((host) => `<div class="batch-run-row" data-batch-row="${esc(host.id)}">
      <span class="batch-dot"></span>
      <span class="batch-run-main"><b>${esc(host.name || host.host)}</b><em>${esc(host.username || 'root')}@${esc(host.host)}:${esc(host.port || 22)}</em></span>
      <span class="batch-run-status">等待</span>
      <button class="batch-open" data-batch-open="${esc(host.id)}" hidden>打开</button>
    </div>`).join('');
  const close = openModal(`<h2>批量执行中</h2>
    <div class="sub" id="batchRunSub">${entries.length} 条指令 · ${hosts.length} 台主机。指令按顺序发送，结果请在对应终端查看。</div>
    <div class="batch-run-list">${rows}</div>
    <div class="batch-run-summary" id="batchRunSummary">准备连接…</div>
    <div class="modal-actions"><button class="ghost" id="batchStop">停止</button><button class="primary" id="batchDone" hidden>完成</button></div>`,
    (closeFn) => {
      $('#batchStop').onclick = () => {
        if (!job.running) return;
        job.stop = true;
        $('#batchStop').disabled = true;
        $('#batchStop').textContent = '正在停止…';
        $('#batchRunSummary').textContent = '正在停止，已发送的指令不会撤回。';
      };
      $('#batchDone').onclick = closeFn;
      $('#modalRoot .modal-mask').onclick = () => {
        if (job.running) {
          job.stop = true;
          toast('正在停止批量任务，已发送的指令不会撤回');
        } else closeFn();
      };
      $$('[data-batch-open]').forEach((b) => {
        b.onclick = () => {
          const sid = job.sids.get(b.dataset.batchOpen);
          if (sid && tabs.has(sid)) { closeFn(); activateTab(sid); }
        };
      });
    });
  const rowEl = (id) => $(`[data-batch-row="${CSS.escape(id)}"]`);
  const setRow = (id, text, tone) => {
    const row = rowEl(id);
    if (!row) return;
    const status = row.querySelector('.batch-run-status');
    if (status) status.textContent = text;
    row.classList.remove('ok', 'err', 'warn');
    if (tone) row.classList.add(tone);
  };
  setTimeout(async () => {
    job.running = true;
    let okHosts = 0, failed = 0, sentTotal = 0;
    for (const host of hosts) {
      if (job.stop) break;
      setRow(host.id, '连接中…', '');
      let tab;
      try {
        tab = await ensureBatchTab(host);
        job.sids.set(host.id, tab.sid);
        const open = rowEl(host.id) && rowEl(host.id).querySelector('[data-batch-open]');
        if (open) open.hidden = false;
      } catch (e) {
        failed++;
        setRow(host.id, e.message || '连接失败', 'err');
        continue;
      }
      let sent = 0;
      for (const entry of entries) {
        if (job.stop) break;
        termWrite(tab, String(entry.cmd.text).replace(/\r?\n/g, '\r') + '\r');
        sent++;
        sentTotal++;
        setRow(host.id, `发送中 ${sent}/${entries.length}`, '');
        await batchSleep(260);
      }
      const sentTexts = entries.slice(0, sent).map((x) => String(x.cmd.text).replace(/\r?\n/g, '\n'));
      addHistoryBulk(host, sentTexts);
      if (job.stop) {
        setRow(host.id, `已停止，已发送 ${sent} 条`, 'warn');
        break;
      }
      okHosts++;
      setRow(host.id, `已发送 ${sent} 条`, 'ok');
    }
    job.running = false;
    batchJob = null;
    $('#batchStop').hidden = true;
    $('#batchDone').hidden = false;
    const summary = $('#batchRunSummary');
    if (summary) summary.textContent = `${job.stop ? '已停止' : '完成'}：${okHosts} 台完成，${failed} 台失败，共 ${sentTotal} 条指令。`;
    const sub = $('#batchRunSub');
    if (sub) sub.textContent = job.stop ? '任务已停止，已经发送的指令不会撤回。' : '指令已发送，结果请在对应终端查看。';
    if (document.querySelector('#modalBox h2')) document.querySelector('#modalBox h2').textContent = job.stop ? '批量执行已停止' : '批量执行完成';
  }, 80);
}

$('#hostList').addEventListener('click', async (e) => {
  if (state.sideView !== 'packs') return;
  const delCmd = e.target.closest('[data-cmd-del]');
  if (delCmd) {
    e.stopPropagation();
    const pack = state.snippets.find((p) => p.id === delCmd.dataset.pack);
    if (!pack) return;
    const cmd = (pack.commands || []).find((c) => c.id === delCmd.dataset.cmdDel);
    if (!cmd) return;
    if (!(await confirmBox('删除指令', `确定删除「${cmd.name || cmd.text}」？删除后不会执行，也无法恢复。`, '删除'))) return;
    pack.commands = (pack.commands || []).filter((c) => c.id !== delCmd.dataset.cmdDel);
    pack.updatedAt = nowIso();
    persist(); renderPacks(); syncApi.schedule();
    return;
  }
  const snippetAction = e.target.closest('[data-snippet-act]');
  if (snippetAction) {
    e.stopPropagation();
    const pack = state.snippets.find((p) => p.id === snippetAction.dataset.pack);
    const cmd = pack && (pack.commands || []).find((c) => c.id === snippetAction.dataset.snippetAct);
    if (cmd) openSnippetActions(cmd, pack && pack.id);
    return;
  }
  const editCmd = e.target.closest('[data-cmd-edit]');
  if (editCmd) {
    e.stopPropagation();
    const pack = state.snippets.find((p) => p.id === editCmd.dataset.pack);
    const cmd = pack && (pack.commands || []).find((c) => c.id === editCmd.dataset.cmdEdit);
    if (pack && cmd) commandModal(pack, cmd);
    return;
  }
  const run = e.target.closest('[data-run-cmd]');
  if (run) {
    const pack = state.snippets.find((p) => p.id === run.dataset.pack);
    const cmd = pack && (pack.commands || []).find((c) => c.id === run.dataset.runCmd);
    if (cmd) runSnippet(cmd.text);
    return;
  }
  const add = e.target.closest('[data-add-cmd]');
  if (add) { addCommand(add.dataset.addCmd); return; }
  const rename = e.target.closest('[data-pack-rename]');
  if (rename) {
    e.stopPropagation();
    const pack = state.snippets.find((p) => p.id === rename.dataset.packRename);
    if (!pack) return;
    const name = await promptBox('重命名指令包', '指令包名称', pack.name || '', '');
    if (!name) return;
    pack.name = name; pack.updatedAt = nowIso();
    persist(); renderPacks(); syncApi.schedule();
    return;
  }
  const delPack = e.target.closest('[data-pack-del]');
  if (delPack) {
    e.stopPropagation();
    const pack = state.snippets.find((p) => p.id === delPack.dataset.packDel);
    if (!pack) return;
    if (!(await confirmBox('删除指令包', `确定删除「${pack.name}」及其中 ${(pack.commands || []).length} 条指令？`, '删除'))) return;
    state.snippets = state.snippets.filter((p) => p.id !== pack.id);
    state.deletedPacks.push({ id: pack.id, updatedAt: nowIso() });
    persist(); renderPacks(); syncApi.schedule();
    return;
  }
  const toggle = e.target.closest('[data-pack-toggle]');
  if (toggle) {
    const id = toggle.dataset.packToggle;
    if (packCollapsed.has(id)) packCollapsed.delete(id); else packCollapsed.add(id);
    renderPacks();
  }
});

$('#hostList').addEventListener('click', (e) => {
  if (state.sideView !== 'hosts') return;
  const clearRecent = e.target.closest('[data-recent-clear]');
  if (clearRecent) {
    e.stopPropagation();
    if (!disconnectHost(clearRecent.dataset.recentClear)) clearRecentHost(clearRecent.dataset.recentClear);
    return;
  }
  const disconnect = e.target.closest('[data-host-disconnect]');
  if (disconnect) {
    e.stopPropagation();
    disconnectHost(disconnect.dataset.hostDisconnect);
    return;
  }
  const more = e.target.closest('[data-more]');
  if (more) { e.stopPropagation(); hostMenu(more.dataset.more, more); return; }
  const group = e.target.closest('[data-group]');
  if (group) {
    activeFilter = group.dataset.group;
    $('#search').value = activeFilter;
    renderHosts();
    return;
  }
  const item = e.target.closest('[data-host]');
  if (item) { openHostById(item.dataset.host); closeSidebar(); }
});

function resolveHostSecrets(host) {
  const out = { ...(host || {}) };
  if (out.keyId) {
    const k = (state.keys || []).find((x) => x.id === out.keyId);
    if (k) {
      out.privateKey = k.privateKey || '';
      out.passphrase = k.passphrase || '';
    }
  }
  return out;
}

/* ------------------------------ 私钥管理 ------------------------------ */
function renderKeys() {
  if (state.sideView !== 'keys') return;
  const list = $('#hostList');
  const q = activeFilter.trim().toLowerCase();
  const keys = !q ? (state.keys || []) : (state.keys || []).filter((k) => (k.name || '').toLowerCase().includes(q));
  if (!keys.length) {
    list.innerHTML = (state.keys || []).length
      ? '<div class="empty-panel"><div class="empty-art">🔎</div><b>没有匹配的私钥</b><span>换个名称再搜一下。</span></div>'
      : `<div class="empty-panel"><div class="empty-art">🔑</div><b>还没有添加私钥</b><span>点上方「添加私钥」粘贴 OpenSSH / PEM 私钥。<br>之后新建主机时直接选这把钥匙，不用重复粘贴。</span></div>`;
    return;
  }
  list.innerHTML = `<div class="key-list">${keys.map((k) => {
    const head = String(k.privateKey || '').split('\n')[0] || '私钥';
    return `<div class="key-row" data-key-row="${esc(k.id)}">
      <span class="key-ico">🔑</span>
      <div class="key-main">
        <div class="key-name">${esc(k.name || '未命名私钥')}</div>
        <div class="key-sub">${esc(head)} · ${esc(String(k.privateKey || '').length)} 字符</div>
      </div>
      <div class="key-actions">
        <button data-key-edit="${esc(k.id)}" title="编辑">✎</button>
        <button data-key-del="${esc(k.id)}" title="删除">✕</button>
      </div>
    </div>`;
  }).join('')}</div>`;
}

/* ------------------------------ 主机指纹 ------------------------------ */
function fmtHostKeyTime(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

async function loadHostKeys() {
  if (!native || typeof native.hostKeysList !== 'function') return null;
  return native.hostKeysList();
}

async function renderHostKeys() {
  if (state.sideView !== 'hostkeys') return;
  const list = $('#hostList');
  if (hostKeyLoading) return;
  hostKeyLoading = true;
  list.innerHTML = '<div class="empty-panel"><div class="empty-art">🛡️</div><b>正在读取指纹记录</b><span>指纹保存在本机。</span></div>';
  let items = null;
  try { items = await loadHostKeys(); }
  catch { toast('读取主机指纹失败', 'err'); }
  hostKeyLoading = false;
  hostKeyItems = Array.isArray(items) ? [...items].sort((a, b) => String(b.lastSeen || '').localeCompare(String(a.lastSeen || ''))) : [];
  if (state.sideView !== 'hostkeys') return;
  updateMobileChrome();

  const q = activeFilter.trim().toLowerCase();
  const rows = !q ? hostKeyItems : hostKeyItems.filter((h) => [h.host, h.port, h.fingerprint, h.keyType].some((v) => String(v || '').toLowerCase().includes(q)));
  if (!hostKeyItems.length) {
    list.innerHTML = `<div class="empty-panel"><div class="empty-art">🛡️</div><b>还没有指纹记录</b><span>首次连接服务器时确认 SHA256 指纹，之后会自动记录在这里。<br>指纹只保存在本机，不随订阅同步。</span></div>`;
    return;
  }
  if (!rows.length) {
    list.innerHTML = '<div class="empty-panel"><div class="empty-art">🔎</div><b>没有匹配的指纹</b><span>换个主机名、端口或指纹片段再搜一下。</span></div>';
    return;
  }
  list.innerHTML = `<div class="key-list hostkey-manage-list">${rows.map((h) => `
    <div class="key-row hostkey-manage-row" data-hostkey-row="${esc(h.id)}">
      <span class="key-ico">🛡️</span>
      <div class="key-main">
        <div class="key-name">${esc(h.host || '未知主机')}:${esc(h.port || 22)}</div>
        <div class="key-sub">${esc(h.keyType || '未知密钥类型')} · 首次 ${esc(fmtHostKeyTime(h.firstSeen))} · 最近 ${esc(fmtHostKeyTime(h.lastSeen))}</div>
        <div class="hostkey-manage-fp">${esc(h.fingerprint || '')}</div>
      </div>
      <div class="key-actions"><button data-hostkey-del="${esc(h.id)}" title="删除这条指纹">✕</button></div>
    </div>`).join('')}</div>
    <div class="hostkey-manage-note">指纹仅保存在本机，不随订阅同步。删除后，下次连接会重新确认。</div>`;
}

function keyModal(key) {
  const isEdit = !!key;
  const k = key || { id: 'k_' + Date.now().toString(36), name: '', privateKey: '', passphrase: '', createdAt: nowIso(), updatedAt: nowIso() };
  openModal(`<h2>${isEdit ? '编辑私钥' : '添加私钥'}</h2>
    <div class="sub">私钥默认仅保存在本机；登录并开通订阅同步后，会随账号同步到其他客户端。主机引用私钥时不会重复保存私钥内容。</div>
    <div class="field"><label>私钥名称</label><input id="kName" value="${esc(k.name)}" placeholder="例如：阿里云生产机" /></div>
    <div class="field"><label>私钥内容（OpenSSH / PEM）</label><textarea id="kKey" placeholder="-----BEGIN OPENSSH PRIVATE KEY-----">${esc(k.privateKey)}</textarea></div>
    <div class="field"><label>私钥口令（可选）</label><input id="kPass" type="password" value="${esc(k.passphrase || '')}" /></div>
    <div class="modal-actions"><button class="ghost" id="kCancel">取消</button><button class="primary" id="kSave">保存</button></div>`, (close) => {
    $('#kCancel').onclick = close;
    $('#kSave').onclick = () => {
      const name = $('#kName').value.trim();
      const privateKey = $('#kKey').value.trim();
      if (!name) return toast('请填写私钥名称', 'err');
      if (!privateKey) return toast('请粘贴私钥内容', 'err');
      const item = { ...k, name, privateKey, passphrase: $('#kPass').value, updatedAt: nowIso() };
      if (isEdit) state.keys = state.keys.map((x) => (x.id === item.id ? item : x));
      else state.keys.unshift(item);
      persist(); renderKeys(); renderHosts(); close(); syncApi.schedule();
      toast(isEdit ? '私钥已更新' : '私钥已保存', 'ok');
    };
  });
}

$('#hostList').addEventListener('click', async (e) => {
  if (state.sideView === 'hostkeys') {
    const del = e.target.closest('[data-hostkey-del]');
    if (!del) return;
    const item = hostKeyItems.find((x) => x.id === del.dataset.hostkeyDel);
    if (!item) return;
    if (!(await confirmBox('删除主机指纹', `确定删除「${item.host}:${item.port}」的指纹记录？下次连接会重新确认服务器身份。`, '删除'))) return;
    try {
      const res = await native.hostKeyDelete(item.id);
      if (res === false || (res && res.ok === false)) toast('没有找到这条指纹', 'err');
      else toast('指纹已删除', 'ok');
    } catch { toast('删除指纹失败', 'err'); return; }
    renderHostKeys();
    return;
  }
  if (state.sideView !== 'keys') return;
  const edit = e.target.closest('[data-key-edit]');
  if (edit) { const k = state.keys.find((x) => x.id === edit.dataset.keyEdit); if (k) keyModal(k); return; }
  const del = e.target.closest('[data-key-del]');
  if (del) {
    const k = state.keys.find((x) => x.id === del.dataset.keyDel);
    if (!k) return;
    if (!(await confirmBox('删除私钥', `确定删除「${k.name || '未命名私钥'}」？引用它的主机会改成手动填写私钥。`, '删除'))) return;
    state.keys = state.keys.filter((x) => x.id !== k.id);
    state.deletedKeys.push({ id: k.id, updatedAt: nowIso() });
    persist(); renderKeys(); renderHosts(); syncApi.schedule();
    toast('私钥已删除');
  }
});

function hostMenu(id, anchor) {
  const h = state.hosts.find((x) => x.id === id);
  if (!h) return;
  const menu = document.createElement('div');
  menu.className = 'ctx-menu';
  menu.innerHTML = `
    <button data-act="open">打开</button>
    ${connectedHostIds().has(id) ? '<button data-act="disconnect">断开连接</button>' : ''}
    <button data-act="edit">编辑</button>
    <button data-act="dup">复制一份</button>
    <button data-act="del" class="danger-text">删除</button>`;
  document.body.appendChild(menu);
  const rect = anchor.getBoundingClientRect();
  menu.style.left = Math.min(rect.left, window.innerWidth - 150) + 'px';
  menu.style.top = Math.min(rect.bottom + 4, window.innerHeight - 160) + 'px';
  const off = () => { menu.remove(); document.removeEventListener('mousedown', outside); };
  const outside = (ev) => { if (!menu.contains(ev.target)) off(); };
  setTimeout(() => document.addEventListener('mousedown', outside), 0);
  menu.onclick = async (ev) => {
    const act = ev.target.closest('button')?.dataset.act;
    if (!act) return;
    off();
    if (act === 'open') openHostById(id);
    if (act === 'disconnect') disconnectHost(id);
    if (act === 'edit') hostModal(h);
    if (act === 'dup') hostModal({ ...h, id: uid(), name: h.name + ' 副本', updatedAt: nowIso() });
    if (act === 'del') {
      if (!(await confirmBox('删除主机', `确定删除「${h.name || h.host}」？本地保存的密码也会一起删除。`, '删除'))) return;
      state.hosts = state.hosts.filter((x) => x.id !== id);
      state.deletedHosts.push({ id, updatedAt: nowIso() });
      persist(); renderHosts(); syncApi.schedule();
      toast('已删除');
    }
  };
}


/* ------------------------------ 移动端设置页 ------------------------------ */
function fmtBytes(n) {
  if (!n) return '0 KB';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1024 / 1024).toFixed(1) + ' MB';
}

function localBytes() {
  try { return new Blob([localStorage.getItem(KEY) || '']).size; } catch { return 0; }
}

function applyTermSettings() {
  const s = state.settings;
  for (const t of tabs.values()) {
    try {
      t.term.options.fontSize = Number(s.fontSize || 10);
      t.term.options.cursorStyle = s.cursorStyle || 'block';
      t.term.options.scrollback = Number(s.scrollback || 1000);
      t.term.options.theme = termTheme();
      t.term.refresh(0, Math.max(0, t.term.rows - 1));
      t.fit.fit();
      native.resize(t.sid, t.term.cols, t.term.rows);
    } catch {}
  }
}

function settingsRow(act, iconCls, icon, title, value, extra) {
  return `<button class="settings-row" data-set="${act}">
    <span class="set-ico ${iconCls}">${icon}</span>
    <span class="set-main"><b>${title}</b><span>${value}</span></span>
    ${extra || '<span class="set-chev">›</span>'}
  </button>`;
}

function renderSettingsPage() {
  const body = $('#settingsBody');
  if (!body) return;
  const s = state.settings;
  const fsButtons = FS_LEVELS.map((n) => `<button data-fs="${n}" class="${Number(s.fontSize) === n ? 'active' : ''}"><span style="font-size:${n}px">Aa</span></button>`).join('');
  const swatches = Object.entries(TERM_THEMES).map(([key, t]) => `<button data-theme="${key}" class="theme-swatch ${s.theme === key || (!s.theme && key === 'classic') ? 'active' : ''}" title="${t.label}" style="--sw-bg:${t.bg};--sw-fg:${t.fg}">
      <span class="sw-bars"><i style="background:${t.bars[0]}"></i><i style="background:${t.bars[1]}"></i><i style="background:${t.bars[2]}"></i><i style="background:${t.bars[3]}"></i></span>
      <em style="color:${t.fg}">${t.label}</em>
    </button>`).join('');
  const cursorLabel = (CURSOR_STYLES.find(([k]) => k === (s.cursorStyle || 'block')) || CURSOR_STYLES[0])[1];
  const colorIdx = TEXT_COLORS.findIndex(([, hex]) => hex === s.textColor);
  const colorLabel = colorIdx >= 0 ? TEXT_COLORS[colorIdx][0] : '跟随主题';
  const themeNow = TERM_THEMES[s.theme] || TERM_THEMES.classic;
  const fgNow = s.textColor || themeNow.fg;
  const colorDot = fgNow;
  const bgOn = s.backgroundRefresh !== false;
  body.innerHTML = `
    <section class="settings-section">
      <div class="set-title">常规</div>
      <div class="set-group">
        ${settingsRow('language', 'blue', '🌐', '语言', '简体中文')}
      </div>
    </section>
    <section class="settings-section">
      <div class="set-title">终端设置</div>
      <div class="set-group terminal-group">
        <div class="fs-picker" id="fsPicker">${fsButtons}</div>
        <div class="theme-picker" id="themePicker">${swatches}</div>
        <div class="theme-current" id="themeCurrent">当前主题 · ${themeNow.label}</div>
        <div class="term-preview" style="background:${themeNow.bg};color:${fgNow}"><span>root@yunshu</span><b style="color:${themeNow.cursor}">~$</b> ssh 192.168.1.10 <i style="background:${themeNow.cursor}"></i></div>
        ${settingsRow('textColor', 'white', `<i class="color-dot" style="background:${colorDot}"></i>`, '终端字体颜色', colorLabel)}
        ${settingsRow('font', 'coral', 'Aa', '终端字体', 'JetBrains Mono')}
        ${settingsRow('cursor', 'green', 'T', '光标样式', cursorLabel)}
        ${settingsRow('emulation', 'blue', '&lt;/&gt;', '仿真类型', 'xterm-256color')}
        ${settingsRow('scrollback', 'orange', '≣', '缓冲区大小', Number(s.scrollback || 1000) + '行')}
        ${settingsRow('heartbeat', 'pink', '◷', '心跳间隔', Number(s.heartbeat || 30) + 's')}
        ${settingsRow('customKeyboard', 'blue', '⌨', '自定义键盘', '编辑终端输入面板的扩展按键分组')}
        ${settingsRow('keybar', 'purple', '⚯', '键盘快捷键栏', '编辑终端键盘顶部的一行快捷按键')}
      </div>
    </section>
    <section class="settings-section">
      <div class="set-title">会话设置</div>
      <div class="set-group">
        ${settingsRow('background', 'green', '↻', '后台刷新', '为终端会话延长保活时间', `<span class="set-switch ${bgOn ? 'on' : ''}"></span>`)}
      </div>
    </section>
    <section class="settings-section">
      <div class="set-title">存储管理</div>
      <div class="set-group">
        ${settingsRow('storage', 'purple', '▤', '本地存储', '管理本地存储数据（' + fmtBytes(localBytes()) + '）')}
      </div>
    </section>
    <section class="settings-section">
      <div class="set-title">关于与更新</div>
      <div class="set-group">
        ${settingsRow('autoUpdate', 'green', '↻', '自动检查更新', state.settings.autoUpdate === false ? '已关闭，只能手动检查' : '已开启，启动时检查，并每 12 小时检查一次', `<span class="set-switch ${state.settings.autoUpdate === false ? '' : 'on'}"></span>`)}
        ${settingsRow('update', 'blue', '⇪', '软件更新', updateSummary(), updateExtra())}
      </div>
    </section>`;
}

async function wipeLocalData() {
  if (!(await confirmBox('清空本地数据', '将删除本机保存的主机、密码、历史和传输记录（服务器上的同步数据不受影响）。', '清空'))) return false;
  localStorage.removeItem(KEY);
  forgetDesktopAuth();
  state = DEFAULTS();
  persist(true);
  for (const sid of [...tabs.keys()]) closeTab(sid);
  renderSide(); renderAccount(); renderTabs(); syncApi.badge();
  showMobilePage('control');
  toast('已清空本地数据');
  return true;
}

function openStorageManager() {
  openModal(`<h2>本地存储</h2>
    <div class="sub">本机当前占用约 ${fmtBytes(localBytes())}。清空后只影响这台设备，服务器上的同步数据不会删除。</div>
    <div class="info-list" style="padding:0">
      <div class="info-row"><span>主机</span><span>${state.hosts.length} 台</span></div>
      <div class="info-row"><span>快捷指令</span><span>${(state.snippets || []).length} 个指令包</span></div>
      <div class="info-row"><span>私钥</span><span>${(state.keys || []).length} 个</span></div>
    </div>
    <div class="modal-actions"><button class="ghost" id="stCancel">关闭</button><button class="danger ghost" id="stWipe">清空本地数据</button></div>`, (close) => {
    $('#stCancel').onclick = close;
    $('#stWipe').onclick = async () => { const done = await wipeLocalData(); if (done) close(); };
  });
}

function keybarConfigModal() {
  const selected = currentKeybarKeys();
  const groups = ['基础', '方向', 'Ctrl 组合', '符号', '文件操作'];
  const checks = groups.map((group) => {
    const items = KEYS.map((k, i) => k.group === group ? `<label class="key-option"><input type="checkbox" value="${i}" ${selected.includes(i) ? 'checked' : ''} /><span>${esc(k.label)}</span></label>` : '').join('');
    return items ? `<div class="key-group"><div class="key-group-title">${group}</div><div class="key-options">${items}</div></div>` : '';
  }).join('');
  openModal(`<h2>键盘快捷键栏</h2>
    <div class="sub">勾选终端连接后显示在键盘上方的按键，左右滑动查看全部。Ctrl 是组合键：点亮后再按键盘上的字母或快捷键，只生效一次。</div>
    <div id="keyOptions">${checks}</div>
    <div class="modal-actions"><button class="ghost" id="kbCancel">取消</button><button class="primary" id="kbSave">保存</button></div>`, (close) => {
    $('#kbCancel').onclick = close;
    $('#kbSave').onclick = () => {
      const picked = [...$('#keyOptions').querySelectorAll('input:checked')].map((x) => Number(x.value));
      if (!picked.length) return toast('至少保留一个按键', 'err');
      state.settings.keybarKeys = picked;
      persist();
      renderKeybar();
      close();
      renderSettingsPage();
      toast('快捷键栏已更新', 'ok');
    };
  });
}

/* ------------------------------ 新建连接：选择已保存主机 ------------------------------ */
function newConnectionModal() {
  if (!state.hosts.length) {
    toast('还没有主机，先添加一台', 'ok');
    return hostModal(null);
  }
  const row = (h) => {
    const connected = connectedHostIds().has(h.id);
    return `<button type="button" class="quick-host-row" data-quick-host="${esc(h.id)}">
      <span class="quick-host-ico">${osIcon(hostOsKey(h))}</span>
      <span class="quick-host-main"><b>${esc(h.name || h.host)}</b><em>${esc(h.username || 'root')}@${esc(h.host)}:${esc(h.port || 22)}</em></span>
      <span class="quick-host-meta">${connected ? '<i class="quick-host-dot"></i>已连接' : esc(h.group || '默认')}</span>
    </button>`;
  };
  openModal(`<h2>新建连接</h2>
    <div class="sub">选择一台已保存的主机，直接打开终端；需要新机器就点下面的「新建主机」。</div>
    <div class="quick-host-search"><input id="quickHostSearch" placeholder="搜索主机名称、地址或分组" autocomplete="off"></div>
    <div id="quickHostList" class="quick-host-list"></div>
    <div class="modal-actions">
      <button class="ghost" id="quickCancel">取消</button>
      <button class="primary" id="quickAddHost">＋ 新建主机</button>
    </div>`, (close) => {
    const input = $('#quickHostSearch');
    const list = $('#quickHostList');
    const draw = () => {
      const q = (input.value || '').trim().toLowerCase();
      const items = state.hosts.filter((h) => !q || [h.name, h.host, h.username, h.group].some((v) => String(v || '').toLowerCase().includes(q)));
      list.innerHTML = items.length ? items.map(row).join('') : '<div class="quick-host-empty">没有匹配的主机</div>';
    };
    input.addEventListener('input', draw);
    draw();
    setTimeout(() => input.focus(), 30);
    list.addEventListener('click', (e) => {
      const b = e.target.closest('[data-quick-host]');
      if (!b) return;
      const host = state.hosts.find((h) => h.id === b.dataset.quickHost);
      if (!host) return;
      close();
      openHostById(host.id);
    });
    $('#quickCancel').onclick = close;
    $('#quickAddHost').onclick = () => { close(); hostModal(null); };
  });
}

/* ------------------------------ 主机编辑弹窗 ------------------------------ */
function hostModal(host) {
  const isNew = !host;
  const h = host || { id: uid(), name: '', host: '', port: 22, username: '', authType: 'password', password: '', privateKey: '', passphrase: '', group: '', persistent: false, os: 'auto', detectedOs: '' };
  const showKey = h.authType === 'key';
  const hasSavedKey = !!(h.keyId && (state.keys || []).some((k) => k.id === h.keyId));
  const keyOptions = (state.keys || []).map((k) => `<option value="${esc(k.id)}" ${h.keyId === k.id ? 'selected' : ''}>${esc(k.name || '未命名私钥')}</option>`).join('');
  const osOptions = ['auto', 'ubuntu', 'debian', 'centos', 'rocky', 'almalinux', 'fedora', 'alpine', 'arch', 'opensuse', 'openwrt', 'kali', 'freebsd', 'linux', 'windows', 'macos']
    .map((k) => `<option value="${k}" ${(h.os || 'auto') === k ? 'selected' : ''}>${k === 'auto' ? '自动识别（连接后按系统显示）' : (OS_ICONS[k] ? OS_ICONS[k].label : k)}</option>`).join('');
  openModal(`
    <h2>${isNew ? '新建主机' : '编辑主机'}</h2>
    <div class="sub">凭据只保存在本机；登录云枢并开启自动同步后，主机会同步到你的其他设备。</div>
    <div class="row2">
      <div class="field"><label>名称</label><input id="fName" value="${esc(h.name)}" placeholder="开发机" /></div>
      <div class="field"><label>分组</label><input id="fGroup" value="${esc(h.group)}" placeholder="默认" /></div>
    </div>
    <div class="row2">
      <div class="field" style="flex:2"><label>主机地址</label><input id="fHost" value="${esc(h.host)}" placeholder="192.168.1.10 或 example.com" /></div>
      <div class="field" style="flex:1"><label>端口</label><input id="fPort" value="${esc(h.port || 22)}" /></div>
    </div>
    <div class="row2">
      <div class="field"><label>用户名</label><input id="fUser" value="${esc(h.username)}" placeholder="root" /></div>
      <div class="field"><label>系统图标</label><select id="fOs">${osOptions}</select></div>
    </div>
    <div class="field"><label>认证方式</label>
      <div class="seg" id="authSeg">
        <button data-auth="password" class="${showKey ? '' : 'active'}">密码</button>
        <button data-auth="key" class="${showKey ? 'active' : ''}">私钥</button>
      </div>
    </div>
    <div id="pwdBox" class="field" ${showKey ? 'hidden' : ''}><label>密码</label><input id="fPwd" type="password" value="${esc(h.password)}" /></div>
    <div id="keyBox" ${showKey ? '' : 'hidden'}>
      <div class="field"><label>使用已保存的私钥</label>
        <select id="fKeySel"><option value="">手动粘贴私钥</option>${keyOptions}</select>
      </div>
      <div id="manualKeyBox" ${hasSavedKey ? 'hidden' : ''}>
        <div class="field"><label>私钥（OpenSSH / PEM，粘贴内容）</label><textarea id="fKey" placeholder="-----BEGIN OPENSSH PRIVATE KEY-----">${esc(h.privateKey)}</textarea></div>
        <div class="field"><label>私钥口令（可选）</label><input id="fPass" type="password" value="${esc(h.passphrase)}" /></div>
      </div>
    </div>
    <label class="checkline"><input type="checkbox" id="fPersist" ${h.persistent ? 'checked' : ''} /> 使用 tmux 持久会话（断线/换设备后可接管同一画面）</label>
    <div class="modal-actions">
      <button class="ghost" id="mCancel">取消</button>
      <button class="ghost" id="mTest">测试连接</button>
      <button class="primary" id="mSave">保存</button>
    </div>`, (close) => {
    let auth = h.authType;
    const seg = $('#authSeg');
    const refreshKeyBox = () => {
      const sel = $('#fKeySel');
      $('#manualKeyBox').hidden = !!(sel && sel.value);
    };
    if ($('#fKeySel')) $('#fKeySel').onchange = refreshKeyBox;
    seg.onclick = (e) => {
      const b = e.target.closest('[data-auth]'); if (!b) return;
      auth = b.dataset.auth;
      [...seg.children].forEach((x) => x.classList.toggle('active', x.dataset.auth === auth));
      $('#pwdBox').hidden = auth === 'key';
      $('#keyBox').hidden = auth !== 'key';
      refreshKeyBox();
    };
    const collect = () => {
      const keyId = auth === 'key' && $('#fKeySel') ? $('#fKeySel').value : '';
      return {
        id: h.id, name: $('#fName').value.trim(), group: $('#fGroup').value.trim(),
        host: $('#fHost').value.trim(), port: parseInt($('#fPort').value, 10) || 22,
        username: $('#fUser').value.trim(), authType: auth, os: $('#fOs').value,
        keyId,
        password: auth === 'password' ? $('#fPwd').value : '',
        privateKey: auth === 'key' && !keyId ? $('#fKey').value : '',
        passphrase: auth === 'key' && !keyId ? $('#fPass').value : '',
        persistent: $('#fPersist').checked, updatedAt: nowIso()
      };
    };
    $('#mCancel').onclick = close;
    $('#mTest').onclick = async () => {
      const c = collect();
      if (!c.host || !c.username) return toast('请填写地址和用户名', 'err');
      const b = $('#mTest'); b.disabled = true; b.textContent = '连接中…';
      try {
        const r = await native.testConnection(resolveHostSecrets({ ...c, id: 'test-' + c.id }));
        toast(`连接成功 · ${r.latency || 0}ms · ${r.banner || 'SSH 2.0'}`, 'ok');
      } catch (err) { toast('连接失败：' + err.message, 'err'); }
      b.disabled = false; b.textContent = '测试连接';
    };
    $('#mSave').onclick = () => {
      const c = collect();
      if (!c.host) return toast('请填写主机地址', 'err');
      if (!c.username) return toast('请填写用户名', 'err');
      if (!c.name) c.name = c.username + '@' + c.host;
      if (isNew) state.hosts.unshift(c);
      else state.hosts = state.hosts.map((x) => (x.id === c.id ? { ...x, ...c } : x));
      persist(); renderHosts(); renderKeys(); close(); syncApi.schedule();
      toast(isNew ? '主机已添加' : '已保存', 'ok');
      if (isNew) openHostById(c.id);
    };
  });
}

/* ------------------------------ 终端标签 ------------------------------ */
const tabs = new Map(); // sid -> tab
let activeSid = null;
const openTabs = new Set(); // hostId 集合（用于侧栏高亮）
let seq = 0;
let mobilePage = 'control';
let mobilePreviousPage = null;
const isMobile = () => native.platform !== 'desktop' && window.innerWidth <= 860;

function activeTab() { return activeSid ? tabs.get(activeSid) : null; }
function activeHost() { const t = activeTab(); return t ? state.hosts.find((h) => h.id === t.hostId) : null; }

function updateKeybar() {
  const t = activeTab();
  const show = !!(t && t.status === 'connected' && !isMobile());
  const bar = $('#keybar');
  if (bar) bar.hidden = !show;
}

function updateMobileChrome() {
  const page = mobilePage;
  document.querySelectorAll('#mobileNav [data-mobile]').forEach((b) => {
    const key = b.dataset.mobile;
    const active = key === page || (key === 'control' && ['hosts', 'packs', 'keys', 'hostkeys', 'terminal'].includes(page)) || (key === 'me' && ['settings', 'account', 'about'].includes(page));
    b.classList.toggle('active', active);
  });
  $('#mobileHostCount').textContent = String(state.hosts.length);
  $('#mobilePackCount').textContent = String((state.snippets || []).length);
  $('#mobileKeyCount').textContent = String((state.keys || []).length);
  $('#mobileHostKeyCount').textContent = String(hostKeyItems.length);
  if (desktopNavMode) {
    const tabsBar = $('#tabs');
    const status = $('#statusbar');
    if (tabsBar) tabsBar.hidden = page !== 'terminal';
    if (status) status.hidden = page !== 'terminal';
    $('#mobileControl').hidden = page !== 'control';
    $('#connectPage').hidden = page !== 'connect';
    $('#mePage').hidden = page !== 'me';
    $('#settingsPage').hidden = page !== 'settings';
    $('#accountPage').hidden = page !== 'account';
    $('#aboutPage').hidden = page !== 'about';
    const dock = $('#termDock');
    if (dock) dock.hidden = true;
    if ($('#main')) $('#main').classList.toggle('terminal-mode', page === 'terminal');
    if ($('#mobileNav')) $('#mobileNav').hidden = false;
    updateKeybar();
    return;
  }
  if (isMobile()) {
    const tabsBar = $('#tabs');
    const status = $('#statusbar');
    if (tabsBar) tabsBar.hidden = true;
    if (status) status.hidden = true;
    $('#mobileControl').hidden = page !== 'control';
    $('#connectPage').hidden = page !== 'connect';
    $('#mePage').hidden = page !== 'me';
    $('#settingsPage').hidden = page !== 'settings';
    $('#accountPage').hidden = page !== 'account';
    $('#aboutPage').hidden = page !== 'about';
    const dock = $('#termDock');
    const showDock = page === 'terminal' && !!activeTab();
    if (dock) { dock.hidden = !showDock; if (showDock) renderTermDock(); }
    if ($('#main')) $('#main').classList.toggle('terminal-mode', page === 'terminal');
    if ($('#mobileNav')) $('#mobileNav').hidden = page === 'terminal';
  }
  updateKeybar();
}

function showMobilePage(page) {
  if (!isMobile() && !desktopNavMode) return;
  if (page === 'terminal' && !activeTab()) page = 'control';
  if (page === 'terminal' && mobilePage !== 'terminal') mobilePreviousPage = mobilePage;
  mobilePage = page;
  for (const t of tabs.values()) t.wrap.classList.toggle('hidden', page !== 'terminal' || t.sid !== activeSid);
  $('#welcome').hidden = !['hosts', 'packs', 'keys', 'hostkeys'].includes(page);
  if (['hosts', 'packs', 'keys', 'hostkeys'].includes(page)) {
    setSideView(page);
    renderSide();
  } else if (page === 'connect') {
    renderMobileConnect();
  } else if (page === 'settings') {
    renderSettingsPage();
  } else if (page === 'account') {
    renderAccountPage();
  } else if (page === 'about') {
    renderAboutPage();
  } else if (page === 'terminal') {
    const t = activeTab();
    if (t) { setTimeout(() => { try { t.fit.fit(); native.resize(t.sid, t.term.cols, t.term.rows); t.term.focus(); } catch {} }, 30); }
  }
  updateMobileChrome();
}

function clearRecentHost(id) {
  if (!state.hosts.some((x) => x.id === id)) return;
  if (state.recent) delete state.recent[id];
  state.recentHidden = state.recentHidden || {};
  state.recentHidden[id] = nowIso();
  persist(true);
  renderHosts();
  renderMobileConnect();
}

function renderMobileConnect() {
  const list = $('#mobileRecentList');
  if (!list) return;
  const rows = state.hosts
    .map((h) => ({ h, at: recentAt(h) }))
    .filter((x) => x.at)
    .sort((a, b) => String(b.at).localeCompare(String(a.at)))
    .slice(0, 8);
  if (!rows.length) {
    list.innerHTML = '<div class="conn-empty">还没有历史连接。<br>连接过的主机会出现在这里；已连接时点 ✕ 断开，未连接时点 ✕ 移除记录。</div>';
    return;
  }
  list.innerHTML = rows.map(({ h }) => {
    const os = hostOsKey(h);
    const label = (OS_ICONS[os] ? OS_ICONS[os].label : 'Linux').toLowerCase();
    const online = [...tabs.values()].some((t) => t.hostId === h.id && t.status === 'connected');
  return `<div class="conn-card" data-conn-host="${esc(h.id)}">
      ${osIcon(os)}
      <div class="conn-main">
        <div class="conn-name">${online ? '<span class="conn-dot" title="在线"></span>' : ''}${esc(h.name || h.host)}</div>
        <div class="conn-sub">ssh ${esc(h.username || 'root')} ${esc(label)}</div>
      </div>
      <button class="conn-clear ${online ? 'disconnect-x' : ''}" data-conn-clear="${esc(h.id)}" title="${online ? '断开连接' : '从历史连接移除'}">✕</button>
    </div>`;
  }).join('');
}

function parseQuickConnect(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const m = raw.match(/^ssh\s+(?:([^\s@]+)@)?([^\s]+)(?:\s+-p\s+(\d+))?$/) || raw.match(/^(?:([^\s@]+)@)?([^\s]+)(?:\s+-p\s+(\d+))?$/);
  if (!m) return null;
  return { username: m[1] || 'root', host: m[2], port: Number(m[3] || 22) };
}

function quickConnect() {
  const input = $('#quickConnectInput');
  const parsed = parseQuickConnect(input && input.value);
  if (!parsed) { toast('格式示例：ssh root@1.2.3.4 -p 22', 'err'); return; }
  const found = state.hosts.find((h) => String(h.host).toLowerCase() === parsed.host.toLowerCase() && Number(h.port || 22) === parsed.port && String(h.username || 'root') === parsed.username);
  if (!found) { toast(`没有找到 ${parsed.username}@${parsed.host}:${parsed.port}，请先在「主机」里添加`, 'err'); return; }
  input.value = '';
  openHostById(found.id);
}

function openHostById(hostId, opts) {
  const host = state.hosts.find((h) => h.id === hostId);
  if (!host) return;
  const existing = [...tabs.values()].find((t) => t.hostId === hostId);
  if (existing && !(opts && opts.forceNew)) { activateTab(existing.sid); return; }
  connectHost(host, opts);
}

/* 终端容器尺寸变化就重新适配：首次显示、侧栏开关、窗口缩放都不再算错行数 */
function watchTermSize(wrap, fit, sid, term) {
  if (typeof ResizeObserver !== 'function') return;
  const ro = new ResizeObserver(() => {
    if (wrap.classList.contains('hidden')) return;
    try {
      fit.fit();
      native.resize(sid, term.cols, term.rows);
    } catch {}
  });
  ro.observe(wrap);
  wrap.__ro = ro;
}

async function connectHost(host, opts) {
  const sid = 't' + ++seq + '_' + Date.now().toString(36);
  const tab = { sid, hostId: host.id, name: (opts && opts.label) || host.name || host.host, status: 'connecting', term: null, fit: null, wrap: null, buffer: '', cmd: '' };
  tabs.set(sid, tab);
  openTabs.add(host.id);

  const wrap = document.createElement('div');
  wrap.className = 'term-wrap';
  $('#stage').appendChild(wrap);
  tab.wrap = wrap;

  const term = new Terminal({
    fontSize: state.settings.fontSize, fontFamily: 'JetBrains Mono, Cascadia Mono, Consolas, monospace',
    cursorBlink: true, scrollback: 8000, convertEol: false, allowProposedApi: true,
    theme: termTheme(), cursorStyle: state.settings.cursorStyle || 'block', scrollback: Number(state.settings.scrollback || 1000)
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.open(wrap);
  try { fit.fit(); } catch {}
  tab.term = term; tab.fit = fit;
  watchTermSize(wrap, fit, sid, term);

  term.onData((data) => {
    // Ctrl/Alt 取一次修饰：点亮后，键盘输入的下一个字符也按组合发送
    if ((keybarCtrl || termAlt) && data.length === 1 && data.charCodeAt(0) >= 32) {
      if (keybarCtrl) data = ctrlSequence({ send: data });
      if (termAlt) data = '\x1b' + data;
      keybarCtrl = false;
      termAlt = false;
      syncTermMods();
    }
    // 过滤终端对设备属性查询的自动应答，避免把 ESC[>0;276;0c 回显到 shell
    data = data.replace(/\x1b\[[?>=]?[0-9;:]*[Rc]/g, '');
    if (!data) return;
    native.write(sid, data);
    // 历史命令只统计可见输入，过滤括号粘贴标记和方向键等 CSI 控制序列
    const inputForHistory = stripTerminalControls(data);
    for (const ch of inputForHistory) {
      if (ch === '\r') {
        const cmd = tab.cmd.trim();
        if (cmd) addHistory(host, cmd);
        tab.cmd = '';
      } else if (ch === '\x7f') tab.cmd = tab.cmd.slice(0, -1);
      else if (ch === '\x03' || ch === '\x15') tab.cmd = '';
      else if (ch >= ' ') tab.cmd += ch;
    }
  });
  term.onResize(({ cols, rows }) => native.resize(sid, cols, rows));
  term.onSelectionChange(() => {
    const sel = term.getSelection();
    if (sel) native.setSelection(sel);
  });

  // 终端复制/粘贴：Windows 支持 Ctrl+C（有选中时复制，无选中继续发送 SIGINT）、Ctrl+V
  const writeClipboard = async (text) => {
    const value = String(text == null ? '' : text);
    if (!value) throw new Error('没有可复制的内容');
    if (native.clipboardWrite) {
      const result = await Promise.resolve(native.clipboardWrite(value));
      if (result !== false) return true;
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
    throw new Error('系统剪贴板不可用');
  };
  const copyTermSelection = () => {
    const s = term.getSelection();
    if (!s) return false;
    writeClipboard(s).catch((e) => toast('复制失败：' + e.message, 'err'));
    return true;
  };
  const pasteIntoTerm = () => {
    native.clipboardRead().then((t) => { if (t) term.paste(String(t)); });
  };
  const copySelectionWithToast = () => {
    const sel = term.getSelection();
    if (!sel) return false;
    writeClipboard(sel).then(() => toast('已复制选中内容', 'ok')).catch((e) => toast('复制失败：' + e.message, 'err'));
    return true;
  };
  const copyAllTerm = () => {
    term.selectAll();
    const raw = term.getSelection();
    term.clearSelection();
    const all = String(raw || '').replace(/[ \t]+$/gm, '').replace(/\n+$/, '');
    if (!all) return toast('终端没有可复制的内容', 'err');
    writeClipboard(all).then(() => toast('已复制全部', 'ok')).catch((e) => toast('复制失败：' + e.message, 'err'));
  };

  // 安卓 WebView 里 xterm 自己的选区既不一定产生，也不一定画得出来。
  // 选字模式改为独立覆盖层：拖动时自己画高亮，松手只保留选区，点「复制」才写剪贴板。
  let termSelecting = false, termSelLayer = null, termSelPaint = null, termSelTouch = null, termSelHandleStart = null, termSelHandleEnd = null;
  let termSelBar = null, termSelHostbar = null;
  let termSelCount = null, termSelRange = null, termSelCopy = null;
  let termLoupe = null, termLoupeCanvas = null, termLoupeCtx = null;
  let termSelAnchor = null, termSelFocus = null, termSelDragging = false, termSelAdjust = null;
  const termSelScreen = () => wrap.querySelector('.xterm-screen');
  const termRowEls = () => {
    const screen = termSelScreen();
    return screen ? [...screen.querySelectorAll('.xterm-rows > div')] : [];
  };
  const rowAtPoint = (y) => {
    const rows = termRowEls();
    if (!rows.length) return -1;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i].getBoundingClientRect();
      if (y >= r.top && y < r.bottom) return i;
    }
    const first = rows[0].getBoundingClientRect();
    const last = rows[rows.length - 1].getBoundingClientRect();
    return y < first.top ? 0 : rows.length - 1;
  };
  const bufferLine = (row) => {
    try { return term.buffer.active.getLine(row); } catch { return null; }
  };
  const bufferLineText = (row) => {
    const line = bufferLine(row);
    return line ? line.translateToString(true) : '';
  };
  const cellAtPoint = (x, y) => {
    const screen = termSelScreen();
    if (!screen || !term.cols || !term.rows) return null;
    const r = screen.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    const row = rowAtPoint(y);
    if (row < 0) return null;
    const col = Math.max(0, Math.min(term.cols - 1, Math.floor((x - r.left) / (r.width / term.cols))));
    return { col, row: term.buffer.active.viewportY + row };
  };
  const normalizeRange = (a, b) => {
    if (!a || !b) return null;
    if (a.row > b.row || (a.row === b.row && a.col > b.col)) return { start: b, end: a };
    return { start: a, end: b };
  };
  const selectionText = () => {
    const range = normalizeRange(termSelAnchor, termSelFocus);
    if (!range) return '';
    const { start, end } = range;
    let out = '';
    for (let row = start.row; row <= end.row; row++) {
      const line = bufferLine(row);
      if (!line) { if (row < end.row) out += '\n'; continue; }
      const maxCol = Math.max(0, line.length - 1);
      const from = row === start.row ? Math.min(start.col, maxCol) : 0;
      const to = row === end.row ? Math.min(end.col, maxCol) : maxCol;
      if (to >= from) out += line.translateToString(true, from, to + 1);
      if (row < end.row) {
        const next = bufferLine(row + 1);
        if (!(next && next.isWrapped)) out += '\n';
      }
    }
    return out.replace(/[ \t]+$/gm, '').replace(/\n+$/, '');
  };
  const paintTermSelection = () => {
    if (!termSelPaint) return;
    termSelPaint.innerHTML = '';
    const range = normalizeRange(termSelAnchor, termSelFocus);
    const screen = termSelScreen();
    if (!range || !screen || !term.cols || !term.rows) {
      if (termSelHandleStart) termSelHandleStart.style.display = 'none';
      if (termSelHandleEnd) termSelHandleEnd.style.display = 'none';
      return;
    }
    const sr = screen.getBoundingClientRect();
    const wr = wrap.getBoundingClientRect();
    const rowEls = termRowEls();
    const cellW = sr.width / term.cols;
    const viewportY = term.buffer.active.viewportY;
    const first = Math.max(range.start.row, viewportY);
    const last = Math.min(range.end.row, viewportY + term.rows - 1);
    for (let row = first; row <= last; row++) {
      const rowEl = rowEls[row - viewportY];
      if (!rowEl) continue;
      const rowRect = rowEl.getBoundingClientRect();
      const line = bufferLine(row);
      const maxCol = line ? Math.max(0, line.length - 1) : term.cols - 1;
      let from = row === range.start.row ? Math.min(range.start.col, maxCol) : 0;
      let to = row === range.end.row ? Math.min(range.end.col, maxCol) : term.cols - 1;
      if (row !== range.start.row) from = 0;
      if (row !== range.end.row) to = maxCol;
      if (to < from) continue;
      const block = document.createElement('div');
      block.className = 'term-select-block';
      if (row === range.start.row) block.classList.add('range-top');
      if (row === range.end.row) block.classList.add('range-bottom');
      block.style.left = (sr.left - wr.left + from * cellW) + 'px';
      block.style.top = (rowRect.top - wr.top) + 'px';
      block.style.width = ((to - from + 1) * cellW) + 'px';
      block.style.height = rowRect.height + 'px';
      block.style.background = 'var(--sel-fill, rgba(61,220,151,.27))';
      if (row === range.start.row) block.style.borderTop = '1px solid var(--sel-line, rgba(125,240,189,.55))';
      if (row === range.end.row) block.style.borderBottom = '1px solid var(--sel-line, rgba(125,240,189,.55))';
      termSelPaint.appendChild(block);
    }
    const placeHandle = (el, point, kind, edge) => {
      if (!el) return;
      if (!point || point.row < first || point.row > last) { el.style.display = 'none'; return; }
      const rowEl = rowEls[point.row - viewportY];
      if (!rowEl) { el.style.display = 'none'; return; }
      const rowRect = rowEl.getBoundingClientRect();
      const line = bufferLine(point.row);
      const maxCol = line ? Math.max(0, line.length - 1) : term.cols - 1;
      const col = Math.max(0, Math.min(point.col, maxCol));
      let centerY = rowRect.top - wr.top + rowRect.height / 2;
      let inside = false;
      if (kind === 'start') {
        centerY = rowRect.top - wr.top - 15;
        if (centerY < 18) { centerY = rowRect.top - wr.top + rowRect.height / 2; inside = true; }
      } else {
        centerY = rowRect.bottom - wr.top + 15;
        if (centerY > wr.height - 18) { centerY = rowRect.top - wr.top + rowRect.height / 2; inside = true; }
      }
      el.className = 'term-select-handle ' + kind + (inside ? ' inside' : '') + (termSelAdjust === kind ? ' active' : '');
      el.dataset.kind = kind;
      el.style.display = 'block';
      el.style.left = (sr.left - wr.left + (edge === 'right' ? col + 1 : col) * cellW) + 'px';
      el.style.top = centerY + 'px';
    };
    const same = range.start.row === range.end.row && range.start.col === range.end.col;
    placeHandle(termSelHandleStart, range.start, 'start', 'left');
    if (!same || termSelAdjust === 'end') placeHandle(termSelHandleEnd, range.end, 'end', 'right');
    else if (termSelHandleEnd) termSelHandleEnd.style.display = 'none';
  };
  const updateTermSelection = () => {
    if (!termSelCount || !termSelCopy) return;
    const text = selectionText();
    paintTermSelection();
    if (!text) {
      termSelCount.textContent = '按住拖动选择文字';
      termSelCount.classList.add('muted');
      if (termSelRange) termSelRange.textContent = '';
      termSelCopy.disabled = true;
      return;
    }
    const label = (p) => `${p.row - term.buffer.active.viewportY + 1}:${p.col + 1}`;
    const range = normalizeRange(termSelAnchor, termSelFocus);
    termSelCount.classList.remove('muted', 'err');
    if (termSelAdjust) {
      termSelCount.textContent = `正在调整${termSelAdjust === 'start' ? '起点' : '终点'}`;
    } else {
      termSelCount.textContent = '已选 ' + text.replace(/\n/g, '').length + ' 个字符';
    }
    if (termSelRange) termSelRange.textContent = `起点 ${label(range.start)} → 终点 ${label(range.end)}`;
    termSelCopy.disabled = false;
  };
  const destroyLoupe = () => {
    if (termLoupe) { termLoupe.remove(); termLoupe = null; }
    termLoupeCanvas = termLoupeCtx = null;
  };
  const updateLoupe = (x, y, p) => {
    if (!p) return destroyLoupe();
    const screen = termSelScreen();
    if (!screen) return;
    const sr = screen.getBoundingClientRect();
    const rowEls = termRowEls();
    const localRow = p.row - term.buffer.active.viewportY;
    const rowRect = rowEls[localRow] ? rowEls[localRow].getBoundingClientRect() : null;
    if (!rowRect || !term.cols) return;
    const cellW = sr.width / term.cols;
    const cellH = rowRect.height;
    const theme = TERM_THEMES[state.settings.theme] || TERM_THEMES.classic;
    const accent = theme.cursor || '#3ddc97';
    const bg = theme.bg || '#07100c';
    const fg = state.settings.textColor || theme.fg || '#d7e2ea';
    const currentText = isLightColor(bg) ? fg : '#ffffff';
    const W = 104, H = 52;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (!termLoupe) {
      termLoupe = document.createElement('div');
      termLoupe.className = 'term-loupe';
      termLoupe.innerHTML = '<canvas class="term-loupe-canvas"></canvas>';
      document.body.appendChild(termLoupe);
      termLoupeCanvas = termLoupe.querySelector('.term-loupe-canvas');
      termLoupeCanvas.width = W * dpr;
      termLoupeCanvas.height = H * dpr;
      termLoupeCtx = termLoupeCanvas.getContext('2d');
    }
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const vh = document.documentElement.clientHeight || window.innerHeight;
    const left = Math.min(Math.max(8, x - W / 2), Math.max(8, vw - W - 8));
    // 镜片底部与手指留出更大间距，避免拖动时被手掌或拇指挡住。
    let top = y - H - 42;
    let below = false;
    if (top < 8) { top = y + 20; below = true; }
    top = Math.min(top, Math.max(8, vh - H - 8));
    termLoupe.style.left = left + 'px';
    termLoupe.style.top = top + 'px';
    termLoupe.style.setProperty('--lens-bg', bg);
    termLoupe.style.setProperty('--lens-accent', accent);
    termLoupe.style.setProperty('--lens-fg', fg);
    termLoupe.classList.toggle('below', below);
    termLoupe.dataset.row = p.row;
    termLoupe.dataset.col = p.col;

    const ctx = termLoupeCtx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.save();
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // iOS 风格的圆角长方形镜片：放大手指下的区域，当前字符保持居中。
    const scale = 1.72;
    const rowH = Math.max(14, cellH * scale);
    const colW = Math.max(8, cellW * scale);
    const currentX = W / 2 - colW / 2;
    const currentY = H / 2 - rowH / 2;
    ctx.font = `${Math.round(rowH * 0.92)}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';

    const spanRows = Math.ceil(H / 2 / rowH) + 2;
    const spanCols = Math.ceil(W / 2 / colW) + 2;
    for (let dr = -spanRows; dr <= spanRows; dr++) {
      const row = localRow + dr;
      if (row < 0 || row >= rowEls.length) continue;
      const line = term.buffer.active.getLine(p.row + dr);
      if (!line) continue;
      const y = currentY + dr * rowH;
      if (y < -rowH || y > H + rowH) continue;
      for (let dc = -spanCols; dc <= spanCols; dc++) {
        const col = p.col + dc;
        if (col < 0 || col >= term.cols) continue;
        const cell = line.getCell(col);
        if (!cell) continue;
        const width = cell.getWidth();
        if (width === 0) continue;
        const chars = cell.getChars() || ' ';
        const cx = currentX + dc * colW;
        if (cx < -colW || cx > W + colW) continue;
        const isCurrent = dr === 0 && dc === 0;
        if (isCurrent) {
          ctx.fillStyle = hexToRgba(accent, .16);
          ctx.fillRect(cx + 1, y + 1, colW - 2, rowH - 2);
          ctx.fillStyle = accent;
          ctx.fillRect(cx, y + 1, 2, rowH - 2);
          ctx.fillStyle = currentText;
        } else {
          ctx.fillStyle = fg;
        }
        ctx.fillText(chars, cx + 3, y + rowH / 2);
        if (width === 2) dc++;
      }
    }

    // 镜片四周的暗角，让圆角矩形边界更接近 iOS 的玻璃放大镜。
    const vignette = ctx.createRadialGradient(W / 2, H / 2, H * 0.16, W / 2, H / 2, Math.max(W, H) * 0.72);
    vignette.addColorStop(0, 'rgba(0,0,0,0)');
    vignette.addColorStop(1, 'rgba(0,0,0,.38)');
    ctx.fillStyle = vignette;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  };
  const pointAfter = (a, b) => a && b && (a.row > b.row || (a.row === b.row && a.col > b.col));
  const termAdjustMove = (e) => {
    if (!termSelAdjust || e.touches.length !== 1) return;
    e.preventDefault(); e.stopPropagation();
    const t = e.touches[0];
    const p = cellAtPoint(t.clientX, t.clientY);
    if (!p) return;
    let q = { col: p.col, row: p.row };
    if (termSelAdjust === 'start') {
      if (pointAfter(q, termSelFocus)) q = { col: termSelFocus.col, row: termSelFocus.row };
      termSelAnchor = q;
    } else {
      if (pointAfter(termSelAnchor, q)) q = { col: termSelAnchor.col, row: termSelAnchor.row };
      termSelFocus = q;
    }
    updateTermSelection();
    updateLoupe(t.clientX, t.clientY, q);
  };
  const termAdjustEnd = (e) => {
    if (!termSelAdjust) return;
    e.preventDefault(); e.stopPropagation();
    termSelAdjust = null;
    destroyLoupe();
    updateTermSelection();
    try { navigator.vibrate && navigator.vibrate(10); } catch {}
  };
  const stopTermSelect = () => {
    termSelecting = false;
    destroyLoupe();
    if (termSelLayer) { termSelLayer.remove(); termSelLayer = null; }
    if (termSelBar) { termSelBar.remove(); termSelBar = null; }
    if (termSelHostbar) { termSelHostbar.style.display = ''; termSelHostbar = null; }
    termSelPaint = termSelTouch = termSelHandleStart = termSelHandleEnd = termSelCount = termSelRange = termSelCopy = null;
    termSelAnchor = termSelFocus = null;
    termSelDragging = false;
    termSelAdjust = null;
    document.removeEventListener('touchmove', termAdjustMove, { capture: true });
    document.removeEventListener('touchend', termAdjustEnd, { capture: true });
    document.removeEventListener('touchcancel', termAdjustEnd, { capture: true });
    wrap.classList.remove('term-selecting');
    try { term.clearSelection(); } catch {}
    requestAnimationFrame(() => {
      try { fit.fit(); native.resize(sid, term.cols, term.rows); } catch {}
    });
  };
  const beginTermSelect = () => {
    if (termSelecting) stopTermSelect();
    try { term.clearSelection(); } catch {}
    termSelecting = true;
    wrap.classList.add('term-selecting');
    try { navigator.vibrate && navigator.vibrate(10); } catch {}
    const layer = document.createElement('div');
    layer.className = 'term-select-layer';
    layer.innerHTML = '<div class="term-select-touch"></div><div class="term-select-paint"></div>';
    wrap.appendChild(layer);
    termSelLayer = layer;
    termSelTouch = layer.querySelector('.term-select-touch');
    termSelPaint = layer.querySelector('.term-select-paint');
    termSelHandleStart = document.createElement('div');
    termSelHandleStart.className = 'term-select-handle start';
    termSelHandleStart.dataset.kind = 'start';
    termSelHandleStart.style.display = 'none';
    termSelHandleEnd = document.createElement('div');
    termSelHandleEnd.className = 'term-select-handle end';
    termSelHandleEnd.dataset.kind = 'end';
    termSelHandleEnd.style.display = 'none';
    layer.appendChild(termSelHandleStart);
    layer.appendChild(termSelHandleEnd);
    const selTheme = TERM_THEMES[state.settings.theme] || TERM_THEMES.classic;
    const selAccent = selTheme.cursor || '#3ddc97';
    layer.style.setProperty('--sel-accent', selAccent);
    layer.style.setProperty('--sel-fill', hexToRgba(selAccent, .24));
    layer.style.setProperty('--sel-line', hexToRgba(selAccent, .55));
    layer.style.setProperty('--sel-halo', hexToRgba(selAccent, .55));

    // 操作条放到终端外：优先占用移动端“远程主机”栏的位置，避免挡住终端底部
    const bar = document.createElement('div');
    bar.className = 'term-select-bar';
    bar.innerHTML = `
      <div class="term-select-info">
        <span class="term-select-count">按住拖动选择文字</span>
        <span class="term-select-range"></span>
      </div>
      <div class="term-select-btns">
        <button type="button" class="term-select-cancel">取消</button>
        <button type="button" class="term-select-copy" disabled>复制</button>
      </div>`;
    const dock = document.getElementById('termDock');
    const hostbar = dock && dock.querySelector('.term-hostbar');
    if (dock && hostbar && !dock.hidden) {
      dock.insertBefore(bar, hostbar);
      hostbar.style.display = 'none';
      termSelHostbar = hostbar;
    } else {
      bar.classList.add('floating');
      wrap.appendChild(bar);
    }
    termSelBar = bar;
    bar.style.setProperty('--sel-accent', selAccent);
    bar.style.setProperty('--sel-halo', hexToRgba(selAccent, .55));
    termSelCount = bar.querySelector('.term-select-count');
    termSelRange = bar.querySelector('.term-select-range');
    termSelCopy = bar.querySelector('.term-select-copy');
    requestAnimationFrame(() => {
      try { fit.fit(); native.resize(sid, term.cols, term.rows); } catch {}
    });
    bar.querySelector('.term-select-cancel').addEventListener('click', (e) => {
      e.preventDefault(); e.stopPropagation(); stopTermSelect();
    });
    termSelCopy.addEventListener('click', async (e) => {
      e.preventDefault(); e.stopPropagation();
      const text = selectionText();
      if (!text) return toast('先拖动选择要复制的文字', 'err');
      termSelCopy.disabled = true;
      try {
        await writeClipboard(text);
        try { navigator.vibrate && navigator.vibrate(14); } catch {}
        termSelCount.classList.remove('muted', 'err');
        termSelCount.textContent = '已复制 ' + text.replace(/\n/g, '').length + ' 个字符';
        termSelCopy.textContent = '已复制';
        setTimeout(() => { if (termSelCopy) termSelCopy.textContent = '复制'; }, 1200);
      } catch (err) {
        termSelCount.classList.remove('muted');
        termSelCount.classList.add('err');
        termSelCount.textContent = '复制失败：' + err.message;
        termSelCopy.textContent = '重试';
        setTimeout(() => { if (termSelCopy) termSelCopy.textContent = '复制'; }, 1600);
      } finally {
        if (termSelCopy) termSelCopy.disabled = false;
      }
    });
    termSelTouch.addEventListener('contextmenu', (e) => {
      e.preventDefault(); e.stopPropagation();
    }, true);
    termSelLayer.addEventListener('touchstart', (e) => {
      const h = e.target && e.target.closest ? e.target.closest('.term-select-handle') : null;
      if (!h || e.touches.length !== 1) return;
      e.preventDefault(); e.stopPropagation();
      termSelAdjust = h.dataset.kind;
      const t = e.touches[0];
      const p = cellAtPoint(t.clientX, t.clientY);
      if (p) updateLoupe(t.clientX, t.clientY, p);
      updateTermSelection();
    }, { passive: false });
    document.addEventListener('touchmove', termAdjustMove, { passive: false, capture: true });
    document.addEventListener('touchend', termAdjustEnd, { passive: false, capture: true });
    document.addEventListener('touchcancel', termAdjustEnd, { passive: false, capture: true });
    const startAt = (x, y) => {
      const p = cellAtPoint(x, y);
      if (!p) return null;
      destroyLoupe();
      termSelAnchor = termSelFocus = p;
      termSelDragging = false;
      updateTermSelection();
      return p;
    };
    termSelTouch.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1) return;
      e.preventDefault(); e.stopPropagation();
      destroyLoupe();
      const t = e.touches[0];
      const p = startAt(t.clientX, t.clientY);
      if (p) updateLoupe(t.clientX, t.clientY, p);
    }, { passive: false });
    termSelTouch.addEventListener('touchmove', (e) => {
      if (e.touches.length !== 1 || !termSelAnchor) return;
      e.preventDefault(); e.stopPropagation();
      const t = e.touches[0];
      const p = cellAtPoint(t.clientX, t.clientY);
      if (!p) return;
      if (p.row !== termSelAnchor.row || p.col !== termSelAnchor.col) termSelDragging = true;
      termSelFocus = p;
      updateTermSelection();
      updateLoupe(t.clientX, t.clientY, p);
    }, { passive: false });
    termSelTouch.addEventListener('touchend', (e) => {
      if (!termSelAnchor) return;
      e.preventDefault(); e.stopPropagation();
      destroyLoupe();
      if (!termSelDragging) {
        // 单击只设定起点，不再自动扩成整行，避免起点丢失
        termSelFocus = { col: termSelAnchor.col, row: termSelAnchor.row };
      }
      termSelDragging = false;
      updateTermSelection();
    }, { passive: false });
    termSelTouch.addEventListener('touchcancel', (e) => {
      e.preventDefault(); e.stopPropagation();
      termSelDragging = false;
      destroyLoupe();
    }, { passive: false });
  };
  const openTermMenu = (x, y) => {
    showTermActionMenu(x, y, [
      { label: '粘贴', run: () => { pasteIntoTerm(); term.focus(); } },
      { label: '选择复制', run: beginTermSelect },
      { label: '全部复制', run: copyAllTerm }
    ]);
  };

  if (native.platform !== 'desktop') {
    let lpTimer = 0, lpX = 0, lpY = 0, lpFired = false;
    const clearLp = () => { if (lpTimer) clearTimeout(lpTimer); lpTimer = 0; };
    const fireLp = (x, y) => {
      lpFired = true;
      try { navigator.vibrate && navigator.vibrate(12); } catch {}
      openTermMenu(x, y);
    };
    wrap.addEventListener('touchstart', (e) => {
      if (termSelecting) return;
      clearLp();
      lpFired = false;
      if (e.touches.length !== 1) return;
      const t = e.touches[0];
      lpX = t.clientX; lpY = t.clientY;
      lpTimer = setTimeout(() => fireLp(lpX, lpY), 480);
    }, { capture: true, passive: true });
    wrap.addEventListener('touchmove', (e) => {
      if (termSelecting) return;
      if (!lpTimer || e.touches.length !== 1) return clearLp();
      const t = e.touches[0];
      if (Math.hypot(t.clientX - lpX, t.clientY - lpY) > 10) clearLp();
    }, { capture: true, passive: true });
    wrap.addEventListener('touchend', clearLp, { capture: true, passive: true });
    wrap.addEventListener('touchcancel', clearLp, { capture: true, passive: true });
    wrap.addEventListener('contextmenu', (e) => {
      if (termSelecting) { e.preventDefault(); return; }
      e.preventDefault();
      e.stopPropagation();
      clearLp();
      if (lpFired) return;
      const x = e.clientX || lpX || window.innerWidth / 2;
      const y = e.clientY || lpY || window.innerHeight / 2;
      openTermMenu(x, y);
    }, true);
  }

  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== 'keydown') return true;
    const key = String(e.key || '').toLowerCase();
    const desktop = native.platform === 'desktop';
    const ctrl = e.ctrlKey && !e.altKey && !e.metaKey;
    const primary = isMacDesktop ? (e.metaKey && !e.altKey && !e.ctrlKey) : ctrl;

    // Windows：Ctrl+Shift+C / Ctrl+Shift+V
    if (!isMacDesktop && ctrl && e.shiftKey && key === 'c') { e.preventDefault(); copyTermSelection(); return false; }
    if (!isMacDesktop && ctrl && e.shiftKey && key === 'v') { e.preventDefault(); pasteIntoTerm(); return false; }

    // Windows 用 Ctrl+C/V；macOS 用 ⌘C/⌘V。没有选中时放行，让终端发送中断信号
    if (desktop && primary && !e.shiftKey) {
      if (key === 'c') {
        if (copyTermSelection()) { e.preventDefault(); return false; }
        return true;
      }
      if (key === 'v') { e.preventDefault(); pasteIntoTerm(); return false; }
    }

    // Windows 终端常用：Ctrl+Insert 复制、Shift+Insert 粘贴
    if (desktop && key === 'insert') {
      if (e.ctrlKey && !e.shiftKey) { e.preventDefault(); copyTermSelection(); return false; }
      if (e.shiftKey && !e.ctrlKey) { e.preventDefault(); pasteIntoTerm(); return false; }
    }
    return true;
  });

  // 右键菜单：复制 / 粘贴 / 全选
  if (native.platform === 'desktop' && native.showTerminalMenu) {
    wrap.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      native.showTerminalMenu({ hasSelection: !!term.getSelection() });
    });
    native.onTerminalAction((action) => {
      if (activeSid !== sid) return;
      if (action === 'copy') copyTermSelection();
      else if (action === 'paste') pasteIntoTerm();
      else if (action === 'selectAll') term.selectAll();
    });
  }

  activateTab(sid);
  state.recent = state.recent || {};
  state.recent[host.id] = nowIso();
  if (state.recentHidden) delete state.recentHidden[host.id];
  persist(); renderHosts();
  setStatus(host, '连接中…');

  try {
    await native.connect({ host: { ...resolveHostSecrets(host), sid }, cols: term.cols, rows: term.rows });
  } catch (e) {
    tab.status = 'error';
    term.write(`\r\n\x1b[31m连接失败：${e.message}\x1b[0m\r\n`);
    setStatus(host, '连接失败：' + e.message);
    toast('连接失败：' + e.message, 'err');
    renderTabs(); renderHosts();
  }
  return tab;
}

async function connectLocal() {
  if (!native.localStart) return toast('当前平台暂不支持本地终端', 'err');
  const existing = [...tabs.values()].find((t) => t.local);
  if (existing) { activateTab(existing.sid); return; }
  const sid = 'l' + ++seq + '_' + Date.now().toString(36);
  const tab = { sid, hostId: 'local', name: '本地终端', status: 'connecting', local: true, term: null, fit: null, wrap: null, buffer: '', cmd: '' };
  tabs.set(sid, tab);
  const wrap = document.createElement('div');
  wrap.className = 'term-wrap';
  $('#stage').appendChild(wrap);
  tab.wrap = wrap;
  const term = new Terminal({
    fontSize: state.settings.fontSize, fontFamily: 'JetBrains Mono, Cascadia Mono, Consolas, monospace',
    cursorBlink: true, scrollback: 8000, convertEol: false, allowProposedApi: true,
    theme: termTheme(), cursorStyle: state.settings.cursorStyle || 'block', scrollback: Number(state.settings.scrollback || 1000)
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit); term.open(wrap); try { fit.fit(); } catch {}
  tab.term = term; tab.fit = fit;
  watchTermSize(wrap, fit, sid, term);
  term.onData((data) => native.localWrite(sid, data));
  term.onResize(({ cols, rows }) => native.localResize && native.localResize(sid, cols, rows));
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== 'keydown') return true;
    const key = String(e.key || '').toLowerCase();
    const ctrl = e.ctrlKey && !e.altKey && !e.metaKey;
    if (ctrl && e.shiftKey && key === 'c') { e.preventDefault(); const s = term.getSelection(); if (s) native.clipboardWrite(s); return false; }
    if (ctrl && e.shiftKey && key === 'v') { e.preventDefault(); native.clipboardRead().then((t) => { if (t) term.paste(String(t)); }); return false; }
    if (ctrl && !e.shiftKey && key === 'v') { e.preventDefault(); native.clipboardRead().then((t) => { if (t) term.paste(String(t)); }); return false; }
    if (ctrl && !e.shiftKey && key === 'c' && term.getSelection()) { e.preventDefault(); native.clipboardWrite(term.getSelection()); return false; }
    return true;
  });
  activateTab(sid);
  $('#statusHost').textContent = '本地终端';
  $('#statusText').textContent = '正在启动…';
  try { await native.localStart(sid); tab.status = 'connected'; $('#statusText').textContent = '已连接'; renderTabs(); updateKeybar(); }
  catch (e) { tab.status = 'error'; term.write('\r\n\x1b[31m本地终端启动失败：' + e.message + '\x1b[0m\r\n'); toast('本地终端启动失败：' + e.message, 'err'); }
}

$('#btnLocalTerminal').hidden = native.platform !== 'desktop';
$('#btnLocalTerminal').onclick = () => connectLocal();

function activateTab(sid) {
  closeTermActionMenu();
  const tab = tabs.get(sid); if (!tab) return;
  activeSid = sid;
  if (desktopShell) {
    hideDesktopPages();
    desktopPage = null;
    closeAccountPopover();
    closeTermSidebar();
    document.body.classList.add('term-focus');
    $('#tabs').hidden = false;
    $('#statusbar').hidden = false;
  }
  if (isMobile() || desktopNavMode) {
    if (mobilePage !== 'terminal') mobilePreviousPage = mobilePage;
    mobilePage = 'terminal';
  }
  for (const t of tabs.values()) t.wrap.classList.toggle('hidden', t.sid !== sid);
  $('#welcome').hidden = true;
  updateMobileChrome();
  updateKeybar();
  renderTabs(); renderHosts();
  setTimeout(() => {
    try { tab.fit.fit(); native.resize(sid, tab.term.cols, tab.term.rows); } catch {}
    tab.term.focus();
    if (sftp.open) loadDir(sftp.path || '.');
  }, 30);
  const host = state.hosts.find((h) => h.id === tab.hostId);
  if (host) setStatus(host, tab.status === 'connected' ? '已连接' : '连接中…');
  if (sftp.open && sftp.mode === 'info') renderInfo(host);
}

function closeTab(sid, keepPage) {
  closeTermActionMenu();
  const tab = tabs.get(sid); if (!tab) return;
  if (tab.local) native.localClose(sid); else native.close(sid);
  try { tab.term.dispose(); } catch {}
  try { if (tab.wrap && tab.wrap.__ro) tab.wrap.__ro.disconnect(); } catch {}
  tab.wrap.remove();
  tabs.delete(sid);
  if (openTabs.size === 0) $('#welcome').hidden = false;
  if (activeSid === sid) {
    const next = [...tabs.keys()].pop();
    activeSid = null;
    if (next) activateTab(next); else { $('#welcome').hidden = false; $('#statusHost').textContent = '未连接'; $('#statusText').textContent = '就绪'; $('#statusLatency').textContent = ''; }
  }
  if (!keepPage && (isMobile() || desktopNavMode) && tabs.size === 0) { showMobilePage('control'); }
  else updateMobileChrome();
  updateKeybar();
  renderTabs(); renderHosts();
  if (desktopShell && tabs.size === 0) {
    document.body.classList.remove('term-focus');
    $('#tabs').hidden = true;
    $('#statusbar').hidden = true;
    $('#welcome').hidden = false;
  }
}

function renderTabs() {
  const bar = $('#tabs');
  const tabsHtml = [...tabs.values()].map((t) => `
    <button class="tab ${t.sid === activeSid ? 'active' : ''} ${t.status}" data-tab="${esc(t.sid)}">
      <span class="tab-dot"></span><span class="tab-name">${esc(t.name)}</span>
      <span class="tab-close" data-close="${esc(t.sid)}">✕</span>
    </button>`).join('');
  const menuBtn = '<button class="icon-btn only-mobile" id="btnMenu" title="主机列表">☰</button>';
  if (!desktopShell) { bar.innerHTML = menuBtn + tabsHtml; return; }
  bar.innerHTML = `
    <button class="term-avatar${accountAvatarUrl() ? ' has-img' : ''}" id="termAccount" title="账号">
      ${accountAvatarMarkup(ACCOUNT_USER_ICON)}
    </button>
    <button class="term-side-btn" id="termSideToggle" title="主机列表（不中断会话）" aria-label="主机列表">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6.5h16M4 12h16M4 17.5h10"/></svg>
    </button>
    ${tabsHtml}
    <button class="term-plus" id="termNew" title="新建主机连接">＋</button>
    <button class="term-panel-btn" id="termPanelToggle" title="呼出悬浮菜单" aria-label="呼出悬浮菜单">
      <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M14.5 4v16"/><path d="M17.5 8h1M17.5 12h1M17.5 16h1"/></svg>
    </button>`;
  const acc = $('#termAccount');
  if (acc) acc.onclick = (e) => { e.stopPropagation(); toggleAccountPopover(); };
  const sideToggle = $('#termSideToggle');
  if (sideToggle) sideToggle.onclick = (e) => { e.stopPropagation(); toggleTermSidebar(); };
  const add = $('#termNew');
  if (add) add.onclick = () => newConnectionModal();
  const panel = $('#termPanelToggle');
  if (panel) panel.onclick = () => {
    if (sftp.open) { sftp.open = false; $('#sidePanel').classList.remove('open'); }
    else togglePanel('snippets');
  };
}

let tabMenuEl = null;
let tabMenuSid = null;
let tabLongPressAt = 0;

function closeTabMenu() {
  if (!tabMenuEl) return;
  tabMenuEl.remove();
  tabMenuEl = null;
  tabMenuSid = null;
}

function resetTabSession(sid) {
  const tab = tabs.get(sid);
  if (!tab) return;
  const host = state.hosts.find((h) => h.id === tab.hostId);
  const wasLocal = !!tab.local;
  closeTab(sid, true);
  if (wasLocal) connectLocal();
  else if (host) connectHost(host);
}

function showTabMenu(sid, x, y, mode, anchor) {
  const tab = tabs.get(sid);
  if (!tab) return;
  closeTabMenu();
  tabMenuSid = sid;
  const root = document.createElement('div');
  const mobile = mode === 'mobile';
  root.className = 'tab-menu' + (mobile ? ' mobile' : '');
  root.innerHTML = `
    <div class="tab-menu-head"><span>${esc(tab.name)}</span><em>${tab.status === 'connected' ? '已连接' : tab.status === 'connecting' ? '连接中' : '未连接'}</em></div>
    ${tab.hostId ? `<button class="tab-menu-item" data-act="copy"><span class="tmi-icon">${TAB_COPY_ICON}</span><span><b>复制该会话</b><small>新标签打开同一主机</small></span></button>` : ''}
    <button class="tab-menu-item" data-act="reset"><span class="tmi-icon">${TAB_RESET_ICON}</span><span><b>重置该会话</b><small>断开并重新连接</small></span></button>
    ${mobile ? '<button class="tab-menu-cancel" data-act="cancel">取消</button>' : ''}`;
  root.style.left = '0px';
  root.style.top = '0px';
  document.body.appendChild(root);
  tabMenuEl = root;

  const w = root.offsetWidth;
  const h = root.offsetHeight;
  if (mobile && anchor) {
    const left = Math.min(Math.max(10, anchor.left), Math.max(10, window.innerWidth - w - 10));
    const top = Math.max(10, anchor.top - h - 9);
    root.style.left = left + 'px';
    root.style.top = top + 'px';
    root.style.transformOrigin = 'bottom center';
  } else {
    const left = Math.min(Math.max(8, x), Math.max(8, window.innerWidth - w - 8));
    const top = Math.min(Math.max(8, y + 4), Math.max(8, window.innerHeight - h - 8));
    root.style.left = left + 'px';
    root.style.top = top + 'px';
  }

  root.addEventListener('click', (e) => {
    if (e.target === root) { closeTabMenu(); return; }
    const item = e.target.closest('[data-act]');
    if (!item) return;
    const act = item.dataset.act;
    const cur = tabs.get(tabMenuSid);
    closeTabMenu();
    if (act === 'cancel') return;
    if (!cur) return;
    if (act === 'copy') {
      openHostById(cur.hostId, { forceNew: true, label: cur.name + ' · 副本' });
    } else if (act === 'reset') {
      resetTabSession(cur.sid);
    }
  }, true);
  root.addEventListener('contextmenu', (e) => e.preventDefault());
}

const TAB_COPY_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="11" height="11" rx="2.4"/><path d="M5 15V6.5A1.5 1.5 0 0 1 6.5 5H15"/></svg>';
const TAB_RESET_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5.2 9.5A7.2 7.2 0 1 1 5 15"/><path d="M5 5.2v4.6h4.6"/></svg>';

$('#tabs').addEventListener('contextmenu', (e) => {
  const tab = e.target.closest('[data-tab]');
  if (!tab || e.target.closest('[data-close]')) return;
  e.preventDefault();
  if (isMobile()) {
    const t = activeTab();
    const pill = document.querySelector('#termDock .td-host-pill');
    if (t && pill) showTabMenu(t.sid, 0, 0, 'mobile', pill.getBoundingClientRect());
  } else showTabMenu(tab.dataset.tab, e.clientX, e.clientY, 'menu');
});

let tabPressTimer = null;
let tabPressX = 0;
let tabPressY = 0;
let tabPressSid = null;
function clearTabPress() {
  if (tabPressTimer) clearTimeout(tabPressTimer);
  tabPressTimer = null;
  tabPressSid = null;
}
$('#tabs').addEventListener('pointerdown', (e) => {
  if (!isMobile() || e.button > 0) return;
  const tab = e.target.closest('[data-tab]');
  if (!tab || e.target.closest('[data-close]')) return;
  clearTabPress();
  tabPressX = e.clientX; tabPressY = e.clientY; tabPressSid = tab.dataset.tab;
  tabPressTimer = setTimeout(() => {
    tabPressTimer = null;
    const sid = tabPressSid;
    tabPressSid = null;
    if (!sid || !tabs.get(sid)) return;
    tabLongPressAt = Date.now();
    const pill = document.querySelector('#termDock .td-host-pill');
    if (!pill) return;
    try { navigator.vibrate && navigator.vibrate(18); } catch {}
    showTabMenu(sid, 0, 0, 'mobile', pill.getBoundingClientRect());
  }, 460);
});
$('#tabs').addEventListener('pointermove', (e) => {
  if (!tabPressTimer) return;
  if (Math.abs(e.clientX - tabPressX) > 12 || Math.abs(e.clientY - tabPressY) > 12) clearTabPress();
});
$('#tabs').addEventListener('pointerup', clearTabPress);
$('#tabs').addEventListener('pointercancel', clearTabPress);
window.addEventListener('scroll', clearTabPress, true);

$('#tabs').addEventListener('click', (e) => {
  if (tabLongPressAt && Date.now() - tabLongPressAt < 700) {
    tabLongPressAt = 0;
    e.preventDefault();
    e.stopPropagation();
    return;
  }
  const close = e.target.closest('[data-close]');
  if (close) { e.stopPropagation(); closeTab(close.dataset.close); return; }
  const tab = e.target.closest('[data-tab]');
  if (tab) activateTab(tab.dataset.tab);
  if (e.target.id === 'btnMenu') toggleSidebar();
});

document.addEventListener('pointerdown', (e) => {
  if (tabMenuEl && !tabMenuEl.contains(e.target)) closeTabMenu();
}, true);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeTabMenu(); });

/* ------------------------------ 事件订阅 ------------------------------ */
native.onEvent((ev) => {
  if (ev.type === 'hostkey') { showHostKeyPrompt(ev); return; }
  const tab = tabs.get(ev.sid);
  if (ev.type === 'update') {
    if (ev.phase === 'download') {
      updateState.status = 'download';
      updateState.progress = Number(ev.percent || 0);
      refreshUpdateUI();
    }
    return;
  }
  if (ev.type === 'data') {
    if (tab) tab.term.write(ev.data);
    return;
  }
  if (ev.type === 'os') {
    const host = state.hosts.find((h) => h.id === (tab && tab.hostId));
    if (host && ev.os) {
      host.detectedOs = ev.os;
      if (!host.os || host.os === 'auto') host.os = 'auto';
      persist(); renderHosts();
    }
    return;
  }
  if (ev.type === 'status') {
    if (tab) {
      tab.status = ev.status;
      const host = state.hosts.find((h) => h.id === tab.hostId);
      if (ev.status === 'connected' && host) {
        setStatus(host, '已连接');
        $('#statusLatency').textContent = ev.latency ? ev.latency + ' ms' : '';
        setTimeout(() => { try { tab.fit.fit(); native.resize(tab.sid, tab.term.cols, tab.term.rows); } catch {} }, 60);
      } else if (ev.status === 'connected' && tab.local) {
        $('#statusHost').textContent = '本地终端';
        $('#statusText').textContent = '已连接';
        $('#statusLatency').textContent = '';
      }
      if (ev.status === 'closed') setStatus(host, '连接已断开');
      if (ev.status === 'error' && ev.message) { setStatus(host, ev.message); toast(ev.message, 'err'); }
      renderTabs(); renderHosts(); updateKeybar(); updateMobileChrome();
      if (mobilePage === 'connect') renderMobileConnect();
    }
  }
  if (ev.type === 'exit' && tab) {
    tab.term.write(`\r\n\x1b[90m[会话结束 code=${ev.code}]\x1b[0m\r\n`);
  }
});

/* ------------------------------ 状态栏 ------------------------------ */
function setStatus(host, text) {
  $('#statusHost').textContent = host ? `${host.username}@${host.host}` : '未连接';
  $('#statusText').textContent = text || '就绪';
}

/* ------------------------------ 命令历史 ------------------------------ */
function addHistory(host, command) {
  command = sanitizeCommandText(command);
  if (!command) return;
  state.history.unshift({ id: 'c_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), hostId: host.id, hostName: host.name || host.host, command, createdAt: nowIso() });
  state.history = state.history.slice(0, 500);
  persist(); syncApi.schedule();
}

function addHistoryBulk(host, commands) {
  if (!commands || !commands.length) return;
  commands = commands.map(sanitizeCommandText).filter(Boolean);
  if (!commands.length) return;
  const at = nowIso();
  commands.forEach((command, i) => {
    state.history.unshift({
      id: 'c_' + Date.now().toString(36) + i + Math.random().toString(36).slice(2, 5),
      hostId: host.id, hostName: host.name || host.host, command, createdAt: at
    });
  });
  state.history = state.history.slice(0, 500);
  persist(); syncApi.schedule();
}

/* ------------------------------ 右侧悬浮菜单（快捷指令 / 历史 / 主题 / 文件） ------------------------------ */
const sftp = { open: false, mode: 'snippets', hostId: null, path: '.', loading: false };
const PANEL_TITLES = { snippets: '快捷指令', history: '历史命令', theme: '主题', files: '文件上传' };

function togglePanel(mode) {
  const panel = $('#sidePanel');
  if (sftp.open && sftp.mode === mode) { panel.classList.remove('open'); sftp.open = false; return; }
  if (!activeHost()) { toast('请先打开一个终端标签', 'err'); return; }
  sftp.open = true; sftp.mode = mode; panel.classList.add('open');
  panel.dataset.mode = mode;
  document.querySelectorAll('.panel-icons, .panel-tabs').forEach((group) => group.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.panel === mode)));
  const title = $('#panelTitle'); if (title) title.textContent = PANEL_TITLES[mode] || '信息';
  const mobileTitle = $('#panelMobileTitle');
  if (mobileTitle) {
    mobileTitle.textContent = PANEL_TITLES[mode] || '信息';
    mobileTitle.hidden = mode === 'files' || mode === 'info';
  }
  $('#panelFiles').hidden = mode !== 'files';
  $('#panelSnippets').hidden = mode !== 'snippets';
  $('#panelInfo').hidden = mode !== 'info';
  $('#panelHistory').hidden = mode !== 'history';
  $('#panelTheme').hidden = mode !== 'theme';
  if (mode === 'files') { $('#pathInput').value = sftp.path; loadDir(sftp.path); }
  if (mode === 'snippets') renderSnippets();
  if (mode === 'info') renderInfo(activeHost());
  if (mode === 'history') renderPanelHistory();
  if (mode === 'theme') renderPanelTheme();
}
$('#btnClosePanel').onclick = () => { sftp.open = false; $('#sidePanel').classList.remove('open'); };
$('.panel-icons').onclick = (e) => { const b = e.target.closest('button'); if (b) togglePanel(b.dataset.panel); };
$('.panel-tabs').onclick = (e) => { const b = e.target.closest('button'); if (b) togglePanel(b.dataset.panel); };
$('#btnPanelRefresh').onclick = () => {
  if (sftp.mode === 'files') loadDir(sftp.path);
  else if (sftp.mode === 'snippets') renderSnippets();
  else if (sftp.mode === 'history') renderPanelHistory();
  else if (sftp.mode === 'theme') renderPanelTheme();
  toast('已刷新');
};

function renderPanelHistory() {
  const q = ($('#panelHistorySearch').value || '').trim().toLowerCase();
  const rows = state.history
    .filter(Boolean)
    .map((h) => ({ ...h, command: sanitizeCommandText(h.command) }))
    .filter((h) => h.command && (!q || h.command.toLowerCase().includes(q) || String(h.hostName || '').toLowerCase().includes(q)))
    .slice(0, 200);
  $('#panelHistoryList').innerHTML = rows.length ? rows.map((h) => `
    <div class="panel-history-row" data-history-id="${esc(h.id)}">
      <span class="fi">›</span>
      <span class="panel-history-main"><b>${esc(h.command)}</b><span>${esc(h.hostName || '')} · ${esc(fmtTime(h.createdAt))}</span></span>
      <button class="history-act" data-history-run="${esc(h.id)}" title="执行这条命令">↵</button>
    </div>`).join('') : '<div class="empty-hosts">还没有历史命令，连接终端后输入命令会自动记录</div>';
}
$('#panelHistorySearch').addEventListener('input', renderPanelHistory);
$('#panelHistoryList').addEventListener('click', (e) => {
  const run = e.target.closest('[data-history-run]');
  if (!run) return;
  const h = state.history.find((x) => x.id === run.dataset.historyRun);
  if (h) executeHistoryCommand(h.command);
});

function renderPanelTheme() {
  const current = state.settings.theme || 'classic';
  const swatches = Object.entries(TERM_THEMES).map(([key, t]) => `<button data-panel-theme="${key}" class="theme-swatch ${current === key ? 'active' : ''}" title="${t.label}" style="--sw-bg:${t.bg};--sw-fg:${t.fg}">
      <span class="sw-bars"><i style="background:${t.bars[0]}"></i><i style="background:${t.bars[1]}"></i><i style="background:${t.bars[2]}"></i><i style="background:${t.bars[3]}"></i></span>
      <em style="color:${t.fg}">${t.label}</em>
    </button>`).join('');
  $('#panelThemeList').innerHTML = `<div class="theme-picker panel-theme-picker">${swatches}</div><div class="theme-current">当前主题 · ${(TERM_THEMES[current] || TERM_THEMES.classic).label}</div>`;
}
$('#panelThemeList').addEventListener('click', (e) => {
  const b = e.target.closest('[data-panel-theme]');
  if (!b) return;
  state.settings.theme = b.dataset.panelTheme;
  state.settings.textColor = '';
  persist(); applyTermSettings(); renderPanelTheme();
  toast('终端主题已切换');
});

async function loadDir(path) {
  const host = activeHost(); if (!host) return;
  const dir = path || sftp.path;
  sftp.loading = true; $('#fileList').innerHTML = '<div class="empty-hosts">读取中…</div>';
  try {
    const out = await native.sftp.list(host, dir);
    sftp.path = out.path || dir; sftp.hostId = host.id;
    $('#pathInput').value = sftp.path;
    const rows = out.entries.map((f) => `
      <div class="file-row" data-name="${esc(f.name)}" data-dir="${f.dir ? 1 : 0}">
        <span class="fi">${f.dir ? '▸' : '·'}</span>
        <span class="fname">${esc(f.name)}</span>
        <span class="fsize">${f.dir ? '' : fmtSize(f.size)}</span>
        <button class="fact" data-act="more">⋯</button>
      </div>`).join('');
    $('#fileList').innerHTML = rows || '<div class="empty-hosts">空目录</div>';
  } catch (e) {
    const raw = String(e && e.message || e);
    const msg = /exit code 127|establishing SFTP/i.test(raw)
      ? '服务器没有开启 SFTP 文件服务。请在服务器执行：sudo apt install openssh-sftp-server，然后重新连接。'
      : raw;
    $('#fileList').innerHTML = `<div class="empty-hosts">文件读取失败：${esc(msg)}</div>`;
  } finally { sftp.loading = false; }
}

$('#fileList').addEventListener('click', async (e) => {
  const row = e.target.closest('.file-row'); if (!row) return;
  const name = row.dataset.name;
  if (e.target.dataset.act === 'more') { fileMenu(name, row.dataset.dir === '1'); return; }
  if (row.dataset.dir === '1') { loadDir(joinPath(sftp.path, name)); return; }
  openFile(name);
});

function joinPath(base, name) {
  if (base === '~') return '~/' + name;
  if (base.endsWith('/')) return base + name;
  return base + '/' + name;
}

function fileMenu(name, isDir) {
  const menu = document.createElement('div');
  menu.className = 'ctx-menu';
  menu.innerHTML = `<button data-act="open">${isDir ? '打开' : '查看/编辑'}</button>
    ${isDir ? '' : '<button data-act="download">下载到本地</button>'}
    <button data-act="rename">重命名</button>
    <button data-act="delete" class="danger-text">删除</button>`;
  document.body.appendChild(menu);
  const rect = document.querySelector(`.file-row[data-name="${CSS.escape(name)}"]`)?.getBoundingClientRect() || { left: 200, bottom: 100 };
  menu.style.left = Math.min(rect.left, window.innerWidth - 160) + 'px';
  menu.style.top = Math.min(rect.bottom, window.innerHeight - 150) + 'px';
  const off = () => { menu.remove(); document.removeEventListener('mousedown', outside); };
  const outside = (ev) => { if (!menu.contains(ev.target)) off(); };
  setTimeout(() => document.addEventListener('mousedown', outside), 0);
  menu.onclick = async (ev) => {
    const act = ev.target.closest('button')?.dataset.act; if (!act) return;
    off();
    const remote = joinPath(sftp.path, name);
    if (act === 'open') isDir ? loadDir(remote) : openFile(name);
    if (act === 'download') downloadFile(remote, name);
    if (act === 'rename') {
      const nn = prompt('新名称', name); if (!nn || nn === name) return;
      try { await native.sftp.rename(activeHost(), remote, joinPath(sftp.path, nn)); toast('已重命名', 'ok'); loadDir(sftp.path); }
      catch (err) { toast(err.message, 'err'); }
    }
    if (act === 'delete') {
      if (!(await confirmBox('删除文件', `确定删除 ${remote} ？该操作不可撤销。`, '删除'))) return;
      try { await native.sftp.remove(activeHost(), remote, isDir); toast('已删除', 'ok'); loadDir(sftp.path); }
      catch (err) { toast(err.message, 'err'); }
    }
  };
}

async function openFile(name) {
  const host = activeHost(); if (!host) return;
  const remote = joinPath(sftp.path, name);
  try {
    const text = await native.sftp.readText(host, remote, 2 * 1024 * 1024);
    if (text === null) { downloadFile(remote, name); return; }
    openModal(`<h2>${esc(name)}</h2><div class="sub">${esc(remote)}</div>
      <div class="field"><textarea id="editor" spellcheck="false">${esc(text)}</textarea></div>
      <div class="modal-actions"><button class="ghost" id="mCancel">关闭</button><button class="primary" id="mSave">保存</button></div>`,
      (close) => {
        $('#mCancel').onclick = close;
        $('#mSave').onclick = async () => {
          const b = $('#mSave'); b.disabled = true;
          try {
            await native.sftp.writeText(host, remote, $('#editor').value);
            addTransfer(host, { direction: 'up', name, size: $('#editor').value.length, status: 'ok' });
            toast('已保存', 'ok'); close(); loadDir(sftp.path);
          } catch (e) { toast('保存失败：' + e.message, 'err'); b.disabled = false; }
        };
      }, 'file-editor-modal');
  } catch (e) { toast('打开失败：' + e.message, 'err'); }
}

async function downloadFile(remote, name) {
  const host = activeHost(); if (!host) return;
  const started = Date.now();
  try {
    const res = await native.sftp.download(host, remote, name);
    addTransfer(host, { direction: 'down', name, size: res.size, status: 'ok', ms: Date.now() - started });
    toast(`已保存到 ${res.path}`, 'ok');
  } catch (e) { addTransfer(host, { direction: 'down', name, size: 0, status: 'fail', error: e.message }); toast('下载失败：' + e.message, 'err'); }
}

$('#btnRefresh').onclick = () => loadDir(sftp.path);
$('#btnUp').onclick = () => { const p = sftp.path; if (p === '/' || p === '~' || !p) return; const i = p.replace(/\/$/, '').lastIndexOf('/'); loadDir(i <= 0 ? (p.startsWith('/') ? '/' : '.') : p.slice(0, i)); };
$('#pathInput').onkeydown = (e) => { if (e.key === 'Enter') loadDir($('#pathInput').value.trim() || '.'); };
$('#btnMkdir').onclick = async () => {
  const n = prompt('目录名称'); if (!n) return;
  try { await native.sftp.mkdir(activeHost(), joinPath(sftp.path, n)); toast('已创建', 'ok'); loadDir(sftp.path); }
  catch (e) { toast(e.message, 'err'); }
};
$('#btnUpload').onclick = () => $('#filePicker').click();
$('#filePicker').onchange = async (e) => {
  const files = [...e.target.files]; e.target.value = '';
  const host = activeHost(); if (!host || !files.length) return;
  for (const f of files) {
    const started = Date.now();
    try {
      $('#transferHint').textContent = `上传 ${f.name}…`;
      await uploadFile(host, joinPath(sftp.path, f.name), f);
      addTransfer(host, { direction: 'up', name: f.name, size: f.size, status: 'ok', ms: Date.now() - started });
    } catch (err) {
      addTransfer(host, { direction: 'up', name: f.name, size: f.size, status: 'fail', error: err.message });
      toast(`上传失败：${f.name} ${err.message}`, 'err');
    }
  }
  $('#transferHint').textContent = '已完成';
  setTimeout(() => { $('#transferHint').textContent = ''; }, 2500);
  loadDir(sftp.path);
};

function bufToBase64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return btoa(bin);
}

async function uploadFile(host, remote, file) {
  const CHUNK = 512 * 1024;
  if (!file.size) {
    await native.sftp.writeChunk(host, remote, '', 0, true);
    return;
  }
  let offset = 0;
  while (offset < file.size) {
    const buf = await file.slice(offset, offset + CHUNK).arrayBuffer();
    const done = offset + buf.byteLength >= file.size;
    await native.sftp.writeChunk(host, remote, bufToBase64(buf), offset, done);
    offset += buf.byteLength;
  }
}

function addTransfer(host, t) {
  state.transfers.unshift({ id: 'x_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), hostId: host.id, hostName: host.name || host.host, at: nowIso(), ...t });
  state.transfers = state.transfers.slice(0, 200);
  persist(); syncApi.schedule();
}


function renderInfo(host) {
  if (!host) return;
  const box = $('#hostInfo'); if (!box) return;
  box.innerHTML = `
    <div class="info-row"><span>名称</span><span>${esc(host.name)}</span></div>
    <div class="info-row"><span>地址</span><span>${esc(host.host)}:${esc(host.port || 22)}</span></div>
    <div class="info-row"><span>用户</span><span>${esc(host.username)}</span></div>
    <div class="info-row"><span>系统</span><span>${esc(OS_ICONS[hostOsKey(host)].label)}</span></div>
    <div class="info-row"><span>认证</span><span>${host.authType === 'key' ? '私钥' : '密码'}</span></div>
    <div class="info-row"><span>会话</span><span>${host.persistent ? 'tmux 持久' : '普通'}</span></div>
    <div class="info-row"><span>本地更新</span><span>${esc(fmtTime(host.updatedAt))}</span></div>`;
}

function historyCommandTarget() {
  const t = activeTab();
  if (!t) { toast('请先打开终端', 'err'); return null; }
  return t;
}

function executeHistoryCommand(command) {
  command = sanitizeCommandText(command);
  if (!command) return;
  const t = historyCommandTarget(); if (!t) return;
  const host = activeHost();
  if (host) addHistory(host, command);
  termWrite(t, command + '\r');
  try { t.term.focus(); } catch {}
  toast('已执行指令', 'ok');
}

function pasteHistoryCommand(command) {
  command = sanitizeCommandText(command);
  if (!command) return;
  const t = historyCommandTarget(); if (!t) return;
  termWrite(t, command);
  if (t.cmd != null) t.cmd = command;
  try { t.term.focus(); } catch {}
  toast('已粘贴到终端，按回车执行', 'ok');
}

function openHistoryCommandActions(command) {
  const t = historyCommandTarget(); if (!t) return;
  openModal(`<h2>历史命令</h2>
    <div class="sub">选择执行指令，或只粘贴到终端输入行自行修改。</div>
    <div class="history-preview">${esc(command)}</div>
    <div class="modal-actions"><button class="ghost" id="hcCancel">取消</button><button class="ghost" id="hcPaste">粘贴指令</button><button class="primary" id="hcRun">执行指令</button></div>`,
    (close) => {
      $('#hcCancel').onclick = close;
      $('#hcPaste').onclick = () => { close(); pasteHistoryCommand(command); };
      $('#hcRun').onclick = () => { close(); executeHistoryCommand(command); };
    });
}

function openCommandHistory() {
  const rows = state.history
    .filter(Boolean)
    .map((h) => ({ ...h, command: sanitizeCommandText(h.command) }))
    .filter((h) => h.command)
    .slice(0, 200);
  openModal(`<h2>命令历史</h2><div class="sub">只记录回车执行的命令，最多 500 条；快捷指令和这里点选的命令也会记录，登录云枢后跨设备共享。</div>
    <div class="file-list" style="max-height:56vh">${rows.length ? rows.map((h) => `
      <div class="file-row" data-cmd="${esc(h.command)}"><span class="fi">›</span>
        <span class="fname">${esc(h.command)}</span>
        <span class="fsize">${esc(h.hostName)} · ${esc(fmtTime(h.createdAt))}</span>
        <button class="history-act" data-history-act="${esc(h.command)}" title="执行或粘贴">⋯</button></div>`).join('') : '<div class="empty-hosts">还没有记录<br>在终端里输入命令并回车，或运行快捷指令后会出现在这里。</div>'}</div>
    <div class="modal-actions"><button class="ghost" id="mClose">关闭</button><button class="ghost" id="mClear">清空历史</button></div>`,
    (close) => {
      $('#mClose').onclick = close;
      $('#mClear').onclick = async () => { if (await confirmBox('清空历史', '确定清空本机命令历史？', '清空')) { state.history = []; persist(); close(); toast('已清空'); } };
      $('#modalBox .file-list').onclick = (e) => {
        const act = e.target.closest('[data-history-act]');
        if (act) {
          e.stopPropagation();
          openHistoryCommandActions(act.dataset.historyAct);
          return;
        }
        const row = e.target.closest('[data-cmd]'); if (!row) return;
        executeHistoryCommand(row.dataset.cmd);
        close();
      };
    });
}
const historyBtn = $('#btnHistory');
if (historyBtn) historyBtn.onclick = openCommandHistory;
const transfersBtn = $('#btnTransfers');
if (transfersBtn) transfersBtn.onclick = () => {
  openModal(`<h2>传输记录</h2><div class="sub">最近 200 条上传/下载记录，登录云枢后跨设备共享。</div>
    <div class="file-list" style="max-height:56vh">${state.transfers.length ? state.transfers.map((t) => `
      <div class="file-row"><span class="fi">${t.direction === 'up' ? '↑' : '↓'}</span>
        <span class="fname">${esc(t.name)}</span>
        <span class="fsize">${fmtSize(t.size)} · ${esc(t.hostName)} · ${t.status === 'ok' ? '成功' : '失败'} · ${esc(fmtTime(t.at))}</span></div>`).join('') : '<div class="empty-hosts">还没有传输记录</div>'}</div>
    <div class="modal-actions"><button class="ghost" id="mClose">关闭</button></div>`,
    (close) => { $('#mClose').onclick = close; });
};

/* ------------------------------ 常用命令（右侧面板） ------------------------------ */
function renderSnippets() {
  const packs = state.snippets;
  $('#snippetList').innerHTML = packs.length ? packs.map((p) => `
    <div class="group-title">${esc(p.name || '未命名')} · ${(p.commands || []).length}</div>
    ${(p.commands || []).map((c) => `<div class="file-row" data-panel-pack="${esc(p.id)}" data-panel-cmd="${esc(c.id)}">
      <span class="fi">›</span><span class="fname-wrap"><span class="fname">${esc(c.name || c.text)}</span>${c.name ? `<span class="fsub">${esc(c.text)}</span>` : ''}</span>
      <button class="history-act" data-panel-act="${esc(c.id)}" data-panel-pack="${esc(p.id)}" title="执行或粘贴">⋯</button></div>`).join('')}
  `).join('') : '<div class="empty-hosts">左侧「快捷指令」里新建指令包，点指令执行，或点「⋯」选择粘贴</div>';
}
$('#btnAddSnip').onclick = () => {
  const v = $('#snipInput').value.trim(); if (!v) return;
  let pack = state.snippets.find((p) => p.name === '常用指令') || state.snippets[0];
  if (!pack) {
    pack = { id: 'p_' + Date.now().toString(36), name: '常用指令', commands: [], createdAt: nowIso(), updatedAt: nowIso() };
    state.snippets.unshift(pack);
  }
  pack.commands = pack.commands || [];
  pack.commands.push({ id: 'c_' + Date.now().toString(36), text: v });
  pack.updatedAt = nowIso();
  $('#snipInput').value = ''; persist(); renderSnippets(); syncApi.schedule();
};
$('#snipInput').onkeydown = (e) => { if (e.key === 'Enter') $('#btnAddSnip').click(); };
$('#snippetList').onclick = (e) => {
  const act = e.target.closest('[data-panel-act]');
  if (act) {
    e.stopPropagation();
    const pack = state.snippets.find((p) => p.id === act.dataset.panelPack);
    const cmd = pack && (pack.commands || []).find((c) => c.id === act.dataset.panelAct);
    if (cmd) openSnippetActions(cmd, pack && pack.id);
    return;
  }
  const row = e.target.closest('[data-panel-pack]'); if (!row) return;
  const pack = state.snippets.find((p) => p.id === row.dataset.panelPack);
  const cmd = pack && (pack.commands || []).find((c) => c.id === row.dataset.panelCmd);
  if (cmd) runSnippet(cmd.text);
};

/* ------------------------------ 设置 ------------------------------ */
function settingsModal() {
  const s = state.settings, cfg = s.sync;
  openModal(`<h2>设置</h2>
    <div class="sub">客户端本地直连 SSH；同步服务器只保存加密后的主机、历史和传输记录。</div>
    <div class="field"><label>终端字号</label>
      <div class="seg" id="fsSeg">${FS_LEVELS.map((n) => `<button data-fs="${n}" class="${n === s.fontSize ? 'active' : ''}">${n}</button>`).join('')}</div>
    </div>
    <div class="field"><label>同步服务器</label>
      <div class="info-row" style="border:0;padding:0 0 4px"><span>${esc(serverLabel(cfg.url))}</span><span>${cfg.token ? esc(cfg.username || '已登录') : '未登录'}</span></div>
      <div class="seg"><button id="btnSyncLogin" class="active">${cfg.token ? '更换账号' : '登录云枢'}</button><button id="btnSyncNow">立即同步</button><button id="btnSyncOut">退出</button></div>
      <div class="sub" style="margin:8px 0 0">${cfg.token ? (cfg.auto === false ? '自动同步已关闭：不会自动上传或拉取，可点下方「立即同步」手动完成一次。' : '自动同步已开启：改动后自动上传，每 15 秒自动拉取一次；也可以手动点「立即同步」。') : '登录后可开启自动同步，也可以随时手动同步。'}</div>
    </div>
    <div class="field"><label>数据</label>
      <div class="seg"><button id="btnExport">导出备份</button><button id="btnImport">导入备份</button><button id="btnWipe" class="danger">清空本地</button></div>
    </div>
    <div class="sub" style="margin:14px 0 0">云枢 ${esc(native.appVersion || '')} · ${esc(native.platform)} · 同步状态：${cfg.lastSyncAt ? esc(fmtTime(cfg.lastSyncAt)) : '从未同步'}</div>
    <div class="modal-actions"><button class="primary" id="mClose">完成</button></div>`, (close) => {
    $('#mClose').onclick = close;
    $('#fsSeg').onclick = (e) => {
      const b = e.target.closest('[data-fs]'); if (!b) return;
      s.fontSize = Number(b.dataset.fs); persist();
      [...$('#fsSeg').children].forEach((x) => x.classList.toggle('active', Number(x.dataset.fs) === s.fontSize));
      for (const t of tabs.values()) { try { t.term.options.fontSize = s.fontSize; t.fit.fit(); native.resize(t.sid, t.term.cols, t.term.rows); } catch {} }
    };
    $('#btnSyncLogin').onclick = () => { close(); openSyncModal(); };
    $('#btnSyncNow').onclick = () => { close(); syncApi.full(); };
    $('#btnSyncOut').onclick = () => { if (!cfg.token) return toast('当前未登录'); close(); logoutAccount(); };
    $('#btnExport').onclick = async () => {
      const res = await native.exportBackup(JSON.stringify(snapshot(), null, 2));
      if (res && res.path) toast('备份已保存到 ' + res.path, 'ok');
    };
    $('#btnImport').onclick = async () => {
      const data = await native.importBackup();
      if (!data) return;
      try { mergeSnapshot(JSON.parse(data)); persist(true); renderHosts(); close(); toast('导入完成', 'ok'); }
      catch (e) { toast('备份文件格式不对', 'err'); }
    };
    $('#btnWipe').onclick = async () => {
      if (!(await confirmBox('清空本地数据', '将删除本机保存的主机、密码、历史和传输记录（服务器上的同步数据不受影响）。', '清空'))) return;
      localStorage.removeItem(KEY); state = DEFAULTS(); persist(true); close();
      for (const sid of [...tabs.keys()]) closeTab(sid);
      renderHosts(); syncApi.badge(); toast('已清空');
    };
  });
}

function openSyncModal(mode = 'login', preset = {}) {
  const reg = mode === 'register';
  const url = preset.url != null ? preset.url : (state.settings.sync.url || BUILTIN_SYNC_URL);
  const user = preset.user != null ? preset.user : state.settings.sync.username;
  openModal(`<div class="modal-brand-head">${desktopShell ? '<button class="modal-back-btn" id="mBack" title="返回主机列表" aria-label="返回主机列表"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 5.5 7.5 12l7 6.5"/></svg></button>' : ''}<img class="modal-logo" src="logo.png" alt="云枢" /><h2>${reg ? '注册云枢' : '登录云枢'}</h2></div>
    <div class="sub">${reg
      ? '用管理员发的邀请码注册，免费版含 5 台主机、2 台设备。'
      : '登录并开通订阅后，主机、私钥、命令历史、传输记录会在 Windows、macOS 与安卓之间同步；SSH 连接本身仍是设备直连。'}</div>
    ${SHOW_SERVER_FIELD
      ? `<div class="field"><label>服务地址</label><input id="sUrl" placeholder="https://ssh.example.com" value="${esc(url)}" /></div>`
      : ''}
    <div class="field"><label>用户名</label><input id="sUser" value="${esc(user)}" /></div>
    <div class="field"><label>密码</label><input id="sPwd" type="password" placeholder="${reg ? '至少 8 位' : '不会保存在设备上'}" /></div>
    ${reg ? '<div class="field"><label>邀请码</label><input id="sCode" placeholder="8 位邀请码" maxlength="8" autocomplete="off" /></div>' : ''}
    <div class="modal-actions"><button class="ghost" id="mCancel">取消</button><button class="primary" id="mSubmit">${reg ? '注册并登录' : '登录'}</button></div>
    <div style="text-align:center;margin-top:10px"><button class="ghost" id="mSwitch">${reg ? '已有账号，去登录' : '有邀请码？注册新账号'}</button></div>`, (close) => {
    $('#mCancel').onclick = close;
    const backBtn = $('#mBack');
    if (backBtn) backBtn.onclick = () => {
      close();
      /* 桌面端从登录页返回：终端会话中直接呼出侧栏，不重连；其他页面回主机列表 */
      if (!desktopShell) return;
      if (document.body.classList.contains('term-focus')) openTermSidebar();
      else showHomeView('hosts');
    };
    $('#mSwitch').onclick = () => {
      const curUrl = SHOW_SERVER_FIELD ? $('#sUrl').value.trim() : BUILTIN_SYNC_URL;
      openSyncModal(reg ? 'login' : 'register', { url: curUrl, user: $('#sUser').value.trim() });
    };
    $('#mSubmit').onclick = async () => {
      const u = $('#sUser').value.trim(), p = $('#sPwd').value;
      const urlNow = SHOW_SERVER_FIELD ? $('#sUrl').value.trim() : (BUILTIN_SYNC_URL || url);
      if (!urlNow || !u || !p) return toast('请填写完整', 'err');
      if (reg && !$('#sCode').value.trim()) return toast('请填写邀请码', 'err');
      const b = $('#mSubmit'); b.disabled = true; b.textContent = reg ? '注册中…' : '登录中…';
      try {
        if (reg) await syncApi.register(urlNow, u, p, $('#sCode').value.trim().toUpperCase());
        else await syncApi.login(urlNow, u, p);
        close(); toast(reg ? '注册成功，开始同步' : '登录成功，开始同步', 'ok');
        await syncApi.pull(true); await syncApi.push(); syncApi.badge('ok');
        syncApi.startAuto();
        renderSide();
      } catch (e) { toast(e.message, 'err'); b.disabled = false; b.textContent = reg ? '注册并登录' : '登录'; }
    };
  });
}

/* ------------------------------ 顶栏 / 侧栏交互 ------------------------------ */
function toggleSidebar() { $('#sidebar').classList.toggle('open'); }
function closeSidebar() { if (window.innerWidth <= 860) $('#sidebar').classList.remove('open'); }

/* 桌面壳：终端会话中把侧栏滑出来，主区域自动让位，会话不断开 */
function openTermSidebar() {
  if (!desktopShell) { $('#sidebar').classList.add('open'); return; }
  renderSide();
  document.body.classList.add('ss-sidebar');
}
function closeTermSidebar() {
  if (!desktopShell) return;
  document.body.classList.remove('ss-sidebar');
}
function toggleTermSidebar() {
  if (document.body.classList.contains('ss-sidebar')) closeTermSidebar();
  else openTermSidebar();
}

/* ------------------------------ 我的账户 ------------------------------ */
function accountUsername() {
  const cfg = state.settings.sync || {};
  return String((cfg.account && cfg.account.user && cfg.account.user.username) || cfg.username || '');
}

function accountPlanLabel(plan) {
  return plan === 'pro' ? 'Pro' : plan === 'free' ? 'Free' : plan === 'custom' ? '自定义' : (plan || 'Free');
}

function accountDate(value) {
  if (!value) return '长期有效';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value).slice(0, 10);
  return d.toISOString().slice(0, 10);
}

const ACCOUNT_USER_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8.2" r="4.6"/><path d="M4.2 20c.9-4.3 4-6.6 7.8-6.6s6.9 2.3 7.8 6.6"/></svg>';
const ACCOUNT_LOCK_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="10" width="16" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>';
function accountAvatarUrl() {
  const cfg = state.settings.sync || {};
  const avatar = cfg.account && cfg.account.user && cfg.account.user.avatar;
  return cfg.token ? String(avatar || '') : '';
}
function accountAvatarMarkup(fallback) {
  const avatar = accountAvatarUrl();
  return avatar ? `<img src="${esc(avatar)}" alt="头像" />` : fallback;
}

function accountDisplayData() {
  const cfg = state.settings.sync || {};
  const a = cfg.account || {};
  const u = a.user || {};
  const username = String(u.username || cfg.username || '');
  const plan = u.plan || 'free';
  const planName = String(u.planName || accountPlanLabel(plan)).replace(/\s+/g, ' ').trim();
  const hostLimit = String(u.maxHosts ?? 5);
  const deviceLimit = String(u.maxDevices ?? 2);
  const hostsUsed = Math.max(Number(a.usage && a.usage.hosts) || 0, state.hosts.length);
  const devicesUsed = Math.max(1, Number(a.usage && a.usage.devices) || 0);
  return {
    username,
    nickname: u.nickname || (username.includes('@') ? username.split('@')[0] : username) || '未登录',
    email: u.email || (username.includes('@') ? username : '未绑定邮箱'),
    avatar: u.avatar || '',
    plan,
    planName,
    planLabel: (plan === 'pro' || plan === 'free' || plan === 'custom') ? accountPlanLabel(plan) : planName,
    isPro: plan !== 'free',
    expiresAt: u.planExpiresAt ? accountDate(u.planExpiresAt) : (plan === 'free' ? '长期有效' : (u.expiresAt ? accountDate(u.expiresAt) : '长期有效')),
    hostLimit,
    deviceLimit,
    hostsUsed,
    devicesUsed,
    error: cfg.accountError || '',
    loading: !!cfg.accountLoading
  };
}

function renderAccountPage() {
  const body = $('#accountBody');
  if (!body) return;
  const a = accountDisplayData();
  const avatarInner = a.avatar
    ? `<img src="${esc(a.avatar)}" alt="头像" />`
    : '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4.5 20c.8-4 3.8-6 7.5-6s6.7 2 7.5 6"/></svg>';
  const avatar = `<span class="acct-avatar">${avatarInner}</span>`;
  const crown = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8l4 3 4-6 4 6 4-3-2 10H6z"/></svg>`;
  const row = (label, value) => `<div class="acct-usage-row"><span>${esc(label)}</span><b>${esc(value)}</b></div>`;
  const planClass = a.isPro ? 'pro' : 'free';
  const autoOn = state.settings.sync.auto !== false;
  const ms = syncApi.manualStatus || 'idle';
  const msClass = ms === 'busy' ? 'busy' : ms === 'ok' ? 'ok' : ms === 'err' ? 'err' : '';
  const msIcoClass = ms === 'ok' ? 'green' : ms === 'err' ? 'coral' : 'blue';
  const msIco = ms === 'busy' ? '<span class="sync-spin"></span>' : ms === 'ok' ? '<span class="sync-check">✓</span>' : ms === 'err' ? '<span class="sync-x">✕</span>' : '⇅';
  const msText = ms === 'busy' ? '正在同步，请稍候…' : ms === 'ok' ? '同步成功，已拉取并上传' : ms === 'err' ? '同步失败，请检查网络或账号' : '同步一次：先拉取云端，再上传本地';
  body.innerHTML = `
    <div class="acct-hero">
      <button class="acct-avatar-btn" data-acct="avatar" type="button" title="更换头像" aria-label="更换头像">${avatar}<span class="acct-avatar-cam">＋</span></button>
      <span class="acct-avatar-hint">点击头像上传或更换</span>
      <input id="acctAvatarInput" class="acct-avatar-input" type="file" accept="image/png,image/jpeg,image/webp" />
    </div>
    <section class="acct-card">
      <div class="acct-field">
        <span class="acct-label">昵称</span>
        <div class="acct-value-line"><div class="acct-value">${esc(a.nickname)}</div><button class="acct-edit" data-acct="profile" type="button">修改</button></div>
      </div>
      <div class="acct-field">
        <span class="acct-label">邮箱</span>
        <div class="acct-value-line"><div class="acct-value">${esc(a.email)}</div><button class="acct-edit" data-acct="profile" type="button">修改</button></div>
      </div>
      <div class="acct-field"><span class="acct-label">当前计划</span><div><span class="acct-plan ${planClass}">${a.isPro ? crown : ''}${esc(a.planLabel)}</span></div></div>
      <div class="acct-field acct-expire"><span class="acct-label">到期时间</span>
        <div class="acct-expire-row"><b>${esc(a.expiresAt)}</b><button class="acct-renew" data-acct="renew">↻ 续费当前套餐</button></div>
      </div>
    </section>
    <section class="acct-card">
      <h2 class="acct-card-title">云端用量</h2>
      ${row('云端主机', `已用 ${a.hostsUsed} · ${a.hostLimit === '0' ? '不限' : a.hostLimit}`)}
      ${row('同步设备', `${a.devicesUsed} / ${a.deviceLimit === '0' ? '不限' : a.deviceLimit}`)}
      <button class="acct-wide" data-acct="plans">查看套餐</button>
    </section>
    <div class="acct-card acct-links">
      <button class="settings-row" data-acct="sync">
        <span class="set-ico green">⟳</span>
        <span class="set-main"><b>自动同步</b><span>${autoOn ? '已开启，改动自动上传，每 15 秒拉取一次' : '已关闭，自动上传和拉取都已停止，请用下方手动同步'}</span></span>
        <span class="set-switch ${autoOn ? 'on' : ''}"></span>
      </button>
      <button class="settings-row sync-now-row ${msClass}" data-acct="syncnow" ${ms === 'busy' ? 'aria-busy="true"' : ''}>
        <span class="set-ico ${msIcoClass}">${msIco}</span>
        <span class="set-main"><b>手动同步</b><span>${msText}</span></span>
        <span class="set-chev">${ms === 'busy' ? '' : '›'}</span>
      </button>
      <button class="settings-row" data-acct="devices">
        <span class="set-ico blue">▤</span>
        <span class="set-main"><b>设备管理</b><span>管理当前账号登录过的设备</span></span>
        <span class="set-chev">›</span>
      </button>
      <button class="settings-row" data-acct="password">
        <span class="set-ico blue">◈</span>
        <span class="set-main"><b>修改密码</b><span>修改登录密码并退出其他设备</span></span>
        <span class="set-chev">›</span>
      </button>
    </div>
    ${a.error ? `<div class="acct-notice">${esc(a.error)}</div>` : ''}
    <button class="acct-logout" data-acct="logout">退出登录</button>
    <button class="acct-delete" data-acct="delete">删除账户</button>
  `;
}

function applyAccountProfile(user, silent) {
  const cfg = state.settings.sync || {};
  if (!cfg.account) cfg.account = {};
  cfg.account.user = Object.assign({}, cfg.account.user || {}, user || {});
  if (user && user.username) cfg.username = user.username;
  persist(true);
  renderAccount();
  if (!silent && (mobilePage === 'account' || desktopPage === 'account')) renderAccountPage();
}

/* 头像在上传前缩成 256px 方图，避免把几 MB 的原图塞进账号数据库 */
function avatarToDataUrl(file) {
  return new Promise((resolve, reject) => {
    if (!file) return reject(new Error('没有选择图片'));
    const type = String(file.type || '');
    const name = String(file.name || '');
    if (!/^image\//i.test(type) && !(type === '' && /\.(png|jpe?g|webp)$/i.test(name))) return reject(new Error('请选择 JPG、PNG 或 WEBP 图片'));
    if (file.size > 12 * 1024 * 1024) return reject(new Error('图片不能超过 12MB'));
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const size = 256;
        const canvas = document.createElement('canvas');
        canvas.width = size; canvas.height = size;
        const ctx = canvas.getContext('2d');
        const side = Math.min(img.naturalWidth || img.width, img.naturalHeight || img.height);
        const sx = ((img.naturalWidth || img.width) - side) / 2;
        const sy = ((img.naturalHeight || img.height) - side) / 2;
        ctx.fillStyle = '#161c22';
        ctx.fillRect(0, 0, size, size);
        ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
        const data = canvas.toDataURL('image/jpeg', 0.86);
        URL.revokeObjectURL(url);
        if (!data || data.length < 32) return reject(new Error('图片处理失败，请换一张'));
        resolve(data);
      } catch (e) {
        URL.revokeObjectURL(url);
        reject(e);
      }
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('图片读取失败，请换一张')); };
    img.src = url;
  });
}

async function changeAccountAvatar(file) {
  if (!file) return;
  const input = $('#acctAvatarInput');
  toast('正在处理头像…');
  try {
    const avatar = await avatarToDataUrl(file);
    const res = await syncApi.request('/api/profile', 'PATCH', { avatar });
    applyAccountProfile(res.data && res.data.user);
    toast('头像已更新，已同步到账号', 'ok');
  } catch (e) {
    toast('头像更新失败：' + e.message, 'err');
  } finally {
    if (input) input.value = '';
  }
}

function editProfileModal() {
  const a = accountDisplayData();
  openModal(`<h2>编辑资料</h2>
    <div class="sub">昵称和头像会显示在你的账号里，并同步到所有登录同一账号的客户端。邮箱只作为账号资料保存。</div>
    <div class="field"><label>昵称</label><input id="profileNick" maxlength="32" autocomplete="nickname" value="${esc(a.nickname === '未登录' ? '' : a.nickname)}" placeholder="例如：运维小张"></div>
    <div class="field"><label>邮箱</label><input id="profileEmail" type="email" autocomplete="email" value="${esc(a.email === '未绑定邮箱' ? '' : a.email)}" placeholder="name@example.com"></div>
    <div class="modal-actions"><button class="ghost" id="profileCancel">取消</button><button class="primary" id="profileSave">保存</button></div>`, (close) => {
    $('#profileCancel').onclick = close;
    $('#profileSave').onclick = async () => {
      const nickname = $('#profileNick').value.trim();
      const email = $('#profileEmail').value.trim();
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return toast('邮箱格式不正确', 'err');
      const btn = $('#profileSave');
      btn.disabled = true; btn.textContent = '保存中…';
      try {
        const res = await syncApi.request('/api/profile', 'PATCH', { nickname, email });
        applyAccountProfile(res.data && res.data.user);
        close();
        toast('资料已保存，已同步到账号', 'ok');
      } catch (e) {
        toast('保存失败：' + e.message, 'err');
        btn.disabled = false; btn.textContent = '保存';
      }
    };
  });
}

async function refreshAccountPage() {
  if (!syncApi.usable()) return;
  const cfg = state.settings.sync;
  cfg.accountLoading = true;
  try {
    const me = await syncApi.request('/api/me', 'GET');
    cfg.account = Object.assign({}, cfg.account || {}, (me && me.data) || {});
    cfg.accountError = '';
    cfg.accountFetchedAt = nowIso();
    persist(true);
  } catch (e) {
    cfg.accountError = e.status === 401 ? '登录已失效，请重新登录云枢' : ('账户资料读取失败：' + e.message);
    persist(true);
  }
  cfg.accountLoading = false;
  renderAccount();
  if (mobilePage === 'account' || desktopPage === 'account') renderAccountPage();
}

function openAccountPage() {
  if (!syncApi.usable()) return openSyncModal('login');
  if (desktopShell) return openDesktopPage('account');
  showMobilePage('account');
  renderAccountPage();
  refreshAccountPage();
}

function planModal(renew) {
  const a = accountDisplayData();
  const currentId = a.plan;
  openModal(`<h2>${renew ? '续费 / 升级套餐' : '套餐商城'}</h2>
    <div class="sub" id="planSub">当前账号：${esc(a.username || '未登录')}<br>当前套餐：${esc(a.planName)} · 到期：${esc(a.expiresAt)}</div>
    <div id="planMallList" class="plan-mall-list"><div class="mall-loading">套餐加载中…</div></div>
    <div class="redeem-box">
      <div class="redeem-title">使用兑换码</div>
      <div class="redeem-row"><input id="redeemCode" placeholder="输入套餐兑换码" autocomplete="off"><button class="primary" id="redeemBtn">兑换</button></div>
      <div class="redeem-msg" id="redeemMsg">兑换成功后立即生效，同套餐续期会保留剩余天数。</div>
    </div>
    <div class="modal-actions"><button class="ghost" id="planClose">关闭</button><button class="ghost" id="planCopy">复制账号</button></div>`, (close) => {
    $('#planClose').onclick = close;
    $('#planCopy').onclick = () => {
      try { native.clipboardWrite(a.username); toast('账号已复制：' + a.username, 'ok'); }
      catch { toast('账号：' + a.username); }
    };
    const btn = $('#redeemBtn');
    btn.onclick = async () => {
      const code = String($('#redeemCode').value || '').trim().toUpperCase();
      const msg = $('#redeemMsg');
      if (!code) { msg.textContent = '请先填写兑换码'; msg.className = 'redeem-msg err'; return; }
      btn.disabled = true; btn.textContent = '兑换中…';
      msg.textContent = '正在校验兑换码…'; msg.className = 'redeem-msg';
      try {
        const r = await syncApi.request('/api/redeem', 'POST', { code });
        const data = (r && r.data) || {};
        msg.textContent = `兑换成功：${data.plan && data.plan.name ? data.plan.name : '套餐'} 已生效，到期 ${accountDate(data.expiresAt)}`;
        msg.className = 'redeem-msg ok';
        toast('套餐已更新', 'ok');
        await refreshAccountPage();
        const next = accountDisplayData();
        const sub = $('#planSub');
        if (sub) sub.innerHTML = `当前账号：${esc(next.username || '未登录')}<br>当前套餐：${esc(next.planName)} · 到期：${esc(next.expiresAt)}`;
        loadPlanMall((data.plan && data.plan.id) || next.plan, next);
      } catch (e) {
        msg.textContent = e.message || '兑换失败';
        msg.className = 'redeem-msg err';
      } finally {
        btn.disabled = false; btn.textContent = '兑换';
      }
    };
    $('#redeemCode').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); btn.click(); } });
    loadPlanMall(currentId, a);
  });
}

async function loadPlanMall(currentId, account) {
  const list = $('#planMallList');
  if (!list) return;
  try {
    const r = await syncApi.request('/api/plans', 'GET');
    const plans = Array.isArray(r.data) ? r.data : [];
    list.innerHTML = plans.map((p) => {
      const current = p.id === currentId;
      return `<div class="mall-card ${current ? 'current' : ''}">
        <div class="mall-head"><div><b>${esc(p.name)}</b><span class="mall-id">${esc(p.id)}</span></div><span class="mall-badge">${current ? '当前套餐' : (p.priceCents ? '¥' + (p.priceCents / 100).toFixed(2) : '兑换码开通')}</span></div>
        <div class="mall-desc">${esc(p.description || '')}</div>
        <div class="mall-meta"><span>${Number(p.maxHosts) === 0 ? '主机不限' : p.maxHosts + ' 台主机'}</span><span>${Number(p.maxDevices) === 0 ? '设备不限' : p.maxDevices + ' 台设备'}</span><span>${p.days ? p.days + ' 天' : '长期'}</span></div>
        ${p.features ? `<div class="mall-feature">${esc(p.features)}</div>` : ''}
      </div>`;
    }).join('') || '<div class="mall-loading">暂无可用套餐</div>';
    if (account && !plans.some((p) => p.id === currentId) && currentId) {
      list.innerHTML += `<div class="mall-note">当前套餐 ${esc(currentId)} 未在商城中展示，请联系管理员。</div>`;
    }
  } catch (e) {
    list.innerHTML = `<div class="mall-loading">${esc(e.message || '套餐加载失败')}</div>`;
  }
}

function deviceTitle(d) {
  const platform = String(d.platform || '').replace(/^client:/, '');
  const raw = String(d.name || '').trim();
  const looksLikeUA = /Mozilla\/|AppleWebKit|Chrome\//i.test(raw) || raw.length > 48;
  if (raw && !looksLikeUA) return raw;
  const text = raw || platform;
  if (/iPhone|iPad/i.test(text)) return 'iPhone · 浏览器';
  if (/XiaoMi|MiuiBrowser|25098PN5AC/i.test(text)) return '小米手机 · 浏览器';
  if (/android/i.test(text)) return '安卓设备 · 浏览器';
  if (/windows/i.test(text)) return 'Windows 设备 · 浏览器';
  if (/macintosh|mac os/i.test(text)) return 'Mac · 浏览器';
  if (/android/i.test(platform)) return '安卓设备';
  if (/win/i.test(platform)) return 'Windows 客户端';
  if (/mac/i.test(platform)) return 'macOS 客户端';
  if (/ios/i.test(platform)) return 'iPhone';
  return raw ? raw.slice(0, 32) + (raw.length > 32 ? '…' : '') : '未命名设备';
}

async function loadAccountDevices() {
  const q = '?device=' + encodeURIComponent(state.deviceId || '');
  try {
    const r = await syncApi.request('/api/account/devices' + q, 'GET');
    return { source: 'account', rows: Array.isArray(r.data) ? r.data : [] };
  } catch (e) {
    if (e.status !== 404) throw e;
  }
  try {
    const r = await syncApi.request('/api/devices' + q, 'GET');
    return { source: 'legacy', rows: Array.isArray(r.data) ? r.data : [] };
  } catch (e) {
    if (e.status !== 404) throw e;
    return { source: 'legacy', rows: [] };
  }
}

async function deviceManagerModal() {
  let result;
  try { result = await loadAccountDevices(); }
  catch (e) { return toast('设备列表读取失败：' + e.message, 'err'); }
  const rows = result.rows.slice();
  if (!rows.some((d) => d.current || d.id === state.deviceId)) {
    rows.unshift({ id: state.deviceId, name: '当前设备', platform: native.platform, lastSeen: nowIso(), online: 1, current: true });
  }
  const others = rows.filter((d) => !(d.current || d.id === state.deviceId));
  const list = rows.map((d) => {
    const current = d.current || d.id === state.deviceId;
    const online = d.online || d.current;
    return `<div class="dev-row">
      <span class="dev-ico">${/android/i.test(String(d.platform || '')) ? '▣' : '▤'}</span>
      <span class="dev-main"><b>${esc(deviceTitle(d))}${current ? ' <i class="dev-current">当前</i>' : ''}</b>
        <span>${online ? '<em class="dev-online">在线</em>' : '最近在线'} · ${esc(fmtTime(d.lastSeen || d.last_seen) || '未知时间')}</span>
      </span>
      <button class="dev-del${current ? ' current' : ''}" data-device-del="${esc(d.id)}">${current ? '删除本机' : '删除'}</button>
    </div>`;
  }).join('');
  openModal(`<h2>设备管理</h2>
    <div class="sub">可以选择删除本机，或删除其他已登录设备。删除本机后需要重新登录；删除其他设备后，它们需要重新登录。</div>
    <div class="dev-list" id="devList">${list || '<div class="sub">暂无登录设备</div>'}</div>
    <div class="modal-actions">
      <button class="ghost danger" id="devDelOthers" ${others.length ? '' : 'disabled'}>删除其他设备</button>
      <button class="primary" id="devClose">关闭</button>
    </div>`, (close) => {
    $('#devClose').onclick = close;
    const box = $('#devList');
    if (box) box.onclick = async (e) => {
      const btn = e.target.closest('[data-device-del]');
      if (!btn) return;
      const id = btn.dataset.deviceDel;
      const isCurrent = id === state.deviceId;
      if (!(await confirmBox(isCurrent ? '删除本机' : '删除设备',
        isCurrent ? '删除本机后，本机会退出同步登录，本地主机配置保留。' : '删除后该设备上的同步登录会失效，需要重新登录。',
        isCurrent ? '删除本机' : '删除'))) return;
      try {
        if (result.source === 'account') {
          await syncApi.request('/api/account/devices/' + encodeURIComponent(id), 'DELETE');
        } else if (!isCurrent) {
          await syncApi.request('/api/devices/' + encodeURIComponent(id), 'DELETE');
        }
        if (isCurrent) {
          close(); clearSyncLogin(); showMobilePage('me');
          toast('本机已退出同步登录', 'ok');
          return;
        }
        close(); toast('设备已删除', 'ok'); deviceManagerModal();
      } catch (err) { toast('删除失败：' + err.message, 'err'); }
    };
    const bulk = $('#devDelOthers');
    if (bulk) bulk.onclick = async () => {
      if (!others.length) return;
      if (!(await confirmBox('删除其他设备', `将删除 ${others.length} 台其他设备上的同步登录，它们需要重新登录。`, '删除其他设备'))) return;
      try {
        if (result.source === 'account') {
          await syncApi.request('/api/account/devices/delete-others', 'POST', { except: state.deviceId });
        } else {
          for (const d of others) {
            await syncApi.request('/api/devices/' + encodeURIComponent(d.id), 'DELETE');
          }
        }
        close(); toast('其他设备已删除', 'ok'); deviceManagerModal();
      } catch (err) { toast('删除失败：' + err.message, 'err'); }
    };
  });
}

function changePasswordModal() {
  openModal(`<h2>修改密码</h2>
    <div class="sub">修改成功后，其他已登录设备会被退出，当前设备保持登录。</div>
    <div class="field"><label>当前密码</label><input id="pwOld" type="password" autocomplete="current-password"></div>
    <div class="field"><label>新密码</label><input id="pwNew" type="password" autocomplete="new-password"></div>
    <div class="field"><label>确认新密码</label><input id="pwNew2" type="password" autocomplete="new-password"></div>
    <div class="modal-actions"><button class="ghost" id="pwCancel">取消</button><button class="primary" id="pwSave">保存</button></div>`, (close) => {
    $('#pwCancel').onclick = close;
    $('#pwSave').onclick = async () => {
      const oldPassword = $('#pwOld').value;
      const newPassword = $('#pwNew').value;
      if (!oldPassword) return toast('请填写当前密码', 'err');
      if (!newPassword || newPassword.length < 8) return toast('新密码至少 8 位', 'err');
      if (newPassword !== $('#pwNew2').value) return toast('两次输入的新密码不一致', 'err');
      const btn = $('#pwSave'); btn.disabled = true; btn.textContent = '保存中…';
      try {
        await syncApi.request('/api/password', 'POST', { oldPassword, newPassword });
        close(); toast('密码已修改，其他设备已退出登录', 'ok');
      } catch (e) { toast('修改失败：' + e.message, 'err'); btn.disabled = false; btn.textContent = '保存'; }
    };
  });
}

function afterAccountDeleted() {
  syncApi.stopAuto();
  localStorage.removeItem(KEY);
  forgetDesktopAuth();
  state = DEFAULTS();
  persist(true);
  for (const sid of [...tabs.keys()]) closeTab(sid);
  renderSide(); renderAccount(); renderTabs(); syncApi.badge();
  showMobilePage('me');
  toast('账户已删除');
}

function deleteAccountModal() {
  openModal(`<h2>删除账户</h2>
    <div class="sub danger-text">此操作会永久删除服务器上的账号、主机、快捷指令、私钥和同步数据，无法恢复。</div>
    <div class="field"><label>输入登录密码确认</label><input id="delPwd" type="password" autocomplete="current-password"></div>
    <div class="modal-actions"><button class="ghost" id="delCancel">取消</button><button class="danger" id="delOk">永久删除</button></div>`, (close) => {
    $('#delCancel').onclick = close;
    $('#delOk').onclick = async () => {
      const password = $('#delPwd').value;
      if (!password) return toast('请输入登录密码', 'err');
      const btn = $('#delOk'); btn.disabled = true; btn.textContent = '删除中…';
      try {
        await syncApi.request('/api/account/delete', 'POST', { password });
        close(); afterAccountDeleted();
      } catch (e) {
        if (e.status === 404) toast('同步服务版本过旧，暂时无法删除账户，请联系管理员', 'err');
        else toast('删除失败：' + e.message, 'err');
        btn.disabled = false; btn.textContent = '永久删除';
      }
    };
  });
}

function clearSyncLogin() {
  const cfg = state.settings.sync;
  cfg.token = ''; cfg.username = ''; cfg.serverUpdatedAt = ''; cfg.account = null; cfg.accountError = '';
  persist(true); forgetDesktopAuth(); syncApi.stopAuto(); syncApi.badge();
}

async function logoutAccount() {
  if (!syncApi.usable()) return toast('当前未登录');
  if (!(await confirmBox('退出登录', '退出后本机同步登录失效，本地主机配置仍然保留。', '退出登录'))) return;
  try { await syncApi.request('/api/logout', 'POST', {}); } catch {}
  clearSyncLogin();
  closeAccountPopover();
  if (desktopShell) closeDesktopPage(); else showMobilePage('me');
  toast('已退出登录');
}

function renderAccount() {
  const cfg = state.settings.sync || {};
  const a = cfg.account || {};
  const u = a.user || {};
  const name = cfg.token ? (u.nickname || u.username || cfg.username || '已登录') : '未登录';
  const avatar = cfg.token ? String(u.avatar || '') : '';
  const avatarFallback = ACCOUNT_USER_ICON;
  const avatarHtml = avatar ? `<img src="${esc(avatar)}" alt="头像" />` : avatarFallback;
  $('#accountName').textContent = name;
  if (desktopShell || avatar) {
    $('#accountAvatar').innerHTML = avatarHtml;
  } else {
    $('#accountAvatar').textContent = cfg.token ? String(name).slice(0, 1).toUpperCase() : '云';
  }
  const meAvatar = $('#meAvatar');
  if (meAvatar) meAvatar.innerHTML = avatarHtml;
  const vaultAvatar = $('#vaultAvatar');
  if (vaultAvatar) vaultAvatar.innerHTML = avatar ? `<img src="${esc(avatar)}" alt="头像" />` : ACCOUNT_LOCK_ICON;
  const termAccount = $('#termAccount');
  if (termAccount) {
    termAccount.innerHTML = avatarHtml;
    termAccount.classList.toggle('has-img', !!avatar);
  }
  $('#btnSideSync').disabled = !syncApi.usable();
  renderAccountPopover();
  const meName = $('#meName'); if (meName) meName.textContent = name;
  const meBadge = $('#meBadge');
  if (meBadge) {
    const plan = u.plan || 'free';
  const planName = u.planName || accountPlanLabel(plan);
    meBadge.textContent = cfg.token ? accountPlanLabel(plan).toUpperCase() : '本地模式';
    meBadge.className = 'me-badge ' + (cfg.token ? (plan === 'free' ? 'free' : 'pro') : 'local');
  }
  const vault = $('#vaultLabel'); if (vault) vault.textContent = cfg.token ? (u.nickname || cfg.username || '云枢空间') : '云枢空间';
}

function showHomeView(view) {
  if (isMobile() || desktopNavMode) { showMobilePage(view || state.sideView); return; }
  if (desktopShell) {
    hideDesktopPages();
    desktopPage = null;
    closeAccountPopover();
    document.body.classList.remove('term-focus');
    for (const t of tabs.values()) t.wrap.classList.add('hidden');
    $('#statusbar').hidden = true;
    /* 还有会话时保留顶栏，点标签即可回终端，不必重连 */
    $('#tabs').hidden = tabs.size === 0;
    closeTermSidebar();
  }
  activeFilter = '';
  $('#search').value = '';
  setSideView(view || state.sideView);
  $('#welcome').hidden = false;
  updateKeybar();
  renderSide();
  closeSidebar();
}

function openAccountPanel() {
  if (desktopShell) return syncApi.usable() ? openDesktopPage('account') : openSyncModal('login');
  if (syncApi.usable()) settingsModal(); else openSyncModal('login');
}
$('#btnAccount').onclick = (e) => {
  if (desktopShell) { e.stopPropagation(); toggleAccountPopover(); }
  else openAccountPanel();
};
$('#acpAccount').onclick = () => {
  closeAccountPopover();
  if (syncApi.usable()) openDesktopPage('account');
  else openSyncModal('login');
};
$('#accountPopover').onclick = (e) => {
  const row = e.target.closest('[data-acp]');
  if (!row) return;
  const act = row.dataset.acp;
  closeAccountPopover();
  if (act === 'account') return openDesktopPage('account');
  if (act === 'settings') return openDesktopPage('settings');
  if (act === 'feedback') return toast('反馈入口还在接入中');
  if (act === 'about') return openDesktopPage('about');
  if (act === 'logout') return logoutAccount();
};
document.addEventListener('click', (e) => {
  const p = $('#accountPopover');
  if (!p || p.hidden) return;
  if ($('#btnAccount').contains(e.target) || p.contains(e.target)) return;
  closeAccountPopover();
});
window.addEventListener('resize', () => closeAccountPopover());
$('#btnSideSync').onclick = () => syncApi.full();
$('#btnWelcomeAdd').onclick = () => {
  if (state.sideView === 'packs') addPack();
  else if (state.sideView === 'keys') keyModal(null);
  else hostModal(null);
};
$('#btnHostKeyClear').onclick = async () => {
  if (!hostKeyItems.length) return toast('还没有可清除的指纹');
  if (!(await confirmBox('清除全部主机指纹', `将删除本机保存的 ${hostKeyItems.length} 条指纹记录。之后连接服务器都需要重新确认身份。`, '全部清除'))) return;
  try {
    const res = await native.hostKeyClear();
    if (res && res.ok === false) return toast('清除失败', 'err');
  } catch { return toast('清除指纹失败', 'err'); }
  hostKeyItems = [];
  updateMobileChrome();
  renderHostKeys();
  toast('已清除本机指纹', 'ok');
};
$('#btnSettings').onclick = () => settingsModal();
$('#search').oninput = (e) => { activeFilter = e.target.value; renderSide(); };

/* ------------------------------ 移动端三页交互 ------------------------------ */
$('#mobileVault').onclick = () => { if (isMobile() || desktopNavMode) openAccountPage(); else openAccountPanel(); };
$('#meAccount').onclick = () => { if (isMobile() || desktopNavMode) openAccountPage(); else openAccountPanel(); };
$('#btnAccountBack').onclick = () => { if (desktopShell) closeDesktopPage(); else showMobilePage('me'); };
$('#accountBody').addEventListener('change', (e) => {
  if (e.target && e.target.id === 'acctAvatarInput') changeAccountAvatar(e.target.files && e.target.files[0]);
});
$('#accountBody').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-acct]');
  if (!btn) return;
  const act = btn.dataset.acct;
  if (act === 'avatar') {
    const input = $('#acctAvatarInput');
    if (input) input.click();
    return;
  }
  if (act === 'profile') return editProfileModal();
  if (act === 'renew') return planModal(true);
  if (act === 'plans') return planModal(false);
  if (act === 'syncnow') {
    if (syncApi._manualBusy) return;
    syncApi.full();
    return;
  }
  if (act === 'sync') {
    const cfg = state.settings.sync;
    cfg.auto = cfg.auto === false;
    persist();
    if (cfg.auto) {
      syncApi.startAuto();
      syncApi.pull(true).then(() => syncApi.push()).catch(() => {});
    } else {
      syncApi.stopAuto();
    }
    syncApi.badge();
    renderAccountPage();
    toast(cfg.auto ? '自动同步已开启' : '自动同步已关闭，已停止自动上传和拉取', 'ok');
    return;
  }
  if (act === 'devices') return deviceManagerModal();
  if (act === 'password') return changePasswordModal();
  if (act === 'logout') return logoutAccount();
  if (act === 'delete') return deleteAccountModal();
});
$('#meSettings').onclick = () => {
  if (desktopShell) openDesktopPage('settings');
  else if (isMobile() || desktopNavMode) showMobilePage('settings');
  else settingsModal();
};
$('#meFeedback').onclick = () => toast('反馈入口还在接入中');
$('#meAbout').onclick = () => {
  if (desktopShell) openDesktopPage('about');
  else if (isMobile() || desktopNavMode) showMobilePage('about');
  else toast('云枢 v' + (native.appVersion || '1.1.0'));
};
$('#btnSettingsBack').onclick = () => { if (desktopShell) closeDesktopPage(); else showMobilePage('me'); };
$('#btnAboutBack').onclick = () => { if (desktopShell) closeDesktopPage(); else showMobilePage('me'); };
$('#aboutBody').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-set]');
  if (!btn) return;
  const act = btn.dataset.set;
  if (act === 'autoUpdate') {
    state.settings.autoUpdate = state.settings.autoUpdate === false;
    persist(); scheduleUpdateTimer(); renderAboutPage();
    if (state.settings.autoUpdate) checkAppUpdate(false);
    toast(state.settings.autoUpdate ? '自动检查更新已开启' : '自动检查更新已关闭', 'ok');
    return;
  }
  if (act === 'update') {
    if (updateState.status === 'available') showUpdateModal(updateState.info);
    else checkAppUpdate(false);
  }
});
$('#settingsBody').addEventListener('click', (e) => {
  const fs = e.target.closest('[data-fs]');
  if (fs) { state.settings.fontSize = Number(fs.dataset.fs); persist(); applyTermSettings(); renderSettingsPage(); return; }
  const theme = e.target.closest('[data-theme]');
  if (theme) {
    state.settings.theme = theme.dataset.theme;
    const now = TERM_THEMES[state.settings.theme];
    if (now) {
      const label = $('#themeCurrent');
      if (label) label.textContent = '当前主题 · ' + now.label;
    }
    state.settings.textColor = '';
    persist(); applyTermSettings(); renderSettingsPage(); return;
  }
  const row = e.target.closest('[data-set]');
  if (!row) return;
  const act = row.dataset.set;
  if (act === 'language') return toast('目前仅支持简体中文');
  if (act === 'textColor') {
    const idx = TEXT_COLORS.findIndex(([, hex]) => hex === state.settings.textColor);
    state.settings.textColor = TEXT_COLORS[(idx + 1) % TEXT_COLORS.length][1];
    persist(); applyTermSettings(); renderSettingsPage(); return;
  }
  if (act === 'font') return toast('当前内置 JetBrains Mono');
  if (act === 'emulation') return toast('当前仿真类型：xterm-256color');
  if (act === 'cursor') {
    const idx = CURSOR_STYLES.findIndex(([k]) => k === (state.settings.cursorStyle || 'block'));
    state.settings.cursorStyle = CURSOR_STYLES[(idx + 1) % CURSOR_STYLES.length][0];
    persist(); applyTermSettings(); renderSettingsPage(); return;
  }
  if (act === 'scrollback') {
    const idx = SCROLLBACKS.indexOf(Number(state.settings.scrollback || 1000));
    state.settings.scrollback = SCROLLBACKS[(idx + 1) % SCROLLBACKS.length];
    persist(); applyTermSettings(); renderSettingsPage(); return;
  }
  if (act === 'heartbeat') {
    const idx = HEARTBEATS.indexOf(Number(state.settings.heartbeat || 30));
    state.settings.heartbeat = HEARTBEATS[(idx + 1) % HEARTBEATS.length];
    persist(); renderSettingsPage(); return;
  }
  if (act === 'customKeyboard') return toast('自定义键盘后续版本接入');
  if (act === 'keybar') return keybarConfigModal();
  if (act === 'background') {
    state.settings.backgroundRefresh = state.settings.backgroundRefresh === false;
    persist(); renderSettingsPage();
    toast(state.settings.backgroundRefresh ? '后台刷新已开启' : '后台刷新已关闭', 'ok');
    return;
  }
  if (act === 'storage') return openStorageManager();
  if (act === 'autoUpdate') {
    state.settings.autoUpdate = state.settings.autoUpdate === false;
    persist(); scheduleUpdateTimer(); renderSettingsPage();
    if (state.settings.autoUpdate) checkAppUpdate(false);
    toast(state.settings.autoUpdate ? '自动检查更新已开启' : '自动检查更新已关闭', 'ok');
    return;
  }
  if (act === 'update') {
    if (updateState.status === 'available') installAppUpdate();
    else checkAppUpdate(false);
    return;
  }
});
/* 安卓返回键：先关弹窗/侧栏，再按移动端层级返回，只有控制台首页才退到桌面 */
window.YunshuBack = function () {
  if (!$('#modalRoot').hidden) { closeModal(); return 'handled'; }
  const side = $('#sidePanel');
  if (side && side.classList.contains('open')) { side.classList.remove('open'); return 'handled'; }
  const sidebar = $('#sidebar');
  if (sidebar && sidebar.classList.contains('open')) { sidebar.classList.remove('open'); return 'handled'; }
  if (document.body.classList.contains('ss-sidebar')) { closeTermSidebar(); return 'handled'; }
  if (!isMobile()) return 'exit';
  if (mobilePage === 'settings' || mobilePage === 'account' || mobilePage === 'about') { showMobilePage('me'); return 'handled'; }
  if (mobilePage === 'terminal') {
    const back = mobilePreviousPage || 'connect';
    mobilePreviousPage = null;
    showMobilePage(back);
    return 'handled';
  }
  if (mobilePage === 'connect' || mobilePage === 'me') { showMobilePage('control'); return 'handled'; }
  if (['hosts', 'packs', 'keys', 'hostkeys'].includes(mobilePage)) { showMobilePage('control'); return 'handled'; }
  return 'exit';
};

$('#btnMobileBack').onclick = () => showMobilePage('control');
document.querySelectorAll('[data-mobile-side]').forEach((b) => {
  b.onclick = () => showMobilePage(b.dataset.mobileSide);
});
$('#mobileNav').onclick = (e) => {
  const b = e.target.closest('[data-mobile]'); if (!b) return;
  showMobilePage(b.dataset.mobile);
};
$('#mobileRecentList').onclick = (e) => {
  const clear = e.target.closest('[data-conn-clear]');
  if (clear) {
    e.stopPropagation();
    if (!disconnectHost(clear.dataset.connClear)) clearRecentHost(clear.dataset.connClear);
    return;
  }
  const card = e.target.closest('[data-conn-host]');
  if (card) openHostById(card.dataset.connHost);
};
$('#quickConnectInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); quickConnect(); }
});
$('.side-nav').onclick = (e) => {
  const b = e.target.closest('[data-side]');
  if (!b) return;
  closeTermSidebar();
  showHomeView(b.dataset.side);
};

$('#btnSsClose').onclick = (e) => { e.stopPropagation(); closeTermSidebar(); };

document.addEventListener('click', (e) => {
  if (window.innerWidth > 860) return;
  if (!$('#sidebar').contains(e.target) && !e.target.closest('#btnMenu')) closeSidebar();
});

/* ------------------------------ 移动端快捷键栏 ------------------------------ */
const KEYS = [
  // 基础键
  { label: 'Esc', send: '\x1b', group: '基础' },
  { label: 'Tab', send: '\t', group: '基础' },
  { label: 'Ctrl+C', send: '\x03', group: '基础' },
  { label: 'Ctrl+D', send: '\x04', group: '基础' },
  // 方向键（旧索引保持不动）
  { label: '←', send: '\x1b[D', ctrlSend: '\x1b[1;5D', group: '方向' },
  { label: '↑', send: '\x1b[A', ctrlSend: '\x1b[1;5A', group: '方向' },
  { label: '↓', send: '\x1b[B', ctrlSend: '\x1b[1;5B', group: '方向' },
  { label: '→', send: '\x1b[C', ctrlSend: '\x1b[1;5C', group: '方向' },
  // 符号
  { label: '/', send: '/', group: '符号' },
  { label: '|', send: '|', group: '符号' },
  { label: '~', send: '~', group: '符号' },
  { label: '-', send: '-', group: '符号' },
  // Ctrl 修饰键：点亮后按下一个键即组合
  { label: 'Ctrl', send: '', kind: 'ctrl', group: '基础' },
  { label: 'Home', send: '\x1b[H', group: '方向' },
  { label: 'End', send: '\x1b[F', group: '方向' },
  { label: 'PgUp', send: '\x1b[5~', group: '方向' },
  { label: 'PgDn', send: '\x1b[6~', group: '方向' },
  { label: 'Enter', send: '\r', group: '基础' },
  // 常用 Ctrl 组合
  { label: 'Ctrl+L', send: '\x0c', group: 'Ctrl 组合' },
  { label: 'Ctrl+R', send: '\x12', group: 'Ctrl 组合' },
  { label: 'Ctrl+Z', send: '\x1a', group: 'Ctrl 组合' },
  { label: 'Ctrl+A', send: '\x01', group: 'Ctrl 组合' },
  { label: 'Ctrl+E', send: '\x05', group: 'Ctrl 组合' },
  { label: 'Ctrl+U', send: '\x15', group: 'Ctrl 组合' },
  { label: 'Ctrl+K', send: '\x0b', group: 'Ctrl 组合' },
  { label: 'Ctrl+W', send: '\x17', group: 'Ctrl 组合' },
  { label: 'Ctrl+B', send: '\x02', ctrlSend: '\x1b[1;5D', group: 'Ctrl 组合' },
  { label: 'Ctrl+F', send: '\x06', ctrlSend: '\x1b[1;5C', group: 'Ctrl 组合' },
  { label: 'Ctrl+P', send: '\x10', ctrlSend: '\x1b[1;5A', group: 'Ctrl 组合' },
  { label: 'Ctrl+N', send: '\x0e', ctrlSend: '\x1b[1;5B', group: 'Ctrl 组合' },
  // 常用路径符号
  { label: '.', send: '.', group: '符号' },
  { label: '_', send: '_', group: '符号' },
  { label: '*', send: '*', group: '符号' },
  { label: '&', send: '&', group: '符号' },
  { label: ';', send: ';', group: '符号' },
  { label: '=', send: '=', group: '符号' },
  { label: '(', send: '(', group: '符号' },
  { label: ')', send: ')', group: '符号' },
  { label: '[', send: '[', group: '符号' },
  { label: ']', send: ']', group: '符号' },
  { label: '{', send: '{', group: '符号' },
  { label: '}', send: '}', group: '符号' },
  { label: '"', send: '"', group: '符号' },
  { label: "'", send: "'", group: '符号' },
  { label: '$', send: '$', group: '符号' },
  { label: '!', send: '!', group: '符号' },
  { label: '?', send: '?', group: '符号' },
  { label: '@', send: '@', group: '符号' },
  { label: '#', send: '#', group: '符号' },
  { label: '%', send: '%', group: '符号' },
  { label: '^', send: '^', group: '符号' },
  { label: '\\', send: '\\', group: '符号' },
  // 文件操作：执行安全只读命令，或插入命令后等用户补路径
  { label: 'ls', send: 'ls -la\r', kind: 'cmd', group: '文件操作' },
  { label: 'cd', send: 'cd ', kind: 'cmd', group: '文件操作' },
  { label: 'pwd', send: 'pwd\r', kind: 'cmd', group: '文件操作' },
  { label: 'cp', send: 'cp ', kind: 'cmd', group: '文件操作' },
  { label: 'mv', send: 'mv ', kind: 'cmd', group: '文件操作' },
  { label: 'rm', send: 'rm -i ', kind: 'cmd', group: '文件操作' },
  { label: 'mkdir', send: 'mkdir -p ', kind: 'cmd', group: '文件操作' },
  { label: 'touch', send: 'touch ', kind: 'cmd', group: '文件操作' },
  { label: 'cat', send: 'cat ', kind: 'cmd', group: '文件操作' },
  { label: 'tail', send: 'tail -f ', kind: 'cmd', group: '文件操作' },
  { label: 'find', send: 'find . -name ', kind: 'cmd', group: '文件操作' },
  { label: 'grep', send: 'grep -R ', kind: 'cmd', group: '文件操作' },
  { label: 'chmod', send: 'chmod ', kind: 'cmd', group: '文件操作' },
  { label: 'tar', send: 'tar -czf ', kind: 'cmd', group: '文件操作' },
  { label: 'less', send: 'less ', kind: 'cmd', group: '文件操作' },
  { label: 'head', send: 'head -n 20 ', kind: 'cmd', group: '文件操作' },
  { label: 'vi', send: 'vi ', kind: 'cmd', group: '文件操作' },
  { label: 'du', send: 'du -sh ', kind: 'cmd', group: '文件操作' },
  { label: 'ln', send: 'ln -s ', kind: 'cmd', group: '文件操作' },
  { label: 'df', send: 'df -h\r', kind: 'cmd', group: '文件操作' }
];

const TERM_GRID_KEYS = [
  { label: 'shift tab', send: '\x1b[Z', small: true },
  { label: '?', send: '?' },
  { label: '/', send: '/' },
  { label: '|', send: '|' },
  { label: 'esc', send: '\x1b' },
  { label: 'tab', send: '\t' },
  { label: 'ctrl', kind: 'ctrl' },
  { label: 'alt', kind: 'alt' },

  { label: '^C', send: '\x03' },
  { label: '^\\', send: '\x1c' },
  { label: '^S', send: '\x13' },
  { label: '^Z', send: '\x1a' },
  { label: '/', send: '/' },
  { label: '\\', send: '\\' },
  { label: '~', send: '~' },
  { label: '-', send: '-' },

  { label: 'home', send: '\x1b[H' },
  { label: 'pgUp', send: '\x1b[5~' },
  { label: 'pgDn', send: '\x1b[6~' },
  { label: 'end', send: '\x1b[F' },
  { label: '=', send: '=' },
  { label: ':', send: ':' },
  { label: ';', send: ';' },
  { label: '!', send: '!' },

  { label: '*', send: '*' },
  { label: '$', send: '$' },
  { label: '%', send: '%' },
  { label: '^', send: '^' },
  { label: '<', send: '<' },
  { label: '>', send: '>' },
  { label: '(', send: '(' },
  { label: ')', send: ')' },

  { label: '{', send: '{' },
  { label: '}', send: '}' },
  { label: '[', send: '[' },
  { label: ']', send: ']' },
  { label: 'paste', kind: 'paste' },
  { label: 'del', send: '\x1b[3~' },
  { label: 'ins', send: '\x1b[2~' },
  { label: '@', send: '@' },

  { label: 'F1', send: '\x1bOP' },
  { label: 'F2', send: '\x1bOQ' },
  { label: 'F3', send: '\x1bOR' },
  { label: 'F4', send: '\x1bOS' },
  { label: 'F5', send: '\x1b[15~' },
  { label: 'F6', send: '\x1b[17~' },
  { label: 'F7', send: '\x1b[18~' },
  { label: 'F8', send: '\x1b[19~' },

  { label: 'F9', send: '\x1b[20~' },
  { label: 'F10', send: '\x1b[21~' },
  { label: 'F11', send: '\x1b[23~' },
  { label: 'F12', send: '\x1b[24~' },
  { label: '^_', send: '\x1f' },
  { label: '^L', send: '\x0c' },
  { label: 'Alt-r', send: '\x1br' },
  { label: '^X^X', send: '\x18\x18' }
];

const MINI_KEY_INDEXES = [4, 5, 6, 7, 2, 3, 14, 15, 8];

let keybarCtrl = false;
let termAlt = false;
let termKbMode = 'keys';
let termKbOpen = false;
const TERM_KB_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2.5" y="6" width="19" height="12" rx="2.5"/><path d="M6 10h1M9 10h1M12 10h1M15 10h1M18 10h.1M6 13h1M9 13h1M12 13h1M15 13h6M7 16h10"/></svg>';

function syncTermKbButton() {
  const btn = $('#termKbToggle');
  if (btn) {
    btn.hidden = !termKbOpen;
    btn.classList.toggle('on', termKbOpen);
    btn.setAttribute('aria-expanded', termKbOpen ? 'true' : 'false');
    btn.innerHTML = termKbOpen ? 'ABC' : TERM_KB_ICON;
  }
  const expand = $('#termKbExpand');
  if (expand) expand.hidden = termKbOpen;
  const mini = $('#termMiniBar');
  if (mini) mini.hidden = termKbOpen;
  const toolbar = $('#termToolbar');
  if (toolbar) toolbar.hidden = !termKbOpen;
  const tool = document.querySelector('[data-term-tool="keyboard"]');
  if (tool) tool.classList.toggle('on', termKbOpen);
}
function renderTermMiniKeys() {
  const box = $('#termMiniKeys');
  if (!box) return;
  box.innerHTML = MINI_KEY_INDEXES.map((i) => {
    const k = TERM_GRID_KEYS[i]; if (!k) return '';
    const mod = k.kind === 'ctrl' ? ' data-term-mod="ctrl"' : (k.kind === 'alt' ? ' data-term-mod="alt"' : '');
    return `<button class="td-key ${k.kind === 'ctrl' || k.kind === 'alt' ? 'mod' : ''}" data-term-key="${i}"${mod}>${esc(k.label)}</button>`;
  }).join('');
  syncTermMods();
}

function syncTermMods() {
  document.querySelectorAll('[data-term-mod]').forEach((b) => {
    if (b.dataset.termMod === 'ctrl') b.classList.toggle('on', keybarCtrl);
    if (b.dataset.termMod === 'alt') b.classList.toggle('on', termAlt);
  });
}
function clearTermMods() {
  keybarCtrl = false;
  termAlt = false;
  syncTermMods();
}
function termSendKey(k) {
  if (!k) return;
  if (k.kind === 'ctrl') { keybarCtrl = !keybarCtrl; syncTermMods(); return; }
  if (k.kind === 'alt') { termAlt = !termAlt; syncTermMods(); return; }
  const t = activeTab(); if (!t) return;
  if (k.kind === 'paste') {
    native.clipboardRead().then((text) => {
      if (text) native.write(t.sid, String(text));
      t.term.focus();
    });
    return;
  }
  let data = k.send || '';
  if (keybarCtrl && data) data = ctrlSequence(k);
  if (termAlt && data) data = '\x1b' + data;
  keybarCtrl = false;
  termAlt = false;
  syncTermMods();
  native.write(t.sid, data);
  t.term.focus();
}
function renderTermKeys() {
  const grid = $('#termKeyGrid');
  if (!grid) return;
  if (termKbMode === 'custom') {
    grid.className = 'term-key-grid custom';
    grid.innerHTML = currentKeybarKeys().map((i) => {
      const k = KEYS[i]; if (!k) return '';
      return `<button class="td-key ${k.kind === 'cmd' ? 'cmd' : ''}" data-custom-key="${i}">${esc(k.label)}</button>`;
    }).join('');
  } else {
    grid.className = 'term-key-grid';
    grid.innerHTML = TERM_GRID_KEYS.map((k, i) => {
      const mod = k.kind === 'ctrl' ? ' data-term-mod="ctrl"' : (k.kind === 'alt' ? ' data-term-mod="alt"' : '');
      return `<button class="td-key ${k.small ? 'small' : ''} ${k.kind === 'ctrl' || k.kind === 'alt' ? 'mod' : ''}" data-term-key="${i}"${mod}>${esc(k.label)}</button>`;
    }).join('');
  }
  syncTermMods();
}
function renderTermDock() {
  const dock = $('#termDock');
  const t = activeTab();
  if (!dock) return;
  if (!t) { dock.hidden = true; return; }
  const host = state.hosts.find((h) => h.id === t.hostId);
  const key = host ? hostOsKey(host) : 'unknown';
  $('#termHostIcon').innerHTML = osIcon(key);
  $('#termHostName').textContent = host ? (host.name || host.host) : (t.local ? '本地终端' : t.name || '终端');
  $('#termHostDot').hidden = t.status !== 'connected';
  const sessionBox = $('#termSessions');
  if (sessionBox) {
    const items = [...tabs.values()].map((tab) => {
      const h = state.hosts.find((x) => x.id === tab.hostId);
      const name = h ? (h.name || h.host) : (tab.local ? '本地终端' : tab.name || '终端');
      const stateText = tab.status === 'connected' ? '在线' : tab.status === 'connecting' ? '连接中' : tab.status === 'error' ? '失败' : '已关闭';
      const stateClass = tab.status === 'connected' ? 'ok' : tab.status === 'connecting' ? 'warn' : tab.status === 'error' ? 'err' : '';
      return `<button class="td-session ${tab.sid === activeSid ? 'active' : ''} ${stateClass}" data-session-sid="${esc(tab.sid)}" title="切换到 ${esc(name)}">
        <span class="td-session-dot"></span><span class="td-session-name">${esc(name)}</span><span class="td-session-state">${stateText}</span>
      </button>`;
    }).join('');
    sessionBox.innerHTML = `<span class="td-sessions-label">会话 ${tabs.size}</span>${items}`;
    sessionBox.hidden = tabs.size < 2;
  }
  $('#termDock').hidden = !((isMobile() || desktopNavMode) && mobilePage === 'terminal');
  $('#termKeyboard').hidden = !termKbOpen;
  renderTermMiniKeys();
  syncTermKbButton();
  $('#termDock').querySelectorAll('[data-term-tab]').forEach((b) => b.classList.toggle('active', b.dataset.termTab === termKbMode));
  renderTermKeys();
}
function toggleTermKeyboard(force) {
  termKbOpen = typeof force === 'boolean' ? force : !termKbOpen;
  const kb = $('#termKeyboard');
  if (kb) kb.hidden = !termKbOpen;
  syncTermKbButton();
  setTimeout(() => {
    const t = activeTab();
    if (t) { try { t.fit.fit(); native.resize(t.sid, t.term.cols, t.term.rows); } catch {} }
  }, 40);
}
function clearKeybarCtrl() {
  keybarCtrl = false;
  $('#keybar')?.querySelectorAll('button.on').forEach((b) => b.classList.remove('on'));
}
function ctrlSequence(k) {
  if (k.ctrlSend) return k.ctrlSend;
  const s = k.send;
  if (!s || s.length !== 1) return s;
  const ch = s.toUpperCase();
  const code = ch.charCodeAt(0);
  if (code >= 64 && code <= 95) return String.fromCharCode(code - 64);
  if (s === '?') return '\x7f';
  if (s === '/') return '\x1f';
  return s;
}
function renderKeybar() {
  const keys = currentKeybarKeys();
  keybarCtrl = false;
  $('#keybar').innerHTML = keys.map((i) => {
    const k = KEYS[i];
    if (!k) return '';
    const kind = k.kind || 'key';
    return `<button data-k="${i}" data-kind="${kind}" title="${esc(k.label)}">${esc(k.label)}</button>`;
  }).join('');
}
renderKeybar();
$('#keybar').onclick = (e) => {
  const b = e.target.closest('[data-k]'); if (!b) return;
  const k = KEYS[Number(b.dataset.k)]; if (!k) return;
  if (k.kind === 'ctrl') {
    keybarCtrl = !keybarCtrl;
    b.classList.toggle('on', keybarCtrl);
    return;
  }
  const t = activeTab(); if (!t) return;
  let data = keybarCtrl && k.kind !== 'cmd' ? ctrlSequence(k) : k.send;
  if (keybarCtrl) clearKeybarCtrl();
  native.write(t.sid, data);
  t.term.focus();
};

$('#termDock').addEventListener('click', async (e) => {
  const tabBtn = e.target.closest('[data-term-tab]');
  if (tabBtn) {
    termKbMode = tabBtn.dataset.termTab === 'custom' ? 'custom' : 'keys';
    termKbOpen = true;
    renderTermDock();
    return;
  }
  const termKey = e.target.closest('[data-term-key]');
  if (termKey) { termSendKey(TERM_GRID_KEYS[Number(termKey.dataset.termKey)]); return; }
  const customKey = e.target.closest('[data-custom-key]');
  if (customKey) { termSendKey(KEYS[Number(customKey.dataset.customKey)]); return; }
  const session = e.target.closest('[data-session-sid]');
  if (session) { activateTab(session.dataset.sessionSid); return; }
  const tool = e.target.closest('[data-term-tool]');
  if (tool) {
    const act = tool.dataset.termTool;
    if (act === 'files') { if (termKbOpen) toggleTermKeyboard(); togglePanel('files'); }
    if (act === 'snippets') { if (termKbOpen) toggleTermKeyboard(); togglePanel('snippets'); }
    if (act === 'history') { openCommandHistory(); }
    if (act === 'theme') {
      const names = Object.keys(TERM_THEMES);
      const next = names[(names.indexOf(state.settings.theme) + 1) % names.length];
      state.settings.theme = next;
      persist(); applyTermSettings(); renderTermDock();
      toast('终端配色：' + TERM_THEMES[next].label, 'ok');
    }
    if (act === 'keyboard') { toggleTermKeyboard(); }
    return;
  }
  if (e.target.closest('#termBack')) {
    if (window.YunshuBack) window.YunshuBack();
    return;
  }
  if (e.target.closest('#termAdd')) { newConnectionModal(); return; }
  if (e.target.closest('#termKbExpand')) { toggleTermKeyboard(true); return; }
  if (e.target.closest('#termKbToggle')) { toggleTermKeyboard(); return; }
  if (e.target.closest('#termHostClose')) {
    const t = activeTab(); if (!t) return;
    if (!(await confirmBox('关闭当前会话', '断开并关闭这个终端？未保存的输出会丢失。', '关闭'))) return;
    closeTab(t.sid);
    return;
  }
});

/* 安卓终端会话胶囊：长按向上弹出会话菜单 */
let dockPressTimer = null;
let dockPressX = 0;
let dockPressY = 0;
let dockPressTab = null;
function clearDockPress() {
  if (dockPressTimer) clearTimeout(dockPressTimer);
  dockPressTimer = null;
  dockPressTab = null;
}
$('#termDock').addEventListener('pointerdown', (e) => {
  if (!isMobile() || e.button > 0) return;
  const pill = e.target.closest('.td-host-pill');
  if (!pill || e.target.closest('#termHostClose')) return;
  const tab = activeTab();
  if (!tab) return;
  clearDockPress();
  dockPressX = e.clientX; dockPressY = e.clientY; dockPressTab = tab;
  dockPressTimer = setTimeout(() => {
    dockPressTimer = null;
    const target = dockPressTab;
    dockPressTab = null;
    if (!target || !tabs.get(target.sid)) return;
    tabLongPressAt = Date.now();
    try { navigator.vibrate && navigator.vibrate(18); } catch {}
    showTabMenu(target.sid, 0, 0, 'mobile', pill.getBoundingClientRect());
  }, 460);
});
$('#termDock').addEventListener('pointermove', (e) => {
  if (!dockPressTimer) return;
  if (Math.abs(e.clientX - dockPressX) > 12 || Math.abs(e.clientY - dockPressY) > 12) clearDockPress();
});
$('#termDock').addEventListener('pointerup', clearDockPress);
$('#termDock').addEventListener('pointercancel', clearDockPress);
$('#termDock').addEventListener('contextmenu', (e) => {
  const pill = e.target.closest('.td-host-pill');
  if (!pill || e.target.closest('#termHostClose')) return;
  e.preventDefault();
  if (!isMobile()) return;
  const tab = activeTab();
  if (tab) showTabMenu(tab.sid, 0, 0, 'mobile', pill.getBoundingClientRect());
});

window.addEventListener('resize', () => {
  const t = activeTab(); if (!t) return;
  try { t.fit.fit(); native.resize(t.sid, t.term.cols, t.term.rows); } catch {}
});

document.addEventListener('keydown', (e) => {
  const meta = e.ctrlKey || e.metaKey;
  if (meta && e.key.toLowerCase() === 'k') { e.preventDefault(); $('#search').focus(); }
  if (meta && e.key.toLowerCase() === 't') { e.preventDefault(); if (state.hosts[0]) openHostById(state.hosts[0].id); }
  if (e.key === 'Escape') closeModal();
});

/* ------------------------------ 初始化 ------------------------------ */
if (desktopShell) {
  state.sideView = 'hosts';
  activeFilter = '';
  hideDesktopPages();
  desktopPage = null;
  $('#welcome').hidden = false;
  $('#tabs').hidden = true;
  $('#statusbar').hidden = true;
}
renderSide();
renderAccount();
renderTabs();
syncApi.badge();
if (desktopShell && syncApi.usable()) rememberDesktopAuth();
if (desktopShell && syncApi.usable()) refreshAccountPage();
if (isMobile() || desktopNavMode) showMobilePage('control');
updateMobileChrome();
if (native && typeof native.hostKeysList === 'function') {
  loadHostKeys()
    .then((items) => { hostKeyItems = Array.isArray(items) ? items : []; updateMobileChrome(); })
    .catch(() => {});
}
maybeAutoCheckUpdate();
setTimeout(() => renderSide(), 0);

(async () => {
  if (syncApi.usable()) {
    try { await syncApi.pull(true); syncApi.badge('ok'); }
    catch (e) { syncApi.badge('err'); console.warn('同步失败', e.message); }
    syncApi.startAuto();
  }
})();

window.addEventListener('focus', () => {
  if (syncApi.usable() && document.visibilityState === 'visible') {
    syncApi.pull(true).catch(() => {});
  }
});
window.addEventListener('online', () => { if (syncApi.usable()) syncApi.pull(true).catch(() => {}); });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && syncApi.usable()) syncApi.pull(true).catch(() => {});
});

})();
