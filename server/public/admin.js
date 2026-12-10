(() => {
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const state = {
    user: null,
    plans: [],
    users: [],
    codes: [],
    invites: [],
    detail: null,
    view: 'overview',
    tab: 'overview',
    authMode: 'login',
    codeResult: null
  };
  const viewMeta = {
    overview: ['概览', '服务端运行状态与用户概况'],
    users: ['用户管理', '账号、套餐、设备与同步数据'],
    user: ['用户详情', '设备、主机、快捷指令与兑换记录'],
    invites: ['邀请码', '管理用户注册所需的邀请码'],
    plans: ['套餐商城', '配置可兑换的套餐与额度'],
    codes: ['兑换码', '生成、作废与追踪套餐兑换码']
  };

  async function loadRelease() {
    try {
      const res = await fetch('/version.json', { cache: 'no-store' });
      const data = await res.json();
      const el = $('#authVersion');
      if (el) el.textContent = String(data.commit || 'dev');
    } catch {}
  }

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function fmtDate(v, fallback = '—') {
    if (!v) return fallback;
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) return fallback;
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }
  function fmtDay(v) {
    if (!v) return '—';
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) return '—';
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  function fromNow(v) {
    if (!v) return '—';
    const ms = Date.parse(v) - Date.now();
    if (Number.isNaN(ms)) return '—';
    if (ms <= 0) return '已到期';
    const d = Math.floor(ms / 864e5);
    if (d >= 1) return `${d} 天后`;
    return `${Math.max(1, Math.floor(ms / 36e5))} 小时后`;
  }
  function toast(msg, err = false) {
    const el = $('#toast');
    el.textContent = msg;
    el.className = 'toast' + (err ? ' err' : '');
    el.hidden = false;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { el.hidden = true; }, 2600);
  }
  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
      }
      toast('已复制');
    } catch { toast('复制失败，请手动选择复制', true); }
  }
  async function api(path, options = {}) {
    const res = await fetch(path, {
      credentials: 'same-origin',
      headers: options.body ? { 'Content-Type': 'application/json', ...(options.headers || {}) } : (options.headers || {}),
      ...options
    });
    let data = null;
    try { data = await res.json(); } catch {}
    if (!res.ok) {
      if (res.status === 401 && !options.noAuth) showAuth();
      const err = new Error((data && data.error) || `请求失败（${res.status}）`);
      err.status = res.status;
      throw err;
    }
    return data;
  }
  function badgePlan(name, raw, effective) {
    const isFree = (effective || raw) === 'free';
    const expired = effective === 'free' && raw !== 'free';
    return `<span class="badge ${expired ? 'amber' : isFree ? '' : 'green'}">${esc(name || raw)}${expired ? ' · 已到期' : ''}</span>`;
  }
  function statusBadge(disabled) {
    return disabled ? '<span class="badge red">已停用</span>' : '<span class="badge green">正常</span>';
  }
  function avatar(user) {
    const u = typeof user === 'string' ? { username: user } : (user || {});
    const name = String(u.username || '?');
    const src = String(u.avatar || '');
    if (/^data:image\/(?:png|jpe?g|webp);base64,/i.test(src)) {
      return `<span class="avatar has-img"><img src="${esc(src)}" alt="" draggable="false"></span>`;
    }
    return `<span class="avatar">${esc(name.slice(0, 1).toUpperCase())}</span>`;
  }
  function usageText(u) {
    return `主机 ${u.hosts} · 指令 ${u.snippets} · 包 ${u.packs}`;
  }
  function quotaText(v) { return Number(v) === 0 ? '不限' : String(v); }
  function downloadKey(h) {
    const blob = new Blob([h.privateKey || ''], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = ((h.name || h.host || 'host') + '.key').replace(/[^\w\u4e00-\u9fa5.-]+/g, '_');
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    toast('私钥已下载');
  }

  /* ---------------- 登录 / 初始化 ---------------- */
  function showAuth(mode = 'login') {
    state.authMode = mode;
    $('#appView').hidden = true;
    $('#authView').hidden = false;
    const setup = mode === 'setup';
    $('#authHint').textContent = setup ? '首次使用，请创建管理员账号' : '请输入管理员账号';
    $('#authSubmit').textContent = setup ? '创建管理员' : '登录';
    $('#authUser').value = '';
    $('#authPass').value = '';
    $('#authError').textContent = '';
    setTimeout(() => $('#authUser').focus(), 50);
  }
  $('#authForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = $('#authUser').value.trim();
    const password = $('#authPass').value;
    const btn = $('#authSubmit');
    btn.disabled = true;
    $('#authError').textContent = '';
    try {
      if (state.authMode === 'setup') {
        await api('/api/setup', { method: 'POST', body: JSON.stringify({ username, password }) });
        toast('管理员已创建');
      } else {
        await api('/api/login', { method: 'POST', body: JSON.stringify({ username, password }) });
      }
      await enterApp();
    } catch (err) {
      $('#authError').textContent = err.message;
    } finally { btn.disabled = false; }
  });

  async function enterApp() {
    const me = await api('/api/me');
    if (!me.user || !me.user.isAdmin) {
      await api('/api/logout', { method: 'POST' }).catch(() => {});
      showAuth();
      $('#authError').textContent = '该账号不是管理员';
      return;
    }
    state.user = me.user;
    $('#adminName').textContent = me.user.nickname || me.user.username;
    $('#authView').hidden = true;
    $('#appView').hidden = false;
    await Promise.all([loadPlans(), loadUsers()]);
    switchView('overview');
    checkHealth();
  }
  async function boot() {
    await loadRelease();
    try {
      const st = await api('/api/setup/status', { noAuth: true });
      if (st.needSetup) return showAuth('setup');
      try { await enterApp(); } catch (err) { if (err.status !== 401) showAuth(); }
    } catch { showAuth(); }
  }

  /* ---------------- 导航 ---------------- */
  function switchView(view) {
    state.view = view;
    $$('.view').forEach((el) => { el.hidden = true; });
    const target = $('#view-' + view);
    if (target) target.hidden = false;
    $$('.nav-item').forEach((el) => el.classList.toggle('active', el.dataset.nav === (view === 'user' ? 'users' : view)));
    const meta = viewMeta[view] || viewMeta.overview;
    $('#pageTitle').textContent = meta[0];
    $('#pageSub').textContent = meta[1];
    if (view === 'overview') loadOverview();
    if (view === 'users') renderUsers();
    if (view === 'plans') renderPlans();
    if (view === 'invites') { renderInvites(); loadInvites().catch((err) => toast(err.message, true)); }
    if (view === 'codes') { renderCodePlanOptions(); renderCodes(); loadCodes().catch((err) => toast(err.message, true)); }
  }
  $$('.nav-item').forEach((el) => el.addEventListener('click', () => switchView(el.dataset.nav)));
  $$('[data-go]').forEach((el) => el.addEventListener('click', () => switchView(el.dataset.go)));
  $('#refreshBtn').addEventListener('click', () => refreshCurrent());
  $('#logoutBtn').addEventListener('click', async () => {
    await api('/api/logout', { method: 'POST' }).catch(() => {});
    state.user = null;
    showAuth();
  });
  function refreshCurrent() {
    if (state.view === 'user' && state.detail) loadUser(state.detail.user.id);
    else switchView(state.view);
  }

  async function checkHealth() {
    try {
      await api('/api/health', { noAuth: true });
      $('#serverDot').className = 'on';
      $('#serverText').textContent = '服务运行中';
    } catch {
      $('#serverDot').className = 'err';
      $('#serverText').textContent = '连接异常';
    }
  }
  function updateClock() {
    const d = new Date();
    $('#clock').textContent = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }
  updateClock();
  setInterval(updateClock, 30000);

  /* ---------------- 概览 ---------------- */
  async function loadOverview() {
    try {
      const [ov, users] = await Promise.all([api('/api/admin/overview'), api('/api/admin/users')]);
      state.users = users;
      const cards = [
        ['用户总数', ov.users, `${ov.disabled} 个已停用`],
        ['付费套餐', ov.paid, `${ov.expiring7d} 个 7 天内到期`],
        ['在线设备', ov.onlineDevices, `${ov.availableCodes} 个可用兑换码`],
        ['近 30 天兑换', ov.redeemed30d, '套餐兑换次数']
      ];
      $('#statGrid').innerHTML = cards.map((c) => `<div class="stat-card"><div class="k">${c[0]}</div><div class="v">${c[1]}</div><div class="s">${c[2]}</div></div>`).join('');
      const recent = [...users].sort((a, b) => b.id - a.id).slice(0, 6);
      $('#recentUsers').innerHTML = recent.map((u) => `
        <div class="recent-row" data-uid="${u.id}">
          <div class="recent-user">${avatar(u)}<div><div class="uname">${esc(u.username)}</div><span class="usub">${esc(u.nickname || '未设置昵称')} · ID ${u.id}</span></div></div>
          <div>${badgePlan(u.planName, u.plan, u.effectivePlan)}</div>
          <div class="muted">${u.planExpiresAt ? esc(fromNow(u.planExpiresAt)) : '长期'}</div>
          <div>${statusBadge(u.disabled)}</div>
        </div>`).join('') || '<div class="empty">暂无用户</div>';
      $$('#recentUsers .recent-row').forEach((row) => row.addEventListener('click', () => openUser(Number(row.dataset.uid))));
    } catch (err) { toast(err.message, true); }
  }

  /* ---------------- 用户 ---------------- */
  async function loadUsers() {
    state.users = await api('/api/admin/users');
    if (state.view === 'users') renderUsers();
  }
  function renderUsers() {
    const q = $('#userSearch').value.trim().toLowerCase();
    const rows = state.users.filter((u) => !q || u.username.toLowerCase().includes(q) || (u.nickname || '').toLowerCase().includes(q));
    $('#userEmpty').hidden = rows.length > 0;
    $('#userRows').innerHTML = rows.map((u) => `
      <tr>
        <td><div class="recent-user">${avatar(u)}<div><div class="uname">${esc(u.username)}</div><span class="usub">${esc(u.nickname || '未设置昵称')} · ID ${u.id}</span></div></div></td>
        <td>${badgePlan(u.planName, u.plan, u.effectivePlan)}</td>
        <td class="muted">${u.planExpiresAt ? `${esc(fmtDay(u.planExpiresAt))}<br><small>${esc(fromNow(u.planExpiresAt))}</small>` : (u.plan === 'free' ? '长期 / Free' : '长期')}</td>
        <td class="num">${u.usage.devices} 台${u.onlineDevices ? ` · <span class="badge green">${u.onlineDevices} 在线</span>` : ''}</td>
        <td class="num">${u.usage.hosts} / ${u.usage.snippets}</td>
        <td>${statusBadge(u.disabled)}</td>
        <td class="actions"><button class="btn small" data-detail="${u.id}">详情</button></td>
      </tr>`).join('');
    $$('#userRows [data-detail]').forEach((b) => b.addEventListener('click', () => openUser(Number(b.dataset.detail))));
  }
  $('#userSearch').addEventListener('input', renderUsers);
  $('#addUserBtn').addEventListener('click', () => openAddUser());

  function openAddUser() {
    openModal({
      title: '新增用户',
      body: `<div class="modal-form-grid">
        <label class="span2">用户名<input id="newUsername" placeholder="2-32 位字母、数字或 _ . @ -" required></label>
        <label class="span2">初始密码<input id="newPassword" type="password" minlength="8" placeholder="至少 8 位" required></label>
        <p class="form-error span2" id="newUserError"></p>
      </div>`,
      submitText: '创建',
      onSubmit: async () => {
        const username = $('#newUsername').value.trim();
        const password = $('#newPassword').value;
        if (!/^[\w.@-]{2,32}$/.test(username)) throw new Error('用户名格式不正确');
        if (password.length < 8) throw new Error('密码至少 8 位');
        await api('/api/admin/users', { method: 'POST', body: JSON.stringify({ username, password }) });
        toast('用户已创建');
        await loadUsers();
        switchView('users');
      }
    });
  }

  async function openUser(id) {
    switchView('user');
    await loadUser(id);
  }
  $('#backUsers').addEventListener('click', () => { state.detail = null; switchView('users'); });

  async function loadUser(id) {
    try {
      const detail = await api(`/api/admin/users/${id}`);
      state.detail = detail;
      state.tab = 'overview';
      renderUserDetail();
    } catch (err) { toast(err.message, true); switchView('users'); }
  }
  function renderUserDetail() {
    const d = state.detail;
    if (!d) return;
    const u = d.user;
    $('#detailActions').innerHTML = `
      <button class="btn primary" id="adjustPlan">调整套餐</button>
      <button class="btn" id="toggleDisabled">${u.disabled ? '启用账号' : '停用账号'}</button>
      <button class="btn ghost" id="resetPassword">重置密码</button>`;
    $('#userDetail').innerHTML = `
      <div class="detail-hero">
        ${avatar(u)}
        <div><h2>${esc(u.username)}</h2><p>${esc(u.nickname || '未设置昵称')} · ID ${u.id} · ${esc(fmtDate(u.createdAt))} 创建</p></div>
        <div class="spacer"></div>
        <div>${badgePlan(u.planName, u.plan, u.effectivePlan)} ${statusBadge(u.disabled)}</div>
        <div class="muted">${u.planExpiresAt ? `到期 ${esc(fmtDay(u.planExpiresAt))}（${esc(fromNow(u.planExpiresAt))}）` : (u.plan === 'free' ? 'Free / 长期' : '长期')}</div>
      </div>
      <div class="detail-grid">
        <div class="mini-stat"><span>主机 / 额度</span><strong>${u.usage.hosts}<small class="muted"> / ${quotaText(u.maxHosts)}</small></strong></div>
        <div class="mini-stat"><span>设备 / 额度</span><strong>${u.usage.devices}<small class="muted"> / ${quotaText(u.maxDevices)}</small></strong></div>
        <div class="mini-stat"><span>快捷指令</span><strong>${u.usage.snippets}</strong></div>
        <div class="mini-stat"><span>最近同步</span><strong style="font-size:13px">${esc(d.syncUpdatedAt ? fmtDate(d.syncUpdatedAt) : '从未同步')}</strong></div>
      </div>
      <div class="tabs">
        ${tabBtn('overview', '概览')}
        ${tabBtn('devices', `设备 ${d.devices.length}`)}
        ${tabBtn('hosts', `主机 ${d.hosts.length}`)}
        ${tabBtn('snippets', `快捷指令 ${d.snippets.length}`)}
        ${tabBtn('redemptions', `兑换记录 ${d.redemptions.length}`)}
      </div>
      <div id="tabContent"></div>`;
    $$('#detailActions button').forEach((b) => b.addEventListener('click', () => {
      if (b.id === 'adjustPlan') openPlanAdjust();
      if (b.id === 'toggleDisabled') toggleDisabled();
      if (b.id === 'resetPassword') openResetPassword();
    }));
    $$('.tab').forEach((t) => t.addEventListener('click', () => { state.tab = t.dataset.tab; renderUserDetail(); }));
    renderTab();
  }
  function tabBtn(id, label) {
    return `<button class="tab ${state.tab === id ? 'active' : ''}" data-tab="${id}">${label}</button>`;
  }
  function renderTab() {
    const d = state.detail;
    if (!d) return;
    const box = $('#tabContent');
    if (state.tab === 'overview') {
      const u = d.user;
      box.innerHTML = `<div class="detail-section"><div class="panel-head"><h2>账号信息</h2></div><div class="detail-pad"><dl class="kv">
        <dt>用户 ID</dt><dd>${u.id}</dd>
        <dt>用户名</dt><dd>${esc(u.username)}</dd>
        <dt>昵称</dt><dd>${esc(u.nickname || '—')}</dd>
        <dt>邮箱</dt><dd>${esc(u.email || '—')}</dd>
        <dt>当前套餐</dt><dd>${esc(u.planName)}（${esc(u.effectivePlan)}）</dd>
        <dt>套餐到期</dt><dd>${u.planExpiresAt ? `${esc(fmtDate(u.planExpiresAt))} · ${esc(fromNow(u.planExpiresAt))}` : 'Free / 长期'}</dd>
        <dt>套餐来源</dt><dd>${u.planSource === 'redeem' ? '兑换码' : '管理员设置'}</dd>
        <dt>额度</dt><dd>${quotaText(u.maxHosts)} 台主机 · ${quotaText(u.maxDevices)} 台设备</dd>
        <dt>已用</dt><dd>${usageText(u.usage)}</dd>
        <dt>账号状态</dt><dd>${u.disabled ? '已停用（无法登录）' : '正常'}</dd>
        <dt>创建时间</dt><dd>${esc(fmtDate(u.createdAt))}</dd>
      </dl></div></div>`;
    }
    if (state.tab === 'devices') {
      box.innerHTML = `<div class="detail-section"><div class="panel-head"><h2>登录设备</h2><span class="muted">只能看到设备元信息，不含凭据</span></div>
        <div class="table-wrap"><table class="data-table dev-table" style="min-width:720px"><thead><tr><th>设备</th><th>平台</th><th>IP</th><th>最近在线</th><th>状态</th><th></th></tr></thead><tbody>
        ${d.devices.map((x) => `<tr><td><strong>${esc(x.name)}</strong><br><small class="muted">${esc(x.id)}</small></td><td>${esc(x.platform)}</td><td class="num">${esc(x.ip || '—')}</td><td class="muted">${esc(fmtDate(x.lastSeen))}</td><td>${x.online ? '<span class="badge green">在线</span>' : '<span class="badge">离线</span>'}</td><td class="actions"><button class="btn small danger" data-kick="${esc(x.id)}">踢下线</button></td></tr>`).join('') || '<tr><td colspan="6" class="empty">暂无设备</td></tr>'}
        </tbody></table></div></div>`;
      $$('[data-kick]').forEach((b) => b.addEventListener('click', () => kickDevice(b.dataset.kick)));
    }
    if (state.tab === 'hosts') {
      box.innerHTML = `<div class="detail-section"><div class="panel-head"><h2>主机清单</h2><span class="muted">管理员可查看主机凭据</span></div><div class="detail-pad">
        <div class="host-grid">${d.hosts.map((h) => `<div class="host-card" data-host-id="${esc(h.id)}">
          <h4>${esc(h.name || h.host)}</h4><div class="addr">${esc(h.username)}@${esc(h.host)}:${h.port}</div>
          <div class="meta"><span class="badge">${esc(h.group)}</span><span class="badge ${h.authType === 'key' ? 'blue' : ''}">${h.authType === 'key' ? '密钥' : h.authType === 'agent' ? 'Agent' : '密码'}</span>${h.hasPassword ? '<span class="badge amber">已存密码</span>' : ''}${h.hasPrivateKey ? '<span class="badge blue">已存私钥</span>' : ''}</div>
          ${h.hasPassword ? `<div class="secret-row"><span class="secret-label">密码</span><code class="secret-value" data-pass-value="${esc(h.id)}">••••••••</code><button class="copy-mini" data-pass-eye="${esc(h.id)}">显示</button><button class="copy-mini" data-pass-copy="${esc(h.id)}">复制</button></div>` : ''}
          ${h.hasPrivateKey ? `<div class="secret-row"><span class="secret-label">私钥</span><code class="secret-value">已保存</code><button class="copy-mini" data-key-view="${esc(h.id)}">查看</button><button class="copy-mini" data-key-download="${esc(h.id)}">下载</button></div>` : ''}
          ${h.note ? `<div class="note">${esc(h.note)}</div>` : ''}
        </div>`).join('') || '<div class="empty">该用户还没有同步主机</div>'}</div>
      </div></div>`;
      const hostById = (id) => d.hosts.find((h) => String(h.id) === String(id));
      $$('[data-pass-eye]').forEach((b) => b.addEventListener('click', () => {
        const h = hostById(b.dataset.passEye);
        if (!h) return;
        const val = $('[data-pass-value="' + CSS.escape(String(h.id)) + '"]', box);
        if (!val) return;
        const show = val.dataset.shown !== '1';
        val.textContent = show ? h.password : '••••••••';
        val.dataset.shown = show ? '1' : '0';
        b.textContent = show ? '隐藏' : '显示';
      }));
      $$('[data-pass-copy]').forEach((b) => b.addEventListener('click', () => {
        const h = hostById(b.dataset.passCopy);
        if (h && h.password) copyText(h.password);
      }));
      $$('[data-key-view]').forEach((b) => b.addEventListener('click', () => {
        const h = hostById(b.dataset.keyView); if (!h || !h.privateKey) return toast('该主机没有可查看的私钥', true);
        openModal({
          title: `私钥 · ${h.name || h.host}`,
          body: `<p class="muted" style="font-size:12px;margin:0 0 8px">仅管理员可见，请妥善保管。</p><textarea class="key-view" readonly>${esc(h.privateKey)}</textarea>`,
          submitText: '下载私钥',
          onSubmit: async () => downloadKey(h)
        });
      }));
      $$('[data-key-download]').forEach((b) => b.addEventListener('click', () => {
        const h = hostById(b.dataset.keyDownload); if (h && h.privateKey) downloadKey(h);
      }));
    }
    if (state.tab === 'snippets') {
      box.innerHTML = `<div class="detail-section"><div class="panel-head"><h2>快捷指令</h2><span class="muted">只读 · 来自用户同步快照</span></div>
        ${d.snippets.map((p) => `<div class="pack"><div class="pack-head"><div><strong>${esc(p.name)}</strong> <span class="muted">· ${p.commandCount} 条</span></div><span class="muted">${esc(fmtDate(p.updatedAt, ''))}</span></div>
          ${p.commands.map((c) => `<div class="cmd"><span class="cname">${esc(c.name || '未命名')}</span><code>${esc(c.text)}</code><button class="copy-mini" data-copy="${esc(c.text)}">复制</button></div>`).join('')}
        </div>`).join('') || '<div class="empty">该用户还没有同步快捷指令</div>'}
      </div>`;
      $$('[data-copy]').forEach((b) => b.addEventListener('click', () => copyText(b.dataset.copy)));
    }
    if (state.tab === 'redemptions') {
      const planName = (id) => (state.plans.find((p) => p.id === id) || {}).name || id;
      box.innerHTML = `<div class="detail-section"><div class="panel-head"><h2>兑换记录</h2></div><div class="table-wrap"><table class="data-table" style="min-width:700px"><thead><tr><th>兑换码</th><th>套餐</th><th>天数</th><th>兑换前</th><th>兑换后到期</th><th>时间</th></tr></thead><tbody>
        ${d.redemptions.map((r) => `<tr><td><code>${esc(r.code)}</code></td><td>${esc(planName(r.plan_id))}</td><td class="num">${r.days}</td><td class="muted">${esc(r.before_plan || '—')}</td><td>${esc(fmtDate(r.after_expires_at))}</td><td class="muted">${esc(fmtDate(r.created_at))}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">暂无兑换记录</td></tr>'}
      </tbody></table></div></div>`;
    }
  }

  function openPlanAdjust() {
    const u = state.detail.user;
    const planOptions = state.plans.map((p) => `<option value="${esc(p.id)}" ${u.plan === p.id ? 'selected' : ''}>${esc(p.name)}（${quotaText(p.maxHosts)} 主机 / ${quotaText(p.maxDevices)} 设备）</option>`).join('');
    openModal({
      title: `调整套餐 · ${u.username}`,
      body: `<div class="modal-form-grid">
        <label>套餐<select id="adjustPlanId">${planOptions}<option value="custom" ${u.plan === 'custom' ? 'selected' : ''}>自定义额度</option></select></label>
        <label>设置天数（从今天起，0 = 长期）<input id="adjustDays" type="number" min="0" max="3650" value="${u.planExpiresAt ? Math.max(1, Math.ceil((Date.parse(u.planExpiresAt) - Date.now()) / 864e5)) : 30}"></label>
        <label class="span2" id="customQuotaWrap" hidden>自定义额度：主机 <input id="customHosts" type="number" min="0" value="${u.maxHosts}" style="width:110px;display:inline-block"> 台 · 设备 <input id="customDevices" type="number" min="0" value="${u.maxDevices}" style="width:90px;display:inline-block"> 台</label>
        <p class="muted span2" style="font-size:12px;margin-top:-4px">额度填 0 = 不限，可填 1000、10000 等任意非负整数。</p>
        <p class="form-error span2" id="adjustError"></p>
        <p class="muted span2" style="font-size:12px">提示：调整套餐会立即覆盖当前额度；如需在原到期时间上续期，请使用兑换码或在用户详情外单独续期。</p>
      </div>`,
      submitText: '保存套餐',
      onSubmit: async () => {
        const plan = $('#adjustPlanId').value;
        const body = { plan };
        if (plan === 'custom') {
          body.maxHosts = Number($('#customHosts').value);
          body.maxDevices = Number($('#customDevices').value);
        } else {
          body.days = Number($('#adjustDays').value) || 0;
        }
        await api(`/api/admin/users/${u.id}`, { method: 'PATCH', body: JSON.stringify(body) });
        toast('套餐已更新');
        await loadUser(u.id);
        await loadUsers();
      }
    });
    const sel = $('#adjustPlanId');
    const update = () => { $('#customQuotaWrap').hidden = sel.value !== 'custom'; };
    sel.addEventListener('change', update); update();
  }

  async function toggleDisabled() {
    const u = state.detail.user;
    const next = !u.disabled;
    if (!confirm(next ? `确定停用 ${u.username}？该用户会立即退出登录。` : `确定启用 ${u.username}？`)) return;
    try {
      await api(`/api/admin/users/${u.id}`, { method: 'PATCH', body: JSON.stringify({ disabled: next }) });
      toast(next ? '账号已停用' : '账号已启用');
      await loadUser(u.id); await loadUsers();
    } catch (err) { toast(err.message, true); }
  }
  function openResetPassword() {
    const u = state.detail.user;
    openModal({
      title: `重置密码 · ${u.username}`,
      body: `<label>新密码<input id="resetPass" type="password" minlength="8" placeholder="至少 8 位" required></label><p class="form-error" id="resetError"></p>`,
      submitText: '重置密码',
      onSubmit: async () => {
        const password = $('#resetPass').value;
        if (password.length < 8) throw new Error('密码至少 8 位');
        await api(`/api/admin/users/${u.id}/password`, { method: 'POST', body: JSON.stringify({ password }) });
        toast('密码已重置，旧会话已失效');
      }
    });
  }
  async function kickDevice(deviceId) {
    const u = state.detail.user;
    if (!confirm('确定移除该设备？该设备会立即下线，需要重新登录。')) return;
    try {
      await api(`/api/admin/users/${u.id}/devices/${encodeURIComponent(deviceId)}`, { method: 'DELETE' });
      toast('设备已移除');
      await loadUser(u.id); await loadUsers();
    } catch (err) { toast(err.message, true); }
  }

  /* ---------------- 套餐 ---------------- */
  async function loadPlans() {
    state.plans = await api('/api/admin/plans');
    if (state.view === 'plans') renderPlans();
  }
  function renderPlans() {
    $('#planGrid').innerHTML = state.plans.map((p) => `<div class="plan-card ${p.active ? '' : 'off'}">
      <div class="top"><div><h3>${esc(p.name)}</h3><div class="id">${esc(p.id)}</div></div><span class="badge ${p.active ? 'green' : 'red'}">${p.active ? '上架' : '下架'}</span></div>
      <div class="desc">${esc(p.description || '暂无描述')}</div>
      <div class="plan-quota"><div><strong>${quotaText(p.maxHosts)}</strong>主机额度</div><div><strong>${quotaText(p.maxDevices)}</strong>设备额度</div></div>
      <div class="muted" style="font-size:12px">${esc(p.features || '—')}</div>
      <div class="foot"><span class="price">${p.priceCents ? '¥' + (p.priceCents / 100).toFixed(2) : '仅兑换码'} <small>${p.days ? `· ${p.days} 天` : '· 长期'}</small></span><button class="btn small" data-plan="${esc(p.id)}">编辑</button></div>
    </div>`).join('') || '<div class="empty">暂无套餐</div>';
    $$('#planGrid [data-plan]').forEach((b) => b.addEventListener('click', () => openPlanModal(b.dataset.plan)));
  }
  $('#addPlanBtn').addEventListener('click', () => openPlanModal(''));
  function openPlanModal(id) {
    const p = state.plans.find((x) => x.id === id) || { id: '', name: '', description: '', days: 30, maxHosts: 50, maxDevices: 5, priceCents: 0, features: '', active: true, sort: state.plans.length };
    openModal({
      title: id ? `编辑套餐 · ${p.name}` : '新建套餐',
      body: `<div class="modal-form-grid">
        <label>套餐标识<input id="planId" value="${esc(p.id)}" ${id ? 'disabled' : ''} placeholder="pro / team / vip" required></label>
        <label>套餐名称<input id="planName" value="${esc(p.name)}" placeholder="Pro 专业版" required></label>
        <label>有效天数<input id="planDays" type="number" min="0" max="3650" value="${p.days}"></label>
        <label>排序<input id="planSort" type="number" value="${p.sort || 0}"></label>
        <label>主机额度<input id="planHosts" type="number" min="0" value="${p.maxHosts}" placeholder="0 = 不限"></label>
        <label>设备额度<input id="planDevices" type="number" min="0" value="${p.maxDevices}" placeholder="0 = 不限"></label>
        <p class="muted span2" style="font-size:12px;margin-top:-4px">额度填 0 = 不限；可填 1000、10000 等任意非负整数。</p>
        <label>价格（元）<input id="planPrice" type="number" min="0" step="0.01" value="${(p.priceCents / 100).toFixed(2)}"></label>
        <label>状态<select id="planActive"><option value="1" ${p.active ? 'selected' : ''}>上架</option><option value="0" ${!p.active ? 'selected' : ''}>下架</option></select></label>
        <label class="span2">描述<input id="planDesc" value="${esc(p.description)}" maxlength="200"></label>
        <label class="span2">特色说明<input id="planFeatures" value="${esc(p.features)}" maxlength="200" placeholder="50 台主机 · 5 台设备"></label>
        <p class="form-error span2" id="planError"></p>
      </div>`,
      submitText: id ? '保存' : '创建',
      onSubmit: async () => {
        const body = {
          name: $('#planName').value.trim(),
          days: Number($('#planDays').value) || 0,
          maxHosts: Number($('#planHosts').value),
          maxDevices: Number($('#planDevices').value),
          priceCents: Math.round((Number($('#planPrice').value) || 0) * 100),
          description: $('#planDesc').value,
          features: $('#planFeatures').value,
          active: $('#planActive').value === '1',
          sort: Number($('#planSort').value) || 0
        };
        if (!body.name) throw new Error('请填写套餐名称');
        if (id) await api(`/api/admin/plans/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) });
        else {
          body.id = $('#planId').value.trim().toLowerCase();
          if (!/^[a-z0-9_-]{2,24}$/.test(body.id)) throw new Error('标识需 2-24 位小写字母、数字、_ 或 -');
          await api('/api/admin/plans', { method: 'POST', body: JSON.stringify(body) });
        }
        toast(id ? '套餐已保存' : '套餐已创建');
        await loadPlans();
        await loadUsers();
      }
    });
  }

  /* ---------------- 邀请码 ---------------- */
  async function loadInvites() {
    state.invites = await api('/api/invites');
    if (state.view === 'invites') renderInvites();
  }
  function inviteStatus(c) {
    if (c.revoked) return ['已删除', 'red'];
    if (c.used >= c.max_uses) return ['已用完', ''];
    if (c.expires_at && Date.parse(c.expires_at) <= Date.now()) return ['已过期', 'amber'];
    return ['可使用', 'green'];
  }
  function renderInvites() {
    const q = $('#inviteSearch').value.trim().toUpperCase();
    const rows = state.invites.filter((c) => !q || c.code.includes(q) || (c.note || '').toUpperCase().includes(q));
    $('#inviteEmpty').hidden = rows.length > 0;
    $('#inviteRows').innerHTML = rows.map((c) => {
      const [label, cls] = inviteStatus(c);
      return `<tr>
        <td><code>${esc(c.code)}</code> <button class="copy-mini" data-inv-copy="${esc(c.code)}">复制</button></td>
        <td class="num">${c.used} / ${c.max_uses}</td>
        <td class="muted">${esc(fmtDay(c.expires_at))}</td>
        <td class="muted">${esc(c.note || '—')}</td>
        <td><span class="badge ${cls}">${label}</span></td>
        <td class="actions">${!c.revoked ? `<button class="btn small danger" data-inv-del="${esc(c.code)}">删除</button>` : ''}</td>
      </tr>`;
    }).join('') || '<tr><td colspan="6" class="empty">暂无邀请码</td></tr>';
    $$('#inviteRows [data-inv-copy]').forEach((b) => b.addEventListener('click', () => copyText(b.dataset.invCopy)));
    $$('#inviteRows [data-inv-del]').forEach((b) => b.addEventListener('click', () => deleteInvite(b.dataset.invDel)));
  }
  async function deleteInvite(code) {
    if (!confirm(`确定删除邀请码 ${code}？删除后无法再用于注册。`)) return;
    try {
      await api(`/api/invites/${encodeURIComponent(code)}`, { method: 'DELETE' });
      state.invites = state.invites.filter((c) => c.code !== code);
      renderInvites();
      toast('邀请码已删除');
    } catch (err) { toast(err.message, true); }
  }
  $('#inviteSearch').addEventListener('input', () => { if (state.view === 'invites') renderInvites(); });
  $('#inviteForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = {
      count: Number($('#inviteCount').value) || 1,
      maxUses: Number($('#inviteUses').value) || 1,
      days: Number($('#inviteDays').value) || 30,
      note: $('#inviteNote').value
    };
    try {
      const r = await api('/api/invites', { method: 'POST', body: JSON.stringify(body) });
      $('#inviteResult').hidden = false;
      $('#inviteResult').innerHTML = `<strong>已生成 ${r.codes.length} 个邀请码</strong><div class="list">${r.codes.map((c) => `<span class="code-chip">${esc(c)}</span>`).join('')}</div><div class="muted">有效至 ${esc(fmtDay(r.expiresAt))}</div><div style="margin-top:10px"><button class="btn small" id="copyInvites">复制全部</button></div>`;
      $('#copyInvites').addEventListener('click', () => copyText(r.codes.join('\n')));
      toast('邀请码已生成');
      await loadInvites();
    } catch (err) { toast(err.message, true); }
  });

  /* ---------------- 兑换码 ---------------- */
  async function loadCodes() {
    state.codes = await api('/api/admin/codes');
    if (state.view === 'codes') renderCodes();
  }
  function renderCodePlanOptions() {
    const sel = $('#codePlan');
    const current = sel.value;
    sel.innerHTML = state.plans.filter((p) => p.id !== 'free' && p.active).map((p) => `<option value="${esc(p.id)}">${esc(p.name)}（${p.days || '长期'} 天）</option>`).join('');
    if (current && state.plans.some((p) => p.id === current)) sel.value = current;
  }
  function codeStatus(c) {
    if (c.revoked) return ['已作废', 'red'];
    if (c.used >= c.max_uses) return ['已用完', ''];
    if (c.expires_at && Date.parse(c.expires_at) <= Date.now()) return ['已过期', 'amber'];
    return ['可使用', 'green'];
  }
  function renderCodes() {
    const q = $('#codeSearch').value.trim().toUpperCase();
    const rows = state.codes.filter((c) => !q || c.code.includes(q) || (c.batch || '').toUpperCase().includes(q) || (c.note || '').toUpperCase().includes(q));
    $('#codeRows').innerHTML = rows.map((c) => {
      const [label, cls] = codeStatus(c);
      return `<tr>
        <td><code>${esc(c.code)}</code> <button class="copy-mini" data-copy="${esc(c.code)}">复制</button></td>
        <td>${esc(c.plan_name || c.plan_id)}</td>
        <td class="num">${c.days} 天</td>
        <td class="num">${c.used} / ${c.max_uses}</td>
        <td class="muted">${esc(fmtDay(c.expires_at))}</td>
        <td class="muted">${esc(c.batch || '—')}${c.note ? `<br><small>${esc(c.note)}</small>` : ''}</td>
        <td><span class="badge ${cls}">${label}</span></td>
        <td class="actions">${label === '可使用' ? `<button class="btn small danger" data-revoke="${esc(c.code)}">作废</button>` : ''}</td>
      </tr>`;
    }).join('') || '<tr><td colspan="8" class="empty">暂无兑换码</td></tr>';
    $$('#codeRows [data-copy]').forEach((b) => b.addEventListener('click', () => copyText(b.dataset.copy)));
    $$('#codeRows [data-revoke]').forEach((b) => b.addEventListener('click', () => revokeCode(b.dataset.revoke)));
  }
  async function revokeCode(code) {
    if (!confirm(`确定作废 ${code}？作废后无法再兑换。`)) return;
    try {
      await api(`/api/admin/codes/${encodeURIComponent(code)}`, { method: 'DELETE' });
      toast('兑换码已作废');
      await loadCodes();
    } catch (err) { toast(err.message, true); }
  }
  $('#codeSearch').addEventListener('input', () => { if (state.view === 'codes') renderCodes(); });
  $('#codeForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = {
      planId: $('#codePlan').value,
      count: Number($('#codeCount').value) || 1,
      days: Number($('#codeDays').value) || 30,
      maxUses: Number($('#codeUses').value) || 1,
      validDays: Number($('#codeValid').value) || 365,
      note: $('#codeNote').value
    };
    try {
      const r = await api('/api/admin/codes', { method: 'POST', body: JSON.stringify(body) });
      state.codeResult = r;
      $('#codeResult').hidden = false;
      $('#codeResult').innerHTML = `<strong>已生成 ${r.codes.length} 个兑换码</strong><div class="list">${r.codes.map((c) => `<span class="code-chip">${esc(c)}</span>`).join('')}</div><div class="muted">${esc(r.plan.name)} · ${r.days} 天 / 次 · 有效至 ${esc(fmtDay(r.expiresAt))} · 批次 ${esc(r.batch)}</div><div style="margin-top:10px"><button class="btn small" id="copyCodes">复制全部</button></div>`;
      $('#copyCodes').addEventListener('click', () => copyText(r.codes.join('\n')));
      toast('兑换码已生成');
      await loadCodes();
    } catch (err) { toast(err.message, true); }
  });

  /* ---------------- 弹窗 ---------------- */
  let modalSubmitHandler = null;
  function openModal({ title, body, submitText = '保存', onSubmit }) {
    $('#modalTitle').textContent = title;
    $('#modalBody').innerHTML = body;
    $('#modalSubmit').textContent = submitText;
    $('#modalSubmit').disabled = false;
    $('#modalFoot').hidden = false;
    modalSubmitHandler = onSubmit;
    $('#modal').hidden = false;
    setTimeout(() => { const first = $('#modalBody input:not([disabled]), #modalBody select:not([disabled])'); if (first) first.focus(); }, 40);
  }
  function closeModal() {
    $('#modal').hidden = true;
    modalSubmitHandler = null;
    $('#modalBody').innerHTML = '';
  }
  $$('[data-close]').forEach((el) => el.addEventListener('click', closeModal));
  $('#modalForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!modalSubmitHandler) return closeModal();
    const btn = $('#modalSubmit');
    btn.disabled = true;
    try { await modalSubmitHandler(); closeModal(); }
    catch (err) { toast(err.message, true); btn.disabled = false; }
  });

  boot();
})();
