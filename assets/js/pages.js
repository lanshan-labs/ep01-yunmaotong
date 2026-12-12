/* ============================================================
   pages.js — 导航配置 / 通用组件 / 工作台 / 单据页
   ============================================================ */

const NAV = [
  { id: 'home', label: '工作台', items: [{ id: 'dashboard', label: '经营概览' }] },
  {
    id: 'purchase', label: '采购管理', items: [
      { id: 'pur-order', label: '采购订单', doc: 'pur-order' },
      { id: 'pur-in', label: '采购入库', doc: 'pur-in' },
      { id: 'pur-return', label: '采购退货', doc: 'pur-return' },
    ],
  },
  {
    id: 'sale', label: '销售管理', items: [
      { id: 'sal-order', label: '销售订单', doc: 'sal-order' },
      { id: 'sal-out', label: '销售出库', doc: 'sal-out' },
      { id: 'sal-return', label: '销售退货', doc: 'sal-return' },
    ],
  },
  {
    id: 'stock', label: '库存管理', items: [
      { id: 'stock-query', label: '现存量查询' },
      { id: 'transfer', label: '库存调拨', doc: 'transfer' },
      { id: 'stocktake', label: '库存盘点', doc: 'stocktake' },
    ],
  },
  {
    id: 'fin', label: '财务管理', items: [
      { id: 'fin-receipt', label: '收款单' },
      { id: 'fin-payment', label: '付款单' },
      { id: 'fin-receivable', label: '应收账款' },
      { id: 'fin-payable', label: '应付账款' },
      { id: 'fin-voucher', label: '记账凭证' },
    ],
  },
  {
    id: 'report', label: '报表中心', items: [
      { id: 'rpt-gross', label: '销售毛利表' },
      { id: 'rpt-purchase', label: '采购明细表' },
      { id: 'rpt-stock', label: '库存收发存' },
      { id: 'rpt-profit', label: '利润表' },
    ],
  },
  {
    id: 'base', label: '基础资料', items: [
      { id: 'base-product', label: '商品档案' },
      { id: 'base-partner', label: '往来单位' },
      { id: 'base-warehouse', label: '仓库档案' },
    ],
  },
  { id: 'sys', label: '系统设置', items: [{ id: 'sys-setting', label: '账套信息' }] },
];

const PAGE_STATE = {};

/* ---------------- 通用组件 ---------------- */

function pageHead({ title, sub, actions = [] }) {
  return el('div', { class: 'page-head' },
    el('div', {},
      el('h1', { class: 'page-title' }, title),
      sub ? el('div', { class: 'page-sub' }, sub) : null
    ),
    el('div', { class: 'spacer' }),
    ...actions
  );
}

function card({ title, sub, actions = [], body = null, tight = false, cls = '' }) {
  const head = title
    ? el('div', { class: 'card-head' },
      el('h3', {}, title),
      sub ? el('span', { class: 'sub' }, sub) : null,
      el('div', { class: 'spacer' }),
      ...actions)
    : null;
  const box = el('section', { class: 'card ' + cls }, head);
  const b = el('div', { class: 'card-body' + (tight ? ' tight' : '') });
  if (body) b.append(body);
  box.append(b);
  return box;
}

function moneyCell(v) { return '¥' + fmtMoney(v); }

function docTypeName(type) { return DOC_TYPES[type]?.name || type; }

function partnerName(id) { return partnerById(id)?.name || '—'; }

function refocus(id, pos = null) { window.__pendingFocus = { id, pos }; }
function rerender() { if (window.__rerender) window.__rerender(); }

/** 月份下拉选项（数据中出现的月份 + 本月，倒序） */
function monthOptions() {
  const set = new Set(DB.docs.map((d) => monthOf(d.date)));
  set.add(currentMonth());
  if (DB.meta && DB.meta.periodStart) set.add(monthOf(DB.meta.periodStart));
  return Array.from(set).filter(Boolean).sort().reverse();
}

/** 默认会计期间：本月有数据就用本月，否则退回最近一个有用数据的月份（月初打开不至于满屏 0） */
function activeMonth() {
  const cm = currentMonth();
  if (DB.docs.some((d) => monthOf(d.date) === cm)) return cm;
  const months = Array.from(new Set(DB.docs.map((d) => monthOf(d.date)).filter(Boolean))).sort();
  return months.length ? months[months.length - 1] : cm;
}

function monthRange(month) {
  const [y, m] = month.split('-').map(Number);
  const start = `${month}-01`;
  const end = new Date(y, m, 0);
  const endStr = `${end.getFullYear()}-${String(end.getMonth() + 1).padStart(2, '0')}-${String(end.getDate()).padStart(2, '0')}`;
  return { start, end: endStr };
}

function monthLabel(month) {
  const [y, m] = month.split('-');
  return `${y}年${Number(m)}月`;
}

/* ---------------- 工作台 ---------------- */

function renderDashboard() {
  const months = lastNMonths(6, activeMonth());
  const cur = months[months.length - 1];
  const prev = months[months.length - 2];
  const s = monthSummary(cur);
  const sPrev = monthSummary(prev);
  const trend = months.map((m) => monthSummary(m));

  const delta = (a, b) => (b ? ((a - b) / b) * 100 : 0);
  const salesDelta = delta(s.netSales, sPrev.netSales);
  const wrap = el('div');

  wrap.append(pageHead({
    title: '经营概览',
    sub: `${DB.meta.company} · 统计期间 ${monthLabel(cur)} · 数据截至 ${todayISO()}`,
    actions: [
      can('report.sales') ? el('button', { class: 'btn btn-sm', onclick: () => navigate('rpt-gross') }, '查看毛利表') : null,
      can('doc.sale')
        ? el('button', { class: 'btn btn-primary btn-sm', onclick: () => openDocForm('sal-out') }, can('doc.saleOrder') ? '＋ 开销售单' : '＋ 开销售出库单')
        : null,
    ].filter(Boolean),
  }));

  /* KPI */
  const kpis = [
    {
      label: '本月销售额', value: s.netSales, unit: '元', money: true,
      foot: sPrev.netSales > 0
        ? [el('span', { class: 'kpi-delta ' + (salesDelta >= 0 ? 'up' : 'down') }, (salesDelta >= 0 ? '↑ ' : '↓ ') + Math.abs(salesDelta).toFixed(1) + '%'), el('span', {}, '较上月')]
        : [el('span', {}, `${s.saleCount} 张出库单`)],
      spark: trend.map((t) => t.netSales),
    },
    {
      label: '本月采购额', value: s.netPurchase, unit: '元', money: true,
      foot: [el('span', {}, `${s.purchaseCount} 张入库单`)],
      spark: trend.map((t) => t.netPurchase),
    },
  ];

  // 金额类指标（毛利、库存金额、应收应付）只对管理员和财务开放；
  // 其他岗位补两张他们真正用得上的计数卡，避免工作台只剩两格。
  const inStockKinds = DB.products.filter((p) => stockOf(p.id) > 0).length;
  const draftCount = DB.docs.filter((d) => d.status === 'draft').length;

  if (can('finance.view')) {
    kpis.push({
      label: '本月毛利', value: s.gross, unit: '元', money: true,
      foot: [el('span', { class: 'kpi-delta' }, fmtPct(s.grossRate)), el('span', {}, '毛利率')],
      spark: trend.map((t) => t.gross),
    });
    kpis.push({
      label: '库存金额', value: stockValue(), unit: '元', money: true,
      foot: [el('span', {}, `${DB.products.length} 个商品 · ${DB.warehouses.length} 个仓库`)],
    });
    kpis.push(
      {
        label: '应收账款', value: arTotal(), unit: '元', money: true,
        foot: [el('span', {}, `${arSummary().filter((r) => r.balance > 0).length} 家客户待收`)],
      },
      {
        label: '应付账款', value: apTotal(), unit: '元', money: true,
        foot: [el('span', {}, `${apSummary().filter((r) => r.balance > 0).length} 家供应商待付`)],
      }
    );
  } else {
    kpis.push(
      {
        label: '在库品项', value: inStockKinds, unit: '种', money: false,
        foot: [el('span', {}, `${DB.warehouses.length} 个仓库 · 共 ${DB.products.length} 个商品`)],
      },
      {
        label: '待审单据', value: draftCount, unit: '张', money: false,
        foot: [el('span', {}, canAnyDoc() ? '待你审核后才会入账' : '等待业务或仓管审核')],
      }
    );
  }

  const kpiGrid = el('div', { class: 'kpi-grid' });
  kpis.forEach((k) => {
    const box = el('div', { class: 'kpi' },
      el('div', { class: 'kpi-label' }, k.label),
      el('div', { class: 'kpi-value' }, k.money ? fmtMoney(k.value) : fmtNum(k.value), el('span', { class: 'unit' }, k.unit)),
      el('div', { class: 'kpi-foot' }, ...k.foot)
    );
    if (k.spark) box.append(sparkline(k.spark, '#1a6ae0'));
    kpiGrid.append(box);
  });
  wrap.append(kpiGrid);

  /* 趋势 + 排行 */
  const trendCard = card({
    title: '销售 / 采购趋势',
    sub: '近 6 个月，不含税金额',
    actions: [el('span', { class: 'badge badge-info badge-plain' }, '单位：元')],
    body: (() => {
      const box = el('div');
      box.append(el('div', { class: 'chart-legend' },
        el('span', {}, el('i', { style: { background: '#1a6ae0' } }), '销售收入'),
        el('span', {}, el('i', { style: { background: '#8b98a5' } }), '采购金额')));
      box.append(lineChart({
        labels: months.map((m) => Number(m.split('-')[1]) + '月'),
        series: [
          { name: '销售收入', color: '#1a6ae0', data: trend.map((t) => t.netSales), area: true },
          { name: '采购金额', color: '#8b98a5', data: trend.map((t) => t.netPurchase) },
        ],
        yFormat: (v) => (v >= 10000 ? (v / 10000).toFixed(0) + '万' : fmtNum(v)),
      }));
      return box;
    })(),
  });

  const { start, end } = monthRange(cur);
  const topProducts = grossByProduct(start, end).slice(0, 6);
  const rankCard = card({
    title: '本月商品销售排行',
    sub: '按不含税收入排序',
    body: barList(
      topProducts.map((r) => ({ name: r.product.name, value: r.revenue })),
      { format: (v) => (v >= 10000 ? (v / 10000).toFixed(1) + '万' : fmtNum(v)) }
    ),
  });

  const row1 = el('div', { class: 'cols split-main' });
  row1.append(trendCard, rankCard);
  row1.className = 'cols';
  wrap.append(el('div', { class: 'mt-3' }, row1));

  /* 库存结构 + 待办 + 预警
     成本与库存金额属于财务口径，非财务岗位改看「按仓库的在库品项数」 */
  const showStockMoney = can('finance.view');
  const palette = ['#1a6ae0', '#4a8ef2', '#7fb1f7', '#a86ae0', '#e0a11a', '#21a179', '#c0342f'];
  let catItems;
  let donutOpt;

  if (showStockMoney) {
    const byCat = new Map();
    DB.products.forEach((p) => {
      byCat.set(p.category, (byCat.get(p.category) || 0) + stockOf(p.id) * p.cost);
    });
    catItems = Array.from(byCat.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([name, value], i) => ({ name, value, color: palette[i % palette.length] }));
    donutOpt = { size: 152, centerLabel: '库存总值', centerValue: (stockValue() / 10000).toFixed(0) + '万' };
  } else {
    catItems = DB.warehouses
      .map((w) => ({ name: w.name, value: DB.products.filter((p) => stockOf(p.id, w.id) > 0).length }))
      .sort((a, b) => b.value - a.value)
      .map((x, i) => Object.assign({}, x, { color: palette[i % palette.length] }));
    const kinds = DB.products.filter((p) => stockOf(p.id) > 0).length;
    donutOpt = { size: 152, centerLabel: '在库品项', centerValue: kinds + ' 种' };
  }

  const donutBox = el('div', { class: 'row', style: { gap: '18px', alignItems: 'center' } }, donutChart(catItems, donutOpt));
  const legend = el('div', { style: { flex: '1', minWidth: '0', fontSize: '12px', display: 'flex', flexDirection: 'column', gap: '7px' } });
  catItems.forEach((c) => {
    legend.append(el('div', { class: 'row', style: { justifyContent: 'space-between' } },
      el('span', { class: 'row', style: { gap: '6px' } }, el('i', { style: { width: '8px', height: '8px', borderRadius: '2px', background: c.color, display: 'inline-block' } }), c.name),
      el('span', { class: 'num text-ink2' }, showStockMoney ? fmtMoney(c.value) : c.value + ' 种')
    ));
  });
  donutBox.append(legend);

  const pending = pendingDocs();
  const todoBox = el('div', { class: 'timeline' });
  if (!pending.length) {
    todoBox.append(el('div', { class: 'empty', style: { padding: '24px 0' } }, el('strong', {}, '没有待处理单据'), el('span', {}, '所有单据均已审核。')));
  } else {
    pending.slice(0, 6).forEach((d) => {
      const item = el('div', { class: 'tl-item' },
        el('div', { class: 'tl-dot' }),
        el('div', { class: 'tl-body' },
          el('div', { class: 'row', style: { justifyContent: 'space-between' } },
            el('span', {}, el('strong', {}, docTypeName(d.type)), ' ', el('span', { class: 'text-ink3' }, d.no)),
            el('span', { class: 'num text-ink2' }, '¥' + fmtMoney(docTotal(d)))),
          el('div', { class: 'tl-time' }, `${d.date} · ${partnerName(d.partnerId)}`)
        )
      );
      item.style.cursor = 'pointer';
      item.addEventListener('click', () => openDocDetail(d));
      todoBox.append(item);
    });
  }

  const low = lowStockList().slice(0, 3);
  const slow = slowMovers(30).slice(0, 3);
  const lowBox = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '9px' } });
  if (!low.length && !slow.length) {
    lowBox.append(el('div', { class: 'empty', style: { padding: '20px 0' } }, el('strong', {}, '库存健康'), el('span', {}, '无缺货与呆滞。')));
  }
  low.forEach((r) => {
    lowBox.append(el('div', { class: 'row', style: { justifyContent: 'space-between', fontSize: '12px' } },
      el('span', { class: 'row', style: { gap: '7px', minWidth: '0' } },
        el('span', { class: 'badge badge-warn badge-plain' }, '预警'),
        el('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, r.product.name)),
      el('span', { class: 'num nowrap' }, `${fmtQty(r.qty)} / ${fmtQty(r.safe)}`)
    ));
  });
  slow.forEach((r) => {
    lowBox.append(el('div', { class: 'row', style: { justifyContent: 'space-between', fontSize: '12px' } },
      el('span', { class: 'row', style: { gap: '7px', minWidth: '0' } },
        el('span', { class: 'badge badge-mute badge-plain' }, '呆滞'),
        el('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, r.product.name)),
      el('span', { class: 'num nowrap text-ink2' }, fmtQty(r.qty))
    ));
  });

  const row2 = el('div', { class: 'cols cols-3 mt-3' });
  row2.append(
    card({
      title: showStockMoney ? '库存结构' : '库存分布',
      sub: showStockMoney ? '按商品分类 · 成本口径' : '按仓库 · 在库品项数',
      body: donutBox,
    }),
    card({ title: '待办事项', sub: `${pending.length} 张单据待审核`, body: todoBox }),
    card({ title: '库存关注', sub: '低于安全库存 / 30 天无动销', body: lowBox })
  );
  wrap.append(el('div', { class: 'mt-3', style: { marginTop: '14px' } }, row2));

  return { title: '经营概览', group: '工作台', node: wrap };
}

/* ---------------- 单据列表 ---------------- */

function renderDocList(type) {
  const def = DOC_TYPES[type];
  const st = PAGE_STATE[type] || (PAGE_STATE[type] = { page: 1, kw: '', status: 'all' });

  let rows = DB.docs.filter((d) => d.type === type);
  const totalAll = rows.length;
  if (st.status !== 'all') rows = rows.filter((d) => d.status === st.status);
  if (st.kw) {
    const k = st.kw.trim().toLowerCase();
    rows = rows.filter((d) => (d.no + ' ' + partnerName(d.partnerId) + ' ' + (d.clerk || '')).toLowerCase().includes(k));
  }
  rows.sort((a, b) => b.date.localeCompare(a.date) || b.no.localeCompare(a.no));

  const size = 15;
  const pages = Math.max(1, Math.ceil(rows.length / size));
  if (st.page > pages) st.page = pages;
  const pageRows = rows.slice((st.page - 1) * size, st.page * size);

  const wrap = el('div');
  wrap.append(pageHead({
    title: def.name,
    sub: `共 ${totalAll} 张 · 已审核 ${DB.docs.filter((d) => d.type === type && d.status === 'audited').length} 张`,
    actions: canDoc(type)
      ? [el('button', { class: 'btn btn-primary', onclick: () => openDocForm(type) }, '＋ 新增' + def.name)]
      : [],
  }));

  const columns = [
    {
      key: 'no', label: '单据号', type: 'text', width: 150,
      render: (r) => el('span', { class: 'link', onclick: () => openDocDetail(r) }, r.no),
    },
    { key: 'date', label: '日期', type: 'date', width: 100 },
    def.partner ? { key: 'partner', label: def.partner === 'supplier' ? '供应商' : '客户', value: (r) => partnerName(r.partnerId), width: 200 } : null,
    { key: 'wh', label: def.effect === 'transfer' ? '调出 → 调入' : '仓库', value: (r) => (r.type === 'transfer' ? `${warehouseById(r.warehouseId)?.name || ''} → ${warehouseById(r.toWarehouseId)?.name || ''}` : (warehouseById(r.warehouseId)?.name || '—')) },
    { key: 'qty', label: '数量', type: 'qty', value: (r) => docQty(r), sortValue: (r) => docQty(r) },
    // 调拨/盘点的金额是账面成本口径，非财务岗位不展示
    (def.effect === 'transfer' || def.effect === 'stocktake') && !can('finance.view')
      ? null
      : { key: 'amount', label: '价税合计', type: 'money', sortValue: (r) => docTotal(r), render: (r) => moneyCell(docTotal(r)) },
    { key: 'status', label: '状态', type: 'html', sortable: false, render: (r) => statusBadge(r.status) },
    {
      key: 'ops', label: '操作', type: 'html', sortable: false, width: 130,
      render: (r) => {
        const box = el('span', { class: 'row', style: { gap: '10px', justifyContent: 'flex-end' } });
        const mine = canDoc(r.type);
        if (r.status === 'draft' && mine) {
          box.append(el('span', { class: 'link', onclick: () => doAudit(r) }, '审核'));
          box.append(el('span', { class: 'link', style: { color: 'var(--ink-2)' }, onclick: () => openDocForm(type, r) }, '编辑'));
        }
        if (r.status === 'audited' && mine) {
          box.append(el('span', { class: 'link', style: { color: 'var(--ink-2)' }, onclick: () => doUnaudit(r) }, '反审核'));
        }
        box.append(el('span', { class: 'link', style: { color: 'var(--ink-2)' }, onclick: () => openDocDetail(r) }, '查看'));
        return box;
      },
    },
  ].filter(Boolean);

  const table = dataTable({ caption: `${def.name}列表`, columns, rows: pageRows, minWidth: 900, empty: st.kw || st.status !== 'all' ? '没有符合条件的单据' : `还没有${def.name}` });

  const toolbar = el('div', { class: 'toolbar' },
    el('div', { class: 'filters' },
      el('input', {
        class: 'input', type: 'search', placeholder: '单据号 / 往来单位 / 经办人', value: st.kw, id: 'docKw',
        style: { minWidth: '220px' },
        oninput: debounce((e) => { st.kw = e.target.value; st.page = 1; refocus('docKw', e.target.selectionStart); rerender(); }, 260),
      }),
      el('div', { class: 'seg' },
        ...[['all', '全部'], ['draft', '待审核'], ['audited', '已审核'], ['void', '已作废']].map(([v, label]) => {
          const b = el('button', { type: 'button', 'aria-pressed': String(st.status === v) }, label);
          b.addEventListener('click', () => { st.status = v; st.page = 1; rerender(); });
          return b;
        })
      )
    ),
    el('div', { class: 'spacer' }),
    el('span', { class: 'text-ink3', style: { fontSize: '11.5px' } }, `本次筛选 ${rows.length} 张`)
  );

  const cardBox = el('section', { class: 'card' }, toolbar, table.node, pages > 1
    ? pager({ total: rows.length, page: st.page, size, onChange: (p) => { st.page = p; rerender(); } })
    : null);

  wrap.append(cardBox);
  return { title: def.name, group: def.group === 'purchase' ? '采购管理' : def.group === 'sale' ? '销售管理' : '库存管理', node: wrap };
}

async function doAudit(doc) {
  let res;
  try { res = await auditDoc(doc.id); }
  catch (e) { toast(e.message, 'err'); return; }
  if (res.ok) {
    toast('审核通过，库存与账务已同步更新', 'ok');
    rerender();
  } else if (res.code === 'over-return') {
    forceAudit(doc, res);
  } else {
    toast(res.msg, 'err');
  }
}

/** 退货超量：只有管理员能二次确认强制通过，普通岗位到此为止 */
function forceAudit(doc, res) {
  if (!res.canForce) { toast(res.msg, 'err'); return; }
  const body = el('div', {},
    el('p', { class: 'text-ink2', style: { fontSize: '12.5px', lineHeight: '1.75' } }, res.msg),
    el('p', { class: 'text-ink3', style: { fontSize: '11.5px', lineHeight: '1.75', marginTop: '10px' } },
      '强制审核会按本单数量增加库存、冲减应收/应付。如果这批货其实没有对应的销售（或采购），账实就会从此对不上，建议先核实单据来源。'));
  openDialog({
    title: '退货超出已销售量',
    size: 'sm',
    content: body,
    actions: [
      { label: '取消', value: false },
      {
        label: '强制审核', kind: 'danger', onClick: async () => {
          const r = await auditDoc(doc.id, { force: true });
          if (!r.ok) { toast(r.msg, 'err'); return false; }
          toast('已强制审核，请留意账实是否一致', 'ok');
          rerender();
          return true;
        },
      },
    ],
  });
}

/** 保存冲突：说明别人改了什么，让用户自己决定看最新版还是覆盖 */
function askConflict(err) {
  const fresh = err.fresh;
  const body = el('div', {},
    el('p', { class: 'text-ink2', style: { fontSize: '12.5px', lineHeight: '1.75' } },
      '这张单据在你编辑期间已经被别人保存过，你刚才的修改还没有提交，不会自动覆盖对方。'),
    el('p', { class: 'text-ink3', style: { fontSize: '11.5px', lineHeight: '1.7', marginTop: '8px' } }, err.message),
    fresh ? el('div', { class: 'detail-head', style: { marginTop: '14px' } },
      el('div', {}, el('div', { class: 'k' }, '最新单号'), el('div', { class: 'v' }, fresh.no)),
      el('div', {}, el('div', { class: 'k' }, '单据日期'), el('div', { class: 'v' }, fresh.date)),
      el('div', {}, el('div', { class: 'k' }, '明细行数'), el('div', { class: 'v' }, String(fresh.lines.length))),
      el('div', {}, el('div', { class: 'k' }, '最后修改人'), el('div', { class: 'v' }, fresh.updatedBy ? (userNameById(fresh.updatedBy) || '其他成员') : '—')))
      : el('p', { class: 'field-hint mt-2' }, '这张单据可能已被删除。'),
    el('p', { class: 'field-hint mt-2' },
      '选「查看最新版」会放弃你这次的修改；选「覆盖」会用你刚才的内容整单替换对方的结果，且无法撤销。'));
  openDialog({
    title: '单据已被他人修改',
    size: 'sm',
    content: body,
    actions: [
      { label: '查看最新版', kind: 'primary', value: 'fresh' },
      { label: '覆盖对方的修改', kind: 'danger', value: 'over' },
    ],
  }).then(async (choice) => {
    if (choice === 'fresh') {
      if (fresh) setTimeout(() => openDocDetail(fresh), 80);
      return;
    }
    if (choice !== 'over') return;
    try {
      await saveDoc(err.draft, { force: true });
      toast('已用你的版本覆盖', 'ok');
      rerender();
    } catch (e) {
      toast(e.message, 'err');
    }
  });
}

function doUnaudit(doc) {
  confirmDialog('反审核会把该单据对库存、应收应付和凭证的影响全部冲回。确认继续？', { title: '反审核 ' + doc.no }).then(async (ok) => {
    if (!ok) return;
    let res;
    try { res = await unauditDoc(doc.id); }
    catch (e) { toast(e.message, 'err'); return; }
    if (res.ok) { toast('已反审核，单据回到待审核状态', 'ok'); rerender(); }
    else toast(res.msg, 'err');
  });
}

/* ---------------- 单据录入 ---------------- */

function openDocForm(type, existing = null) {
  if (!DB.products.length) { toast('请先在「基础资料 → 商品档案」里新增商品', 'err'); return; }
  if (!DB.warehouses.length) { toast('请先在「基础资料 → 仓库档案」里新增仓库', 'err'); return; }
  if (!canDoc(type)) {
    toast('你的角色（' + (ROLE_LABEL[activeRole()] || activeRole()) + '）不能录入' + DOC_TYPES[type].name, 'err');
    return;
  }
  const def = DOC_TYPES[type];
  const isEdit = !!existing;
  const draft = isEdit ? JSON.parse(JSON.stringify(existing)) : {
    id: uid('d'),
    no: '', // 单号在保存时由数据库计数器发放
    type,
    date: todayISO(),
    partnerId: def.partner === 'customer' ? (customers()[0]?.id || null) : def.partner === 'supplier' ? (suppliers()[0]?.id || null) : null,
    warehouseId: DB.warehouses[0].id,
    toWarehouseId: type === 'transfer' ? (DB.warehouses[1] || DB.warehouses[0]).id : null,
    clerk: (MEMBER && MEMBER.name) || (def.group === 'purchase' ? '张伟' : def.group === 'sale' ? '李静' : '陈刚'),
    remark: '',
    lines: [],
    status: 'draft',
    createdAt: todayISO(),
  };

  const isStocktake = type === 'stocktake';
  const isTransfer = type === 'transfer';

  /* 表头 */
  const head = el('div', { class: 'form-grid cols-3' });
  const field = (label, control, req = false) => {
    const f = el('div', { class: 'field' }, el('label', {}, label, req ? el('span', { class: 'req' }, '*') : null));
    f.append(control);
    return f;
  };

  head.append(field('单据号', el('input', { class: 'input', value: draft.no, readonly: true })));
  const dateInput = el('input', { class: 'input', type: 'date', value: draft.date });
  dateInput.addEventListener('change', () => { draft.date = dateInput.value; });
  head.append(field('单据日期', dateInput, true));

  if (def.partner) {
    const sel = el('select', { class: 'select' });
    const pool = def.partner === 'customer' ? customers() : suppliers();
    pool.forEach((p) => sel.append(el('option', { value: p.id, selected: draft.partnerId === p.id ? true : null }, p.name)));
    sel.addEventListener('change', () => { draft.partnerId = sel.value; });
    head.append(field(def.partner === 'customer' ? '客户' : '供应商', sel, true));
  }

  if (isTransfer) {
    const from = el('select', { class: 'select' });
    DB.warehouses.forEach((w) => from.append(el('option', { value: w.id, selected: draft.warehouseId === w.id ? true : null }, w.name)));
    from.addEventListener('change', () => { draft.warehouseId = from.value; });
    const to = el('select', { class: 'select' });
    DB.warehouses.forEach((w) => to.append(el('option', { value: w.id, selected: draft.toWarehouseId === w.id ? true : null }, w.name)));
    to.addEventListener('change', () => { draft.toWarehouseId = to.value; });
    head.append(field('调出仓库', from, true), field('调入仓库', to, true));
  } else {
    const wh = el('select', { class: 'select' });
    DB.warehouses.forEach((w) => wh.append(el('option', { value: w.id, selected: draft.warehouseId === w.id ? true : null }, w.name)));
    wh.addEventListener('change', () => {
      draft.warehouseId = wh.value;
      // 盘点单的「账面数量」是仓库级的快照，换了仓库必须重新取，
      // 否则拿 A 仓的账面去盘 B 仓，审核时被服务端按账面不符挡回来
      if (isStocktake) {
        draft.lines.forEach((l) => { l.bookQty = stockOf(l.productId, draft.warehouseId); });
        renderLines();
      }
    });
    head.append(field('仓库', wh, true));
  }

  const clerk = el('select', { class: 'select' });
  DB.users.forEach((u) => clerk.append(el('option', { value: u.name, selected: draft.clerk === u.name ? true : null }, `${u.name}（${u.role}）`)));
  clerk.addEventListener('change', () => { draft.clerk = clerk.value; });
  head.append(field('经办人', clerk));

  const remark = el('input', { class: 'input', value: draft.remark || '', placeholder: '选填' });
  remark.addEventListener('input', () => { draft.remark = remark.value; });
  const remarkField = field('备注', remark);
  remarkField.classList.add('span-2');
  head.append(remarkField);

  /* 明细 */
  const linesBox = el('div');
  const totals = el('div', { class: 'doc-total' });

  const tbody = el('tbody');

  function lineAmountOf(l) { return Math.round((Number(l.qty) || 0) * (Number(l.price) || 0) * 100) / 100; }

  function recalc() {
    let net = 0;
    Array.from(tbody.rows).forEach((tr, i) => {
      const l = draft.lines[i];
      if (!l) return;
      const amt = lineAmountOf(l);
      net += amt;
      const cell = tr.querySelector('.line-amount');
      if (cell) cell.textContent = fmtMoney(amt);
    });
    const tax = Math.round(net * TAX_RATE * 100) / 100;
    clear(totals);
    totals.append(
      el('span', {}, '金额合计 ', el('b', {}, fmtMoney(net))),
      el('span', {}, `税额 ${(TAX_RATE * 100).toFixed(0)}% `, el('b', {}, fmtMoney(tax))),
      el('span', {}, '价税合计 ', el('b', { style: { fontSize: '15px' } }, '¥' + fmtMoney(net + tax)))
    );
  }

  function addLine(preset = null) {
    if (isStocktake) {
      const pid = preset || DB.products[0].id;
      // 账面数取当前库存；实盘数量必须手填 —— 默认 0 会被当成「盘完发现一件不剩」，
      // 审核后整仓数量直接清零，这种错很难在事后发现
      draft.lines.push({ productId: pid, bookQty: stockOf(pid, draft.warehouseId), qty: '', price: 0 });
    } else {
      draft.lines.push({ productId: preset || DB.products[0].id, qty: 1, price: 0, remark: '' });
    }
    renderLines();
  }

  function renderLines() {
    clear(tbody);
    draft.lines.forEach((l, i) => {
      const p = productById(l.productId) || DB.products[0];
      const tr = el('tr');

      const sel = el('select', { class: 'select' });
      DB.products.forEach((prod) => sel.append(el('option', { value: prod.id, selected: prod.id === l.productId ? true : null }, `${prod.code} ${prod.name}`)));
      sel.addEventListener('change', () => {
        l.productId = sel.value;
        const np = productById(sel.value);
        if (!isStocktake) {
          // 仓管没有成本权限，np.cost 为 null，此时留空让人手填而不是塞一个假的 0
          const base = def.priceMode === 'cost' ? np.cost : np.price;
          l.price = base === null || base === undefined ? '' : base;
        } else {
          l.bookQty = stockOf(np.id, draft.warehouseId);
        }
        renderLines();
      });
      tr.append(el('td', { style: { minWidth: '210px' } }, sel));
      tr.append(el('td', { class: 'text-ink3' }, p.spec));
      tr.append(el('td', { class: 'text-ink3' }, p.unit));

      if (isStocktake) {
        const book = el('td', { class: 'num text-ink2' }, fmtQty(l.bookQty));
        const qtyInput = el('input', { class: 'input', type: 'number', value: l.qty === '' || l.qty === null ? '' : l.qty, min: '0', placeholder: '实盘', style: { width: '84px', textAlign: 'right' } });
        qtyInput.addEventListener('input', () => {
          l.qty = qtyInput.value === '' ? '' : (Number(qtyInput.value) || 0);
          updateDiff();
          recalc();
        });
        const diff = el('td', { class: 'num' });
        const updateDiff = () => {
          if (l.qty === '' || l.qty === null) { diff.textContent = '—'; diff.style.color = 'var(--ink-3)'; return; }
          const dv = (Number(l.qty) || 0) - (Number(l.bookQty) || 0);
          diff.textContent = (dv > 0 ? '+' : '') + fmtQty(dv);
          diff.style.color = dv === 0 ? 'var(--ink-3)' : dv > 0 ? 'var(--danger)' : 'var(--ok)';
        };
        updateDiff();
        tr.append(el('td', {}, el('div', { class: 'row' }, book)));
        tr.append(el('td', {}, qtyInput));
        tr.append(diff);
        tr.append(el('td', { class: 'line-amount' }, '¥0.00'));
      } else {
        const qtyInput = el('input', { class: 'input', type: 'number', value: l.qty, min: '0', step: '1', style: { width: '84px', textAlign: 'right' } });
        qtyInput.addEventListener('input', () => { l.qty = Number(qtyInput.value) || 0; recalc(); });
        const priceInput = el('input', { class: 'input', type: 'number', value: l.price, min: '0', step: '0.01', style: { width: '96px', textAlign: 'right' } });
        priceInput.addEventListener('input', () => { l.price = Number(priceInput.value) || 0; recalc(); });
        tr.append(el('td', {}, qtyInput));
        tr.append(el('td', {}, priceInput));
        tr.append(el('td', { class: 'line-amount' }, fmtMoney(lineAmountOf(l))));
      }

      const del = el('button', { class: 'line-del', type: 'button', 'aria-label': '删除该行' },
        el('span', { html: '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>' }));
      del.addEventListener('click', () => { draft.lines.splice(i, 1); renderLines(); });
      tr.append(el('td', { style: { width: '34px' } }, del));

      tbody.append(tr);
    });
    recalc();
  }

  const lineHead = isStocktake
    ? ['商品', '规格', '单位', '账面数量', '实盘数量', '差异', '操作']
    : ['商品', '规格', '单位', '数量', '单价', '金额', '操作'];

  const table = el('table', { class: 'lines-table' },
    el('thead', {}, el('tr', {}, ...lineHead.map((h, i) => el('th', { class: i >= 3 && i <= 5 ? 'num' : '' }, h)))),
    tbody
  );

  const addBtn = el('button', { class: 'btn btn-sm mt-2', type: 'button' }, '＋ 添加明细行');
  addBtn.addEventListener('click', () => addLine());

  linesBox.append(el('div', { class: 'table-wrapper', style: { maxBlockSize: 'none' } }, table), addBtn, totals);

  /* 首次渲染 */
  if (draft.lines.length) {
    if (isStocktake) {
      // 账面临时快照可能在旧版本里缺省，重新按当前库存取一次
      draft.lines.forEach((l) => { if (l.bookQty === undefined || l.bookQty === null) l.bookQty = stockOf(l.productId, draft.warehouseId); });
    }
  } else {
    draft.lines.push(isStocktake
      ? { productId: DB.products[0].id, bookQty: stockOf(DB.products[0].id, draft.warehouseId), qty: '', price: 0 }
      : {
        productId: DB.products[0].id, qty: 1, remark: '',
        price: (() => {
          const base = def.priceMode === 'cost' ? DB.products[0].cost : DB.products[0].price;
          return base === null || base === undefined ? '' : base;
        })(),
      });
  }
  renderLines();

  const body = el('div', {}, head,
    el('div', { class: 'mt-3' }, el('div', { class: 'field' }, el('label', {}, '单据明细')), linesBox),
    el('p', { class: 'field-hint mt-2' }, isStocktake
      ? '盘点单审核后按「实盘 − 账面」的差额调整库存，差异为正记盘盈、为负记盘亏。'
      : '单价为不含税单价，税额按 13% 自动计算。保存后单据处于「待审核」，审核后才影响库存与账务。')
  );

  function validate() {
    if (!draft.lines.length) return '请至少录入一行明细';
    const seen = new Set();
    for (const l of draft.lines) {
      const p = productById(l.productId);
      if (!p) return '存在无效商品行';
      // 同一商品拆成多行会让库存与金额重复计算，先合并
      if (seen.has(l.productId)) return `${p.name} 出现了多行，请合并为一行`;
      seen.add(l.productId);
      if (!isStocktake && !(Number(l.qty) > 0)) return `${p.name} 的数量必须大于 0`;
      if (!isStocktake && Number(l.price) < 0) return `${p.name} 的单价不能为负数`;
      if (isStocktake && (l.qty === '' || l.qty === null || l.qty === undefined || Number.isNaN(Number(l.qty)))) return `${p.name} 缺少实盘数量`;
      if (isStocktake && Number(l.qty) < 0) return `${p.name} 的实盘数量不能是负数`;
    }
    if (isTransfer && draft.warehouseId === draft.toWarehouseId) return '调出仓库与调入仓库不能相同';
    return null;
  }

  openDialog({
    title: (isEdit ? '编辑 ' : '新增 ') + def.name,
    size: 'lg',
    content: body,
    actions: [
      { label: '取消', value: null },
      {
        label: '保存', kind: 'primary', onClick: async () => {
          const err = validate();
          if (err) { toast(err, 'err'); return false; }
          draft.lines.forEach((l) => { if (!isStocktake) l.amount = lineAmountOf(l); });
          draft.date = dateInput.value || draft.date;
          try {
            await saveDoc(draft);
          } catch (e) {
            // 别人先保存过：关掉表单，让用户在弹窗里选「看最新版」还是「覆盖」
            if (e.conflict) { closeDialog(null); setTimeout(() => askConflict(e), 100); return true; }
            throw e;
          }
          toast(isEdit ? '单据已保存' : '单据已创建，待审核', 'ok');
          rerender();
          return true;
        },
      },
      {
        label: '保存并审核', kind: 'primary', onClick: async () => {
          const err = validate();
          if (err) { toast(err, 'err'); return false; }
          draft.lines.forEach((l) => { if (!isStocktake) l.amount = lineAmountOf(l); });
          draft.date = dateInput.value || draft.date;
          try {
            await saveDoc(draft);
          } catch (e) {
            if (e.conflict) { closeDialog(null); setTimeout(() => askConflict(e), 100); return true; }
            throw e;
          }
          const res = await auditDoc(draft.id);
          if (res.ok) { toast('已审核，库存与账务同步更新', 'ok'); rerender(); return true; }
          if (res.code === 'over-return') {
            toast('单据已保存为待审核：退货数量超出已销售量', 'err');
            rerender();
            setTimeout(() => forceAudit(draft, res), 120);
            return true;
          }
          toast(res.msg + '（单据已保存为待审核）', 'err');
          rerender();
          return true;
        },
      },
    ],
  });
}

/* ---------------- 单据详情 ---------------- */

function openDocDetail(doc) {
  const def = DOC_TYPES[doc.type];
  const body = el('div');

  const info = el('div', { class: 'detail-head' });
  const kv = (k, v) => info.append(el('div', {}, el('div', { class: 'k' }, k), el('div', { class: 'v' }, v)));
  kv('单据号', doc.no);
  kv('单据日期', doc.date);
  if (def.partner) kv(def.partner === 'customer' ? '客户' : '供应商', partnerName(doc.partnerId));
  kv('仓库', doc.type === 'transfer'
    ? `${warehouseById(doc.warehouseId)?.name} → ${warehouseById(doc.toWarehouseId)?.name}`
    : (warehouseById(doc.warehouseId)?.name || '—'));
  kv('经办人', doc.clerk || '—');
  kv('状态', el('span', { html: statusBadge(doc.status) }));
  kv('审核时间', doc.auditedAt || '未审核');
  body.append(info);

  if (doc.remark) body.append(el('p', { class: 'field-hint mt-2' }, '备注：' + doc.remark));

  const isStocktake = doc.type === 'stocktake';
  const cols = isStocktake
    ? [
      { key: 'name', label: '商品', value: (l) => productById(l.productId)?.name || '—' },
      { key: 'spec', label: '规格', value: (l) => productById(l.productId)?.spec || '' },
      { key: 'bookQty', label: '账面', type: 'qty' },
      { key: 'qty', label: '实盘', type: 'qty' },
      { key: 'diff', label: '差异', type: 'qty', value: (l) => l.qty - l.bookQty, sortValue: (l) => l.qty - l.bookQty },
    ]
    : [
      { key: 'name', label: '商品', value: (l) => productById(l.productId)?.name || '—' },
      { key: 'spec', label: '规格', value: (l) => productById(l.productId)?.spec || '' },
      { key: 'unit', label: '单位', value: (l) => productById(l.productId)?.unit || '' },
      { key: 'qty', label: '数量', type: 'qty' },
      { key: 'price', label: '单价', type: 'money', render: (l) => fmtMoney(l.price) },
      { key: 'amount', label: '金额', type: 'money', value: (l) => lineAmount(l), render: (l) => fmtMoney(lineAmount(l)) },
    ];

  const net = docNet(doc), tax = docTax(doc), total = docTotal(doc);
  const table = dataTable({
    caption: `${def.name} ${doc.no} 明细`,
    columns: cols,
    rows: doc.lines,
    minWidth: 600,
    footer: isStocktake ? null : [
      { label: '', text: '合计' },
      { label: '', text: '' },
      { label: '', text: '' },
      { label: '数量', text: fmtQty(docQty(doc)), class: 'num' },
      { label: '', text: '' },
      { label: '金额', text: fmtMoney(net), class: 'money' },
    ],
  });
  body.append(el('div', { class: 'mt-3' }, table.node));

  if (!isStocktake) {
    body.append(el('div', { class: 'doc-total' },
      el('span', {}, '金额合计 ', el('b', {}, fmtMoney(net))),
      el('span', {}, '税额 ', el('b', {}, fmtMoney(tax))),
      el('span', {}, '价税合计 ', el('b', { style: { fontSize: '15px' } }, '¥' + fmtMoney(total)))
    ));
  }

  const v = can('finance.view') ? docVoucher(doc) : null;
  if (v && doc.status === 'audited') {
    const vt = dataTable({
      caption: '系统生成的记账凭证',
      columns: [
        { key: 'subject', label: '会计科目' },
        { key: 'debit', label: '借方', type: 'money', render: (l) => (l.debit ? fmtMoney(l.debit) : '') },
        { key: 'credit', label: '贷方', type: 'money', render: (l) => (l.credit ? fmtMoney(l.credit) : '') },
      ],
      rows: v.lines,
      minWidth: 420,
      footer: [
        { label: '', text: '合计' },
        { label: '借方', text: fmtMoney(v.lines.reduce((s, l) => s + l.debit, 0)), class: 'money' },
        { label: '贷方', text: fmtMoney(v.lines.reduce((s, l) => s + l.credit, 0)), class: 'money' },
      ],
    });
    body.append(el('div', { class: 'mt-3' },
      el('div', { class: 'row', style: { marginBottom: '6px' } },
        el('strong', { style: { fontSize: '12.5px' } }, '记账凭证'),
        el('span', { class: 'text-ink3', style: { fontSize: '11.5px' } }, '审核时自动生成，借贷平衡')),
      vt.node));
  }

  const actions = [];
  const mine = canDoc(doc.type);
  if (doc.status === 'draft' && mine) {
    actions.push({ label: '编辑', onClick: () => { closeDialog(); setTimeout(() => openDocForm(doc.type, doc), 60); } });
    actions.push({
      label: '审核', kind: 'primary', onClick: async () => {
        const res = await auditDoc(doc.id);
        if (res.ok) { toast('审核通过', 'ok'); rerender(); return true; }
        if (res.code === 'over-return') {
          closeDialog(null);
          setTimeout(() => forceAudit(doc, res), 100);
          return true;
        }
        toast(res.msg, 'err'); return false;
      },
    });
    actions.push({
      label: '作废', kind: 'danger', onClick: () => {
        closeDialog();
        setTimeout(() => openVoidDialog(doc), 60);
        return true;
      },
    });
    actions.push({
      label: '删除', onClick: async () => {
        const ok = await confirmDialog(
          `草稿 ${doc.no} 将被彻底删除，无法恢复。\n如果只是想让它不参与账务、又要留个记录，请改用「作废」。`,
          { title: '删除草稿', okLabel: '确认删除', danger: true }
        );
        if (!ok) { setTimeout(() => openDocDetail(doc), 60); return false; }
        try {
          await removeDoc(doc.id);
          toast('草稿已删除', 'ok');
          rerender();
          return true;
        } catch (e) {
          toast(e.message, 'err');
          setTimeout(() => openDocDetail(doc), 60);
          return false;
        }
      },
    });
  } else if (doc.status === 'audited' && mine) {
    actions.push({
      label: '反审核', kind: 'danger', onClick: async () => {
        const res = await unauditDoc(doc.id);
        if (res.ok) { toast('已反审核', 'ok'); rerender(); return true; }
        toast(res.msg, 'err'); return false;
      },
    });
    actions.push({
      label: '作废', kind: 'danger', onClick: () => {
        closeDialog();
        setTimeout(() => openVoidDialog(doc), 60);
        return true;
      },
    });
  } else if (doc.status === 'void' && realRole() === 'admin') {
    actions.push({
      label: '删除', onClick: async () => {
        const ok = await confirmDialog(
          `${doc.no} 已作废，删除会连单据记录一起清掉，无法恢复。`,
          { title: '删除已作废单据', okLabel: '确认删除', danger: true }
        );
        if (!ok) { setTimeout(() => openDocDetail(doc), 60); return false; }
        try {
          await removeDoc(doc.id);
          toast('已删除', 'ok');
          rerender();
          return true;
        } catch (e) {
          toast(e.message, 'err');
          setTimeout(() => openDocDetail(doc), 60);
          return false;
        }
      },
    });
  }
  actions.push({ label: '关闭', value: null });

  openDialog({ title: `${def.name} · ${doc.no}`, size: 'lg', content: body, actions });
}

/** 作废确认：已审核的单据会先自动反审核，这里要把后果说清楚 */
function openVoidDialog(doc) {
  const def = DOC_TYPES[doc.type];
  const willUnaudit = doc.status === 'audited';
  const input = el('input', { class: 'input', maxlength: '120', placeholder: '例如：客户取消、开错仓库、重复录入' });

  const body = el('div', {},
    el('p', { class: 'text-ink2', style: { fontSize: '12.5px', lineHeight: '1.75' } },
      willUnaudit
        ? '这张单据已经审核。作废会先自动反审核（库存退回、应收应付同步冲回），再标记为作废。单据记录会保留在列表里，可以查到。'
        : '作废后单据记录保留、可在列表里查到，但不再参与库存与账务计算。'),
    el('div', { class: 'field', style: { marginTop: '12px' } },
      el('label', {}, '作废原因（选填，会写进备注）'),
      input));

  openDialog({
    title: `作废${def.name} · ${doc.no}`,
    size: 'sm',
    content: body,
    actions: [
      { label: '取消', value: false },
      {
        label: '确认作废', kind: 'danger', onClick: async () => {
          const r = await voidDoc(doc.id, input.value);
          if (!r.ok) { toast(r.msg, 'err'); return false; }
          toast('已作废', 'ok');
          rerender();
          return true;
        },
      },
    ],
  });
}
