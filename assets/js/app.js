/* ============================================================
   app.js — 导航渲染 / 路由 / 全局交互
   ============================================================ */

const NAV_STATE = { open: {} };

function buildNav() {
  const nav = $('#nav');
  clear(nav);
  const route = currentRoute();

  NAV.forEach((group) => {
    const visible = group.items.filter((item) => canAccess(item.id));
    if (!visible.length) return;            // 整组无权限则不渲染，避免出现空标题
    const isOpen = NAV_STATE.open[group.id] !== false;
    const items = el('div', { class: 'nav-items' });

    visible.forEach((item) => {
      const a = el('a', { class: 'nav-item', href: '#/' + item.id }, item.label);
      if (item.id === route) a.setAttribute('aria-current', 'page');
      if (item.doc && canDoc(item.doc)) {
        const n = DB.docs.filter((d) => d.type === item.doc && d.status === 'draft').length;
        if (n) a.append(el('span', { class: 'count' }, String(n)));
      }
      items.append(a);
    });

    const head = el('button', { class: 'nav-head', type: 'button', 'aria-expanded': String(isOpen) },
      el('span', {}, group.label),
      el('span', { class: 'chev', html: '<svg viewBox="0 0 12 12" width="9" height="9" aria-hidden="true"><path d="M2.5 4.5L6 8l3.5-3.5" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>' })
    );
    head.addEventListener('click', () => {
      NAV_STATE.open[group.id] = !isOpen;
      wrap.dataset.open = String(!isOpen);
      head.setAttribute('aria-expanded', String(!isOpen));
    });

    const wrap = el('div', { class: 'nav-group', dataset: { open: String(isOpen) } }, head, items);
    nav.append(wrap);
  });
}

function currentRoute() {
  const raw = (location.hash || '').replace(/^#\/?/, '').split('?')[0];
  return ROUTES[raw] ? raw : 'dashboard';
}

function navigate(route) {
  if (!ROUTES[route]) route = 'dashboard';
  if (currentRoute() === route) render();
  else location.hash = '#/' + route;
}

function crumbFor(group, title) {
  const box = $('#crumb');
  clear(box);
  box.append(el('span', {}, '云贸通'), el('span', { class: 'sep' }, '/'));
  if (group) box.append(el('span', {}, group), el('span', { class: 'sep' }, '/'));
  box.append(el('strong', {}, title));
}

/** 无权限页面：说明谁能看，并给出可去的页面，不留白屏 */
function deniedPage(route) {
  const need = ROUTE_CAP[route];
  const who = rolesFor(route).map((r) => ROLE_LABEL[r] || r).join('、');
  const wrap = el('div');
  wrap.append(pageHead({ title: '无权访问', sub: '当前账号看不到这个页面' }));
  wrap.append(card({
    body: el('div', { class: 'empty', style: { padding: '36px 0' } },
      el('strong', {}, '「' + (ROLE_LABEL[activeRole()] || activeRole()) + '」账号不能查看这个页面'),
      el('span', {}, need === 'finance.view' ? '财务数据只对管理员和财务开放。' : '这个页面只对管理员开放。'),
      el('span', { class: 'text-ink3' }, '可访问角色：' + who),
      el('div', { class: 'row', style: { marginTop: '14px', justifyContent: 'center' } },
        el('a', { class: 'btn btn-primary btn-sm', href: '#/' + firstAllowedRoute() }, '回到' + routeLabel(firstAllowedRoute()))
      )),
  }));
  return { title: '无权访问', group: '', node: wrap };
}

function render() {
  if (!DB) return;
  const route = currentRoute();
  const page = canAccess(route) ? ROUTES[route]() : deniedPage(route);
  const view = $('#view');
  clear(view);
  view.append(page.node);

  crumbFor(page.group, page.title);
  document.title = `${page.title} · 云贸通 ERP`;
  buildNav();

  // 恢复搜索框焦点，避免输入中断
  if (window.__pendingFocus) {
    const { id, pos } = window.__pendingFocus;
    window.__pendingFocus = null;
    const input = document.getElementById(id);
    if (input) {
      input.focus();
      const p = pos === null || pos === undefined ? input.value.length : pos;
      try { input.setSelectionRange(p, p); } catch (e) { /* number 类型不支持 */ }
    }
  } else {
    window.scrollTo({ top: 0, behavior: 'instant' in window ? 'instant' : 'auto' });
  }

  document.getElementById('app').dataset.nav = 'closed';
  $('#navToggle').setAttribute('aria-expanded', 'false');
}

window.__rerender = render;

/* ---------------- 事件绑定 ---------------- */

function bindShell() {
  window.addEventListener('hashchange', render);

  $('#navToggle').addEventListener('click', () => {
    const app = document.getElementById('app');
    const open = app.dataset.nav === 'open';
    app.dataset.nav = open ? 'closed' : 'open';
    $('#navToggle').setAttribute('aria-expanded', String(!open));
  });

  const search = $('#globalSearch');
  search.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    window.__searchQuery = search.value;
    location.hash = '#/search';
    if (currentRoute() === 'search') render();
  });

  $('#btnReset').addEventListener('click', () => {
    if (!MEMBER || MEMBER.role !== 'admin') { toast('只有管理员可以重建账套', 'err'); return; }
    confirmDialog('将清空云端全部单据、基础资料与收付款，重新生成 6 个月演示账套。此操作会覆盖现有真实数据，且不可撤销。确认继续？', { title: '重建演示账套', danger: true, okLabel: '确认重建' })
      .then(async (ok) => {
        if (!ok) return;
        try {
          await clearAllData();
          await seedDemoData();
          toast('演示账套已重建', 'ok');
          render();
        } catch (e) { toast(e.message, 'err'); }
      });
  });

  // 弹窗关闭：点遮罩 / ESC 都走统一收尾
  const dlg = $('#dialog');
  dlg.addEventListener('close', () => { if (dialogResolver) { const r = dialogResolver; dialogResolver = null; r(null); } });
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) closeDialog(null);
    if (e.target.closest('[data-close]')) closeDialog(null);
  });
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); closeDialog(null); });

  // 全局快捷键：/ 聚焦搜索
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) {
      e.preventDefault();
      $('#globalSearch').focus();
    }
    if (e.key === 'Escape' && document.getElementById('app').dataset.nav === 'open') {
      document.getElementById('app').dataset.nav = 'closed';
    }
  });
}

/* ---------------- 登录 / 初始化 / 启动 ---------------- */

function showAuth(msg) {
  document.getElementById('app').hidden = true;
  $('#auth').hidden = false;
  $('#setup').hidden = true;
  const pend = $('#pending');
  if (pend) pend.hidden = true;
  const box = $('#authError');
  box.textContent = msg || '';
  box.hidden = !msg;
}

function showSetup() {
  document.getElementById('app').hidden = true;
  $('#auth').hidden = true;
  $('#setup').hidden = false;
  const pend = $('#pending');
  if (pend) pend.hidden = true;
}

function showApp() {
  $('#auth').hidden = true;
  $('#setup').hidden = true;
  const pend = $('#pending');
  if (pend) pend.hidden = true;
  document.getElementById('app').hidden = false;
}

/** 已通过验证但还没被管理员放行：不加载任何数据 */
function showPending() {
  document.getElementById('app').hidden = true;
  $('#auth').hidden = true;
  $('#setup').hidden = true;
  const box = $('#pending');
  if (!box) return;
  box.hidden = false;
  const u = (SESSION && SESSION.user) || {};
  $('#pendingPhone').textContent = u.phone || u.phoneNumber || sessionName();
  const refreshBtn = $('#btnPendingRefresh');
  if (refreshBtn && !refreshBtn.dataset.bound) {
    refreshBtn.dataset.bound = '1';
    refreshBtn.addEventListener('click', async () => {
      refreshBtn.disabled = true;
      try {
        await enterApp(true);
        if (isPending()) toast('管理员还没有放行，请稍后再试', 'err');
        else toast('管理员已放行，欢迎使用', 'ok');
      } catch (e) { toast(e.message, 'err'); }
      finally { refreshBtn.disabled = false; }
    });
    $('#btnPendingOut').addEventListener('click', async () => {
      await forceLogout('已退出登录');
    });
  }
}

function sessionName() {
  const u = (SESSION && SESSION.user) || {};
  return u.name || u.email || '未命名成员';
}

/* ---------------- 本机会话策略 ----------------
   登录态默认由 SDK 记在浏览器里，好处是刷新不用重登，
   坏处是共用电脑上换个人打开就能直接用。这里按设备给策略：
   每次打开都登录 / 空闲多久自动退出 / 一直保持。
   -------------------------------------------------- */
const SESSION_MODE_KEY = 'erp_session_mode';
const SESSION_MODE_DEFAULT = '30';
const LAST_ACTIVE_KEY = 'erp_last_active';

const SESSION_MODES = [
  { v: '-1', label: '每次打开都重新登录（共用电脑推荐）' },
  { v: '15', label: '空闲 15 分钟自动退出' },
  { v: '30', label: '空闲 30 分钟自动退出' },
  { v: '60', label: '空闲 1 小时自动退出' },
  { v: '480', label: '空闲 8 小时自动退出' },
  { v: '0', label: '不自动退出，一直保持登录' },
];

function sessionMode() {
  let v = null;
  try { v = localStorage.getItem(SESSION_MODE_KEY); } catch (e) { v = null; }
  if (v === null) return SESSION_MODE_DEFAULT;
  return SESSION_MODES.some((m) => m.v === v) ? v : SESSION_MODE_DEFAULT;
}

function setSessionMode(v) {
  try { localStorage.setItem(SESSION_MODE_KEY, String(v)); } catch (e) { /* 隐私模式下忽略 */ }
  touchActive();
}

function sessionIdleMs() {
  const min = Number(sessionMode());
  return min > 0 ? min * 60000 : 0;
}

function lastActiveAt() {
  try { return Number(localStorage.getItem(LAST_ACTIVE_KEY)) || 0; } catch (e) { return 0; }
}

function touchActive() {
  try { localStorage.setItem(LAST_ACTIVE_KEY, String(Date.now())); } catch (e) { /* ignore */ }
}

/** 打开页面时先判断：当前策略下这个登录态还算不算数 */
function sessionExpiryReason() {
  const mode = sessionMode();
  if (mode === '-1') return '这台设备设置为「每次打开都重新登录」，请重新登录';
  const ms = sessionIdleMs();
  if (!ms) return null;
  const last = lastActiveAt();
  if (!last) return null;   // 刚升级到带策略的版本，本机还没有记录，先放过这一次
  if (Date.now() - last <= ms) return null;
  return '离开超过 ' + Math.round(ms / 60000) + ' 分钟，已自动退出登录';
}

/** 清掉登录态与本机账套副本 */
async function clearLocalSession() {
  try { await signOut(); } catch (e) { /* ignore */ }
  DB = null;
  MEMBER = null;
  if (typeof dropSnapshot === 'function') {
    // 删 IndexedDB 偶尔会卡住（首次加载尤其明显），最多等 600ms，不能把退出流程堵死
    try {
      await Promise.race([
        Promise.resolve().then(() => dropSnapshot()),
        new Promise((r) => setTimeout(r, 600)),
      ]);
    } catch (e) { /* ignore */ }
  }
}

/** 运行中被判定超时：清干净再整页重来，避免内存里留着上一个人的账 */
async function forceLogout(msg) {
  await clearLocalSession();
  try { sessionStorage.setItem('erp_auth_notice', msg || ''); } catch (e) { /* ignore */ }
  location.hash = '';
  location.reload();
}

function initIdleGuard() {
  ['pointerdown', 'keydown', 'touchstart', 'wheel', 'scroll'].forEach((ev) => {
    document.addEventListener(ev, touchActive, { passive: true, capture: true });
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') touchActive();
  });

  setInterval(() => {
    if (!SESSION || !MEMBER || MEMBER.active === false) return;
    const ms = sessionIdleMs();
    if (!ms) return;
    const last = lastActiveAt();
    if (!last || Date.now() - last <= ms) return;
    forceLogout('长时间没有操作，已自动退出登录');
  }, 30000);
}

function renderUserChip() {
  const name = (MEMBER && MEMBER.name) || sessionName();
  $('#userName').textContent = name;
  const roleText = ROLE_LABEL[activeRole()] || activeRole();
  $('#userRole').textContent = inPreview() ? '预览 · ' + roleText : (MEMBER ? roleText : '—');
  $('#userAvatar').textContent = String(name).slice(-1) || '员';
  $('#syncState').textContent = '云端账套 · ' + name;
  const resetBtn = $('#btnReset');
  if (resetBtn) resetBtn.hidden = !can('admin');
  renderPreviewBar();
}

/** 预览态必须在界面上一直可见，否则管理员会误以为权限真的变了 */
function renderPreviewBar() {
  const bar = $('#previewBar');
  if (!bar) return;
  bar.hidden = !inPreview();
  if (!inPreview()) return;
  $('#previewRoleName').textContent = ROLE_LABEL[activeRole()] || activeRole();
}

function bindAuthUI() {
  const phoneErr = $('#phoneErr');
  const errBox = $('#authError');
  const showErr = (m) => { errBox.textContent = m || ''; errBox.hidden = !m; };

  $('#phoneInput').addEventListener('input', () => { phoneErr.hidden = true; showErr(''); });

  $('#btnSendCode').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const phone = $('#phoneInput').value.trim();
    if (!/^1\d{10}$/.test(phone)) {
      phoneErr.textContent = '请输入正确的 11 位手机号';
      phoneErr.hidden = false;
      return;
    }
    btn.disabled = true;
    btn.textContent = '发送中…';
    try {
      await sendPhoneCode(phone);
      showErr('');
      let s = 60;
      btn.textContent = s + ' 秒后重发';
      const timer = setInterval(() => {
        s -= 1;
        if (s <= 0) {
          clearInterval(timer);
          btn.disabled = false;
          btn.textContent = '获取验证码';
        } else {
          btn.textContent = s + ' 秒后重发';
        }
      }, 1000);
    } catch (err) {
      showErr(err.message);
      btn.disabled = false;
      btn.textContent = '获取验证码';
    }
  });

  $('#phoneForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const phone = $('#phoneInput').value.trim();
    const code = $('#codeInput').value.trim();
    if (!/^1\d{10}$/.test(phone)) { showErr('请输入正确的 11 位手机号'); return; }
    if (!code) { showErr('请填写验证码'); return; }
    const btn = $('#btnLogin');
    btn.disabled = true;
    btn.textContent = '登录中…';
    try {
      await submitPhoneCode(phone, code);
      await enterApp();
    } catch (err) {
      showErr(err.message);
      btn.disabled = false;
      btn.textContent = '登录 / 注册';
    }
  });

  $('#btnSeed').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = '正在写入账套…';
    try {
      await seedDemoData();
      toast('演示账套已生成', 'ok');
      await enterApp(true);
    } catch (err) {
      toast(err.message, 'err');
      btn.disabled = false;
      btn.textContent = '生成演示账套（约 90 张单据）';
    }
  });

  $('#btnStartBlank').addEventListener('click', () => enterApp(true));
  $('#userMenu').addEventListener('click', showAccountDialog);
}

async function showAccountDialog() {
  const body = el('div');
  body.append(el('div', { class: 'acct' },
    el('div', { class: 'acct-row' }, el('span', {}, '当前账号'), el('strong', {}, sessionName())),
    el('div', { class: 'acct-row' }, el('span', {}, '权限角色'), el('strong', {}, ROLE_LABEL[activeRole()] || activeRole())),
    el('div', { class: 'acct-row' }, el('span', {}, '公司账套'), el('strong', {}, DB.meta.company)),
    el('div', { class: 'acct-row' }, el('span', {}, '数据位置'), el('strong', {}, '云端（多设备同步）'))
  ));

  /* 本机登录方式：每台设备各自设，共用电脑和私人手机诉求不一样 */
  const modeSel = el('select', { class: 'select', style: { maxWidth: '250px' }, 'aria-label': '本机登录方式' });
  SESSION_MODES.forEach((m) => modeSel.append(el('option', { value: m.v, selected: sessionMode() === m.v ? true : null }, m.label)));
  modeSel.addEventListener('change', () => {
    setSessionMode(modeSel.value);
    toast('这台设备的登录方式已更新', 'ok');
  });
  body.append(el('div', { class: 'acct mt-2' },
    el('div', { class: 'acct-row' }, el('span', {}, '本机登录方式'), modeSel)
  ));
  body.append(el('p', { class: 'field-hint' },
    '只影响这台设备 / 这个浏览器。共用电脑建议选「每次打开都重新登录」；个人手机可以选「不自动退出」。退出登录会一并清掉本机的账套缓存。'));

  if (activeRole() === 'viewer') {
    body.append(el('p', { class: 'field-hint mt-2' }, '当前为只读权限，可查看单据与库存，不能录入。请让管理员在「系统设置 → 成员权限」里调整。'));
  }

  // 管理员：以其他角色视角预览界面（只影响界面，不改变真实权限）
  if (MEMBER && MEMBER.role === 'admin') {
    body.append(el('div', { class: 'preview-pick' },
      el('label', { for: 'previewRole' }, '角色视角预览'),
      el('div', { class: 'row', style: { gap: '8px' } },
        (() => {
          const sel = el('select', { class: 'select', id: 'previewRole', style: { flex: '1' } });
          sel.append(el('option', { value: '' }, '关闭预览（管理员）'));
          Object.entries(ROLE_LABEL).forEach(([v, label]) => {
            if (v === 'admin') return;
            sel.append(el('option', { value: v, selected: inPreview() && activeRole() === v ? true : null }, '以「' + label + '」视角查看'));
          });
          sel.addEventListener('change', () => {
            setPreviewRole(sel.value || null);
            closeDialog(null);
            renderUserChip();
            const cur = currentRoute();
            if (!canAccess(cur)) location.hash = '#/' + firstAllowedRoute();
            else render();
            toast(sel.value ? '已切换到「' + ROLE_LABEL[sel.value] + '」视角，界面按该角色显示' : '已恢复管理员视角', 'ok');
          });
          return sel;
        })()
      ),
      el('p', { class: 'field-hint' }, '仅用于确认各岗位看到的界面，不会改变真实权限，也不会被对方感知。')
    ));
  }

  const res = await openDialog({
    title: '账号',
    size: 'sm',
    content: body,
    actions: [{ label: '关闭', value: null }, { label: '退出登录', kind: 'danger', value: 'out' }],
  });
  if (res === 'out') {
    await forceLogout('已退出登录');
  }
}

/** 顶部预览提示条：随时可退出 */
function bindPreviewBar() {
  const bar = $('#previewBar');
  if (!bar) return;
  $('#btnExitPreview').addEventListener('click', () => {
    setPreviewRole(null);
    renderUserChip();
    const cur = currentRoute();
    if (!canAccess(cur)) location.hash = '#/' + firstAllowedRoute();
    else render();
    toast('已退出预览，恢复管理员权限', 'ok');
  });
}

/** 登录成功后统一入口：建成员档案 → 拉全量数据 → 进入应用 */
async function enterApp(force) {
  try {
    const role = await bootstrapMember(sessionName());
    MEMBER = (await fetchMember()) || { owner_id: sessionUid(), name: sessionName(), role: role, active: role !== 'pending' };
    if (!MEMBER.role) MEMBER.role = role;
    // 未审批：不加载任何业务数据，直接停在等待页
    if (MEMBER.active === false) { showPending(); return; }
    await loadDB();
  } catch (e) {
    showAuth(e.message);
    return;
  }

  if (isDBEmpty() && !force) {
    showSetup();
    return;
  }
  showApp();
  renderUserChip();
  if (!location.hash) location.hash = '#/dashboard';
  render();
}

/* ---------------- 后台增量同步 ----------------
   多人共用同一套账，别人录入的单据要能自己冒出来。
   只在页面可见、没有弹窗、也没在输入框里打字时刷新界面，
   免得正在写单据的用户被一次同步刷新打断。
   -------------------------------------------------- */
function initSync() {
  onSyncApplied = () => {
    const app = document.getElementById('app');
    if (!app || app.hidden) return;
    if (document.querySelector('#dialog[open]')) return;
    const ae = document.activeElement;
    if (ae && ae.closest && ae.closest('#view') && ['INPUT', 'TEXTAREA', 'SELECT'].includes(ae.tagName)) return;
    render();
  };

  let last = 0;
  const ping = () => {
    if (!DB || !MEMBER || MEMBER.active === false) return;
    if (document.visibilityState !== 'visible') return;
    const now = Date.now();
    if (now - last < 20000) return;
    last = now;
    syncDelta({ background: true }).catch(() => { /* 网络抖动忽略，下次再试 */ });
  };

  setInterval(ping, 60000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') ping();
  });
  window.addEventListener('online', ping);
}

(function boot() {
  bindShell();
  bindAuthUI();
  bindPreviewBar();
  initSync();
  initIdleGuard();

  (async () => {
    let session = null;
    try { session = await restoreSession(); } catch (e) { session = null; }

    let notice = '';
    try {
      notice = sessionStorage.getItem('erp_auth_notice') || '';
      if (notice) sessionStorage.removeItem('erp_auth_notice');
    } catch (e) { notice = ''; }

    // 本机策略判定：超时 / 要求每次登录，都当场收掉这个登录态
    const why = sessionExpiryReason();
    if (session && why) {
      try { await clearLocalSession(); } catch (e) { /* 清理失败也要回登录页 */ }
      showAuth(why);
      return;
    }

    if (!session) { showAuth(notice); return; }
    touchActive();
    await enterApp();
  })();
})();

/* 调试钩子：?open=docform|detail|payment|product 直接唤起弹窗（仅登录后生效） */
(function debugOpen() {
  const params = new URLSearchParams(location.search);
  const m = params.get('open');
  if (!m) return;
  const wait = setInterval(() => {
    if (!DB || !DB.products.length) return;
    clearInterval(wait);
    if (m === 'docform') openDocForm('sal-out');
    else if (m === 'purchase') openDocForm('pur-in');
    else if (m === 'detail') openDocDetail(DB.docs.filter((d) => d.type === 'sal-out' && d.status === 'audited')[0]);
    else if (m === 'payment') openPaymentForm('receipt');
    else if (m === 'product') openProductForm(DB.products[0]);
  }, 300);
  setTimeout(() => clearInterval(wait), 15000);
})();
