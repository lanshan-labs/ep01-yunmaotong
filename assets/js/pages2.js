/* ============================================================
   pages2.js — 库存 / 财务 / 报表 / 基础资料 / 设置 / 路由表
   ============================================================ */

/* ---------------- 现存量查询 ---------------- */

function renderStockQuery() {
  const st = PAGE_STATE['stock-query'] || (PAGE_STATE['stock-query'] = { wh: 'all', kw: '', warnOnly: false });
  let rows = stockRows();
  if (st.wh !== 'all') rows = rows.filter((r) => r.warehouse.id === st.wh);
  if (st.warnOnly) rows = rows.filter((r) => r.qty < r.product.safe);
  if (st.kw) {
    const k = st.kw.trim().toLowerCase();
    rows = rows.filter((r) => (r.product.code + r.product.name + r.product.spec + r.warehouse.name).toLowerCase().includes(k));
  }
  const showMoney = can('finance.view');
  rows.sort((a, b) => (showMoney ? b.amount - a.amount : b.qty - a.qty));

  const wrap = el('div');
  wrap.append(pageHead({
    title: '现存量查询',
    sub: `实时结存 = 期初 + 已审核入出库 ± 调拨盘点 · 共 ${rows.length} 行`,
    actions: can('report.stock')
      ? [el('button', { class: 'btn btn-sm', onclick: () => navigate('rpt-stock') }, '查看收发存')]
      : [],
  }));

  const columns = [
    { key: 'code', label: '商品编码', value: (r) => r.product.code, type: 'mono', width: 100 },
    { key: 'name', label: '商品名称', value: (r) => r.product.name, width: 180 },
    { key: 'spec', label: '规格', value: (r) => r.product.spec },
    { key: 'wh', label: '仓库', value: (r) => r.warehouse.name, width: 90 },
    { key: 'qty', label: '结存数量', type: 'qty', render: (r) => `${fmtQty(r.qty)} ${escapeHtml(r.product.unit)}` },
    { key: 'safe', label: '安全库存', type: 'qty', width: 90, value: (r) => r.product.safe },
    showMoney ? { key: 'cost', label: '单位成本', type: 'money', render: (r) => fmtMoney(r.cost) } : null,
    showMoney ? { key: 'amount', label: '结存金额', type: 'money', render: (r) => fmtMoney(r.amount) } : null,
    {
      key: 'flag', label: '状态', type: 'html', sortable: false,
      render: (r) => (r.qty < r.product.safe
        ? '<span class="badge badge-warn">低于安全库存</span>'
        : r.qty <= 0 ? '<span class="badge badge-mute">无库存</span>' : '<span class="badge badge-ok">正常</span>'),
    },
  ].filter(Boolean);

  const totalAmount = rows.reduce((s, r) => s + r.amount, 0);
  const table = dataTable({
    caption: '现存量明细',
    columns, rows, minWidth: 980,
    footer: [
      { label: '', text: '合计' }, { label: '', text: '' }, { label: '', text: '' }, { label: '', text: '' },
      { label: '数量', text: fmtQty(rows.reduce((s, r) => s + r.qty, 0)), class: 'num' },
      { label: '', text: '' },
      ...(showMoney
        ? [{ label: '', text: '' }, { label: '金额', text: fmtMoney(totalAmount), class: 'money' }]
        : []),
      { label: '', text: '' },
    ],
  });

  const toolbar = el('div', { class: 'toolbar' },
    el('div', { class: 'filters' },
      el('label', {}, '仓库'),
      (() => {
        const sel = el('select', { class: 'select', id: 'stockWh' });
        sel.append(el('option', { value: 'all', selected: st.wh === 'all' ? true : null }, '全部仓库'));
        DB.warehouses.forEach((w) => sel.append(el('option', { value: w.id, selected: st.wh === w.id ? true : null }, w.name)));
        sel.addEventListener('change', () => { st.wh = sel.value; rerender(); });
        return sel;
      })(),
      el('input', {
        class: 'input', type: 'search', placeholder: '商品 / 规格 / 仓库', value: st.kw, id: 'stockKw', style: { minWidth: '190px' },
        oninput: debounce((e) => { st.kw = e.target.value; refocus('stockKw', e.target.selectionStart); rerender(); }, 240),
      }),
      (() => {
        const b = el('button', { class: 'btn btn-sm' }, st.warnOnly ? '只看预警 ✓' : '只看预警');
        if (st.warnOnly) b.classList.add('btn-danger');
        b.addEventListener('click', () => { st.warnOnly = !st.warnOnly; rerender(); });
        return b;
      })()
    ),
    el('div', { class: 'spacer' }),
    el('span', { class: 'text-ink3', style: { fontSize: '11.5px' } },
      showMoney
        ? `库存总值 ¥${fmtMoney(totalAmount)}`
        : `${rows.length} 行 · 在库 ${DB.products.filter((p) => stockOf(p.id) > 0).length} 种`)
  );

  wrap.append(el('section', { class: 'card' }, toolbar, table.node));
  return { title: '现存量查询', group: '库存管理', node: wrap };
}

/* ---------------- 收付款 ---------------- */

function renderPaymentList(kind) {
  const isReceipt = kind === 'receipt';
  const title = isReceipt ? '收款单' : '付款单';
  const st = PAGE_STATE['pay-' + kind] || (PAGE_STATE['pay-' + kind] = { page: 1, kw: '' });

  let rows = DB.payments.filter((p) => p.kind === kind);
  const monthTotal = rows.filter((p) => monthOf(p.date) === currentMonth()).reduce((s, p) => s + p.amount, 0);
  if (st.kw) {
    const k = st.kw.trim().toLowerCase();
    rows = rows.filter((p) => (p.no + partnerName(p.partnerId) + p.method).toLowerCase().includes(k));
  }
  rows.sort((a, b) => b.date.localeCompare(a.date));

  const size = 15;
  const pages = Math.max(1, Math.ceil(rows.length / size));
  if (st.page > pages) st.page = pages;
  const pageRows = rows.slice((st.page - 1) * size, st.page * size);

  const wrap = el('div');
  wrap.append(pageHead({
    title,
    sub: `${isReceipt ? '客户回款' : '供应商付款'}登记 · 共 ${rows.length} 笔`,
    actions: can('finance.pay')
      ? [el('button', { class: 'btn btn-primary', onclick: () => openPaymentForm(kind) }, `＋ 新增${title}`)]
      : [],
  }));

  const kpiGrid = el('div', { class: 'kpi-grid', style: { gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))' } },
    el('div', { class: 'kpi' },
      el('div', { class: 'kpi-label' }, `${Number(currentMonth().slice(5))} 月${isReceipt ? '收款' : '付款'}合计`),
      el('div', { class: 'kpi-value' }, fmtMoney(monthTotal), el('span', { class: 'unit' }, '元'))),
    el('div', { class: 'kpi' },
      el('div', { class: 'kpi-label' }, `${isReceipt ? '应收' : '应付'}余额`),
      el('div', { class: 'kpi-value' }, fmtMoney(isReceipt ? arTotal() : apTotal()), el('span', { class: 'unit' }, '元')),
      el('div', { class: 'kpi-foot' }, el('span', {}, isReceipt ? `${arSummary().filter((r) => r.balance > 0).length} 家客户` : `${apSummary().filter((r) => r.balance > 0).length} 家供应商`)))
  );
  wrap.append(kpiGrid);

  const columns = [
    { key: 'no', label: '单据号', type: 'mono', width: 150 },
    { key: 'date', label: '日期', type: 'date', width: 100 },
    { key: 'partner', label: isReceipt ? '客户' : '供应商', value: (r) => partnerName(r.partnerId), width: 220 },
    { key: 'amount', label: '金额', type: 'money', render: (r) => '¥' + fmtMoney(r.amount) },
    { key: 'method', label: '结算方式', width: 100 },
    { key: 'clerk', label: '经办人', width: 90 },
    { key: 'remark', label: '摘要' },
    {
      key: 'ops', label: '操作', type: 'html', sortable: false, width: 70,
      render: (r) => {
        const b = el('span', { class: 'link', style: { color: 'var(--ink-2)' } }, '删除');
        b.addEventListener('click', () => {
          confirmDialog(`删除后「${partnerName(r.partnerId)}」的${isReceipt ? '应收' : '应付'}余额会相应增加，确认删除？`, { title: '删除 ' + r.no, danger: true })
            .then(async (ok) => {
              if (!ok) return;
              try { await removePayment(r.id); toast('已删除', 'ok'); rerender(); }
              catch (e) { toast(e.message, 'err'); }
            });
        });
        return b;
      },
    },
  ];

  const table = dataTable({ caption: title + '列表', columns, rows: pageRows, minWidth: 860 });

  wrap.append(el('section', { class: 'card' },
    el('div', { class: 'toolbar' },
      el('div', { class: 'filters' },
        el('input', {
          class: 'input', type: 'search', placeholder: '单号 / 往来单位 / 方式', value: st.kw, id: 'payKw', style: { minWidth: '230px' },
          oninput: debounce((e) => { st.kw = e.target.value; st.page = 1; refocus('payKw', e.target.selectionStart); rerender(); }, 240),
        })
      )),
    table.node,
    pages > 1 ? pager({ total: rows.length, page: st.page, size, onChange: (p) => { st.page = p; rerender(); } }) : null
  ));

  return { title, group: '财务管理', node: wrap };
}

function openPaymentForm(kind) {
  if (!can('finance.pay')) { toast('你的角色不能登记收付款', 'err'); return; }
  const isReceipt = kind === 'receipt';
  const pool = isReceipt ? customers() : suppliers();
  const pay = {
    id: uid('pay'),
    no: '',
    kind, date: todayISO(),
    partnerId: pool[0]?.id || null,
    amount: 0,
    method: '银行转账',
    remark: '',
    clerk: (MEMBER && MEMBER.name) || '王敏',
  };

  const grid = el('div', { class: 'form-grid cols-2' });
  const field = (label, control, span = false) => {
    const f = el('div', { class: 'field' + (span ? ' span-2' : '') }, el('label', {}, label));
    f.append(control);
    return f;
  };

  grid.append(field('单据号', el('input', { class: 'input', value: '保存时自动生成', readonly: true })));
  const dateInput = el('input', { class: 'input', type: 'date', value: pay.date });
  dateInput.addEventListener('change', () => { pay.date = dateInput.value; });
  grid.append(field('日期', dateInput));

  const psel = el('select', { class: 'select' });
  pool.forEach((p) => psel.append(el('option', { value: p.id }, `${p.name}（当前余额 ¥${fmtMoney(partnerBalance(p.id, isReceipt ? 'ar' : 'ap').balance)}）`)));
  psel.addEventListener('change', () => { pay.partnerId = psel.value; refreshAmountHint(); });
  pay.partnerId = pool[0]?.id;
  grid.append(field(isReceipt ? '客户' : '供应商', psel, true));

  const amt = el('input', { class: 'input', type: 'number', min: '0', step: '0.01', value: '', placeholder: '0.00' });
  const amtHint = el('p', { class: 'field-hint', style: { marginTop: '5px' } });
  const amtField = field(`本次${isReceipt ? '收款' : '付款'}金额`, amt);
  amtField.append(amtHint);
  grid.append(amtField);

  /** 当前未收/未付合计，以及已经存在的预收预付 */
  function outstanding() {
    const { rows, prepaid } = partnerBalance(pay.partnerId, isReceipt ? 'ar' : 'ap');
    const open = rows.reduce((s, r) => s + Math.max(r.open, 0), 0);
    return { open: Math.round(open * 100) / 100, prepaid: Math.round((prepaid || 0) * 100) / 100 };
  }

  function refreshAmountHint() {
    amtHint.className = 'field-hint';
    if (!pay.partnerId) { amtHint.textContent = ''; return; }
    const { open, prepaid } = outstanding();
    const label = isReceipt ? '应收' : '应付';
    const tail = prepaid > 0.005 ? `，已有${isReceipt ? '预收' : '预付'} ¥${fmtMoney(prepaid)}` : '';

    if (!(pay.amount > 0)) {
      amtHint.textContent = `当前${label} ¥${fmtMoney(open)}${tail}`;
      return;
    }
    const over = Math.round((pay.amount - open) * 100) / 100;
    if (over > 0.005) {
      amtHint.className = 'field-err';
      amtHint.textContent = `超出${label} ¥${fmtMoney(over)}，登记后会形成${isReceipt ? '预收' : '预付'}款${tail}`;
    } else {
      amtHint.textContent = `当前${label} ¥${fmtMoney(open)}，本笔登记后剩余 ¥${fmtMoney(Math.max(0, open - pay.amount))}`;
    }
  }
  amt.addEventListener('input', () => { pay.amount = Number(amt.value) || 0; refreshAmountHint(); });
  refreshAmountHint();

  const method = el('select', { class: 'select' });
  ['银行转账', '银行承兑', '电汇', '现金', '票据'].forEach((m) => method.append(el('option', { value: m }, m)));
  method.addEventListener('change', () => { pay.method = method.value; });
  grid.append(field('结算方式', method));

  const remark = el('input', { class: 'input', placeholder: isReceipt ? '货款回收' : '支付货款' });
  remark.addEventListener('input', () => { pay.remark = remark.value; });
  grid.append(field('摘要', remark, true));

  // 超额不直接拒绝（预收预付款是正常业务），但要让人再确认一次 —— 绝大多数超额是少打/多打一个零
  let overArmed = false;

  openDialog({
    title: `新增${isReceipt ? '收款单' : '付款单'}`,
    content: grid,
    actions: [
      { label: '取消', value: null },
      {
        label: '保存', kind: 'primary', onClick: async () => {
          if (!pay.partnerId) { toast('请选择往来单位', 'err'); return false; }
          if (!(pay.amount > 0)) { toast('金额必须大于 0', 'err'); return false; }

          const { open } = outstanding();
          const over = Math.round((pay.amount - open) * 100) / 100;
          if (over > 0.005 && !overArmed) {
            overArmed = true;
            amtHint.className = 'field-err';
            amtHint.textContent = `超出${isReceipt ? '应收' : '应付'} ¥${fmtMoney(over)}，会形成${isReceipt ? '预收' : '预付'}款。确认无误请再点一次「保存」。`;
            toast('金额超出当前余额，请再点一次保存确认', 'err');
            return false;
          }

          pay.remark = pay.remark || (isReceipt ? '货款回收' : '支付货款');
          try {
            await savePayment(pay);
          } catch (e) {
            toast(e.message, 'err');
            return false;
          }
          toast(`${isReceipt ? '收款' : '付款'}已登记`, 'ok');
          rerender();
          return true;
        },
      },
    ],
  });
}

/* ---------------- 应收 / 应付 ---------------- */

function renderReceivable() {
  const rows = arSummary().sort((a, b) => b.balance - a.balance);
  const total = rows.reduce((s, r) => s + r.balance, 0);
  const overdue = rows.reduce((s, r) => s + r.buckets.d90 + r.buckets.over, 0);

  const wrap = el('div');
  wrap.append(pageHead({
    title: '应收账款',
    sub: '按客户汇总，账龄按「单据日期 → 今天」计算，回款按单据先后顺序冲销；余额已扣预收款，负数即客户预存',
    actions: can('finance.pay')
      ? [el('button', { class: 'btn btn-primary', onclick: () => openPaymentForm('receipt') }, '＋ 登记收款')]
      : [],
  }));

  wrap.append(el('div', { class: 'kpi-grid', style: { gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))' } },
    el('div', { class: 'kpi' }, el('div', { class: 'kpi-label' }, '应收总额'), el('div', { class: 'kpi-value' }, fmtMoney(total), el('span', { class: 'unit' }, '元'))),
    el('div', { class: 'kpi' }, el('div', { class: 'kpi-label' }, '90 天以上'), el('div', { class: 'kpi-value', style: { color: overdue > 0 ? 'var(--danger)' : '' } }, fmtMoney(overdue), el('span', { class: 'unit' }, '元'))),
    el('div', { class: 'kpi' }, el('div', { class: 'kpi-label' }, '涉及客户'), el('div', { class: 'kpi-value' }, String(rows.length), el('span', { class: 'unit' }, '家')))
  ));

  const columns = [
    { key: 'name', label: '客户', value: (r) => r.partner.name, width: 220 },
    { key: 'level', label: '等级', value: (r) => r.partner.level, width: 60 },
    { key: 'settle', label: '结算方式', value: (r) => r.partner.settle, width: 100 },
    { key: 'balance', label: '应收余额', type: 'money', render: (r) => fmtMoney(r.balance) },
    { key: 'd30', label: '30 天内', type: 'money', value: (r) => r.buckets.d30, render: (r) => (r.buckets.d30 ? fmtMoney(r.buckets.d30) : '—') },
    { key: 'd60', label: '31-60 天', type: 'money', value: (r) => r.buckets.d60, render: (r) => (r.buckets.d60 ? fmtMoney(r.buckets.d60) : '—') },
    { key: 'd90', label: '61-90 天', type: 'money', value: (r) => r.buckets.d90, render: (r) => (r.buckets.d90 ? fmtMoney(r.buckets.d90) : '—') },
    { key: 'over', label: '90 天以上', type: 'money', value: (r) => r.buckets.over, render: (r) => (r.buckets.over ? `<span class="text-danger">${fmtMoney(r.buckets.over)}</span>` : '—') },
    {
      key: 'ops', label: '明细', type: 'html', sortable: false, width: 60,
      render: (r) => {
        const b = el('span', { class: 'link' }, '查看');
        b.addEventListener('click', () => openOpenDocs(r.partner, 'ar'));
        return b;
      },
    },
  ];

  const table = dataTable({
    caption: '应收账款账龄分析',
    columns, rows, minWidth: 940,
    footer: [
      { label: '', text: '合计' },
      { label: '', text: '' }, { label: '', text: '' },
      { label: '余额', text: fmtMoney(total), class: 'money' },
      { label: '', text: fmtMoney(rows.reduce((s, r) => s + r.buckets.d30, 0)), class: 'money' },
      { label: '', text: fmtMoney(rows.reduce((s, r) => s + r.buckets.d60, 0)), class: 'money' },
      { label: '', text: fmtMoney(rows.reduce((s, r) => s + r.buckets.d90, 0)), class: 'money' },
      { label: '', text: fmtMoney(rows.reduce((s, r) => s + r.buckets.over, 0)), class: 'money' },
      { label: '', text: '' },
    ],
  });

  wrap.append(el('section', { class: 'card' }, table.node));
  return { title: '应收账款', group: '财务管理', node: wrap };
}

function renderPayable() {
  const rows = apSummary().sort((a, b) => b.balance - a.balance);
  const total = rows.reduce((s, r) => s + r.balance, 0);
  const overdue = rows.reduce((s, r) => s + r.buckets.d90 + r.buckets.over, 0);

  const wrap = el('div');
  wrap.append(pageHead({
    title: '应付账款',
    sub: '按供应商汇总，付款按单据先后顺序冲销；余额已扣预付款，负数即已预付',
    actions: can('finance.pay')
      ? [el('button', { class: 'btn btn-primary', onclick: () => openPaymentForm('payment') }, '＋ 登记付款')]
      : [],
  }));

  wrap.append(el('div', { class: 'kpi-grid', style: { gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))' } },
    el('div', { class: 'kpi' }, el('div', { class: 'kpi-label' }, '应付总额'), el('div', { class: 'kpi-value' }, fmtMoney(total), el('span', { class: 'unit' }, '元'))),
    el('div', { class: 'kpi' }, el('div', { class: 'kpi-label' }, '90 天以上'), el('div', { class: 'kpi-value', style: { color: overdue > 0 ? 'var(--danger)' : '' } }, fmtMoney(overdue), el('span', { class: 'unit' }, '元'))),
    el('div', { class: 'kpi' }, el('div', { class: 'kpi-label' }, '涉及供应商'), el('div', { class: 'kpi-value' }, String(rows.length), el('span', { class: 'unit' }, '家')))
  ));

  const columns = [
    { key: 'name', label: '供应商', value: (r) => r.partner.name, width: 220 },
    { key: 'settle', label: '结算方式', value: (r) => r.partner.settle, width: 100 },
    { key: 'balance', label: '应付余额', type: 'money', render: (r) => fmtMoney(r.balance) },
    { key: 'd30', label: '30 天内', type: 'money', value: (r) => r.buckets.d30, render: (r) => (r.buckets.d30 ? fmtMoney(r.buckets.d30) : '—') },
    { key: 'd60', label: '31-60 天', type: 'money', value: (r) => r.buckets.d60, render: (r) => (r.buckets.d60 ? fmtMoney(r.buckets.d60) : '—') },
    { key: 'd90', label: '61-90 天', type: 'money', value: (r) => r.buckets.d90, render: (r) => (r.buckets.d90 ? fmtMoney(r.buckets.d90) : '—') },
    { key: 'over', label: '90 天以上', type: 'money', value: (r) => r.buckets.over, render: (r) => (r.buckets.over ? `<span class="text-danger">${fmtMoney(r.buckets.over)}</span>` : '—') },
    {
      key: 'ops', label: '明细', type: 'html', sortable: false, width: 60,
      render: (r) => {
        const b = el('span', { class: 'link' }, '查看');
        b.addEventListener('click', () => openOpenDocs(r.partner, 'ap'));
        return b;
      },
    },
  ];

  const table = dataTable({ caption: '应付账款账龄分析', columns, rows, minWidth: 900 });
  wrap.append(el('section', { class: 'card' }, table.node));
  return { title: '应付账款', group: '财务管理', node: wrap };
}

function openOpenDocs(partner, kind) {
  const { rows, prepaid } = partnerOpenDocs(partner.id, kind);
  const columns = [
    { key: 'no', label: '单据号', value: (r) => r.doc.no, type: 'mono' },
    { key: 'date', label: '日期', value: (r) => r.doc.date, type: 'date' },
    { key: 'type', label: '单据类型', value: (r) => docTypeName(r.doc.type) },
    { key: 'amount', label: '金额', type: 'money', render: (r) => fmtMoney(r.amount) },
    { key: 'settled', label: '已冲销', type: 'money', render: (r) => fmtMoney(r.settled) },
    { key: 'open', label: '未结', type: 'money', render: (r) => `<strong>${fmtMoney(r.open)}</strong>` },
    {
      key: 'age', label: '账龄', type: 'number', value: (r) => r.days,
      render: (r) => (r.open <= 0.005 ? '—' : `<span class="badge ${r.days > 90 ? 'badge-danger' : r.days > 60 ? 'badge-warn' : 'badge-mute'} badge-plain">${r.days} 天</span>`),
    },
  ];

  const body = el('div');
  body.append(el('div', { class: 'detail-head', style: { marginBottom: '12px' } },
    el('div', {}, el('div', { class: 'k' }, kind === 'ar' ? '客户' : '供应商'), el('div', { class: 'v' }, partner.name)),
    el('div', {}, el('div', { class: 'k' }, '未结余额'), el('div', { class: 'v' }, '¥' + fmtMoney(rows.reduce((s, r) => s + r.open, 0) - prepaid))),
    el('div', {}, el('div', { class: 'k' }, '预收/预付'), el('div', { class: 'v' }, '¥' + fmtMoney(prepaid))),
    el('div', {}, el('div', { class: 'k' }, '单据张数'), el('div', { class: 'v' }, String(rows.length))),
  ));
  body.append(dataTable({ caption: `${partner.name} 往来明细`, columns, rows, minWidth: 700 }).node);

  openDialog({ title: `${partner.name} · ${kind === 'ar' ? '应收' : '应付'}明细`, size: 'lg', content: body, actions: [{ label: '关闭', value: null }] });
}

/* ---------------- 记账凭证 ---------------- */

function renderVouchers() {
  const st = PAGE_STATE.vouchers || (PAGE_STATE.vouchers = { month: 'all' });
  const all = buildVouchers();
  const rows = (st.month === 'all' ? all : all.filter((v) => monthOf(v.date) === st.month)).slice().reverse();

  const wrap = el('div');
  wrap.append(pageHead({
    title: '记账凭证',
    sub: '由已审核的采购入库、销售出库、退货单自动生成，借贷平衡',
    actions: [el('span', { class: 'badge badge-info badge-plain' }, `共 ${rows.length} 张凭证`)],
  }));

  const columns = [
    { key: 'no', label: '凭证号', type: 'mono', width: 130 },
    { key: 'date', label: '日期', type: 'date', width: 100 },
    { key: 'summary', label: '摘要' },
    { key: 'source', label: '来源单据', type: 'mono', width: 150 },
    {
      key: 'debit', label: '借方合计', type: 'money',
      value: (v) => v.lines.reduce((s, l) => s + l.debit, 0),
      render: (v) => fmtMoney(v.lines.reduce((s, l) => s + l.debit, 0)),
    },
    {
      key: 'lines', label: '分录', type: 'html', sortable: false, width: 60,
      render: (v) => {
        const b = el('span', { class: 'link' }, '查看');
        b.addEventListener('click', () => openVoucher(v));
        return b;
      },
    },
  ];

  const table = dataTable({
    caption: '记账凭证列表', columns, rows, minWidth: 800,
    footer: [
      { label: '', text: '合计' }, { label: '', text: '' }, { label: '', text: '' }, { label: '', text: '' },
      { label: '借方', text: fmtMoney(rows.reduce((s, v) => s + v.lines.reduce((a, l) => a + l.debit, 0), 0)), class: 'money' },
      { label: '', text: '' },
    ],
  });

  wrap.append(el('section', { class: 'card' },
    el('div', { class: 'toolbar' },
      el('div', { class: 'filters' },
        el('label', {}, '会计期间'),
        (() => {
          const sel = el('select', { class: 'select' });
          sel.append(el('option', { value: 'all', selected: st.month === 'all' ? true : null }, '全部期间'));
          monthOptions().forEach((m) => sel.append(el('option', { value: m, selected: st.month === m ? true : null }, monthLabel(m))));
          sel.addEventListener('change', () => { st.month = sel.value; rerender(); });
          return sel;
        })()
      )),
    table.node
  ));

  return { title: '记账凭证', group: '财务管理', node: wrap };
}

function openVoucher(v) {
  const net = v.lines.reduce((s, l) => s + l.debit, 0);
  const columns = [
    { key: 'subject', label: '会计科目' },
    { key: 'debit', label: '借方金额', type: 'money', render: (l) => (l.debit ? fmtMoney(l.debit) : '') },
    { key: 'credit', label: '贷方金额', type: 'money', render: (l) => (l.credit ? fmtMoney(l.credit) : '') },
  ];
  const body = el('div');
  body.append(el('div', { class: 'detail-head' },
    el('div', {}, el('div', { class: 'k' }, '凭证号'), el('div', { class: 'v' }, v.no)),
    el('div', {}, el('div', { class: 'k' }, '日期'), el('div', { class: 'v' }, v.date)),
    el('div', {}, el('div', { class: 'k' }, '摘要'), el('div', { class: 'v' }, v.summary)),
    el('div', {}, el('div', { class: 'k' }, '来源'), el('div', { class: 'v' }, v.source)),
  ));
  body.append(el('div', { class: 'mt-3' }, dataTable({
    caption: '会计分录', columns, rows: v.lines, minWidth: 480,
    footer: [
      { label: '', text: '合计' },
      { label: '借方', text: fmtMoney(net), class: 'money' },
      { label: '贷方', text: fmtMoney(v.lines.reduce((s, l) => s + l.credit, 0)), class: 'money' },
    ],
  }).node));
  openDialog({ title: '凭证 ' + v.no, size: 'sm', content: body, actions: [{ label: '关闭', value: null }] });
}

/* ---------------- 报表 ---------------- */

function reportToolbar(st) {
  return el('div', { class: 'toolbar' },
    el('div', { class: 'filters' },
      el('label', {}, '会计期间'),
      (() => {
        const sel = el('select', { class: 'select' });
        monthOptions().forEach((m) => sel.append(el('option', { value: m, selected: st.month === m ? true : null }, monthLabel(m))));
        sel.addEventListener('change', () => { st.month = sel.value; rerender(); });
        return sel;
      })()
    ),
    el('div', { class: 'spacer' }),
    el('span', { class: 'text-ink3', style: { fontSize: '11.5px' } }, '数据口径：已审核单据 · 不含税金额')
  );
}

function renderGrossReport() {
  const st = PAGE_STATE.gross || (PAGE_STATE.gross = { month: activeMonth() });
  const { start, end } = monthRange(st.month);
  const rows = grossByProduct(start, end);
  const total = rows.reduce((s, r) => ({
    qty: s.qty + r.qty, revenue: s.revenue + r.revenue, cost: s.cost + r.cost, gross: s.gross + r.gross,
  }), { qty: 0, revenue: 0, cost: 0, gross: 0 });

  const wrap = el('div');
  wrap.append(pageHead({ title: '销售毛利表', sub: `${monthLabel(st.month)} · 按商品汇总` }));

  const columns = [
    { key: 'code', label: '商品编码', value: (r) => r.product.code, type: 'mono', width: 100 },
    { key: 'name', label: '商品名称', value: (r) => r.product.name, width: 190 },
    { key: 'cat', label: '分类', value: (r) => r.product.category, width: 90 },
    { key: 'qty', label: '销售数量', type: 'qty', render: (r) => `${fmtQty(r.qty)} ${escapeHtml(r.product.unit)}` },
    { key: 'revenue', label: '销售收入', type: 'money', render: (r) => fmtMoney(r.revenue) },
    { key: 'cost', label: '销售成本', type: 'money', render: (r) => fmtMoney(r.cost) },
    { key: 'gross', label: '毛利', type: 'money', render: (r) => `<strong>${fmtMoney(r.gross)}</strong>` },
    {
      key: 'rate', label: '毛利率', type: 'number', value: (r) => r.rate,
      render: (r) => `<span class="badge ${r.rate >= 35 ? 'badge-ok' : r.rate >= 20 ? 'badge-warn' : 'badge-danger'} badge-plain">${r.rate.toFixed(1)}%</span>`,
    },
  ];

  const table = dataTable({
    caption: '销售毛利表', columns, rows, minWidth: 900,
    footer: [
      { label: '', text: '合计' }, { label: '', text: '' }, { label: '', text: '' },
      { label: '数量', text: fmtQty(total.qty), class: 'num' },
      { label: '收入', text: fmtMoney(total.revenue), class: 'money' },
      { label: '成本', text: fmtMoney(total.cost), class: 'money' },
      { label: '毛利', text: fmtMoney(total.gross), class: 'money' },
      { label: '毛利率', text: total.revenue ? ((total.gross / total.revenue) * 100).toFixed(1) + '%' : '—', class: 'num' },
    ],
  });

  wrap.append(el('section', { class: 'card' }, reportToolbar(st), table.node));
  return { title: '销售毛利表', group: '报表中心', node: wrap };
}

function renderPurchaseReport() {
  const st = PAGE_STATE.purrpt || (PAGE_STATE.purrpt = { month: activeMonth() });
  const { start, end } = monthRange(st.month);
  const rows = [];
  DB.docs.forEach((d) => {
    if (d.status !== 'audited' || !['pur-in', 'pur-return'].includes(d.type)) return;
    if (d.date < start || d.date > end) return;
    d.lines.forEach((l) => rows.push({ doc: d, line: l }));
  });
  rows.sort((a, b) => a.doc.date.localeCompare(b.doc.date));

  const total = rows.reduce((s, r) => s + lineAmount(r.line), 0);

  const columns = [
    { key: 'date', label: '日期', value: (r) => r.doc.date, type: 'date', width: 100 },
    { key: 'no', label: '单据号', value: (r) => r.doc.no, type: 'mono', width: 150 },
    { key: 'type', label: '类型', value: (r) => (r.doc.type === 'pur-in' ? '入库' : '退货'), width: 70 },
    { key: 'partner', label: '供应商', value: (r) => partnerName(r.doc.partnerId), width: 200 },
    { key: 'product', label: '商品', value: (r) => productById(r.line.productId)?.name || '' },
    { key: 'qty', label: '数量', type: 'qty', value: (r) => r.line.qty },
    { key: 'price', label: '单价', type: 'money', value: (r) => r.line.price, render: (r) => fmtMoney(r.line.price) },
    { key: 'amount', label: '金额', type: 'money', value: (r) => lineAmount(r.line), render: (r) => fmtMoney(lineAmount(r.line)) },
  ];

  const wrap = el('div');
  wrap.append(pageHead({ title: '采购明细表', sub: `${monthLabel(st.month)} · 逐行展开入库与退货` }));
  wrap.append(el('section', { class: 'card' }, reportToolbar(st),
    dataTable({
      caption: '采购明细', columns, rows, minWidth: 980,
      footer: [
        { label: '', text: '合计' }, { label: '', text: '' }, { label: '', text: '' }, { label: '', text: '' },
        { label: '', text: '' }, { label: '数量', text: fmtQty(rows.reduce((s, r) => s + r.line.qty, 0)), class: 'num' },
        { label: '', text: '' }, { label: '金额', text: fmtMoney(total), class: 'money' },
      ],
    }).node));
  return { title: '采购明细表', group: '报表中心', node: wrap };
}

function renderStockReport() {
  const st = PAGE_STATE.stockrpt || (PAGE_STATE.stockrpt = { month: activeMonth() });
  const { start, end } = monthRange(st.month);
  const rows = stockFlow(start, end);
  const total = rows.reduce((s, r) => ({
    opening: s.opening + r.opening, inQty: s.inQty + r.inQty, outQty: s.outQty + r.outQty, closing: s.closing + r.closing,
  }), { opening: 0, inQty: 0, outQty: 0, closing: 0 });

  const columns = [
    { key: 'code', label: '商品编码', value: (r) => r.product.code, type: 'mono', width: 100 },
    { key: 'name', label: '商品名称', value: (r) => r.product.name, width: 190 },
    { key: 'spec', label: '规格', value: (r) => r.product.spec },
    { key: 'unit', label: '单位', value: (r) => r.product.unit, width: 60 },
    { key: 'opening', label: '期初结存', type: 'qty' },
    { key: 'inQty', label: '本期入库', type: 'qty', render: (r) => (r.inQty ? '+' + fmtQty(r.inQty) : '—') },
    { key: 'outQty', label: '本期出库', type: 'qty', render: (r) => (r.outQty ? '-' + fmtQty(r.outQty) : '—') },
    { key: 'closing', label: '期末结存', type: 'qty', render: (r) => `<strong>${fmtQty(r.closing)}</strong>` },
    { key: 'amount', label: '结存金额', type: 'money', value: (r) => r.closing * r.product.cost, render: (r) => fmtMoney(r.closing * r.product.cost) },
  ];

  const wrap = el('div');
  wrap.append(pageHead({ title: '库存收发存', sub: `${monthLabel(st.month)} · 期初 + 入库 − 出库 = 期末` }));
  wrap.append(el('section', { class: 'card' }, reportToolbar(st),
    dataTable({
      caption: '库存收发存汇总表', columns, rows, minWidth: 900,
      footer: [
        { label: '', text: '合计' }, { label: '', text: '' }, { label: '', text: '' }, { label: '', text: '' },
        { label: '期初', text: fmtQty(total.opening), class: 'num' },
        { label: '入库', text: fmtQty(total.inQty), class: 'num' },
        { label: '出库', text: fmtQty(total.outQty), class: 'num' },
        { label: '期末', text: fmtQty(total.closing), class: 'num' },
        { label: '金额', text: fmtMoney(rows.reduce((s, r) => s + r.closing * r.product.cost, 0)), class: 'money' },
      ],
    }).node));
  return { title: '库存收发存', group: '报表中心', node: wrap };
}

function renderProfit() {
  const st = PAGE_STATE.profit || (PAGE_STATE.profit = { month: activeMonth() });
  const vs = buildVouchers().filter((v) => monthOf(v.date) === st.month);
  const agg = new Map();
  vs.forEach((v) => v.lines.forEach((l) => {
    const cur = agg.get(l.subject) || { debit: 0, credit: 0 };
    cur.debit += l.debit;
    cur.credit += l.credit;
    agg.set(l.subject, cur);
  }));
  const get = (k) => agg.get(k) || { debit: 0, credit: 0 };

  const income = get(SUBJECTS.income).credit - get(SUBJECTS.income).debit;
  const cost = get(SUBJECTS.cost).debit - get(SUBJECTS.cost).credit;
  const gross = income - cost;
  const taxSurcharge = Math.round((income - cost) * 0.012 * 100) / 100;
  const admin = Math.round(income * 0.06 * 100) / 100;
  const selling = Math.round(income * 0.025 * 100) / 100;
  const profit = gross - taxSurcharge - admin - selling;
  const incomeTax = profit > 0 ? Math.round(profit * 0.25 * 100) / 100 : 0;
  const net = profit - incomeTax;

  const line = (label, amount, opts = {}) => {
    const row = el('tr', {},
      el('th', { scope: 'row', style: { paddingLeft: opts.indent ? '26px' : '12px', fontWeight: opts.bold ? '600' : '500' } }, label),
      el('td', { class: 'money', dataset: { label: '本期金额' } }, fmtMoney(amount))
    );
    if (opts.bold) row.style.background = 'var(--surface-3)';
    return row;
  };

  const tbody = el('tbody');
  tbody.append(
    line('一、营业收入', income, { bold: true }),
    line('减：营业成本', cost, { indent: true }),
    line('二、营业毛利', gross, { bold: true }),
    line('减：税金及附加', taxSurcharge, { indent: true }),
    line('　　销售费用', selling, { indent: true }),
    line('　　管理费用', admin, { indent: true }),
    line('三、利润总额', profit, { bold: true }),
    line('减：所得税费用', incomeTax, { indent: true }),
    line('四、净利润', net, { bold: true })
  );

  const table = el('table', { style: { width: '100%' } },
    el('caption', {}, `利润表 · ${monthLabel(st.month)}`),
    el('colgroup', {}, el('col', {}), el('col', { style: { width: '34%' } })),
    el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, '项目'), el('th', { scope: 'col', class: 'num' }, '本期金额（元）'))),
    tbody
  );

  const wrap = el('div');
  wrap.append(pageHead({
    title: '利润表',
    sub: `${monthLabel(st.month)} · 依据记账凭证汇总`,
    actions: [el('button', { class: 'btn btn-sm', onclick: () => window.print() }, '打印')],
  }));

  const grid = el('div', { class: 'cols split-even' });
  grid.append(el('section', { class: 'card' }, reportToolbar(st), el('div', { class: 'table-wrapper', style: { maxBlockSize: 'none' } }, table)));

  const side = el('div');
  side.append(card({
    title: '关键指标',
    body: el('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
      ...[
        ['营业收入', fmtMoney(income), ''],
        ['营业毛利', fmtMoney(gross), income ? '毛利率 ' + ((gross / income) * 100).toFixed(1) + '%' : ''],
        ['利润总额', fmtMoney(profit), profit > 0 ? '盈利' : '亏损'],
        ['净利润', fmtMoney(net), income ? '净利率 ' + ((net / income) * 100).toFixed(1) + '%' : ''],
      ].map(([k, v, note]) => el('div', { class: 'row', style: { justifyContent: 'space-between', alignItems: 'baseline' } },
        el('span', { class: 'text-ink2', style: { fontSize: '12px' } }, k),
        el('span', {}, el('strong', { class: 'num', style: { fontSize: '15px' } }, v), note ? el('span', { class: 'text-ink3', style: { fontSize: '11px', marginLeft: '6px' } }, note) : null)
      ))
    ),
  }));
  side.append(el('div', { class: 'mt-3' }, card({
    title: '口径说明',
    body: el('p', { class: 'field-hint', style: { lineHeight: '1.85' } },
      '营业收入与成本来自已审核的销售出库 / 退货凭证明细；税金及附加、销售费用、管理费用按收入的固定比例模拟计提（演示用），实际应接费用报销与固定资产折旧等模块。所得税按 25% 法定税率简化计算。'),
  })));

  grid.append(side);
  wrap.append(el('div', { class: 'mt-3' }, grid));
  return { title: '利润表', group: '报表中心', node: wrap };
}

/* ---------------- 基础资料 ---------------- */

function renderProducts() {
  const st = PAGE_STATE.products || (PAGE_STATE.products = { kw: '' });
  let rows = DB.products.slice();
  if (st.kw) {
    const k = st.kw.trim().toLowerCase();
    rows = rows.filter((p) => (p.code + p.name + p.spec + p.category).toLowerCase().includes(k));
  }

  const wrap = el('div');
  wrap.append(pageHead({
    title: '商品档案',
    sub: can('finance.view')
      ? `${DB.products.length} 个商品 · 成本价用于毛利与凭证核算`
      : `${DB.products.length} 个商品 · 售价与库存可查，成本价仅财务可见`,
    actions: can('base.write')
      ? [el('button', { class: 'btn btn-primary', onclick: () => openProductForm() }, '＋ 新增商品')]
      : [],
  }));

  const columns = [
    { key: 'code', label: '编码', type: 'mono', width: 100 },
    { key: 'name', label: '商品名称', width: 180 },
    { key: 'spec', label: '规格型号' },
    { key: 'unit', label: '单位', width: 60 },
    { key: 'category', label: '分类', width: 90 },
    can('finance.view') ? { key: 'cost', label: '成本价', type: 'money', render: (p) => fmtMoney(p.cost) } : null,
    { key: 'price', label: '销售价', type: 'money', render: (p) => fmtMoney(p.price) },
    { key: 'qty', label: '现存量', type: 'qty', value: (p) => stockOf(p.id), render: (p) => fmtQty(stockOf(p.id)) },
    { key: 'safe', label: '安全库存', type: 'qty', width: 90 },
    can('base.write') ? {
      key: 'ops', label: '操作', type: 'html', sortable: false, width: 60,
      render: (p) => {
        const b = el('span', { class: 'link' }, '编辑');
        b.addEventListener('click', () => openProductForm(p));
        return b;
      },
    } : null,
  ].filter(Boolean);

  const table = dataTable({ caption: '商品档案列表', columns, rows, minWidth: 900 });

  wrap.append(el('section', { class: 'card' },
    el('div', { class: 'toolbar' },
      el('div', { class: 'filters' },
        el('input', {
          class: 'input', type: 'search', placeholder: '编码 / 名称 / 规格 / 分类', value: st.kw, id: 'prodKw', style: { minWidth: '230px' },
          oninput: debounce((e) => { st.kw = e.target.value; refocus('prodKw', e.target.selectionStart); rerender(); }, 240),
        })
      )),
    table.node
  ));
  return { title: '商品档案', group: '基础资料', node: wrap };
}

function openProductForm(p = null) {
  if (!can('base.write')) { toast('只有管理员可以维护商品档案', 'err'); return; }
  const isEdit = !!p;
  const model = isEdit ? { ...p } : {
    id: uid('p'), code: 'WJ-' + String(1000 + DB.products.length + 1), name: '', spec: '', unit: '件',
    category: '法兰管件', cost: 0, price: 0, opening: 0, safe: 0,
  };

  const grid = el('div', { class: 'form-grid cols-2' });
  const field = (label, node, span = false) => {
    const f = el('div', { class: 'field' + (span ? ' span-2' : '') }, el('label', {}, label));
    f.append(node);
    return f;
  };
  const bind = (key, attrs = {}, numeric = false) => {
    const input = el('input', { class: 'input', value: model[key] ?? '', ...attrs });
    input.addEventListener('input', () => { model[key] = numeric ? Number(input.value) || 0 : input.value; });
    return input;
  };

  grid.append(field('商品编码', bind('code')));
  const nameInput = el('input', { class: 'input', value: model.name, placeholder: '如：不锈钢法兰 DN50' });
  nameInput.addEventListener('input', () => { model.name = nameInput.value; });
  const nameField = el('div', { class: 'field' }, el('label', {}, '商品名称'));
  nameField.append(nameInput);
  grid.append(nameField);

  const specInput = el('input', { class: 'input', value: model.spec, placeholder: '如：304 / PN16' });
  specInput.addEventListener('input', () => { model.spec = specInput.value; });
  const specField = el('div', { class: 'field' }, el('label', {}, '规格型号'));
  specField.append(specInput);
  grid.append(specField);

  const unitSel = el('select', { class: 'select' });
  ['件', '个', '套', '台', '米', '盒', '包', '桶', '支', '吨', '公斤'].forEach((u) => unitSel.append(el('option', { value: u, selected: model.unit === u ? true : null }, u)));
  unitSel.addEventListener('change', () => { model.unit = unitSel.value; });
  const unitField = el('div', { class: 'field' }, el('label', {}, '计量单位'));
  unitField.append(unitSel);
  grid.append(unitField);

  const catSel = el('select', { class: 'select' });
  ['法兰管件', '阀门', '紧固件', '传动件', '电机', '型材', '辅材', '其他'].forEach((c) => catSel.append(el('option', { value: c, selected: model.category === c ? true : null }, c)));
  catSel.addEventListener('change', () => { model.category = catSel.value; });
  const catField = el('div', { class: 'field' }, el('label', {}, '商品分类'));
  catField.append(catSel);
  grid.append(catField);

  grid.append(field('成本价（元）', bind('cost', { type: 'number', min: '0', step: '0.01' }, true)));
  grid.append(field('销售价（元）', bind('price', { type: 'number', min: '0', step: '0.01' }, true)));
  /* 已有审核单据的商品，期初库存是历史账的一部分，服务端会拒绝修改，这里直接锁住并说明 */
  const openingLocked = isEdit && DB.docs.some(
    (d) => d.status === 'audited' && (d.lines || []).some((l) => l.productId === model.id)
  );
  if (openingLocked) model.opening = Number(model.opening) || 0;
  const openingField = field('期初库存', bind('opening', { type: 'number', min: '0', disabled: openingLocked ? true : null }, true));
  if (openingLocked) {
    openingField.append(el('div', { style: { fontSize: '11px', color: 'var(--ink-3)', marginTop: '4px' } },
      '该商品已有审核单据，期初不能改；调整库存请开「库存盘点」单'));
  }
  grid.append(openingField);
  grid.append(field('安全库存', bind('safe', { type: 'number', min: '0' }, true)));

  openDialog({
    title: isEdit ? '编辑商品' : '新增商品',
    content: grid,
    actions: [
      { label: '取消', value: null },
      {
        label: '保存', kind: 'primary', onClick: async () => {
          if (!model.name.trim()) { toast('请填写商品名称', 'err'); return false; }
          if (!model.code.trim()) { toast('请填写商品编码', 'err'); return false; }
          if (DB.products.some((x) => x.code === model.code && x.id !== model.id)) { toast('商品编码已存在', 'err'); return false; }
          await saveProduct(model);
          toast('商品已保存', 'ok');
          rerender();
          return true;
        },
      },
    ],
  });
}

function renderPartners() {
  const st = PAGE_STATE.partners || (PAGE_STATE.partners = { type: 'all', kw: '' });
  let rows = DB.partners.slice();
  if (st.type !== 'all') rows = rows.filter((p) => p.type === st.type);
  if (st.kw) {
    const k = st.kw.trim().toLowerCase();
    rows = rows.filter((p) => (p.code + p.name + p.contact + p.phone).toLowerCase().includes(k));
  }

  const wrap = el('div');
  wrap.append(pageHead({
    title: '往来单位',
    sub: `客户 ${customers().length} 家 · 供应商 ${suppliers().length} 家`,
    actions: can('base.write')
      ? [el('button', { class: 'btn btn-primary', onclick: () => openPartnerForm() }, '＋ 新增往来单位')]
      : [],
  }));

  const columns = [
    { key: 'code', label: '编码', type: 'mono', width: 100 },
    { key: 'name', label: '名称', width: 220 },
    {
      key: 'type', label: '类型', type: 'html', sortable: false, width: 80,
      render: (p) => `<span class="badge ${p.type === 'customer' ? 'badge-info' : 'badge-mute'}">${p.type === 'customer' ? '客户' : '供应商'}</span>`,
    },
    { key: 'contact', label: '联系人', width: 90 },
    { key: 'phone', label: '电话', type: 'mono', width: 120 },
    { key: 'settle', label: '结算方式', width: 110 },
    can('finance.view') ? {
      key: 'balance', label: '往来余额', type: 'money',
      value: (p) => partnerBalance(p.id, p.type === 'customer' ? 'ar' : 'ap').balance,
      render: (p) => fmtMoney(partnerBalance(p.id, p.type === 'customer' ? 'ar' : 'ap').balance),
    } : null,
    can('base.write') ? {
      key: 'ops', label: '操作', type: 'html', sortable: false, width: 60,
      render: (p) => {
        const b = el('span', { class: 'link' }, '编辑');
        b.addEventListener('click', () => openPartnerForm(p));
        return b;
      },
    } : null,
  ].filter(Boolean);

  const table = dataTable({ caption: '往来单位列表', columns, rows, minWidth: 900 });

  wrap.append(el('section', { class: 'card' },
    el('div', { class: 'toolbar' },
      el('div', { class: 'filters' },
        (() => {
          const sel = el('select', { class: 'select' });
          [['all', '全部'], ['customer', '仅客户'], ['supplier', '仅供应商']].forEach(([v, l]) => sel.append(el('option', { value: v, selected: st.type === v ? true : null }, l)));
          sel.addEventListener('change', () => { st.type = sel.value; rerender(); });
          return sel;
        })(),
        el('input', {
          class: 'input', type: 'search', placeholder: '名称 / 联系人 / 电话', value: st.kw, id: 'partnerKw', style: { minWidth: '220px' },
          oninput: debounce((e) => { st.kw = e.target.value; refocus('partnerKw', e.target.selectionStart); rerender(); }, 240),
        })
      )),
    table.node
  ));
  return { title: '往来单位', group: '基础资料', node: wrap };
}

function openPartnerForm(p = null) {
  if (!can('base.write')) { toast('只有管理员可以维护往来单位', 'err'); return; }
  const isEdit = !!p;
  const model = isEdit ? { ...p } : { id: uid('n'), code: '', name: '', type: 'customer', contact: '', phone: '', settle: '月结30天', credit: 0, level: 'B' };

  const grid = el('div', { class: 'form-grid cols-2' });
  const field = (label, node) => {
    const f = el('div', { class: 'field' }, el('label', {}, label));
    f.append(node);
    return f;
  };

  const codeInput = el('input', { class: 'input', value: model.code, placeholder: 'KH-009 / GYS-007' });
  codeInput.addEventListener('input', () => { model.code = codeInput.value; });
  const nameInput = el('input', { class: 'input', value: model.name });
  nameInput.addEventListener('input', () => { model.name = nameInput.value; });

  const typeSel = el('select', { class: 'select' });
  [['customer', '客户'], ['supplier', '供应商']].forEach(([v, l]) => typeSel.append(el('option', { value: v, selected: model.type === v ? true : null }, l)));
  typeSel.addEventListener('change', () => { model.type = typeSel.value; });

  const contactInput = el('input', { class: 'input', value: model.contact });
  contactInput.addEventListener('input', () => { model.contact = contactInput.value; });

  const phoneInput = el('input', { class: 'input', value: model.phone });
  phoneInput.addEventListener('input', () => { model.phone = phoneInput.value; });

  const settleSel = el('select', { class: 'select' });
  ['现款现货', '月结30天', '月结60天', '月结90天', '货到付款'].forEach((s) => settleSel.append(el('option', { value: s, selected: model.settle === s ? true : null }, s)));
  settleSel.addEventListener('change', () => { model.settle = settleSel.value; });

  grid.append(field('编码', codeInput), field('类型', typeSel), field('名称', nameInput), field('联系人', contactInput), field('电话', phoneInput), field('结算方式', settleSel));

  openDialog({
    title: isEdit ? '编辑往来单位' : '新增往来单位',
    content: grid,
    actions: [
      { label: '取消', value: null },
      {
        label: '保存', kind: 'primary', onClick: async () => {
          if (!model.name.trim()) { toast('请填写单位名称', 'err'); return false; }
          if (!model.code.trim()) model.code = (model.type === 'customer' ? 'KH-' : 'GYS-') + String(DB.partners.length + 1).padStart(3, '0');
          if (DB.partners.some((x) => x.code === model.code && x.id !== model.id)) { toast('往来单位编码已存在', 'err'); return false; }
          await savePartner(model);
          toast('已保存', 'ok');
          rerender();
          return true;
        },
      },
    ],
  });
}

function renderWarehouses() {
  const wrap = el('div');
  wrap.append(pageHead({
    title: '仓库档案',
    sub: `${DB.warehouses.length} 个仓库`,
    actions: can('base.write')
      ? [el('button', { class: 'btn btn-primary', onclick: () => openWarehouseForm() }, '＋ 新增仓库')]
      : [],
  }));

  const rows = DB.warehouses.map((w) => {
    const items = stockRows().filter((r) => r.warehouse.id === w.id);
    return { ...w, kinds: items.filter((i) => i.qty > 0).length, qty: items.reduce((s, i) => s + i.qty, 0), amount: items.reduce((s, i) => s + i.amount, 0) };
  });

  const columns = [
    { key: 'code', label: '仓库编码', type: 'mono', width: 100 },
    { key: 'name', label: '仓库名称', width: 140 },
    { key: 'keeper', label: '保管员', width: 90 },
    { key: 'address', label: '地址' },
    { key: 'kinds', label: '在库品项', type: 'number' },
    { key: 'qty', label: '库存数量', type: 'qty', render: (r) => fmtQty(r.qty) },
    can('finance.view') ? { key: 'amount', label: '库存金额', type: 'money', render: (r) => fmtMoney(r.amount) } : null,
    can('base.write') ? {
      key: 'ops', label: '操作', type: 'html', sortable: false, width: 60,
      render: (r) => {
        const b = el('span', { class: 'link' }, '编辑');
        b.addEventListener('click', () => openWarehouseForm(r));
        return b;
      },
    } : null,
  ].filter(Boolean);

  wrap.append(el('section', { class: 'card' }, dataTable({ caption: '仓库档案', columns, rows, minWidth: 780 }).node));
  return { title: '仓库档案', group: '基础资料', node: wrap };
}

function openWarehouseForm(w = null) {
  if (!can('base.write')) { toast('只有管理员可以维护仓库档案', 'err'); return; }
  const isEdit = !!w;
  const model = isEdit ? { ...w } : { id: uid('w'), code: 'CK0' + (DB.warehouses.length + 1), name: '', keeper: '', address: '' };
  const grid = el('div', { class: 'form-grid cols-2' });
  const field = (label, key, attrs = {}) => {
    const input = el('input', { class: 'input', value: model[key] ?? '', ...attrs });
    input.addEventListener('input', () => { model[key] = input.value; });
    const f = el('div', { class: 'field' }, el('label', {}, label));
    f.append(input);
    return f;
  };
  grid.append(field('仓库编码', 'code'), field('仓库名称', 'name'), field('保管员', 'keeper'), field('地址', 'address'));

  openDialog({
    title: isEdit ? '编辑仓库' : '新增仓库',
    content: grid,
    actions: [
      { label: '取消', value: null },
      {
        label: '保存', kind: 'primary', onClick: async () => {
          if (!model.name.trim()) { toast('请填写仓库名称', 'err'); return false; }
          await saveWarehouse(model);
          toast('已保存', 'ok');
          rerender();
          return true;
        },
      },
    ],
  });
}

/* ---------------- 系统设置 ---------------- */

function renderSettings() {
  const wrap = el('div');
  wrap.append(pageHead({ title: '账套信息', sub: '公司主体与核算参数，影响单据头与凭证摘要' }));

  const grid = el('div', { class: 'form-grid cols-2' });
  const field = (label, key, attrs = {}) => {
    const input = el('input', { class: 'input', value: DB.meta[key] ?? '', ...attrs });
    input.addEventListener('input', () => { DB.meta[key] = input.value; });
    const f = el('div', { class: 'field' }, el('label', {}, label));
    f.append(input);
    return f;
  };
  grid.append(
    field('公司名称', 'company'),
    field('纳税人识别号', 'taxNo'),
    field('建账日期', 'periodStart', { type: 'date' }),
    field('联系电话', 'phone'),
    field('注册地址', 'address'),
    field('财务负责人', 'accountant')
  );

  const saveBtn = el('button', { class: 'btn btn-primary' }, '保存设置');
  saveBtn.addEventListener('click', async () => {
    try { await saveSettings(DB.meta); toast('设置已保存', 'ok'); rerender(); }
    catch (e) { toast(e.message, 'err'); }
  });

  const infoCard = card({ title: '公司信息', body: grid });
  infoCard.querySelector('.card-body').append(el('div', { class: 'mt-3' }, saveBtn));

  const statCard = card({
    title: '账套数据',
    body: el('div', { class: 'detail-head' },
      el('div', {}, el('div', { class: 'k' }, '单据总数'), el('div', { class: 'v' }, String(DB.docs.length))),
      el('div', {}, el('div', { class: 'k' }, '已审核'), el('div', { class: 'v' }, String(DB.docs.filter((d) => d.status === 'audited').length))),
      el('div', {}, el('div', { class: 'k' }, '待审核'), el('div', { class: 'v' }, String(DB.docs.filter((d) => d.status === 'draft').length))),
      el('div', {}, el('div', { class: 'k' }, '收付款单'), el('div', { class: 'v' }, String(DB.payments.length))),
      el('div', {}, el('div', { class: 'k' }, '凭证张数'), el('div', { class: 'v' }, String(buildVouchers().length))),
      el('div', {}, el('div', { class: 'k' }, '数据存储'), el('div', { class: 'v' }, '云端数据库')),
    ),
  });

  const dangerCard = card({
    title: '数据维护',
    sub: '数据存放在云端数据库，多人共用同一套账；以下操作仅管理员可用且不可撤销',
    body: (() => {
      const box = el('div', { class: 'row wrap' });
      const guard = () => {
        if (!MEMBER || MEMBER.role !== 'admin') { toast('只有管理员可以执行该操作', 'err'); return false; }
        return true;
      };
      const b1 = el('button', { class: 'btn' }, '重建演示账套');
      b1.addEventListener('click', () => {
        if (!guard()) return;
        confirmDialog('将清空云端全部单据、基础资料与收付款，重新生成 6 个月演示账套。会覆盖现有数据且无法撤销。', { title: '重建演示账套', danger: true, okLabel: '确认重建' })
          .then(async (ok) => {
            if (!ok) return;
            try { await clearAllData(); await seedDemoData(); toast('演示账套已重建', 'ok'); navigate('dashboard'); }
            catch (e) { toast(e.message, 'err'); }
          });
      });
      const b2 = el('button', { class: 'btn btn-danger' }, '清空全部业务数据');
      b2.addEventListener('click', () => {
        if (!guard()) return;
        confirmDialog('将删除云端所有单据、收付款与基础资料（不删除成员账号），且无法恢复。确认清空？', { title: '清空数据', danger: true, okLabel: '清空' })
          .then(async (ok) => {
            if (!ok) return;
            try { await clearAllData(); toast('业务数据已清空', 'ok'); rerender(); }
            catch (e) { toast(e.message, 'err'); }
          });
      });
      box.append(b1, b2);
      return box;
    })(),
  });

  const memberCard = (() => {
    const box = el('div');
    const isAdmin = MEMBER && MEMBER.role === 'admin';
    box.append(el('p', { class: 'field-hint' },
      isAdmin
        ? '新同事用手机号登录后会以「待审批」出现在这里，此时看不到任何数据。分配角色并点「批准启用」后才会生效。'
        : '只有管理员可以查看和调整成员权限。'));
    if (isAdmin) {
      const tbody = el('tbody');
      const reload = () => {
        clear(tbody);
        fetchMembers().then((list) => {
          clear(tbody);
          if (!list.length) { tbody.append(el('tr', {}, el('td', { colspan: '5' }, '暂无成员'))); return; }
          const pendingCount = list.filter((m) => !m.active).length;
          if (pendingCount) {
            const tr = el('tr', {}, el('td', { colspan: '5' },
              el('span', { class: 'badge badge-warn' }, pendingCount + ' 个账号等待审批')));
            tr.style.background = 'var(--warn-soft)';
            tbody.append(tr);
          }
          list.forEach((m) => {
            const isMe = SESSION && m.owner_id === sessionUid();
            const sel = el('select', { class: 'select', disabled: isMe ? true : null });
            Object.entries(ROLE_LABEL).forEach(([v, label]) => {
              if (v === 'pending') return;
              sel.append(el('option', { value: v, selected: m.role === v ? true : null }, label));
            });
            // 批准：按选中的角色启用；停用：立即失去全部权限
            const btn = el('button', {
              class: 'btn btn-sm' + (m.active ? '' : ' btn-primary'),
              type: 'button',
              disabled: isMe ? true : null,
            }, m.active ? '停用' : '批准启用');
            btn.addEventListener('click', async () => {
              btn.disabled = true;
              try {
                await setMemberRole(m.owner_id, sel.value, !m.active);
                toast(m.active ? '已停用，该账号立即失去全部权限' : '已批准启用，对方刷新后即可使用', 'ok');
                reload();
              } catch (e) { toast(e.message, 'err'); btn.disabled = false; }
            });
            const state = isMe
              ? el('span', { class: 'badge badge-info' }, '当前账号')
              : (m.active ? el('span', { class: 'badge badge-ok' }, '已启用') : el('span', { class: 'badge badge-warn' }, '待审批'));
            tbody.append(el('tr', {},
              el('td', {}, m.name || m.owner_id),
              el('td', {}, sel),
              el('td', {}, state),
              el('td', {}, fmtDate(m.created_at)),
              el('td', {}, btn)));
          });
        }).catch((e) => { box.append(el('p', { class: 'field-hint' }, e.message)); });
      };
      box.append(el('div', { class: 'table-wrapper', style: { marginTop: '10px' } }, el('table', {},
        el('thead', {}, el('tr', {}, el('th', {}, '成员'), el('th', {}, '角色'), el('th', {}, '状态'), el('th', {}, '加入时间'), el('th', {}, '操作'))),
        tbody)));
      reload();
    }
    return card({ title: '成员权限', body: box });
  })();

  wrap.append(el('div', { class: 'cols split-even' }, infoCard, statCard));
  wrap.append(el('div', { class: 'mt-3' }, memberCard));
  wrap.append(el('div', { class: 'mt-3' }, dangerCard));
  return { title: '账套信息', group: '系统设置', node: wrap };
}

/* ---------------- 全局搜索 ---------------- */

function renderSearch() {
  const q = (window.__searchQuery || '').trim();
  const wrap = el('div');
  wrap.append(pageHead({ title: `搜索「${q}」`, sub: '在单据、商品、往来单位中查找' }));

  if (!q) {
    wrap.append(el('section', { class: 'card' }, el('div', { class: 'empty' }, el('strong', {}, '请输入关键词'), el('span', {}, '支持单据号、商品名称、客户名称。'))));
    return { title: '搜索结果', group: '搜索', node: wrap };
  }

  const kl = q.toLowerCase();
  const docs = DB.docs.filter((d) => (d.no + partnerName(d.partnerId) + docTypeName(d.type)).toLowerCase().includes(kl)).slice(0, 12);
  const prods = DB.products.filter((p) => (p.code + p.name + p.spec).toLowerCase().includes(kl)).slice(0, 8);
  const parts = DB.partners.filter((p) => (p.code + p.name + p.contact).toLowerCase().includes(kl)).slice(0, 8);

  const docTable = dataTable({
    caption: `单据（${docs.length}）`,
    columns: [
      { key: 'no', label: '单据号', type: 'mono' },
      { key: 'type', label: '类型', value: (d) => docTypeName(d.type) },
      { key: 'date', label: '日期', type: 'date' },
      { key: 'partner', label: '往来单位', value: (d) => partnerName(d.partnerId) },
      { key: 'amount', label: '价税合计', type: 'money', render: (d) => fmtMoney(docTotal(d)) },
      { key: 'status', label: '状态', type: 'html', sortable: false, render: (d) => statusBadge(d.status) },
    ],
    rows: docs, minWidth: 640, empty: '没有匹配的单据',
    onRowClick: (d) => openDocDetail(d),
  });

  const grid = el('div', { class: 'cols cols-2' });
  grid.append(
    sectionOf('商品', prods.map((p) => el('div', { class: 'row', style: { justifyContent: 'space-between', padding: '7px 0', borderBottom: '1px solid var(--line-2)' } },
      el('span', {}, el('strong', {}, p.name), el('span', { class: 'text-ink3' }, ` ${p.spec}`)),
      el('span', { class: 'num text-ink2' }, `¥${fmtMoney(p.price)}`)))),
    sectionOf('往来单位', parts.map((p) => el('div', { class: 'row', style: { justifyContent: 'space-between', padding: '7px 0', borderBottom: '1px solid var(--line-2)' } },
      el('span', {}, el('strong', {}, p.name)),
      el('span', { class: 'text-ink3' }, p.type === 'customer' ? '客户' : '供应商'))))
  );

  function sectionOf(title, children) {
    const box = el('section', { class: 'card' }, el('div', { class: 'card-head' }, el('h3', {}, title)));
    const body = el('div', { class: 'card-body' });
    if (!children.length) body.append(el('div', { class: 'empty', style: { padding: '20px 0' } }, el('span', {}, '无匹配结果')));
    children.forEach((c) => body.append(c));
    box.append(body);
    return box;
  }

  wrap.append(el('section', { class: 'card' }, docTable.node));
  wrap.append(el('div', { class: 'mt-3' }, grid));
  return { title: '搜索结果', group: '搜索', node: wrap };
}

/* ---------------- 路由表 ---------------- */

const ROUTES = {
  dashboard: renderDashboard,
  'pur-order': () => renderDocList('pur-order'),
  'pur-in': () => renderDocList('pur-in'),
  'pur-return': () => renderDocList('pur-return'),
  'sal-order': () => renderDocList('sal-order'),
  'sal-out': () => renderDocList('sal-out'),
  'sal-return': () => renderDocList('sal-return'),
  transfer: () => renderDocList('transfer'),
  stocktake: () => renderDocList('stocktake'),
  'stock-query': renderStockQuery,
  'fin-receipt': () => renderPaymentList('receipt'),
  'fin-payment': () => renderPaymentList('payment'),
  'fin-receivable': renderReceivable,
  'fin-payable': renderPayable,
  'fin-voucher': renderVouchers,
  'rpt-gross': renderGrossReport,
  'rpt-purchase': renderPurchaseReport,
  'rpt-stock': renderStockReport,
  'rpt-profit': renderProfit,
  'base-product': renderProducts,
  'base-partner': renderPartners,
  'base-warehouse': renderWarehouses,
  'sys-setting': renderSettings,
  search: renderSearch,
};
