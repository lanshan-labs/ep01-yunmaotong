/* ============================================================
   demo-cloud.js — 本地演示模式云端替身
   加载条件：URL 带 ?demo=1 时才生效；否则不碰 window.WorkBuddyCloud。
   作用：不连数据库、不发短信，用内置种子账套驱动完整业务界面，
        方便「克隆仓库→部署静态站」后立刻看到系统全貌。
   数据只存在内存，刷新即还原；演示模式绝不写真实账套。
   ============================================================ */

(function () {
  const params = new URLSearchParams(location.search);
  if (!params.has('demo')) return;   // 非演示模式：交给真实云 SDK
  const ROLE = 'admin';
  const NAME = '演示用户';

  // 桩数据每次都是同一份种子，本地快照缓存会把上一轮的改动带进来，默认关掉；
  // 想验证「先读快照再补增量」时加 ?snap=1 打开
  window.__NO_SNAPSHOT = !params.get('snap');

  // 预览态：管理员账号 + 指定预览角色，用于验证「角色视角预览」
  const preview = params.get('preview');
  if (preview) {
    try { sessionStorage.setItem('ymt.previewRole', preview); } catch (e) { /* 忽略 */ }
  }

  let cache = null;

  // ?empty=1 → 全新账套：只有公司信息，没有任何基础资料与单据
  // 用来验证「新公司第一次登录」时各页面不会白屏或算出 NaN
  const EMPTY = params.get('empty');
  const EMPTY_TABLES = {
    erp_settings: [{
      id: 1, company: '新公司', short_name: '新公司', tax_no: '', period_start: '2026-12-01',
      tax_rate: 0.13, address: '', phone: '', accountant: '', currency: '人民币',
    }],
    erp_warehouses: [], erp_products: [], erp_partners: [],
    erp_docs: [], erp_doc_lines: [], erp_payments: [],
    erp_members: [
      { owner_id: 'u_admin', name: 'π', role: 'admin', active: true, created_at: '2026-06-01T00:00:00Z' },
      { owner_id: 'u_test', name: NAME, role: ROLE, active: true, created_at: '2026-06-02T00:00:00Z' },
    ],
  };

  function tables() {
    if (cache) return cache;
    if (EMPTY) return (cache = EMPTY_TABLES);
    const demo = seedDB();
    const docs = demo.docs.map(docToRow);
    const lines = [];
    demo.docs.forEach((d) => d.lines.forEach((l, i) => lines.push({
      id: d.id + '_' + i,
      doc_id: d.id,
      line_no: i + 1,
      product_id: l.productId,
      qty: Number(l.qty) || 0,
      price: Number(l.price) || 0,
      book_qty: l.bookQty === undefined || l.bookQty === null ? null : Number(l.bookQty),
      remark: l.remark || '',
    })));

    cache = {
      erp_settings: [{
        id: 1, company: '云贸通商贸有限公司', short_name: '云贸通', tax_no: '91330200MA2XXXXX7Q',
        period_start: '2026-06-01', tax_rate: 0.13, address: '宁波市鄞州区工业园 12 号',
        phone: '0574-8888 6666', accountant: '王敏', currency: '人民币',
      }],
      erp_warehouses: demo.warehouses.map((w) => ({
        id: w.id, code: w.code, name: w.name, keeper: w.keeper || '', address: w.address || '', active: true,
        created_at: '2026-06-01T00:00:00Z',
      })),
      erp_products: demo.products.map((p) => ({
        id: p.id, code: p.code, name: p.name, spec: p.spec || '', unit: p.unit || '件',
        category: p.category || '', cost: p.cost, price: p.price, safe: p.safe,
        openings: p.openings || {}, active: true, created_at: '2026-06-01T00:00:00Z',
      })),
      erp_partners: demo.partners.map((p) => ({
        id: p.id, code: p.code, name: p.name, contact: p.contact || '', phone: p.phone || '',
        credit: p.credit || 0, type: p.type, level: p.level || 'B', settle: p.settle || '',
        active: true, created_at: '2026-06-01T00:00:00Z',
      })),
      erp_docs: docs,
      erp_doc_lines: lines,
      erp_payments: demo.payments.map((p) => ({
        id: p.id, no: p.no, kind: p.kind, pay_date: p.date, partner_id: p.partnerId,
        amount: p.amount, method: p.method || '', remark: p.remark || '', clerk: p.clerk || '',
        created_at: '2026-06-01T00:00:00Z',
      })),
      erp_members: [
        { owner_id: 'u_admin', name: 'π', role: 'admin', active: true, created_at: '2026-06-01T00:00:00Z' },
        // ?pending=1 模拟「登录成功但未被管理员放行」的账号
        { owner_id: 'u_test', name: NAME, role: ROLE, active: !params.get('pending'), created_at: '2026-06-02T00:00:00Z' },
      ],
    };
    return cache;
  }

  function builder(table, write) {
    const st = { eq: [], limit: null, range: null };

    function filterRows() {
      let rows = (tables()[table] || []).slice();
      st.eq.forEach(([col, val]) => { rows = rows.filter((r) => String(r[col]) === String(val)); });
      return rows;
    }

    function result() {
      if (write) return { data: [{ id: 'stub' }], error: null };
      let rows = filterRows();
      if (st.range) rows = rows.slice(st.range[0], st.range[1] + 1);
      if (st.limit !== null) rows = rows.slice(0, st.limit);
      return { data: rows, error: null };
    }

    const api = {
      select() { return api; },
      order() { return api; },
      eq(col, val) { st.eq.push([col, val]); return api; },
      neq() { return api; },
      gt() { return api; },
      gte() { return api; },
      lt() { return api; },
      lte() { return api; },
      limit(n) { st.limit = n; return api; },
      range(f, t) { st.range = [f, t]; return api; },
      maybeSingle() {
        const r = result();
        return Promise.resolve({ data: r.data && r.data[0] ? r.data[0] : null, error: null });
      },
      single() { return api.maybeSingle(); },
      then(resolve, reject) {
        Promise.resolve().then(() => resolve(result())).catch(reject);
      },
    };
    ['insert', 'update', 'upsert', 'delete'].forEach((m) => {
      api[m] = () => builder(table, true);
    });
    return api;
  }

  /** 模拟数据库函数 erp_save_doc：校验 → 重算金额 → 整批写入，任一步失败都不落任何数据 */
  function saveDocRpc(args) {
    const d = (args && args.p_doc) || {};
    const T = tables();
    const fail = (msg) => ({ data: null, error: { message: msg } });

    if (!d.id) return fail('单据 ID 不能为空');
    if (!d.type) return fail('单据类型不能为空');
    if (typeof canDoc === 'function' && !canDoc(d.type)) return fail('你的角色不能保存这类单据');

    const old = T.erp_docs.find((x) => x.id === d.id);
    if (old && old.status === 'audited') return fail('已审核单据不能修改，请先反审核');
    if (old && old.status === 'void') return fail('已作废单据不能修改');

    const lines = Array.isArray(d.lines) ? d.lines : [];
    // 先全部校验，再统一写入 —— 保证失败时一行都不落库
    for (const l of lines) {
      if (!l.productId) return fail('明细缺少商品');
      if (!Number.isFinite(Number(l.qty))) return fail('明细数量非法');
      if (!Number.isFinite(Number(l.price))) return fail('明细单价非法');
    }
    if (!d.date) return fail('单据日期不能为空');

    const net = round2(lines.reduce((s, l) => s + round2((Number(l.qty) || 0) * (Number(l.price) || 0)), 0));
    const tax = round2(net * 0.13);
    const total = round2(net + tax);

    let no = d.no || (old && old.no) || null;
    if (!no) {
      T.__seq = (T.__seq || 0) + 1;
      no = 'STUB-202612-' + String(T.__seq).padStart(3, '0');
    }

    const row = {
      id: d.id, no, type: d.type, doc_date: d.date,
      partner_id: d.partnerId || null, warehouse_id: d.warehouseId || null,
      to_warehouse_id: d.toWarehouseId || null,
      clerk: d.clerk || '', remark: d.remark || '', status: d.status || 'draft',
      net_amount: net, tax_amount: tax, total_amount: total,
      created_by: 'u_test', created_at: (old && old.created_at) || new Date().toISOString(),
      audited_at: (old && old.audited_at) || null, audited_by: (old && old.audited_by) || null,
    };
    if (old) Object.assign(old, row); else T.erp_docs.push(row);

    T.erp_doc_lines = T.erp_doc_lines.filter((x) => x.doc_id !== d.id);
    lines.forEach((l, i) => T.erp_doc_lines.push({
      id: d.id + '_' + i, doc_id: d.id, line_no: i + 1, product_id: l.productId,
      qty: Number(l.qty) || 0, price: Number(l.price) || 0,
      book_qty: l.bookQty === undefined || l.bookQty === null || l.bookQty === '' ? null : Number(l.bookQty),
      remark: l.remark || '',
    }));
    return { data: row, error: null };
  }

  function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }

  window.WorkBuddyCloud = {
    createWorkBuddyCloud() {
      return {
        auth: {
          getSession: async () => ({ data: { user: { id: 'u_test', name: NAME } }, error: null }),
          signOut: async () => ({ error: null }),
          sendOtp: async () => ({ data: { verificationId: 'stub', isExistingUser: true }, error: null }),
          verifyOtp: async () => ({ data: { user: { id: 'u_test', name: NAME } }, error: null }),
        },
        database: {
          from: (table) => builder(table, false),
          rpc: async (name, args) => {
            if (name === 'erp_bootstrap') return { data: ROLE, error: null };
            if (name === 'erp_next_no') return { data: 'STUB-202612-001', error: null };
            if (name === 'erp_get_role') return { data: ROLE, error: null };
            if (name === 'erp_list_products') {
              // 成本价按角色裁剪，与数据库函数 erp_can_cost() 保持一致
              const canCost = ['admin', 'clerk', 'finance'].includes(ROLE);
              return {
                data: tables().erp_products.map((p) => Object.assign({}, p, { cost: canCost ? p.cost : null })),
                error: null,
              };
            }
            if (name === 'erp_save_doc') return saveDocRpc(args);
            if (name === 'erp_sync') {
              // 与真实函数同形：只要水位和计数，增量内容按「没有变动」返回
              const T = tables();
              return {
                data: {
                  at: new Date().toISOString(),
                  docCount: T.erp_docs.length, lineCount: T.erp_doc_lines.length,
                  paymentCount: T.erp_payments.length, productCount: T.erp_products.length,
                  partnerCount: T.erp_partners.length, warehouseCount: T.erp_warehouses.length,
                  memberCount: T.erp_members.length,
                  docs: [], lines: [], goneDocs: [], payments: [], gonePayments: [],
                  products: [], partners: [], warehouses: [], members: [],
                },
                error: null,
              };
            }
            return { data: null, error: null };
          },
        },
      };
    },
  };


  // 演示模式提示条（幂等）
  function addBanner() {
    if (document.getElementById('demoBanner')) return;
    const bar = document.createElement('div');
    bar.id = 'demoBanner';
    bar.textContent = '演示模式 · 数据仅存于本机内存，刷新即还原；如需多人协作与持久保存，请接入自有云后端（见 DEPLOY.md）';
    bar.style.cssText = 'position:relative;z-index:50;background:#fff4e5;color:#8a5a00;padding:8px 16px;font:13px/1.5 system-ui,sans-serif;text-align:center;border-bottom:1px solid #ffdca8';
    document.body.insertBefore(bar, document.body.firstChild);
    const foot = document.getElementById('syncState');
    if (foot) foot.textContent = '本地演示 · 数据不保存';
  }
  if (document.body) addBanner();
  else document.addEventListener('DOMContentLoaded', addBanner, { once: true });

})();
