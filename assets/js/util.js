/* ============================================================
   util.js — DOM / 格式化 / 表格 / 弹窗 / 提示
   ============================================================ */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

/** 创建元素：el('div', {class:'x', onclick:fn}, 'text', childNode) */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'html') node.innerHTML = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); return node; }
function uid(prefix = 'id') { return prefix + '_' + Math.random().toString(36).slice(2, 9); }
function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/* ---------------- 格式化 ---------------- */

const nf2 = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const nf0 = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 });

const fmtMoney = (n) => nf2.format(Number(n) || 0);
const fmtNum = (n) => nf0.format(Number(n) || 0);
const fmtQty = (n) => {
  const v = Number(n) || 0;
  return Number.isInteger(v) ? String(v) : nf2.format(v);
};
const fmtPct = (n, d = 1) => (Number(n) || 0).toFixed(d) + '%';

const todayISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** 日历上的本月（YYYY-MM）。以前代码里写死 '2026-11'，跨月后本月数据全看不见 */
const currentMonth = () => String(todayISO()).slice(0, 7);

function fmtDate(iso) {
  if (!iso) return '—';
  return String(iso).slice(0, 10);
}
function fmtDateCN(iso) {
  if (!iso) return '—';
  const [y, m, d] = String(iso).slice(0, 10).split('-');
  return `${y}年${Number(m)}月${Number(d)}日`;
}
function monthOf(iso) { return String(iso || '').slice(0, 7); }
function daysBetween(a, b) {
  const d1 = new Date(String(a).slice(0, 10) + 'T00:00:00');
  const d2 = new Date(String(b).slice(0, 10) + 'T00:00:00');
  return Math.round((d2 - d1) / 86400000);
}

/* ---------------- 提示 ---------------- */

function toast(msg, kind = '') {
  const wrap = $('#toastWrap');
  if (!wrap) return;
  const node = el('div', { class: 'toast ' + kind, role: 'status' }, msg);
  wrap.append(node);
  setTimeout(() => {
    node.classList.add('leaving');
    setTimeout(() => node.remove(), 220);
  }, 2400);
}

/* ---------------- 弹窗 ---------------- */

let dialogResolver = null;

/**
 * openDialog({ title, content, size, actions, onMount })
 * actions: [{ label, kind: 'primary'|'danger'|'default', value, close:true }]
 * 返回 Promise，resolve 为被点击 action 的 value（关闭按钮/ESC 为 null）
 */
function openDialog({ title = '', content = '', size = '', actions = [], onMount = null }) {
  const dlg = $('#dialog');
  const body = $('#dialogBody');
  const foot = $('#dialogFoot');
  $('#dialogTitle').textContent = title;
  dlg.dataset.size = size;
  clear(body);
  if (content instanceof Node) body.append(content);
  else body.innerHTML = content;

  clear(foot);
  if (!actions.length) {
    foot.append(el('button', { class: 'btn', 'data-close': '' }, '关闭'));
  } else {
    actions.forEach((a) => {
      const btn = el('button', {
        class: 'btn' + (a.kind === 'primary' ? ' btn-primary' : a.kind === 'danger' ? ' btn-danger' : ''),
        type: 'button',
      }, a.label);
      btn.addEventListener('click', async () => {
        if (typeof a.onClick === 'function') {
          btn.disabled = true;
          let r;
          let failed = false;
          try {
            r = await a.onClick();
          } catch (e) {
            failed = true;
            toast(e && e.message ? e.message : '操作失败', 'err');
          } finally {
            btn.disabled = false;
          }
          if (failed || r === false) return; // 阻止关闭
        }
        closeDialog(a.value !== undefined ? a.value : a.label);
      });
      foot.append(btn);
    });
  }

  if (!dlg.open) dlg.showModal();
  if (typeof onMount === 'function') onMount(body);

  // 首次焦点给到第一个可编辑控件，避免默认落在关闭按钮上
  const firstCtrl = body.querySelector('input:not([readonly]):not([type="hidden"]), select, textarea');
  if (firstCtrl) firstCtrl.focus();
  else { dlg.tabIndex = -1; dlg.focus(); }

  return new Promise((resolve) => { dialogResolver = resolve; });
}

function closeDialog(value = null) {
  const dlg = $('#dialog');
  if (dlg.open) dlg.close();
  if (dialogResolver) { const r = dialogResolver; dialogResolver = null; r(value); }
}

function confirmDialog(message, { title = '确认操作', okLabel = '确定', danger = false } = {}) {
  return openDialog({
    title,
    size: 'sm',
    content: el('p', { class: 'text-ink2', style: { fontSize: '12.5px', lineHeight: '1.7' } }, message),
    actions: [
      { label: '取消', value: false },
      { label: okLabel, kind: danger ? 'danger' : 'primary', value: true },
    ],
  }).then((v) => v === true);
}

/* ---------------- 表格 ---------------- */

const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
const supportsMoveBefore = typeof Element !== 'undefined' && 'moveBefore' in Element.prototype;
const supportsInvoker = typeof HTMLButtonElement !== 'undefined' && 'commandForElement' in HTMLButtonElement.prototype;
const supportsViewTransition = typeof document !== 'undefined' && 'startViewTransition' in document;

const SORT_ICON = '<svg class="sort-icon" viewBox="0 0 12 12" width="9" height="9" aria-hidden="true"><path d="M6 2.4l3.1 3.6H2.9L6 2.4z" fill="currentColor"/></svg>';

/**
 * 生成语义化数据表格。
 * columns: [{ key, label, type:'text'|'number'|'money'|'qty'|'date'|'html', align, sortable, value(row), render(row), width }]
 */
function dataTable({
  caption = '',
  columns = [],
  rows = [],
  rowKey = null,
  empty = '暂无数据',
  emptyAction = null,
  footer = null,
  minWidth = 720,
  maxHeight = null,
  onRowClick = null,
}) {
  const table = el('table', {});
  // 最小宽度走 CSS 变量，容器查询才能在窄屏把它归零（内联 min-width 会盖住媒体查询）
  if (minWidth) table.style.setProperty('--min-w', minWidth + 'px');
  if (caption) table.append(el('caption', { id: uid('cap') }, caption));

  const thead = el('thead');
  const trh = el('tr');
  columns.forEach((col, idx) => {
    const sortable = col.sortable !== false && col.type !== 'html' && col.type !== 'actions';
    const th = el('th', {
      scope: 'col',
      class: col.type === 'number' || col.type === 'money' || col.type === 'qty' ? 'num' : '',
      ...(col.width ? { style: { width: typeof col.width === 'number' ? col.width + 'px' : col.width } } : {}),
    });
    if (sortable) {
      const btn = el('button', { type: 'button' }, col.label, el('span', { html: SORT_ICON }));
      if (supportsInvoker) {
        btn.setAttribute('commandfor', 'doc-table-' + idx);
        btn.setAttribute('command', '--sort');
      }
      th.append(btn);
      th.dataset.sortable = 'true';
    } else {
      th.append(document.createTextNode(col.label));
    }
    trh.append(th);
  });
  thead.append(trh);
  table.append(thead);

  const tbody = el('tbody');
  if (!rows.length) {
    const td = el('td', { colspan: String(columns.length) });
    const box = el('div', { class: 'empty' },
      el('strong', {}, empty),
      el('span', {}, '调整筛选条件，或新建一张单据。')
    );
    if (emptyAction) box.append(emptyAction);
    td.append(box);
    tbody.append(el('tr', {}, td));
  } else {
    rows.forEach((row, rIdx) => {
      const tr = el('tr');
      columns.forEach((col, cIdx) => {
        const raw = col.value ? col.value(row) : row[col.key];
        const cellTag = cIdx === 0 ? 'th' : 'td';
        const cellProps = { dataset: { label: col.label } };
        if (cIdx === 0) cellProps.scope = 'row';
        const cls = [];
        if (col.type === 'number' || col.type === 'qty') cls.push('num');
        else if (col.type === 'money') cls.push('money');
        else if (col.type === 'mono') cls.push('mono');
        if (col.align === 'right') cls.push('tright');
        if (col.type === 'actions') cls.push('actions');
        if (cls.length) cellProps.class = cls.join(' ');
        const cell = el(cellTag, cellProps);

        if (col.render) {
          const out = col.render(row);
          if (out instanceof Node) cell.append(out);
          else cell.innerHTML = String(out ?? '');
        } else {
          cell.textContent = raw === null || raw === undefined || raw === '' ? '—' : raw;
        }
        // 排序用的原始值
        const sortVal = col.sortValue ? col.sortValue(row) : raw;
        cell.dataset.value = sortVal === null || sortVal === undefined ? '' : String(sortVal);
        tr.append(cell);
      });
      if (onRowClick) {
        tr.style.cursor = 'pointer';
        tr.addEventListener('click', (e) => {
          if (e.target.closest('button, a, input, select')) return;
          onRowClick(row);
        });
      }
      tbody.append(tr);
    });
  }
  table.append(tbody);

  if (footer) {
    const tf = el('tfoot', { class: 'tfoot' });
    const trf = el('tr');
    footer.forEach((cell, i) => {
      const tag = i === 0 ? 'th' : 'td';
      const node = el(tag, {
        class: cell.class || '',
        dataset: { label: cell.label || '' },
      }, String(cell.text ?? ''));
      trf.append(node);
    });
    tf.append(trf);
    table.append(tf);
  }

  const wrapper = el('div', {
    class: 'table-wrapper',
    tabindex: '0',
    role: 'region',
    'aria-label': caption || '数据表格（可使用方向键滚动）',
  }, table);
  if (maxHeight) wrapper.style.maxBlockSize = maxHeight;

  /* 排序 */
  function sortBy(button) {
    const th = button.closest('th');
    const idx = th.cellIndex;
    const direction = th.getAttribute('aria-sort') === 'ascending' ? 'descending' : 'ascending';
    const col = columns[idx];
    const type = col.type;

    Array.from(thead.rows[0].cells).forEach((h) => h.removeAttribute('aria-sort'));
    th.setAttribute('aria-sort', direction);

    const trs = Array.from(tbody.rows).filter((r) => r.cells.length > 1);
    const factor = direction === 'ascending' ? 1 : -1;
    const numeric = type === 'number' || type === 'money' || type === 'qty';

    // 先读一次值，避免比较时反复访问 DOM
    const decorated = trs.map((r) => ({ r, v: r.cells[idx].dataset.value ?? '' }));
    decorated.sort((a, b) => {
      if (numeric) return factor * ((Number(a.v) || 0) - (Number(b.v) || 0));
      return factor * collator.compare(a.v, b.v);
    });

    const apply = () => {
      for (const { r } of decorated) {
        if (supportsMoveBefore) tbody.moveBefore(r, null);
        else tbody.appendChild(r);
      }
    };
    if (supportsViewTransition) table.startViewTransition(apply);
    else apply();
  }

  if (supportsInvoker) {
    table.addEventListener('command', (e) => {
      if (e.command === '--sort') sortBy(e.source);
    });
  } else {
    Array.from(thead.querySelectorAll('button')).forEach((b) => {
      b.addEventListener('click', () => sortBy(b));
    });
  }

  return { node: wrapper, table };
}

/* 分页器 */
function pager({ total, page, size = 20, onChange }) {
  const pages = Math.max(1, Math.ceil(total / size));
  const wrap = el('div', { class: 'pager' },
    el('span', {}, `共 ${nf0.format(total)} 条 · 第 ${page}/${pages} 页`)
  );
  wrap.append(el('span', { class: 'spacer' }));

  const mk = (label, target, opts = {}) => {
    const b = el('button', { type: 'button' }, label);
    if (opts.current) b.setAttribute('aria-current', 'true');
    if (opts.disabled) b.disabled = true;
    b.addEventListener('click', () => onChange(target));
    return b;
  };

  wrap.append(mk('‹', page - 1, { disabled: page <= 1 }));
  const windowSize = 5;
  let start = Math.max(1, page - Math.floor(windowSize / 2));
  let end = Math.min(pages, start + windowSize - 1);
  start = Math.max(1, end - windowSize + 1);
  for (let p = start; p <= end; p++) wrap.append(mk(String(p), p, { current: p === page }));
  wrap.append(mk('›', page + 1, { disabled: page >= pages }));
  return wrap;
}

/* 单据状态徽标 */
function statusBadge(status) {
  const map = {
    draft: ['badge-warn', '待审核'],
    audited: ['badge-ok', '已审核'],
    void: ['badge-mute', '已作废'],
  };
  const hit = map[status];
  const [cls, label] = hit || ['badge-mute', status];
  // 兜底分支会把原始 status 拼进 innerHTML，这里必须转义
  return `<span class="badge ${cls}">${escapeHtml(label)}</span>`;
}

/* 数字输入绑定：限制为正数 */
function bindNumber(input, onChange) {
  input.addEventListener('input', () => {
    input.value = input.value.replace(/[^\d.\-]/g, '');
    if (onChange) onChange(Number(input.value) || 0);
  });
}

function debounce(fn, wait = 220) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), wait); };
}
