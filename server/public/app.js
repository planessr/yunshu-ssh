'use strict';
/* 云枢 SSH 前端 —— 单文件应用逻辑 */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nowMs = () => Date.now();

async function copyText(text) {
  const value = String(text ?? '');
  if (navigator.clipboard && window.isSecureContext) {
    try { await navigator.clipboard.writeText(value); return true; } catch {}
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = value;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, value.length);
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch { return false; }
}

const state = {
  user: null,
  hosts: [],
  prefs: {},
  devices: [],
  transfers: [],
  history: [],
  tabs: new Map(),
  activeSid: null,
  sftp: { hostId: null, path: '/' },
  ws: null,
  wsRetry: 0,
  deviceId: localStorage.getItem('wt_device_id') || (crypto.randomUUID ? crypto.randomUUID() : 'dev-' + Math.random().toString(36).slice(2)),
  deviceName: localStorage.getItem('wt_device_name') || autoDeviceName(),
};
localStorage.setItem('wt_device_id', state.deviceId);
localStorage.setItem('wt_device_name', state.deviceName);

function autoDeviceName() {
  const ua = navigator.userAgent;
  let os = '设备';
  if (/iPhone|iPad|iPod/.test(ua)) os = 'iPhone';
  else if (/Android/.test(ua)) os = 'Android';
  else if (/Macintosh|Mac OS X/.test(ua)) os = 'Mac';
  else if (/Windows/.test(ua)) os = 'Windows';
  else if (/Linux/.test(ua)) os = 'Linux';
  let br = '浏览器';
  if (/Edg\//.test(ua)) br = 'Edge';
  else if (/Chrome\//.test(ua)) br = 'Chrome';
  else if (/Safari\//.test(ua) && !/Chrome/.test(ua)) br = 'Safari';
  else if (/Firefox\//.test(ua)) br = 'Firefox';
  return `${os} · ${br}`;
}

/* ------------------------------------------------------------------ */
/* 基础请求 / 提示                                                     */
/* ------------------------------------------------------------------ */

async function api(path, opts = {}) {
  const init = { credentials: 'same-origin', headers: {}, ...opts };
  if (opts.body && typeof opts.body !== 'string' && !(opts.body instanceof Blob) && !(opts.body instanceof File)) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(opts.body);
  }
  const res = await fetch(path, init);
  const type = res.headers.get('content-type') || '';
  let data = null;
  if (type.includes('application/json')) data = await res.json().catch(() => null);
  if (res.status === 401) { showAuth(); throw new Error('登录状态已失效'); }
  if (!res.ok) throw new Error((data && (data.error || data.message)) || `请求失败 (${res.status})`);
  return data;
}

function toast(message, type = '') {
  const box = $('#toasts');
  const d = document.createElement('div');
  d.className = 'toast ' + type;
  d.innerHTML = `<span>${type === 'ok' ? '✓' : type === 'err' ? '!' : '·'}</span><span>${esc(message)}</span>`;
  box.appendChild(d);
  setTimeout(() => { d.style.opacity = '0'; d.style.transition = 'opacity .3s'; }, 2600);
  setTimeout(() => d.remove(), 3000);
}

const fmtSize = (n) => {
  n = Number(n || 0);
  if (n < 1024) return n + ' B';
  const u = ['KB', 'MB', 'GB', 'TB'];
  let i = -1, v = n;
  do { v /= 1024; i++; } while (v >= 1024 && i < u.length - 1);
  return `${v.toFixed(v < 10 ? 1 : 0)} ${u[i]}`;
};
const fmtTime = (t) => {
  if (!t) return '—';
  const d = new Date(t), diff = (nowMs() - d.getTime()) / 1000;
  if (diff < 60) return '刚刚';
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  if (diff < 86400 * 7) return `${Math.floor(diff / 86400)} 天前`;
  return d.toLocaleDateString('zh-CN');
};

/* ------------------------------------------------------------------ */
/* 鉴权视图                                                            */
/* ------------------------------------------------------------------ */

function showAuth() {
  $('#appRoot').classList.add('hidden');
  $('#authView').classList.remove('hidden');
  $('#boot').classList.add('hide');
  $('#sidebar').classList.remove('open');
}

async function boot() {
  try {
    const cfg = await api('/api/public/config').catch(() => ({ allowRegister: false }));
    const st = await api('/api/setup/status');
    if (st.needSetup) {
      $('#loginForm').classList.add('hidden');
      $('#setupForm').classList.remove('hidden');
      showAuth();
      setTimeout(() => $('#setupUser').focus(), 100);
    } else {
      const me = await api('/api/me').catch(() => null);
      if (me) enterApp(me);
      else {
        $('#setupForm').classList.add('hidden');
        $('#loginForm').classList.remove('hidden');
        if (cfg.allowRegister) $('#authSwitch').classList.remove('hidden');
        showAuth();
      }
    }
  } catch (e) {
    showAuth();
    toast('无法连接服务端：' + e.message, 'err');
  }
  setTimeout(() => $('#boot').classList.add('hide'), 350);
}

$('#setupForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const username = $('#setupUser').value.trim();
  const password = $('#setupPass').value;
  const p2 = $('#setupPass2').value;
  const err = $('#setupErr');
  err.textContent = '';
  if (password !== p2) { err.textContent = '两次输入的密码不一致'; return; }
  try {
    await api('/api/setup', { method: 'POST', body: { username, password } });
    const me = await api('/api/me');
    enterApp(me);
    toast('初始化完成，已自动登录', 'ok');
  } catch (e2) { err.textContent = e2.message; }
});

$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('#loginErr');
  err.textContent = '';
  try {
    await api('/api/login', {
      method: 'POST',
      body: { username: $('#loginUser').value.trim(), password: $('#loginPass').value, deviceId: state.deviceId },
    });
    const me = await api('/api/me');
    enterApp(me);
  } catch (e2) { err.textContent = e2.message; }
});

$('#showRegister').addEventListener('click', () => {
  $('#loginForm').classList.add('hidden');
  $('#authSwitch').classList.add('hidden');
  $('#registerForm').classList.remove('hidden');
  setTimeout(() => $('#regCode').focus(), 50);
});
$('#backLogin').addEventListener('click', () => {
  $('#registerForm').classList.add('hidden');
  $('#loginForm').classList.remove('hidden');
  $('#authSwitch').classList.remove('hidden');
});
$('#registerForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('#regErr');
  err.textContent = '';
  try {
    await api('/api/register', {
      method: 'POST',
      body: {
        inviteCode: $('#regCode').value.trim().toUpperCase(),
        username: $('#regUser').value.trim(),
        password: $('#regPass').value,
        deviceId: state.deviceId,
        deviceName: state.deviceName,
      },
    });
    const me = await api('/api/me');
    enterApp(me);
    toast('注册成功，已自动登录', 'ok');
  } catch (e2) { err.textContent = e2.message; }
});

$('#logoutBtn').addEventListener('click', async () => {
  try { await api('/api/logout', { method: 'POST' }); } catch {}
  location.reload();
});

/* ------------------------------------------------------------------ */
/* 进入应用                                                            */
/* ------------------------------------------------------------------ */

async function enterApp(me) {
  state.user = me.user;
  state.usage = me.usage || { hosts: 0, devices: 0 };
  state.prefs = Object.assign({}, me.prefs || {});
  $('#userName').textContent = me.user.username;
  if (me.user.isAdmin) $('#membersBtn').classList.remove('hidden');
  $('#authView').classList.add('hidden');
  $('#appRoot').classList.remove('hidden');
  $('#boot').classList.add('hide');

  await Promise.all([refreshHosts(), refreshDevices(), refreshTransfers()]);
  renderHosts();
  connectWs();
  startClock();
  bindUi();
  maybeShowPwaHint();
}

/* ------------------------------------------------------------------ */
/* WebSocket                                                           */
/* ------------------------------------------------------------------ */

function connectWs() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/ws`);
  state.ws = ws;
  setSyncBadge('connecting');

  ws.onopen = () => {
    state.wsRetry = 0;
    setSyncBadge('on');
    ws.send(JSON.stringify({ t: 'device', id: state.deviceId, name: state.deviceName, platform: navigator.platform || '' }));
    // 断线后自动接管持久会话
    for (const tab of state.tabs.values()) {
      if (tab.autoReopen && tab.status !== 'connected') {
        tab.status = 'connecting';
        ws.send(JSON.stringify({
          t: 'term.open', sid: tab.sid, hostId: tab.hostId, cols: tab.term.cols, rows: tab.term.rows, persistent: tab.persistent,
        }));
      }
    }
  };

  ws.onmessage = (ev) => {
    let m;
    try { m = JSON.parse(ev.data); } catch { return; }
    handleMessage(m);
  };

  ws.onclose = () => {
    setSyncBadge('off');
    for (const tab of state.tabs.values()) {
      if (tab.status === 'connected') { tab.status = 'offline'; tab.autoReopen = true; renderTabs(); tab.banner('连接已中断，正在等待重连…'); }
    }
    const delay = Math.min(1000 * Math.pow(1.6, state.wsRetry++), 15000);
    setTimeout(() => { if (!$('#appRoot').classList.contains('hidden')) connectWs(); }, delay);
  };
  ws.onerror = () => {};
}

function setSyncBadge(mode) {
  const el = $('#syncBadge');
  el.classList.remove('on', 'off');
  const t = { on: '已实时同步', connecting: '连接中…', off: '离线重连中' }[mode];
  el.querySelector('em').textContent = t;
  if (mode === 'on') el.classList.add('on');
  if (mode === 'off') el.classList.add('off');
}

function handleMessage(m) {
  if (m.t === 'hello') return;
  if (m.t === 'pong') return;

  if (m.t === 'term.status') {
    const tab = state.tabs.get(m.sid);
    if (!tab) return;
    if (m.status === 'connecting') { tab.status = 'connecting'; tab.banner('正在连接…'); }
    if (m.status === 'connected') {
      tab.status = 'connected';
      tab.hostName = m.hostName || tab.hostName;
      tab.persistent = !!m.persistent;
      tab.autoReopen = false;
      tab.clearBanner();
      tab.term.focus();
      try { tab.fit.fit(); } catch {}
      if (state.ws && state.ws.readyState === 1) {
        state.ws.send(JSON.stringify({ t: 'term.resize', sid: tab.sid, cols: tab.term.cols, rows: tab.term.rows }));
      }
      renderTabs();
      updateStatusbar(tab);
    }
    if (m.status === 'error') {
      tab.status = 'error';
      tab.banner(m.message || '连接失败', 'err');
      renderTabs();
      updateStatusbar(tab);
    }
    return;
  }
  if (m.t === 'term.data') {
    const tab = state.tabs.get(m.sid);
    if (tab) tab.term.write(m.data);
    return;
  }
  if (m.t === 'term.exit') {
    const tab = state.tabs.get(m.sid);
    if (tab) {
      tab.status = 'closed';
      tab.banner(`会话已结束（退出码 ${m.code}）`, 'warn');
      renderTabs();
    }
    return;
  }
  if (m.t === 'sync') { onSync(m.event, m.payload || {}); return; }
}

function onSync(event, p) {
  switch (event) {
    case 'host.created':
    case 'host.updated':
      upsertHost(p.host);
      renderHosts();
      if (state.sftp.hostId === p.host.id) ensureSftpHost();
      break;
    case 'host.deleted':
      state.hosts = state.hosts.filter((h) => h.id !== p.id);
      renderHosts();
      break;
    case 'history.added':
      state.history.unshift({ command: p.command, host_name: '', created_at: p.at });
      if ($('#drawer').dataset.kind === 'history') renderHistory();
      break;
    case 'history.cleared':
      state.history = [];
      if ($('#drawer').dataset.kind === 'history') renderHistory();
      break;
    case 'transfer.started':
      state.transfers.unshift(p.transfer);
      if (p.transfer.host_id === state.sftp.hostId && p.transfer.direction === 'upload') sftpList(state.sftp.path, true);
      if ($('#drawer').dataset.kind === 'transfers') renderTransfers();
      break;
    case 'transfer.finished': {
      const i = state.transfers.findIndex((t) => t.id === p.transfer.id);
      if (i >= 0) state.transfers[i] = p.transfer; else state.transfers.unshift(p.transfer);
      if ($('#drawer').dataset.kind === 'transfers') renderTransfers();
      if (p.transfer.host_id === state.sftp.hostId) sftpList(state.sftp.path, true);
      break;
    }
    case 'transfers.cleared':
      state.transfers = [];
      if ($('#drawer').dataset.kind === 'transfers') renderTransfers();
      break;
    case 'device.online':
      refreshDevices();
      break;
    case 'device.offline':
      refreshDevices();
      break;
    case 'device.removed':
      refreshDevices();
      break;
    case 'session.opened':
      if (p.deviceId && p.deviceId !== state.deviceId) {
        toast(`${p.device} 也打开了「${p.hostName}」${p.persistent ? '，已共享同一 tmux 会话' : ''}`);
      }
      break;
  }
}

function upsertHost(host) {
  const i = state.hosts.findIndex((h) => h.id === host.id);
  if (i >= 0) state.hosts[i] = host; else state.hosts.push(host);
}

/* ------------------------------------------------------------------ */
/* 主机列表                                                            */
/* ------------------------------------------------------------------ */

async function refreshHosts() {
  state.hosts = await api('/api/hosts');
}
async function refreshDevices() {
  state.devices = await api('/api/devices?device=' + encodeURIComponent(state.deviceId));
  const dot = $('#deviceDot');
  const others = state.devices.filter((d) => d.online && d.id !== state.deviceId).length;
  if (dot) dot.style.display = others ? 'block' : 'none';
  if ($('#drawer').dataset.kind === 'devices') renderDevices();
}
async function refreshTransfers() {
  state.transfers = await api('/api/transfers');
}

function renderHosts() {
  const q = $('#hostSearch').value.trim().toLowerCase();
  const list = state.hosts.filter((h) => !q || [h.name, h.host, h.username, h.group, h.note].join(' ').toLowerCase().includes(q));
  const box = $('#hostList');
  if (!state.hosts.length) {
    box.innerHTML = `<div class="empty-hosts"><b>还没有主机</b>点右上角 ＋ 添加第一台服务器，<br>或导入现有的 ~/.ssh/config</div>`;
    return;
  }
  if (!list.length) { box.innerHTML = `<div class="empty-hosts">没有匹配「${esc(q)}」的主机</div>`; return; }

  const groups = new Map();
  for (const h of list) {
    const g = h.group || '默认';
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(h);
  }
  let html = '';
  for (const [g, items] of groups) {
    html += `<div class="host-group">${esc(g)} · ${items.length}</div>`;
    for (const h of items) {
      const dotColor = h.color || '#3ddc97';
      const active = [...state.tabs.values()].some((t) => t.hostId === h.id && t.status !== 'closed');
      html += `<div class="host-item ${active ? 'active' : ''}" data-host="${h.id}">
        <span class="hdot" style="background:${esc(dotColor)}"></span>
        <div class="hmain"><div class="hname">${esc(h.name)}</div>
        <div class="hsub">${esc(h.username)}@${esc(h.host)}:${h.port}${h.persistent ? ' · tmux' : ''}</div></div>
        <div class="hact">
          <button data-act="edit" title="编辑">✎</button>
          <button data-act="del" title="删除">🗑</button>
        </div>
      </div>`;
    }
  }
  box.innerHTML = html;
}

$('#hostSearch')?.addEventListener('input', renderHosts);

$('#hostList')?.addEventListener('click', (e) => {
  const row = e.target.closest('.host-item');
  if (!row) return;
  const id = Number(row.dataset.host);
  const actBtn = e.target.closest('[data-act]');
  if (actBtn) {
    e.stopPropagation();
    if (actBtn.dataset.act === 'edit') return openHostModal(state.hosts.find((h) => h.id === id));
    if (actBtn.dataset.act === 'del') return deleteHost(id);
  }
  openTerminal(id);
});

/* ------------------------------------------------------------------ */
/* 主机编辑                                                            */
/* ------------------------------------------------------------------ */

function openModal(title, html, onMount) {
  $('#modalTitle').textContent = title;
  $('#modalBody').innerHTML = html;
  $('#modal').classList.remove('hidden');
  $('#modalMask').classList.remove('hidden');
  onMount && onMount($('#modalBody'));
}

function closeModal() {
  $('#modal').classList.add('hidden');
  $('#modalMask').classList.add('hidden');
  $('#modal').removeAttribute('data-kind');
}
$('#modalClose').onclick = closeModal;
$('#modalMask').onclick = closeModal;

function openHostModal(host) {
  const h = host || { name: '', host: '', port: 22, username: '', authType: 'password', persistent: true, group: '默认', color: '#3ddc97', note: '' };
  openModal(host ? '编辑主机' : '新建主机', `
    <form id="hostForm" class="form-grid">
      <div class="field full"><label>名称</label><input name="name" value="${esc(h.name)}" placeholder="生产环境 · web-01" required></div>
      <div class="field"><label>地址</label><input name="host" value="${esc(h.host)}" placeholder="192.168.1.10 或 example.com" required></div>
      <div class="field"><label>端口</label><input name="port" type="number" min="1" max="65535" value="${h.port || 22}"></div>
      <div class="field"><label>用户名</label><input name="username" value="${esc(h.username)}" placeholder="root" required></div>
      <div class="field"><label>认证方式</label>
        <select name="authType">
          <option value="password"${h.authType === 'password' ? ' selected' : ''}>密码</option>
          <option value="key"${h.authType === 'key' ? ' selected' : ''}>私钥</option>
          <option value="agent"${h.authType === 'agent' ? ' selected' : ''}>服务端 ssh-agent</option>
        </select></div>
      <div class="field full" data-auth="password"><label>密码 ${host && host.hasSecret ? '（留空则不修改）' : ''}</label>
        <input name="password" type="password" autocomplete="new-password" placeholder="${host && host.hasSecret ? '已保存，留空保持不变' : '登录密码'}"></div>
      <div class="field full" data-auth="key"><label>私钥 ${host && host.hasSecret ? '（留空则不修改）' : ''}</label>
        <textarea name="privateKey" placeholder="-----BEGIN OPENSSH PRIVATE KEY-----&#10;..."></textarea>
        <span class="hint">支持 OpenSSH / PEM / PKCS#8，密钥仅以密文保存在你的服务器</span></div>
      <div class="field full" data-auth="key"><label>私钥口令（可选）</label><input name="passphrase" type="password" placeholder="留空表示无口令"></div>
      <div class="field"><label>分组</label><input name="group" value="${esc(h.group || '默认')}"></div>
      <div class="field"><label>标记颜色</label><input name="color" type="color" value="${esc(h.color || '#3ddc97')}"></div>
      <div class="field full"><label>备注</label><input name="note" value="${esc(h.note || '')}" placeholder="可选"></div>
      <div class="field full">
        <div class="switch-row"><div><div>持久会话（tmux）</div><span class="hint">断开后重连、换设备都能接回同一个终端</span></div>
          <button type="button" class="switch ${h.persistent ? 'on' : ''}" data-toggle="persistent"></button></div>
      </div>
      <div class="modal-actions full">
        ${host ? `<button type="button" class="btn danger" id="hostDel">删除</button><button type="button" class="btn ghost" id="hostFp">重置指纹</button><button type="button" class="btn ghost" id="hostTest">测试连接</button>` : `<button type="button" class="btn ghost" id="hostTest">测试连接</button>`}
        <button type="button" class="btn ghost" id="hostCancel">取消</button>
        <button type="submit" class="btn primary">保存</button>
      </div>
      <div class="form-err full" id="hostErr"></div>
    </form>`, (body) => {
    const syncAuth = () => {
      const type = body.querySelector('[name=authType]').value;
      $$('[data-auth]', body).forEach((d) => { d.style.display = d.dataset.auth === type ? '' : 'none'; });
    };
    body.querySelector('[name=authType]').addEventListener('change', syncAuth);
    syncAuth();
    body.querySelector('[data-toggle=persistent]').addEventListener('click', function () { this.classList.toggle('on'); });
    body.querySelector('#hostCancel').onclick = closeModal;
    body.querySelector('#hostTest').onclick = async () => {
      const payload = collectHostForm(body);
      const err = body.querySelector('#hostErr');
      err.textContent = '';
      if (!payload.name || !payload.host || !payload.username) { err.textContent = '请先填写名称、地址、用户名'; return; }
      err.style.color = 'var(--muted)';
      err.textContent = '正在测试…';
      try {
        let res;
        if (host) {
          // 已有主机：先保存再测试，避免测试的是旧配置
          await api(`/api/hosts/${host.id}`, { method: 'PUT', body: payload });
          res = await api(`/api/hosts/${host.id}/test`, { method: 'POST' });
        } else {
          // 新建：用临时主机测试成本高，改为保存后测试
          const created = await api('/api/hosts', { method: 'POST', body: payload });
          res = await api(`/api/hosts/${created.id}/test`, { method: 'POST' });
          host = created;
          body.querySelector('#hostTest').textContent = '再次测试';
          body.querySelector('#hostErr').textContent = '已创建并连接成功，可直接保存';
        }
        err.style.color = 'var(--accent)';
        err.textContent = `连接成功 · 握手 ${res.latency}ms`;
        toast('连接成功', 'ok');
      } catch (e2) {
        err.style.color = 'var(--danger)';
        err.textContent = '连接失败：' + e2.message;
      }
    };
    body.querySelector('#hostFp')?.addEventListener('click', async () => {
      if (!(await confirmBox('重置主机指纹', '仅在确认这台服务器确实更换过密钥时使用，否则可能掩盖中间人攻击。继续？'))) return;
      await api(`/api/hosts/${host.id}/fingerprint`, { method: 'POST', body: { fingerprint: '' } });
      body.querySelector('#hostErr').style.color = 'var(--muted)';
      body.querySelector('#hostErr').textContent = '指纹已清除，下次连接会重新记录';
      toast('已重置指纹', 'ok');
    });
    body.querySelector('#hostDel')?.addEventListener('click', async () => {
      if (await confirmBox('删除主机', `确定删除「${host.name}」？该操作无法撤销。`)) {
        await api(`/api/hosts/${host.id}`, { method: 'DELETE' });
        closeModal();
        toast('已删除', 'ok');
      }
    });
    body.querySelector('#hostForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const payload = collectHostForm(body);
      const err = body.querySelector('#hostErr');
      try {
        if (host) await api(`/api/hosts/${host.id}`, { method: 'PUT', body: payload });
        else await api('/api/hosts', { method: 'POST', body: payload });
        closeModal();
        toast('已保存', 'ok');
      } catch (e2) { err.style.color = 'var(--danger)'; err.textContent = e2.message; }
    });
    setTimeout(() => body.querySelector('[name=name]')?.focus(), 50);
  });
}

function collectHostForm(body) {
  const f = new FormData(body.querySelector('#hostForm'));
  const out = {
    name: f.get('name'), host: f.get('host'), port: Number(f.get('port') || 22),
    username: f.get('username'), authType: f.get('authType'),
    group: f.get('group'), color: f.get('color'), note: f.get('note'),
    persistent: body.querySelector('[data-toggle=persistent]').classList.contains('on'),
  };
  if (f.get('password')) out.password = f.get('password');
  if (f.get('privateKey')) out.privateKey = f.get('privateKey');
  if (f.get('passphrase')) out.passphrase = f.get('passphrase');
  return out;
}

async function deleteHost(id) {
  const h = state.hosts.find((x) => x.id === id);
  if (!(await confirmBox('删除主机', `确定删除「${h ? h.name : id}」？`))) return;
  try {
    await api(`/api/hosts/${id}`, { method: 'DELETE' });
    toast('已删除', 'ok');
  } catch (e) { toast(e.message, 'err'); }
}

$('#addHostBtn').onclick = () => openHostModal(null);
$('#welcomeAdd').onclick = () => openHostModal(null);
$('#newTabBtn').onclick = () => {
  const last = state.hosts.slice().sort((a, b) => (b.lastUsed || '').localeCompare(a.lastUsed || ''))[0];
  if (!state.hosts.length) return openHostModal(null);
  openTerminal(last.id);
};

/* ------------------------------------------------------------------ */
/* 终端标签页                                                          */
/* ------------------------------------------------------------------ */

const THEME = {
  background: '#07090d', foreground: '#dfe8f3', cursor: '#3ddc97', cursorAccent: '#07090d',
  selectionBackground: 'rgba(61,220,151,.28)', black: '#10141a', red: '#ff7b72', green: '#5ddc9a',
  yellow: '#f2cc60', blue: '#79b8ff', magenta: '#d2a8ff', cyan: '#7fe7e7', white: '#dfe8f3',
  brightBlack: '#5c6a7a', brightRed: '#ffa198', brightGreen: '#8ff0be', brightYellow: '#ffe08a',
  brightBlue: '#a5d6ff', brightMagenta: '#e2c5ff', brightCyan: '#b3f5f5', brightWhite: '#ffffff',
};

function openTerminal(hostId) {
  const host = state.hosts.find((h) => h.id === hostId);
  if (!host) return;
  for (const tab of state.tabs.values()) {
    if (tab.hostId === hostId && ['connected', 'connecting'].includes(tab.status)) {
      activateTab(tab.sid);
      return;
    }
  }
  const sid = 't' + Math.random().toString(36).slice(2, 10);
  const pane = document.createElement('div');
  pane.className = 'term-pane';
  pane.dataset.sid = sid;
  $('#termArea').appendChild(pane);
  $('#welcome').style.display = 'none';

  const term = new Terminal({
    fontSize: state.prefs.fontSize || 14,
    fontFamily: state.prefs.fontFamily === 'mono' ? '"JetBrains Mono", ui-monospace, Menlo, Consolas, monospace' : 'ui-monospace, monospace',
    cursorBlink: true,
    scrollback: 8000,
    theme: THEME,
    allowTransparency: true,
    macOptionIsMeta: true,
    rightClickSelectsWord: false,
  });
  try { term.loadAddon(new WebLinksAddon.WebLinksAddon((e, uri) => { e.preventDefault(); window.open(uri, '_blank', 'noopener'); })); } catch {}
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.open(pane);
  const tab = {
    sid, hostId, hostName: host.name, status: 'connecting', persistent: host.persistent !== false,
    term, fit, pane, line: '', autoReopen: false,
    banner: (text, kind = '') => {
      let b = pane.querySelector('.term-banner');
      if (!b) { b = document.createElement('div'); b.className = 'term-banner'; pane.appendChild(b); }
      b.className = 'term-banner ' + kind;
      b.innerHTML = `<span>${esc(text)}</span><button class="btn ghost" data-reconnect>重新连接</button>`;
      b.querySelector('[data-reconnect]').onclick = () => { b.remove(); reconnectTab(tab); };
    },
    clearBanner: () => pane.querySelector('.term-banner')?.remove(),
  };
  state.tabs.set(sid, tab);

  term.onData((data) => {
    if (window.__WT_DEBUG) console.log('ON:' + JSON.stringify(data));
    // 过滤终端自身的设备/光标报告响应（ESC[>0;276;0c、ESC[12;40R），它们不是用户输入
    const clean = data.replace(/\x1b\[[?>=]?[0-9;:]*[Rc]/g, '');
    if (!clean) return;
    const out = applyArmedMods(clean);
    if (state.ws && state.ws.readyState === 1) {
      state.ws.send(JSON.stringify({ t: 'term.input', sid, data: out }));
    }
    trackHistory(tab, out);
  });

  let rt = null;
  const doResize = () => {
    try { fit.fit(); } catch {}
    if (state.ws && state.ws.readyState === 1) {
      state.ws.send(JSON.stringify({ t: 'term.resize', sid, cols: term.cols, rows: term.rows }));
    }
  };
  const ro = new ResizeObserver(() => { clearTimeout(rt); rt = setTimeout(doResize, 120); });
  ro.observe(pane);
  tab.ro = ro;

  requestAnimationFrame(() => {
    doResize();
    activateTab(sid);
    if (state.ws && state.ws.readyState === 1) {
      state.ws.send(JSON.stringify({ t: 'term.open', sid, hostId, cols: term.cols, rows: term.rows, persistent: tab.persistent }));
    } else {
      tab.status = 'offline'; tab.autoReopen = true; tab.banner('等待与服务端建立连接…');
    }
  });
  renderTabs();
}

function reconnectTab(tab) {
  tab.status = 'connecting';
  if (state.ws && state.ws.readyState === 1) {
    state.ws.send(JSON.stringify({ t: 'term.open', sid: tab.sid, hostId: tab.hostId, cols: tab.term.cols, rows: tab.term.rows, persistent: tab.persistent }));
  } else {
    tab.banner('服务端连接断开，稍后自动重试');
    connectWs();
  }
  renderTabs();
}

function activateTab(sid) {
  state.activeSid = sid;
  $$('.term-pane').forEach((p) => p.classList.toggle('active', p.dataset.sid === sid));
  const tab = state.tabs.get(sid);
  if (tab) {
    requestAnimationFrame(() => { try { tab.fit.fit(); } catch {} tab.term.focus(); updateStatusbar(tab); });
    if (tab.hostId !== state.sftp.hostId) { state.sftp.hostId = tab.hostId; state.sftp.path = state.sftp.path || '/'; }
    if (!$('#sftpPanel').classList.contains('hidden')) sftpList(state.sftp.path);
  }
  renderTabs();
  renderHosts();
}

function closeTab(sid) {
  const tab = state.tabs.get(sid);
  if (!tab) return;
  if (state.ws && state.ws.readyState === 1) state.ws.send(JSON.stringify({ t: 'term.close', sid }));
  try { tab.ro && tab.ro.disconnect(); } catch {}
  try { tab.term.dispose(); } catch {}
  tab.pane.remove();
  state.tabs.delete(sid);
  if (state.activeSid === sid) {
    const next = [...state.tabs.keys()].pop();
    if (next) activateTab(next);
    else { state.activeSid = null; $('#welcome').style.display = ''; $('#sbHost').textContent = '未连接'; $('#sbLatency').textContent = ''; }
  }
  renderTabs();
  renderHosts();
}

function renderTabs() {
  const box = $('#tabs');
  if (!state.tabs.size) { box.innerHTML = ''; return; }
  box.innerHTML = [...state.tabs.values()].map((t) => `
    <div class="tab ${t.sid === state.activeSid ? 'active' : ''}" data-sid="${t.sid}">
      <i class="${t.status === 'connected' ? 'on' : ''}"></i>
      <span>${esc(t.hostName)}</span>
      <button class="x" data-close="${t.sid}" title="关闭">✕</button>
    </div>`).join('');
}
$('#tabs').addEventListener('click', (e) => {
  const close = e.target.closest('[data-close]');
  if (close) { e.stopPropagation(); return closeTab(close.dataset.close); }
  const t = e.target.closest('.tab');
  if (t) activateTab(t.dataset.sid);
});

function updateStatusbar(tab) {
  $('#sbHost').textContent = `${tab.hostName} · ${tab.status === 'connected' ? '已连接' : tab.status}`;
  $('#sbLatency').textContent = tab.persistent ? 'tmux 持久会话' : '普通会话';
}
function clearStatusbar() {
  $('#sbHost').textContent = '未连接';
  $('#sbLatency').textContent = '';
}

/* 命令历史采集（轻量行缓冲） */
function trackHistory(tab, data) {
  if (data === '\r' || data === '\n') {
    const cmd = tab.line.trim();
    tab.line = '';
    if (cmd && state.ws && state.ws.readyState === 1) {
      state.ws.send(JSON.stringify({ t: 'history', hostId: tab.hostId, hostName: tab.hostName, command: cmd.slice(0, 1000) }));
    }
    return;
  }
  if (data === '\x7f' || data === '\b') { tab.line = tab.line.slice(0, -1); return; }
  if (data === '\x03' || data === '\x15' || data === '\x0c') { tab.line = ''; return; }
  if (data.length === 1 && data >= ' ') { if (tab.line.length < 500) tab.line += data; return; }
  if (data.length > 1 && !/[\x00-\x1f]/.test(data)) { tab.line += data; }
}

/* ------------------------------------------------------------------ */
/* 移动端快捷键                                                        */
/* ------------------------------------------------------------------ */

let ctrlArmed = false, altArmed = false;
const activeTerm = () => state.tabs.get(state.activeSid);

$('#keybar').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-key]');
  if (!btn) return;
  const tab = activeTerm();
  const send = (d) => { if (tab && state.ws && state.ws.readyState === 1) state.ws.send(JSON.stringify({ t: 'term.input', sid: tab.sid, data: d })); };
  const k = btn.dataset.key;
  const map = { esc: '\x1b', tab: '\t', up: '\x1b[A', down: '\x1b[B', right: '\x1b[C', left: '\x1b[D' };
  if (k === 'ctrl') { ctrlArmed = !ctrlArmed; btn.classList.toggle('on', ctrlArmed); return; }
  if (k === 'alt') { altArmed = !altArmed; btn.classList.toggle('on', altArmed); return; }
  if (k === 'ctrlc') return send('\x03');
  if (k === 'ctrld') return send('\x04');
  if (k === 'paste') {
    try { const txt = await navigator.clipboard.readText(); if (txt) send(txt); }
    catch { promptBox('粘贴内容', '浏览器不允许直接读剪贴板，请粘贴到这里：').then((v) => v && send(v)); }
    return;
  }
  if (k === 'kbd') { tab && tab.term.focus(); return; }
  if (map[k]) send(map[k]);
});

function applyArmedMods(str) {
  if (altArmed) { altArmed = false; $$('#keybar [data-key=alt]').forEach((b) => b.classList.remove('on')); str = '\x1b' + str; }
  if (ctrlArmed && str.length === 1) {
    const code = str.toUpperCase().charCodeAt(0);
    if (code >= 64 && code <= 95) str = String.fromCharCode(code - 64);
  }
  ctrlArmed = false; $$('#keybar [data-key=ctrl]').forEach((b) => b.classList.remove('on'));
  return str;
}

/* ------------------------------------------------------------------ */
/* SFTP                                                                */
/* ------------------------------------------------------------------ */

$('#sftpToggle').onclick = () => {
  const panel = $('#sftpPanel');
  panel.classList.toggle('hidden');
  if (!panel.classList.contains('hidden')) {
    const tab = activeTerm();
    if (tab) { state.sftp.hostId = tab.hostId; }
    sftpList(state.sftp.path || '/');
  }
};
$('#sftpClose').onclick = () => $('#sftpPanel').classList.add('hidden');
$('#sftpRefresh').onclick = () => sftpList(state.sftp.path);
$('#sftpUp').onclick = () => {
  const p = state.sftp.path;
  if (!p || p === '/') return;
  const parent = p.replace(/\/[^/]+$/, '') || '/';
  sftpList(parent);
};
$('#sftpHome').onclick = () => sftpList('/');
$('#sftpUploadBtn').onclick = () => {
  if (!state.sftp.hostId) return toast('请先打开一台主机的终端', 'err');
  $('#sftpUploadInput').click();
};
$('#sftpUploadInput').onchange = (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  files.forEach((f) => uploadFile(f));
};

async function ensureSftpHost() {
  if (!state.sftp.hostId) return;
  sftpList(state.sftp.path || '/', true);
}

async function sftpList(path, quiet = false) {
  const host = state.sftp.hostId;
  if (!host) {
    $('#sftpHint').textContent = '选择左侧主机后即可浏览文件';
    $('#sftpList').innerHTML = '';
    return;
  }
  $('#sftpHint').classList.add('hidden');
  const url = `/api/sftp/list?hostId=${host}&path=${encodeURIComponent(path)}`;
  try {
    const data = await api(url);
    state.sftp.path = data.path;
    $('#sftpPath').textContent = data.path;
    $('#sftpPath').title = data.path;
    renderFileList(data);
    $('#sftpCount').textContent = `${data.entries.length} 项`;
    $('#sftpStat').textContent = data.stat ? `权限 ${(data.stat.mode & 0o777).toString(8)}` : '';
  } catch (e) {
    if (quiet) return;
    $('#sftpList').innerHTML = `<div class="panel-hint" style="color:var(--danger)">${esc(e.message)}</div>`;
    toast(e.message, 'err');
  }
}

function renderFileList(data) {
  const rows = data.entries.map((f) => {
    const isDir = f.type === 'dir';
    const icon = isDir ? '▸' : f.type === 'link' ? '↗' : '·';
    return `<div class="frow ${isDir ? 'dir' : ''}" data-path="${esc(f.path)}" data-dir="${isDir ? 1 : 0}" data-name="${esc(f.name)}" data-size="${f.size}" title="${esc(f.path)}">
      <span class="ficon">${icon}</span>
      <span class="fname">${esc(f.name)}</span>
      <span class="fsize">${isDir ? '' : fmtSize(f.size)}</span>
      <span class="fact">
        ${isDir ? '' : `<button data-op="download" title="下载">↓</button><button data-op="edit" title="编辑">✎</button>`}
        <button data-op="rename" title="重命名">⇄</button>
        <button data-op="del" title="删除">✕</button>
      </span>
    </div>`;
  }).join('');
  $('#sftpList').innerHTML = rows || `<div class="panel-hint">目录为空</div>`;
}

$('#sftpList').addEventListener('click', async (e) => {
  const row = e.target.closest('.frow');
  if (!row) return;
  const path = row.dataset.path;
  const opBtn = e.target.closest('[data-op]');
  if (opBtn) {
    e.stopPropagation();
    const op = opBtn.dataset.op;
    if (op === 'download') return downloadFile(path);
    if (op === 'edit') return openFileEditor(path);
    if (op === 'rename') {
      const newName = await promptBox('重命名', '新的文件名', row.dataset.name);
      if (!newName) return;
      const to = path.replace(/[^/]+$/, newName);
      try { await api('/api/sftp/rename', { method: 'POST', body: { hostId: state.sftp.hostId, from: path, to } }); sftpList(state.sftp.path); }
      catch (err) { toast(err.message, 'err'); }
      return;
    }
    if (op === 'del') {
      if (!(await confirmBox('删除', `删除「${row.dataset.name}」？`))) return;
      try {
        await api('/api/sftp/remove', { method: 'POST', body: { hostId: state.sftp.hostId, path, isDir: row.dataset.dir === '1' } });
        toast('已删除', 'ok'); sftpList(state.sftp.path);
      } catch (err) { toast(err.message, 'err'); }
      return;
    }
  }
  if (row.dataset.dir === '1') sftpList(path);
});


$('#sftpMkdirBtn').onclick = async () => {
  if (!state.sftp.hostId) return toast('请先打开主机终端', 'err');
  const name = await promptBox('新建目录', '目录名称', '');
  if (!name) return;
  try {
    await api('/api/sftp/mkdir', { method: 'POST', body: { hostId: state.sftp.hostId, path: state.sftp.path.replace(/\/$/, '') + '/' + name } });
    toast('目录已创建', 'ok'); sftpList(state.sftp.path);
  } catch (e) { toast(e.message, 'err'); }
};

$('#sftpNewFileBtn').onclick = async () => {
  if (!state.sftp.hostId) return toast('请先打开主机终端', 'err');
  const name = await promptBox('新建文件', '文件名', '');
  if (!name) return;
  const path = state.sftp.path.replace(/\/$/, '') + '/' + name;
  try {
    await api('/api/sftp/file', { method: 'PUT', body: { hostId: state.sftp.hostId, path, text: '' } });
    sftpList(state.sftp.path, true);
    openFileEditor(path);
  } catch (e) { toast(e.message, 'err'); }
};

function downloadFile(path) {
  if (!state.sftp.hostId) return;
  const url = `/api/sftp/download?hostId=${state.sftp.hostId}&path=${encodeURIComponent(path)}&device=${encodeURIComponent(state.deviceName)}`;
  const a = document.createElement('a');
  a.href = url; a.rel = 'noopener'; document.body.appendChild(a); a.click(); a.remove();
}

function uploadFile(file) {
  if (!state.sftp.hostId) return toast('请先打开主机终端', 'err');
  const path = state.sftp.path;
  const url = `/api/sftp/upload?hostId=${state.sftp.hostId}&path=${encodeURIComponent(path)}&name=${encodeURIComponent(file.name)}&device=${encodeURIComponent(state.deviceName)}`;
  const xhr = new XMLHttpRequest();
  xhr.open('PUT', url);
  xhr.setRequestHeader('Content-Type', 'application/octet-stream');
  const t = toastWithProgress(`上传 ${file.name}`, 0);
  xhr.upload.onprogress = (ev) => { if (ev.lengthComputable) t.set(ev.loaded / ev.total); };
  xhr.onload = () => {
    t.close();
    if (xhr.status >= 200 && xhr.status < 300) { toast(`已上传 ${file.name}`, 'ok'); sftpList(state.sftp.path, true); }
    else { let msg = '上传失败'; try { msg = JSON.parse(xhr.responseText).error || msg; } catch {} toast(msg, 'err'); }
  };
  xhr.onerror = () => { t.close(); toast('上传失败：网络中断', 'err'); };
  xhr.send(file);
}

function toastWithProgress(label, init) {
  const box = $('#toasts');
  const d = document.createElement('div');
  d.className = 'toast';
  d.innerHTML = `<span>↑</span><span class="tp-label">${esc(label)}</span><span class="tp-pct">0%</span>
    <span class="tp-bar"><i style="width:0%"></i></span>`;
  box.appendChild(d);
  return {
    set(p) {
      d.querySelector('.tp-bar i').style.width = Math.round(p * 100) + '%';
      d.querySelector('.tp-pct').textContent = Math.round(p * 100) + '%';
    },
    close() { setTimeout(() => d.remove(), 400); },
  };
}

async function openFileEditor(path) {
  if (!state.sftp.hostId) return;
  try {
    const data = await api(`/api/sftp/read?hostId=${state.sftp.hostId}&path=${encodeURIComponent(path)}`);
    if (data.binary) return toast('二进制文件不支持在线编辑，请下载后处理', 'err');
    openModal('编辑文件 · ' + path.split('/').pop(), `
      <div class="field"><textarea id="fileText" style="min-height:44vh">${esc(data.text || '')}</textarea>
      <span class="hint">${fmtSize(data.size)}${data.truncated ? ' · 仅显示前 2MB，保存会覆盖整个文件' : ''}</span></div>
      <div class="modal-actions"><button class="btn ghost" id="fileCancel">取消</button><button class="btn primary" id="fileSave">保存</button></div>
      <div class="form-err" id="fileErr"></div>`, (body) => {
      body.querySelector('#fileCancel').onclick = closeModal;
      body.querySelector('#fileSave').onclick = async () => {
        try {
          await api('/api/sftp/file', { method: 'PUT', body: { hostId: state.sftp.hostId, path, text: body.querySelector('#fileText').value } });
          closeModal(); toast('已保存', 'ok'); sftpList(state.sftp.path, true);
        } catch (e) { body.querySelector('#fileErr').textContent = e.message; }
      };
    });
  } catch (e) { toast(e.message, 'err'); }
}

/* 拖拽上传 */
['dragover', 'drop'].forEach((ev) => {
  $('#sftpPanel').addEventListener(ev, (e) => {
    e.preventDefault();
    if (ev === 'drop') {
      [...e.dataTransfer.files].forEach((f) => uploadFile(f));
    }
  });
});

/* ------------------------------------------------------------------ */
/* 抽屉：历史 / 传输 / 设备 / 设置                                      */
/* ------------------------------------------------------------------ */

$$('[data-drawer]').forEach((btn) => {
  btn.onclick = () => openDrawer(btn.dataset.drawer);
});
$('#drawerClose').onclick = closeDrawer;
$('#drawerMask').onclick = closeDrawer;

function openDrawer(kind) {
  $('#drawer').dataset.kind = kind;
  $('#drawer').classList.remove('hidden');
  $('#drawerMask').classList.remove('hidden');
  const titles = { history: '命令历史', transfers: '文件传输', devices: '登录设备', settings: '设置', members: '成员与邀请码' };
  $('#drawerTitle').textContent = titles[kind] || '';
  if (kind === 'history') loadHistory();
  if (kind === 'transfers') renderTransfers();
  if (kind === 'devices') renderDevices();
  if (kind === 'settings') renderSettings();
  if (kind === 'members') renderMembers();
}
function closeDrawer() {
  $('#drawer').classList.add('hidden');
  $('#drawerMask').classList.add('hidden');
}

async function loadHistory() {
  try { state.history = await api('/api/history?limit=200'); } catch {}
  renderHistory();
}
function renderHistory() {
  const body = $('#drawerBody');
  body.innerHTML = `
    <div class="drawer-tools">
      <input id="historySearch" placeholder="搜索命令…" value="">
      <button class="btn ghost" id="historyClear">清空</button>
    </div>
    <div id="historyList"></div>`;
  const paint = (q) => {
    const items = state.history.filter((h) => !q || (h.command || '').toLowerCase().includes(q.toLowerCase()));
    $('#historyList').innerHTML = items.length ? items.map((h) => `
      <div class="card" style="margin-bottom:8px">
        <div class="card-title" style="font-family:var(--mono)">${esc(h.command)}</div>
        <div class="card-row" style="margin-top:6px">
          <span class="card-sub" style="margin:0">${esc(h.host_name || '')} · ${fmtTime(h.created_at)}</span>
          <span><button class="pill" data-run="${esc(h.command)}">执行</button>
          <button class="pill" data-copy="${esc(h.command)}">复制</button></span>
        </div>
      </div>`).join('') : `<div class="panel-hint">还没有命令记录。终端里敲过的命令会自动同步到这里。</div>`;
  };
  paint('');
  $('#historySearch').oninput = (e) => paint(e.target.value);
  $('#historyClear').onclick = async () => {
    if (!(await confirmBox('清空历史', '确定清空所有设备的命令历史？'))) return;
    await api('/api/history', { method: 'DELETE' });
    state.history = []; paint('');
  };
  $('#historyList').onclick = async (e) => {
    const run = e.target.closest('[data-run]');
    const copy = e.target.closest('[data-copy]');
    if (copy) { copyText(copy.dataset.copy).then((ok) => toast(ok ? '已复制' : '复制失败，请手动选择', ok ? 'ok' : 'err')); }
    if (run) {
      const tab = activeTerm();
      if (!tab) return toast('请先打开一个终端', 'err');
      const cmd = run.dataset.run;
      if (state.ws && state.ws.readyState === 1) {
        state.ws.send(JSON.stringify({ t: 'term.input', sid: tab.sid, data: cmd + '\r' }));
        activateTab(tab.sid);
        closeDrawer();
      }
    }
  };
}

function renderTransfers() {
  const body = $('#drawerBody');
  const items = state.transfers;
  body.innerHTML = `
    <div class="drawer-tools"><span class="muted" style="font-size:12px">最近 300 条，所有设备共享</span>
      <button class="btn ghost" id="transferClear">清除记录</button></div>
    <div id="transferList">${
      items.length ? items.map((t) => {
        const up = t.direction === 'upload';
        const st = { done: ['green', '完成'], running: ['warn', '传输中'], failed: ['red', '失败'] }[t.status] || ['', t.status];
        return `<div class="card" style="margin-bottom:8px">
          <div class="card-row">
            <div style="min-width:0">
              <div class="card-title">${up ? '↑' : '↓'} ${esc(t.name)}</div>
              <div class="card-sub">${esc(t.host_name || '')} · ${esc(t.remote_path)}</div>
            </div>
            <div style="text-align:right;flex:none">
              <span class="pill ${st[0]}">${st[1]}</span>
              <div class="card-sub">${fmtSize(t.size)}</div>
            </div>
          </div>
          <div class="card-sub" style="margin-top:6px">${esc(t.device || '本机')} · ${fmtTime(t.finished_at || t.started_at)}${t.error ? ' · ' + esc(t.error) : ''}</div>
        </div>`;
      }).join('') : `<div class="panel-hint">还没有传输记录。在文件面板上传/下载后会出现在这里，并同步到你的所有设备。</div>`
    }</div>`;
  $('#transferClear').onclick = async () => {
    await api('/api/transfers', { method: 'DELETE' });
    state.transfers = []; renderTransfers();
  };
}

function renderDevices() {
  const body = $('#drawerBody');
  body.innerHTML = `
    <div class="drawer-tools"><span class="muted" style="font-size:12px">当前设备：${esc(state.deviceName)}</span>
      <button class="btn ghost" id="deviceRename">改名</button></div>
    <div>${state.devices.map((d) => `
      <div class="card" style="margin-bottom:8px">
        <div class="card-row">
          <div style="min-width:0">
            <div class="card-title">${esc(d.name || '未命名设备')} ${d.id === state.deviceId ? '<span class="pill blue">本机</span>' : ''}</div>
            <div class="card-sub">${esc(d.platform || '')} · ${fmtTime(d.last_seen)}</div>
          </div>
          <div style="flex:none;text-align:right">
            <span class="pill ${d.online ? 'green' : ''}">${d.online ? '在线' : '离线'}</span>
            ${d.id === state.deviceId ? '' : `<button class="pill red" data-kick="${esc(d.id)}">移除</button>`}
          </div>
        </div>
      </div>`).join('')}</div>
    <div class="panel-hint">同一账号下所有设备共享主机、命令历史和传输记录。凭据只存在服务器，不会下载到设备上。</div>`;
  $('#deviceRename').onclick = async () => {
    const name = await promptBox('设备名称', '方便识别这台设备的名字', state.deviceName);
    if (!name) return;
    state.deviceName = name;
    localStorage.setItem('wt_device_name', name);
    if (state.ws && state.ws.readyState === 1) state.ws.send(JSON.stringify({ t: 'device', id: state.deviceId, name, platform: navigator.platform || '' }));
    setTimeout(refreshDevices, 200);
  };
  $('#drawerBody').onclick = async (e) => {
    const kick = e.target.closest('[data-kick]');
    if (!kick) return;
    if (!(await confirmBox('移除设备', '该设备会立即断开连接，需要重新登录。继续？'))) return;
    await api(`/api/devices/${encodeURIComponent(kick.dataset.kick)}`, { method: 'DELETE' });
    refreshDevices();
  };
}

const PLAN_NAMES = { free: '免费版', pro: 'Pro', custom: '自定义' };

async function renderMembers() {
  const body = $('#drawerBody');
  body.innerHTML = '<div class="panel-hint">加载中…</div>';
  let users = [], invites = [];
  try {
    [users, invites] = await Promise.all([api('/api/users'), api('/api/invites')]);
  } catch (e) {
    body.innerHTML = `<div class="form-err">${esc(e.message)}</div>`;
    return;
  }
  body.innerHTML = `
    <section class="settings-sec">
      <h4>成员（${users.length}）</h4>
      <div>${users.map((u) => {
        const plan = PLAN_NAMES[u.plan] || u.plan;
        return `<div class="card" style="margin-bottom:8px">
          <div class="card-row">
            <div style="min-width:0">
              <div class="card-title">${esc(u.username)}
                ${u.is_admin ? '<span class="pill blue">管理员</span>' : ''}
                ${u.disabled ? '<span class="pill red">已停用</span>' : ''}
                <span class="pill">${esc(plan)}</span>
              </div>
              <div class="card-sub">主机 ${u.usage.hosts}/${u.max_hosts} · 设备 ${u.usage.devices}/${u.max_devices} · 注册于 ${fmtTime(u.created_at)}</div>
            </div>
            <div style="flex:none;display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end">
              ${u.is_admin ? '' : `<button class="pill" data-plan="${u.plan === 'pro' ? 'free' : 'pro'}" data-uid="${u.id}">${u.plan === 'pro' ? '降为免费' : '升级 Pro'}</button>
              <button class="pill ${u.disabled ? '' : 'red'}" data-disable="${u.disabled ? 0 : 1}" data-uid="${u.id}">${u.disabled ? '恢复' : '停用'}</button>`}
            </div>
          </div>
          ${u.expires_at ? `<div class="card-sub" style="margin-top:6px">有效期至 ${new Date(u.expires_at).toLocaleDateString('zh-CN')}</div>` : ''}
        </div>`;
      }).join('')}</div>
    </section>
    <section class="settings-sec">
      <h4>生成邀请码</h4>
      <div class="invite-form">
        <label>数量<input id="invCount" type="number" min="1" max="50" value="1"></label>
        <label>每个可用次数<input id="invUses" type="number" min="1" max="100" value="1"></label>
        <label>有效期（天）<input id="invDays" type="number" min="1" max="3650" value="30"></label>
        <label>备注<input id="invNote" placeholder="例如：首批内测"></label>
        <button class="btn primary" id="invCreate">生成</button>
      </div>
      <div>${invites.length ? invites.map((v) => `<div class="card" style="margin-bottom:8px">
        <div class="card-row">
          <div style="min-width:0">
            <div class="card-title" style="font-family:var(--mono);letter-spacing:1px">${esc(v.code)}</div>
            <div class="card-sub">${esc(v.note || '无备注')} · 已用 ${v.used}/${v.max_uses} · ${v.revoked ? '已作废' : '有效期至 ' + new Date(v.expires_at).toLocaleDateString('zh-CN')}</div>
          </div>
          <div style="flex:none;display:flex;gap:6px">
            <button class="pill" data-copycode="${esc(v.code)}">复制</button>
            ${v.revoked ? '' : `<button class="pill red" data-revoke="${esc(v.code)}">作废</button>`}
          </div>
        </div>
      </div>`).join('') : '<div class="panel-hint">还没有邀请码，先生成一个发给朋友。</div>'}</div>
    </section>`;

  $('#invCreate').onclick = async () => {
    try {
      const r = await api('/api/invites', {
        method: 'POST',
        body: {
          count: Number($('#invCount').value) || 1,
          maxUses: Number($('#invUses').value) || 1,
          days: Number($('#invDays').value) || 30,
          note: $('#invNote').value.trim(),
        },
      });
      const copied = await copyText(r.codes.join('\n'));
      toast(`已生成 ${r.codes.length} 个邀请码${copied ? '（已复制）' : '，请手动复制'}`, 'ok');
      renderMembers();
    } catch (e) { toast('生成失败：' + e.message, 'err'); }
  };

  $('#drawerBody').onclick = async (e) => {
    const copy = e.target.closest('[data-copycode]');
    if (copy) { const ok = await copyText(copy.dataset.copycode); toast(ok ? '已复制' : '复制失败，请手动选择', ok ? 'ok' : 'err'); return; }
    const planBtn = e.target.closest('[data-plan]');
    if (planBtn) {
      await api(`/api/users/${planBtn.dataset.uid}`, { method: 'PATCH', body: { plan: planBtn.dataset.plan } });
      toast('套餐已更新', 'ok'); renderMembers(); return;
    }
    const disBtn = e.target.closest('[data-disable]');
    if (disBtn) {
      const off = disBtn.dataset.disable === '1';
      if (!(await confirmBox(off ? '停用账号' : '恢复账号', off ? '该用户会立即掉线且无法登录，数据保留。继续？' : '恢复后可以重新登录。继续？'))) return;
      await api(`/api/users/${disBtn.dataset.uid}`, { method: 'PATCH', body: { disabled: off } });
      toast(off ? '已停用' : '已恢复', 'ok'); renderMembers(); return;
    }
    const rev = e.target.closest('[data-revoke]');
    if (rev) {
      if (!(await confirmBox('作废邀请码', '作废后该码不能再用于注册。继续？'))) return;
      await api(`/api/invites/${encodeURIComponent(rev.dataset.revoke)}`, { method: 'DELETE' });
      toast('已作废', 'ok'); renderMembers();
    }
  };
}

function renderSettings() {
  const p = state.prefs;
  const body = $('#drawerBody');
  body.innerHTML = `
    <section class="settings-sec">
      <h4>终端外观</h4>
      <div class="field"><label>字号 <span id="fsVal">${p.fontSize}px</span></label>
        <input id="prefFont" type="range" min="11" max="22" value="${p.fontSize}"></div>
      <div class="field"><label>主题</label>
        <select id="prefTheme"><option value="midnight"${p.theme === 'midnight' ? ' selected' : ''}>午夜（默认）</option><option value="slate"${p.theme === 'slate' ? ' selected' : ''}>石墨</option></select>
        <span class="hint">更换后对新开的终端生效</span></div>
    </section>
    <section class="settings-sec">
      <h4>多端同步</h4>
      <div class="panel-hint" style="padding:0 0 8px">主机、命令历史、传输记录都存在服务端；任何设备登录同一账号即可看到。tmux 持久会话让换设备后能接回正在跑的任务。</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn ghost" id="expNoSec">导出主机（不含密码）</button>
        <button class="btn ghost" id="expSec">导出主机（含凭据）</button>
        <button class="btn ghost" id="impHosts">导入 JSON</button>
        <input type="file" id="impFile" accept="application/json" hidden>
      </div>
      <div class="code-box" style="margin-top:10px">同步状态：${state.ws && state.ws.readyState === 1 ? '已连接 · 实时同步中' : '离线 · 正在重连'}</div>
    </section>
    <section class="settings-sec">
      <h4>当前套餐</h4>
      <div class="panel-hint" style="padding:0">${esc(PLAN_NAMES[state.user.plan] || state.user.plan)} · 主机 ${state.usage.hosts}/${state.user.maxHosts} · 设备 ${state.usage.devices}/${state.user.maxDevices}${state.user.expiresAt ? ' · 有效期至 ' + new Date(state.user.expiresAt).toLocaleDateString('zh-CN') : ''}</div>
    </section>
    <section class="settings-sec">
      <h4>账号安全</h4>
      <div class="field"><label>原密码</label><input id="oldPass" type="password" autocomplete="current-password"></div>
      <div class="field"><label>新密码</label><input id="newPass" type="password" autocomplete="new-password"></div>
      <div style="display:flex;gap:8px;margin-top:10px"><button class="btn primary" id="chgPass">修改密码</button></div>
      <div class="form-err" id="passErr"></div>
    </section>
    <section class="settings-sec">
      <h4>关于</h4>
      <div class="panel-hint" style="padding:0">云枢 SSH · 自托管多端终端<br>会话内容不写入磁盘，仅主机凭据与命令历史加密落库。</div>
    </section>`;

  $('#prefFont').oninput = (e) => {
    $('#fsVal').textContent = e.target.value + 'px';
    state.prefs.fontSize = Number(e.target.value);
    for (const t of state.tabs.values()) t.term.options.fontSize = Number(e.target.value);
    try { for (const t of state.tabs.values()) t.fit.fit(); } catch {}
    savePrefs({ fontSize: Number(e.target.value) });
  };
  $('#prefTheme').onchange = (e) => { state.prefs.theme = e.target.value; savePrefs({ theme: e.target.value }); };
  $('#expNoSec').onclick = () => { location.href = '/api/export'; };
  $('#expSec').onclick = async () => {
    if (await confirmBox('导出含凭据', '导出的文件包含明文密码/私钥，请妥善保管。继续？')) location.href = '/api/export?secrets=1';
  };
  $('#impHosts').onclick = () => $('#impFile').click();
  $('#impFile').onchange = async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      const r = await api('/api/import', { method: 'POST', body: data });
      toast(`已导入 ${r.added} 台主机`, 'ok');
    } catch (err) { toast('导入失败：' + err.message, 'err'); }
  };
  $('#chgPass').onclick = async () => {
    const err = $('#passErr');
    try {
      await api('/api/password', { method: 'POST', body: { oldPassword: $('#oldPass').value, newPassword: $('#newPass').value } });
      err.style.color = 'var(--accent)'; err.textContent = '已修改，其他设备需重新登录';
      $('#oldPass').value = ''; $('#newPass').value = '';
    } catch (e) { err.style.color = 'var(--danger)'; err.textContent = e.message; }
  };
}

async function savePrefs(patch) {
  Object.assign(state.prefs, patch);
  try { await api('/api/prefs', { method: 'PUT', body: patch }); } catch {}
}

/* ------------------------------------------------------------------ */
/* 基础弹窗                                                            */
/* ------------------------------------------------------------------ */

function confirmBox(title, text) {
  return new Promise((resolve) => {
    openModal(title, `<div class="panel-hint" style="padding:0 0 6px">${esc(text)}</div>
      <div class="modal-actions"><button class="btn ghost" id="cfNo">取消</button><button class="btn primary" id="cfYes">确定</button></div>`, (b) => {
      b.querySelector('#cfYes').onclick = () => { closeModal(); resolve(true); };
      b.querySelector('#cfNo').onclick = () => { closeModal(); resolve(false); };
    });
  });
}
function promptBox(title, label, value = '') {
  return new Promise((resolve) => {
    openModal(title, `<div class="field"><label>${esc(label)}</label><input id="pbVal" value="${esc(value)}"></div>
      <div class="modal-actions"><button class="btn ghost" id="pbNo">取消</button><button class="btn primary" id="pbYes">确定</button></div>`, (b) => {
      const inp = b.querySelector('#pbVal');
      setTimeout(() => { inp.focus(); inp.select(); }, 60);
      const ok = () => { const v = inp.value.trim(); closeModal(); resolve(v); };
      b.querySelector('#pbYes').onclick = ok;
      b.querySelector('#pbNo').onclick = () => { closeModal(); resolve(null); };
      inp.onkeydown = (e) => { if (e.key === 'Enter') ok(); };
    });
  });
}

/* ------------------------------------------------------------------ */
/* 导入 ssh config                                                     */
/* ------------------------------------------------------------------ */

$('#welcomeImport').onclick = openImportModal;
function openImportModal() {
  openModal('导入 ~/.ssh/config', `
    <div class="field"><label>把 config 内容粘贴到这里</label>
      <textarea id="cfgText" placeholder="Host prod&#10;  HostName 10.0.0.1&#10;  User root&#10;  Port 22"></textarea>
      <span class="hint">解析 Host / HostName / User / Port。导入后默认使用「服务端 ssh-agent」认证，可逐台改成密码或私钥，也可以在本机执行 <code>cat ~/.ssh/config</code> 复制过来。</span></div>
    <div class="form-err" id="cfgErr"></div>
    <div class="modal-actions"><button class="btn ghost" id="cfgCancel">取消</button><button class="btn primary" id="cfgOk">解析并导入</button></div>`, (b) => {
    b.querySelector('#cfgCancel').onclick = closeModal;
    b.querySelector('#cfgOk').onclick = async () => {
      try {
        const r = await api('/api/hosts/import', { method: 'POST', body: { config: b.querySelector('#cfgText').value } });
        closeModal();
        toast(`导入 ${r.added} 台主机${r.added < r.total ? `（${r.total - r.added} 台已存在）` : ''}`, 'ok');
      } catch (e) { b.querySelector('#cfgErr').textContent = e.message; }
    };
  });
}

/* ------------------------------------------------------------------ */
/* 界面事件                                                            */
/* ------------------------------------------------------------------ */

let bound = false;
function bindUi() {
  if (bound) return;
  bound = true;

  $$('[data-act="toggle-sidebar"]').forEach((b) => {
    b.onclick = () => {
      $('#sidebar').classList.toggle('open');
      $('#mobileMask').classList.toggle('show', $('#sidebar').classList.contains('open'));
    };
  });
  $('#mobileMask').onclick = () => {
    $('#sidebar').classList.remove('open');
    $('#mobileMask').classList.remove('show');
  };

  window.addEventListener('resize', () => {
    const tab = activeTerm();
    if (tab) { try { tab.fit.fit(); } catch {} }
  });
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'k') { e.preventDefault(); $('#hostSearch').focus(); }
  });
  window.addEventListener('beforeunload', () => {
    for (const t of state.tabs.values()) { try { state.ws?.send(JSON.stringify({ t: 'term.close', sid: t.sid })); } catch {} }
  });
}

function startClock() {
  const tick = () => { const d = new Date(); $('#sbClock').textContent = d.toLocaleTimeString('zh-CN', { hour12: false }); };
  tick(); setInterval(tick, 1000);
  $('#sbDevice').textContent = state.deviceName;
}

function maybeShowPwaHint() {
  const isMobile = /Android|iPhone|iPad/.test(navigator.userAgent);
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (isMobile && !standalone && !localStorage.getItem('wt_pwa_hint')) {
    localStorage.setItem('wt_pwa_hint', '1');
    setTimeout(() => toast('提示：可把本页面「添加到主屏幕」，当作 App 使用'), 1200);
  }
}

/* PWA */
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}

/* 启动 */
let booted = false;
const bootOnce = () => { if (booted) return; booted = true; boot(); };
document.addEventListener('DOMContentLoaded', bootOnce);
if (document.readyState !== 'loading') bootOnce();
