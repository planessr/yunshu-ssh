/* 云枢 SSH 客户端 —— Windows(Electron) / Android(Capacitor) 共用界面层 */
(() => {
'use strict';

const native = window.yunshu || null;
const $ = (s) => document.querySelector(s);
const KEY = 'yunshu.client.v1';
/** 打包时写死官方同步地址，用户看不到也可不改 */
const BUILTIN_SYNC_URL = String((window.YUNSHU_CONFIG || {}).syncUrl || '').replace(/\/+$/, '');
const SHOW_SERVER_FIELD = !BUILTIN_SYNC_URL || !!(window.YUNSHU_CONFIG || {}).showServerField;

if (!native) {
  document.body.innerHTML = '<div style="height:100%;display:grid;place-items:center;color:#7d8b99;font:14px sans-serif;text-align:center;line-height:2">' +
    '这是云枢 SSH 客户端界面。<br>请使用 Windows 客户端或安卓 App 打开。</div>';
  return;
}

/* ------------------------------ 状态 ------------------------------ */
const DEFAULTS = () => ({
  hosts: [], deletedHosts: [], history: [], transfers: [], snippets: [], deletedPacks: [], sideView: 'hosts',
  deviceId: 'dev-' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36),
  settings: { fontSize: 13, sync: { url: '', token: '', username: '', lastSyncAt: '', serverUpdatedAt: '' } }
});

let state = load();
function load() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (!raw) return DEFAULTS();
    const d = DEFAULTS();
    const out = {
      ...d, ...raw,
      settings: { ...d.settings, ...(raw.settings || {}), sync: { ...d.settings.sync, ...((raw.settings||{}).sync||{}) } }
    };
    out.snippets = normalizePacks(out.snippets);
    if (!Array.isArray(out.deletedPacks)) out.deletedPacks = [];
    if (out.sideView !== 'packs') out.sideView = 'hosts';
    return out;
  } catch { return DEFAULTS(); }
}
let persistTimer = null;
function persist(immediate) {
  clearTimeout(persistTimer);
  const write = () => localStorage.setItem(KEY, JSON.stringify(state));
  if (immediate) write(); else persistTimer = setTimeout(write, 300);
}
const uid = () => 'h_' + Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);
const nowIso = () => new Date().toISOString();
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
function openModal(html, onMount) {
  $('#modalBox').innerHTML = html;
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

/* ------------------------------ 同步 ------------------------------ */
const syncApi = {
  get cfg() { return state.settings.sync; },
  baseUrl() { return BUILTIN_SYNC_URL || this.cfg.url; },
  usable() { return !!(this.baseUrl() && this.cfg.token); },
  async request(path, method, body) {
    const res = await native.syncRequest({ url: this.baseUrl(), method, path, token: this.cfg.token, body });
    if (res.status === 401) {
      this.cfg.token = ''; persist(true); this.badge();
      throw new Error('同步登录已失效，请在设置里重新登录');
    }
    if (res.status >= 400 && res.status !== 409) {
      throw new Error((res.data && res.data.error) || ('同步失败 HTTP ' + res.status));
    }
    return res;
  },
  async register(url, username, password, inviteCode) {
    const clean = (url || BUILTIN_SYNC_URL).replace(/\/+$/, '');
    const res = await native.syncRequest({ url: clean, method: 'POST', path: '/api/register', body: { username, password, inviteCode, deviceId: state.deviceId, deviceName: native.platform } });
    if (res.status !== 200 || !res.data || !res.data.token) throw new Error((res.data && res.data.error) || '注册失败');
    this.cfg.url = clean; this.cfg.token = res.data.token; this.cfg.username = username; this.cfg.serverUpdatedAt = '';
    persist(true); this.badge();
  },
  async login(url, username, password) {
    const clean = (url || BUILTIN_SYNC_URL).replace(/\/+$/, '');
    const res = await native.syncRequest({ url: clean, method: 'POST', path: '/api/token', body: { username, password, deviceId: state.deviceId, deviceName: native.platform } });
    if (res.status !== 200 || !res.data || !res.data.token) throw new Error((res.data && res.data.error) || '登录失败');
    this.cfg.url = clean; this.cfg.token = res.data.token; this.cfg.username = username; this.cfg.serverUpdatedAt = '';
    persist(true); this.badge();
  },
  async pull(silent) {
    if (!this.usable()) return;
    const res = await this.request('/api/sync', 'GET');
    this.cfg.serverUpdatedAt = res.data.updatedAt || '';
    if (res.data.blob) mergeSnapshot(JSON.parse(res.data.blob));
    persist(true);
    renderHosts();
    if (!silent) toast('已同步最新数据', 'ok');
  },
  async push() {
    if (!this.usable()) return;
    const payload = snapshot();
    const res = await this.request('/api/sync', 'PUT', { blob: JSON.stringify(payload), baseUpdatedAt: this.cfg.serverUpdatedAt || null });
    if (res.status === 409) {
      if (res.data.blob) mergeSnapshot(JSON.parse(res.data.blob));
      this.cfg.serverUpdatedAt = res.data.updatedAt || '';
      persist(true); renderHosts();
      return this.push();
    }
    this.cfg.serverUpdatedAt = res.data.updatedAt || this.cfg.serverUpdatedAt;
    this.cfg.lastSyncAt = nowIso();
    persist(true); this.badge();
  },
  schedule() {
    if (!this.usable()) return;
    clearTimeout(this._t);
    this._t = setTimeout(() => { this.push().catch((e) => { this.badge('err'); console.warn(e.message); }); }, 1800);
  },
  async full() {
    if (!this.usable()) { openSyncModal(); return; }
    try {
      this.badge('busy');
      await this.pull(true);
      await this.push();
      this.badge('ok');
      toast('同步完成', 'ok');
    } catch (e) { this.badge('err'); toast(e.message, 'err'); }
  },
  badge(mode) {
    const el = $('#syncBadge');
    if (!this.usable()) { el.className = 'badge off'; el.textContent = '本地'; return; }
    if (mode === 'busy') { el.className = 'badge'; el.textContent = '同步中…'; return; }
    if (mode === 'err') { el.className = 'badge warn'; el.textContent = '同步异常'; return; }
    el.className = 'badge on'; el.textContent = '已同步';
  }
};

function snapshot() {
  return {
    v: 1, updatedAt: nowIso(),
    hosts: state.hosts,
    deletedHosts: state.deletedHosts.filter((d) => Date.now() - new Date(d.updatedAt).getTime() < 90 * 864e5),
    history: state.history.slice(0, 500),
    snippets: state.snippets,
    deletedPacks: state.deletedPacks.filter((d) => Date.now() - new Date(d.updatedAt).getTime() < 90 * 864e5),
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
  state.history = mergeList(state.history, remote.history, 500);
  mergePacks(normalizePacks(remote.snippets), remote.deletedPacks);
  state.transfers = mergeList(state.transfers, remote.transfers, 200);
}
function normalizePacks(list) {
  const arr = Array.isArray(list) ? list.filter(Boolean) : [];
  if (arr.every((p) => Array.isArray(p.commands))) return arr;
  const flat = arr.filter((s) => s && s.text);
  if (!flat.length) return [];
  const at = new Date().toISOString();
  return [{
    id: 'p_legacy',
    name: '常用指令',
    commands: flat.map((s, i) => ({ id: s.id || 'c_' + i, text: s.text })),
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

function mergeList(a, b, cap) {
  const map = new Map();
  for (const x of [...(b || []), ...(a || [])]) if (x && x.id) map.set(x.id, x);
  return [...map.values()].sort((x, y) => (y.createdAt || y.at || '').localeCompare(x.createdAt || x.at || '')).slice(0, cap);
}

/* ------------------------------ 主机 ------------------------------ */
let activeFilter = '';

function setSideView(view) {
  state.sideView = view === 'packs' ? 'packs' : 'hosts';
  $('.side-tabs').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.side === state.sideView));
  $('#search').placeholder = state.sideView === 'packs' ? '搜索指令包 / 指令' : '搜索主机 / 分组';
  $('#btnAdd').title = state.sideView === 'packs' ? '新建指令包' : '新建主机';
  persist();
}
function renderSide() {
  setSideView(state.sideView);
  if (state.sideView === 'packs') renderPacks(); else renderHosts();
}
function filteredHosts() {
  const q = activeFilter.trim().toLowerCase();
  if (!q) return state.hosts;
  return state.hosts.filter((h) => [h.name, h.host, h.username, h.group].some((v) => String(v || '').toLowerCase().includes(q)));
}
function renderHosts() {
  if (state.sideView === 'packs') return renderPacks();
  const list = $('#hostList');
  const items = filteredHosts();
  if (!items.length) {
    list.innerHTML = state.hosts.length
      ? '<div class="empty-hosts">没有匹配的主机</div>'
      : '<div class="empty-hosts">还没有主机<br>点右上角 ＋ 添加</div>';
    return;
  }
  const groups = new Map();
  for (const h of items) {
    const g = (h.group || '默认').trim() || '默认';
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(h);
  }
  list.innerHTML = [...groups.entries()].map(([g, arr]) => `
    <div class="group-title">${esc(g)} · ${arr.length}</div>
    ${arr.map((h) => `
      <div class="host-item ${openTabs.has(h.id) ? 'active' : ''}" data-host="${esc(h.id)}">
        <span class="host-dot ${connectedHostIds().has(h.id) ? 'on' : ''}"></span>
        <div class="host-main">
          <div class="host-name">${esc(h.name || h.host)}</div>
          <div class="host-addr">${esc(h.username)}@${esc(h.host)}:${esc(h.port || 22)}${h.persistent && native.platform === 'desktop' ? ' · tmux' : ''}</div>
        </div>
        <button class="host-more" data-more="${esc(h.id)}">⋯</button>
      </div>`).join('')}
  `).join('');
}
function connectedHostIds() {
  const s = new Set();
  for (const t of tabs.values()) if (t.status === 'connected') s.add(t.hostId);
  return s;
}

/* ------------------------------ 快捷指令包 ------------------------------ */
const packCollapsed = new Set();

function filteredPacks() {
  const q = activeFilter.trim().toLowerCase();
  const packs = state.snippets;
  if (!q) return packs;
  return packs.filter((p) => (p.name || '').toLowerCase().includes(q)
    || (p.commands || []).some((c) => (c.text || '').toLowerCase().includes(q)));
}

function renderPacks() {
  const list = $('#hostList');
  const packs = filteredPacks();
  if (!packs.length) {
    list.innerHTML = state.snippets.length
      ? '<div class="empty-hosts">没有匹配的指令包</div>'
      : '<div class="empty-hosts">还没有指令包<br>点右上角 ＋ 新建一个</div>';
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
          <span class="cmd-text">${esc(c.text)}</span>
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
  persist(); setSideView('packs'); renderSide(); syncApi.schedule();
  toast('已创建，点「添加指令」往里加命令', 'ok');
}

async function addCommand(packId) {
  const pack = state.snippets.find((p) => p.id === packId);
  if (!pack) return;
  const text = await promptBox('添加指令', `添加到「${pack.name}」，执行时会自动回车`, '', '例如：systemctl restart nginx');
  if (!text) return;
  pack.commands = pack.commands || [];
  pack.commands.push({ id: 'c_' + Date.now().toString(36), text });
  pack.updatedAt = nowIso();
  persist(); renderPacks(); syncApi.schedule();
}

function runSnippet(text) {
  const t = activeTab();
  if (!t) return toast('请先连接一台主机，再选指令', 'err');
  if (t.status !== 'connected') return toast('终端还没连上，稍等一下', 'err');
  native.write(t.sid, String(text).replace(/\r?\n/g, '\r') + '\r');
  toast('已执行', 'ok');
}

$('#hostList').addEventListener('click', async (e) => {
  if (state.sideView !== 'packs') return;
  const delCmd = e.target.closest('[data-cmd-del]');
  if (delCmd) {
    e.stopPropagation();
    const pack = state.snippets.find((p) => p.id === delCmd.dataset.pack);
    if (!pack) return;
    pack.commands = (pack.commands || []).filter((c) => c.id !== delCmd.dataset.cmdDel);
    pack.updatedAt = nowIso();
    persist(); renderPacks(); syncApi.schedule();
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
  const more = e.target.closest('[data-more]');
  if (more) { e.stopPropagation(); hostMenu(more.dataset.more, more); return; }
  const item = e.target.closest('[data-host]');
  if (item) { openHostById(item.dataset.host); closeSidebar(); }
});

function hostMenu(id, anchor) {
  const h = state.hosts.find((x) => x.id === id);
  if (!h) return;
  const menu = document.createElement('div');
  menu.className = 'ctx-menu';
  menu.innerHTML = `
    <button data-act="open">打开</button>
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

/* ------------------------------ 主机编辑弹窗 ------------------------------ */
function hostModal(host) {
  const isNew = !host;
  const h = host || { id: uid(), name: '', host: '', port: 22, username: '', authType: 'password', password: '', privateKey: '', passphrase: '', group: '', persistent: false };
  const showKey = h.authType === 'key';
  openModal(`
    <h2>${isNew ? '新建主机' : '编辑主机'}</h2>
    <div class="sub">凭据只保存在本机；登录同步账号后，主机配置会加密同步到你的其他设备。</div>
    <div class="row2">
      <div class="field"><label>名称</label><input id="fName" value="${esc(h.name)}" placeholder="开发机" /></div>
      <div class="field"><label>分组</label><input id="fGroup" value="${esc(h.group)}" placeholder="默认" /></div>
    </div>
    <div class="row2">
      <div class="field" style="flex:2"><label>主机地址</label><input id="fHost" value="${esc(h.host)}" placeholder="192.168.1.10 或 example.com" /></div>
      <div class="field" style="flex:1"><label>端口</label><input id="fPort" value="${esc(h.port || 22)}" /></div>
    </div>
    <div class="field"><label>用户名</label><input id="fUser" value="${esc(h.username)}" placeholder="root" /></div>
    <div class="field"><label>认证方式</label>
      <div class="seg" id="authSeg">
        <button data-auth="password" class="${showKey ? '' : 'active'}">密码</button>
        <button data-auth="key" class="${showKey ? 'active' : ''}">私钥</button>
      </div>
    </div>
    <div id="pwdBox" class="field" ${showKey ? 'hidden' : ''}><label>密码</label><input id="fPwd" type="password" value="${esc(h.password)}" /></div>
    <div id="keyBox" ${showKey ? '' : 'hidden'}>
      <div class="field"><label>私钥（OpenSSH / PEM，粘贴内容）</label><textarea id="fKey" placeholder="-----BEGIN OPENSSH PRIVATE KEY-----">${esc(h.privateKey)}</textarea></div>
      <div class="field"><label>私钥口令（可选）</label><input id="fPass" type="password" value="${esc(h.passphrase)}" /></div>
    </div>
    <label class="checkline"><input type="checkbox" id="fPersist" ${h.persistent ? 'checked' : ''} /> 使用 tmux 持久会话（断线/换设备后可接管同一画面）</label>
    <div class="modal-actions">
      <button class="ghost" id="mCancel">取消</button>
      <button class="ghost" id="mTest">测试连接</button>
      <button class="primary" id="mSave">保存</button>
    </div>`, (close) => {
    let auth = h.authType;
    const seg = $('#authSeg');
    seg.onclick = (e) => {
      const b = e.target.closest('[data-auth]'); if (!b) return;
      auth = b.dataset.auth;
      [...seg.children].forEach((x) => x.classList.toggle('active', x.dataset.auth === auth));
      $('#pwdBox').hidden = auth === 'key';
      $('#keyBox').hidden = auth !== 'key';
    };
    const collect = () => ({
      id: h.id, name: $('#fName').value.trim(), group: $('#fGroup').value.trim(),
      host: $('#fHost').value.trim(), port: parseInt($('#fPort').value, 10) || 22,
      username: $('#fUser').value.trim(), authType: auth,
      password: auth === 'password' ? $('#fPwd').value : '',
      privateKey: auth === 'key' ? $('#fKey').value : '',
      passphrase: auth === 'key' ? $('#fPass').value : '',
      persistent: $('#fPersist').checked, updatedAt: nowIso()
    });
    $('#mCancel').onclick = close;
    $('#mTest').onclick = async () => {
      const c = collect();
      if (!c.host || !c.username) return toast('请填写地址和用户名', 'err');
      const b = $('#mTest'); b.disabled = true; b.textContent = '连接中…';
      try {
        const r = await native.testConnection({ ...c, id: 'test-' + c.id });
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
      else state.hosts = state.hosts.map((x) => (x.id === c.id ? c : x));
      persist(); renderHosts(); close(); syncApi.schedule();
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

function activeTab() { return activeSid ? tabs.get(activeSid) : null; }
function activeHost() { const t = activeTab(); return t ? state.hosts.find((h) => h.id === t.hostId) : null; }

function openHostById(hostId) {
  const host = state.hosts.find((h) => h.id === hostId);
  if (!host) return;
  const existing = [...tabs.values()].find((t) => t.hostId === hostId);
  if (existing) { activateTab(existing.sid); return; }
  connectHost(host);
}

async function connectHost(host) {
  const sid = 't' + ++seq + '_' + Date.now().toString(36);
  const tab = { sid, hostId: host.id, name: host.name || host.host, status: 'connecting', term: null, fit: null, wrap: null, buffer: '', cmd: '' };
  tabs.set(sid, tab);
  openTabs.add(host.id);

  const wrap = document.createElement('div');
  wrap.className = 'term-wrap';
  $('#stage').appendChild(wrap);
  tab.wrap = wrap;

  const term = new Terminal({
    fontSize: state.settings.fontSize, fontFamily: 'JetBrains Mono, Cascadia Mono, Consolas, monospace',
    cursorBlink: true, scrollback: 8000, convertEol: false, allowProposedApi: true,
    theme: { background: '#05080b', foreground: '#d7e2ea', cursor: '#3ddc97', selectionBackground: '#1f3a2e' }
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.open(wrap);
  try { fit.fit(); } catch {}
  tab.term = term; tab.fit = fit;

  term.onData((data) => {
    // 过滤终端对设备属性查询的自动应答，避免把 ESC[>0;276;0c 回显到 shell
    data = data.replace(/\x1b\[[?>=]?[0-9;:]*[Rc]/g, '');
    if (!data) return;
    native.write(sid, data);
    for (const ch of data) {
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
  const copyTermSelection = () => {
    const s = term.getSelection();
    if (!s) return false;
    native.clipboardWrite(s);
    return true;
  };
  const pasteIntoTerm = () => {
    native.clipboardRead().then((t) => { if (t) term.paste(String(t)); });
  };

  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== 'keydown') return true;
    const key = String(e.key || '').toLowerCase();
    const desktop = native.platform === 'desktop';
    const ctrl = e.ctrlKey && !e.altKey && !e.metaKey;

    // 保留 Ctrl+Shift+C / Ctrl+Shift+V
    if (ctrl && e.shiftKey && key === 'c') { e.preventDefault(); copyTermSelection(); return false; }
    if (ctrl && e.shiftKey && key === 'v') { e.preventDefault(); pasteIntoTerm(); return false; }

    // Windows 习惯：Ctrl+C 有选中就复制；没有选中时放行，让终端发送中断信号
    if (desktop && ctrl && !e.shiftKey) {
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
  renderHosts();
  setStatus(host, '连接中…');

  try {
    await native.connect({ host: { ...host, sid }, cols: term.cols, rows: term.rows });
  } catch (e) {
    tab.status = 'error';
    term.write(`\r\n\x1b[31m连接失败：${e.message}\x1b[0m\r\n`);
    setStatus(host, '连接失败：' + e.message);
    toast('连接失败：' + e.message, 'err');
    renderTabs(); renderHosts();
  }
}

function activateTab(sid) {
  const tab = tabs.get(sid); if (!tab) return;
  activeSid = sid;
  for (const t of tabs.values()) t.wrap.classList.toggle('hidden', t.sid !== sid);
  $('#welcome').hidden = true;
  renderTabs(); renderHosts();
  setTimeout(() => {
    try { tab.fit.fit(); native.resize(sid, tab.term.cols, tab.term.rows); } catch {}
    tab.term.focus();
    if (sftp.open) loadDir(sftp.path || '.');
  }, 30);
  const host = state.hosts.find((h) => h.id === tab.hostId);
  if (host) setStatus(host, tab.status === 'connected' ? '已连接' : '连接中…');
  $('#hostInfo').dataset.hostId = tab.hostId;
  if (sftp.open && sftp.mode === 'info') renderInfo(host);
}

function closeTab(sid) {
  const tab = tabs.get(sid); if (!tab) return;
  native.close(sid);
  try { tab.term.dispose(); } catch {}
  tab.wrap.remove();
  tabs.delete(sid);
  if (openTabs.size === 0) $('#welcome').hidden = false;
  if (activeSid === sid) {
    const next = [...tabs.keys()].pop();
    activeSid = null;
    if (next) activateTab(next); else { $('#welcome').hidden = false; $('#statusHost').textContent = '未连接'; $('#statusText').textContent = '就绪'; $('#statusLatency').textContent = ''; }
  }
  renderTabs(); renderHosts();
}

function renderTabs() {
  const bar = $('#tabs');
  const html = [...tabs.values()].map((t) => `
    <button class="tab ${t.sid === activeSid ? 'active' : ''} ${t.status}" data-tab="${esc(t.sid)}">
      <span class="tab-dot"></span><span>${esc(t.name)}</span>
      <span class="tab-close" data-close="${esc(t.sid)}">✕</span>
    </button>`).join('');
  const menuBtn = '<button class="icon-btn only-mobile" id="btnMenu" title="主机列表">☰</button>';
  bar.innerHTML = menuBtn + html;
}

$('#tabs').addEventListener('click', (e) => {
  const close = e.target.closest('[data-close]');
  if (close) { e.stopPropagation(); closeTab(close.dataset.close); return; }
  const tab = e.target.closest('[data-tab]');
  if (tab) activateTab(tab.dataset.tab);
  if (e.target.id === 'btnMenu') toggleSidebar();
});

/* ------------------------------ 事件订阅 ------------------------------ */
native.onEvent((ev) => {
  const tab = tabs.get(ev.sid);
  if (ev.type === 'data') {
    if (tab) tab.term.write(ev.data);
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
      }
      if (ev.status === 'closed') setStatus(host, '连接已断开');
      if (ev.status === 'error' && ev.message) { setStatus(host, ev.message); toast(ev.message, 'err'); }
      renderTabs(); renderHosts();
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
  state.history.unshift({ id: 'c_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), hostId: host.id, hostName: host.name || host.host, command, createdAt: nowIso() });
  state.history = state.history.slice(0, 500);
  persist(); syncApi.schedule();
}

/* ------------------------------ 侧栏面板（文件 / 命令 / 信息） ------------------------------ */
const sftp = { open: false, mode: 'files', hostId: null, path: '.', loading: false };

function togglePanel(mode) {
  const panel = $('#sidePanel');
  if (sftp.open && sftp.mode === mode) { panel.classList.remove('open'); sftp.open = false; return; }
  if (!activeHost()) { toast('请先打开一个终端标签', 'err'); return; }
  sftp.open = true; sftp.mode = mode; panel.classList.add('open');
  $('.panel-tabs').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.panel === mode));
  $('#panelFiles').hidden = mode !== 'files';
  $('#panelSnippets').hidden = mode !== 'snippets';
  $('#panelInfo').hidden = mode !== 'info';
  if (mode === 'files') { $('#pathInput').value = sftp.path; loadDir(sftp.path); }
  if (mode === 'snippets') renderSnippets();
  if (mode === 'info') renderInfo(activeHost());
}
$('#btnClosePanel').onclick = () => { sftp.open = false; $('#sidePanel').classList.remove('open'); };
$('.panel-tabs').onclick = (e) => { const b = e.target.closest('button'); if (b) togglePanel(b.dataset.panel); };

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
    $('#fileList').innerHTML = `<div class="empty-hosts">读取失败：${esc(e.message)}</div>`;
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
      });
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
  if (!host) { $('#hostInfo').innerHTML = '<div class="empty-hosts">未选择主机</div>'; return; }
  $('#hostInfo').innerHTML = `
    <div class="info-row"><span>名称</span><span>${esc(host.name)}</span></div>
    <div class="info-row"><span>地址</span><span>${esc(host.host)}:${esc(host.port || 22)}</span></div>
    <div class="info-row"><span>用户</span><span>${esc(host.username)}</span></div>
    <div class="info-row"><span>认证</span><span>${host.authType === 'key' ? '私钥' : '密码'}</span></div>
    <div class="info-row"><span>会话</span><span>${host.persistent ? 'tmux 持久' : '普通'}</span></div>
    <div class="info-row"><span>本地更新</span><span>${esc(fmtTime(host.updatedAt))}</span></div>`;
}

$('#btnHistory').onclick = () => {
  openModal(`<h2>命令历史</h2><div class="sub">只记录回车执行的命令，最多 500 条，登录同步账号后跨设备共享。</div>
    <div class="file-list" style="max-height:56vh">${state.history.length ? state.history.slice(0, 200).map((h) => `
      <div class="file-row" data-cmd="${esc(h.command)}"><span class="fi">›</span>
        <span class="fname">${esc(h.command)}</span>
        <span class="fsize">${esc(h.hostName)} · ${esc(fmtTime(h.createdAt))}</span></div>`).join('') : '<div class="empty-hosts">还没有记录</div>'}</div>
    <div class="modal-actions"><button class="ghost" id="mClose">关闭</button><button class="ghost" id="mClear">清空历史</button></div>`,
    (close) => {
      $('#mClose').onclick = close;
      $('#mClear').onclick = async () => { if (await confirmBox('清空历史', '确定清空本机命令历史？', '清空')) { state.history = []; persist(); close(); toast('已清空'); } };
      $('#modalBox .file-list').onclick = (e) => {
        const row = e.target.closest('[data-cmd]'); if (!row) return;
        const t = activeTab(); if (!t) return toast('请先打开终端', 'err');
        native.write(t.sid, row.dataset.cmd + '\r'); close();
      };
    });
};

$('#btnTransfers').onclick = () => {
  openModal(`<h2>传输记录</h2><div class="sub">最近 200 条上传/下载记录，登录同步账号后跨设备共享。</div>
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
      <span class="fi">›</span><span class="fname">${esc(c.text)}</span></div>`).join('')}
  `).join('') : '<div class="empty-hosts">左侧「快捷指令」里新建指令包，点指令就能执行</div>';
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
      <div class="seg" id="fsSeg">${[12, 13, 14, 15, 16].map((n) => `<button data-fs="${n}" class="${n === s.fontSize ? 'active' : ''}">${n}</button>`).join('')}</div>
    </div>
    <div class="field"><label>同步服务器</label>
      <div class="info-row" style="border:0;padding:0 0 4px"><span>${cfg.url ? esc(cfg.url) : '未配置'}</span><span>${cfg.token ? esc(cfg.username || '已登录') : '未登录'}</span></div>
      <div class="seg"><button id="btnSyncLogin" class="active">${cfg.token ? '更换账号' : '登录同步账号'}</button><button id="btnSyncNow">立即同步</button><button id="btnSyncOut">退出</button></div>
    </div>
    <div class="field"><label>数据</label>
      <div class="seg"><button id="btnExport">导出备份</button><button id="btnImport">导入备份</button><button id="btnWipe" class="danger">清空本地</button></div>
    </div>
    <div class="sub" style="margin:14px 0 0">云枢 SSH ${esc(native.appVersion || '')} · ${esc(native.platform)} · 同步状态：${cfg.lastSyncAt ? esc(fmtTime(cfg.lastSyncAt)) : '从未同步'}</div>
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
    $('#btnSyncOut').onclick = async () => {
      if (!cfg.token) return toast('当前未登录');
      cfg.token = ''; cfg.username = ''; cfg.serverUpdatedAt = ''; persist(true); syncApi.badge(); close(); toast('已退出同步');
    };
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
  openModal(`<h2>${reg ? '注册同步账号' : '登录同步账号'}</h2>
    <div class="sub">${reg
      ? '用管理员发的邀请码注册，免费版含 5 台主机、2 台设备。'
      : '登录后，主机、密钥、命令历史、传输记录会在 Windows 与安卓之间同步；SSH 连接本身仍是设备直连。'}</div>
    ${SHOW_SERVER_FIELD
      ? `<div class="field"><label>服务地址</label><input id="sUrl" placeholder="https://ssh.example.com" value="${esc(url)}" /></div>`
      : '<div class="sync-official">已连接官方同步服务，无需填写地址</div>'}
    <div class="field"><label>用户名</label><input id="sUser" value="${esc(user)}" /></div>
    <div class="field"><label>密码</label><input id="sPwd" type="password" placeholder="${reg ? '至少 8 位' : '不会保存在设备上'}" /></div>
    ${reg ? '<div class="field"><label>邀请码</label><input id="sCode" placeholder="8 位邀请码" maxlength="8" autocomplete="off" /></div>' : ''}
    <div class="modal-actions"><button class="ghost" id="mCancel">取消</button><button class="primary" id="mSubmit">${reg ? '注册并登录' : '登录'}</button></div>
    <div style="text-align:center;margin-top:10px"><button class="ghost" id="mSwitch">${reg ? '已有账号，去登录' : '有邀请码？注册新账号'}</button></div>`, (close) => {
    $('#mCancel').onclick = close;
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
        renderHosts();
      } catch (e) { toast(e.message, 'err'); b.disabled = false; b.textContent = reg ? '注册并登录' : '登录'; }
    };
  });
}

/* ------------------------------ 顶栏 / 侧栏交互 ------------------------------ */
function toggleSidebar() { $('#sidebar').classList.toggle('open'); }
function closeSidebar() { if (window.innerWidth <= 860) $('#sidebar').classList.remove('open'); }

$('#btnAdd').onclick = () => { if (state.sideView === 'packs') addPack(); else hostModal(null); };
$('#btnWelcomeAdd').onclick = () => hostModal(null);
$('#btnWelcomeSync').onclick = () => openSyncModal();
$('#btnSettings').onclick = () => settingsModal();
$('#search').oninput = (e) => { activeFilter = e.target.value; renderSide(); };
$('.side-tabs').onclick = (e) => {
  const b = e.target.closest('[data-side]');
  if (!b) return;
  activeFilter = ''; $('#search').value = '';
  setSideView(b.dataset.side);
  renderSide();
};

document.addEventListener('click', (e) => {
  if (window.innerWidth > 860) return;
  if (!$('#sidebar').contains(e.target) && !e.target.closest('#btnMenu')) closeSidebar();
});

/* ------------------------------ 移动端快捷键栏 ------------------------------ */
const KEYS = [
  ['Esc', '\x1b'], ['Tab', '\t'], ['Ctrl+C', '\x03'], ['Ctrl+D', '\x04'],
  ['←', '\x1b[D'], ['↑', '\x1b[A'], ['↓', '\x1b[B'], ['→', '\x1b[C'],
  ['/', '/'], ['|', '|'], ['~', '~'], ['-', '-']
];
$('#keybar').innerHTML = KEYS.map(([k], i) => `<button data-k="${i}">${esc(k)}</button>`).join('');
$('#keybar').onclick = (e) => {
  const b = e.target.closest('[data-k]'); if (!b) return;
  const t = activeTab(); if (!t) return;
  native.write(t.sid, KEYS[Number(b.dataset.k)][1]);
  t.term.focus();
};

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
renderHosts();
renderTabs();
syncApi.badge();
setTimeout(() => { if (state.hosts.length) renderHosts(); }, 0);

(async () => {
  if (syncApi.usable()) {
    try { await syncApi.pull(true); syncApi.badge('ok'); }
    catch (e) { syncApi.badge('err'); console.warn('同步失败', e.message); }
  }
})();

})();
