/* ============================================================
   同步链路自检（Node 环境）：本地快照 → 增量同步 → 计数兜底
   用内存版 IndexedDB + 假数据库，验证：
     1. 首次进站全量加载并把快照落盘
     2. 再次进站直接读快照，不再查询业务表
     3. 增量只合进变动的单据，删除能被感知
     4. 计数对不上时放弃增量、退回全量
   ============================================================ */

const fs = require('fs');
const vm = require('vm');
const path = require('path');

const dir = path.join(__dirname, '..', 'assets', 'js');
const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8');

/* ---------- 内存版 IndexedDB（只实现用到的部分） ---------- */
function makeFakeIDB() {
  const dbs = new Map();
  const later = (fn) => setTimeout(fn, 0);
  return {
    open(name) {
      const req = {};
      later(() => {
        if (!dbs.has(name)) dbs.set(name, new Map());
        const stores = dbs.get(name);
        const db = {
          objectStoreNames: { contains: (s) => stores.has(s) },
          createObjectStore: (s) => { stores.set(s, new Map()); },
          transaction(s) {
            const map = stores.get(s);
            const tx = {};
            later(() => tx.oncomplete && tx.oncomplete());
            return {
              objectStore: () => ({
                get(k) {
                  const r = {};
                  later(() => { r.result = map.has(k) ? map.get(k) : undefined; r.onsuccess && r.onsuccess(); });
                  return r;
                },
                put(v, k) {
                  map.set(k, v);
                  return {};
                },
              }),
              set oncomplete(f) { tx.oncomplete = f; },
              set onerror(f) { tx.onerror = f; },
              set onabort(f) { tx.onabort = f; },
            };
          },
        };
        req.result = db;
        if (req.onupgradeneeded) req.onupgradeneeded();
        if (req.onsuccess) req.onsuccess();
      });
      return req;
    },
  };
}

/* ---------- 运行环境 ---------- */
const mem = new Map();
const ctx = {
  console,
  indexedDB: makeFakeIDB(),
  localStorage: { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, v), removeItem: (k) => mem.delete(k) },
  document: { querySelector: () => null, querySelectorAll: () => [], createElement: () => ({}) },
  setTimeout, clearTimeout, Promise,
  Intl, Math, Date, JSON, Set, Map, Array, Number, String, Object, Boolean, Error, isNaN, parseFloat, parseInt, RegExp,
};
vm.createContext(ctx);
vm.runInContext(read('util.js'), ctx, { filename: 'util.js' });
vm.runInContext(read('store.js'), ctx, { filename: 'store.js' });
vm.runInContext(read('perms.js'), ctx, { filename: 'perms.js' });

/* ---------- 假数据库：种子账套当成「服务端数据」 ---------- */
vm.runInContext(`
  const __demo = seedDB();
  const SRV = {
    docs: __demo.docs.map(docToRow),
    lines: [],
    payments: __demo.payments.map((p) => ({ id: p.id, no: p.no, kind: p.kind, pay_date: p.date,
      partner_id: p.partnerId, amount: p.amount, method: p.method || '', remark: p.remark || '', clerk: p.clerk || '' })),
    products: __demo.products.map((p) => ({ id: p.id, code: p.code, name: p.name, spec: p.spec || '', unit: p.unit || '件',
      category: p.category || '', cost: p.cost, price: p.price, safe: p.safe, openings: p.openings || {}, active: true })),
    partners: __demo.partners.map((p) => ({ id: p.id, code: p.code, name: p.name, contact: p.contact || '', phone: p.phone || '',
      credit: p.credit || 0, type: p.type, level: p.level || 'B', settle: p.settle || '', active: true })),
    warehouses: __demo.warehouses.map((w) => ({ id: w.id, code: w.code, name: w.name, keeper: w.keeper || '', address: w.address || '', active: true })),
    members: [{ owner_id: 'u_test', name: '测试管理员', role: 'admin', active: true, created_at: '2026-06-01T00:00:00Z' }],
  };
  __demo.docs.forEach((d) => d.lines.forEach((l, i) => SRV.lines.push({
    doc_id: d.id, line_no: i + 1, product_id: l.productId, qty: Number(l.qty) || 0,
    price: Number(l.price) || 0, book_qty: null, remark: l.remark || '',
  })));

  // 开关：验证「第二次进站不再查业务表」时把它打开
  let __fullBlocked = false;
  let __delta = null;

  // 表名 → 上面 SRV 里的短名
  const KEY = { erp_docs: 'docs', erp_doc_lines: 'lines', erp_payments: 'payments',
    erp_products: 'products', erp_partners: 'partners', erp_warehouses: 'warehouses', erp_members: 'members' };

  function __builder(table) {
    if (__fullBlocked && table !== 'erp_settings') {
      throw new Error('不该再全量查询 ' + table);
    }
    const st = { eq: [], range: null, limit: null };
    const rows = () => {
      let out = ((SRV[KEY[table] || table]) || []).slice();
      st.eq.forEach(([c, v]) => { out = out.filter((r) => String(r[c]) === String(v)); });
      return out;
    };
    const api = {
      select: () => api, order: () => api, eq: (c, v) => { st.eq.push([c, v]); return api; },
      neq: () => api, limit: (n) => { st.limit = n; return api; },
      range: (a, b) => { st.range = [a, b]; return api; },
      maybeSingle: () => Promise.resolve({ data: rows()[0] || null, error: null }),
      then: (res) => Promise.resolve().then(() => {
        let out = rows();
        if (st.range) out = out.slice(st.range[0], st.range[1] + 1);
        if (st.limit !== null) out = out.slice(0, st.limit);
        return res({ data: out, error: null });
      }),
    };
    ['insert', 'update', 'upsert', 'delete'].forEach((m) => { api[m] = () => api; });
    return api;
  }

  db = () => ({
    from: __builder,
    rpc: (name, args) => {
      if (name === 'erp_list_products') return Promise.resolve({ data: SRV.products, error: null });
      if (name === 'erp_sync') {
        const since = args.p_since;
        const counts = {
          docCount: SRV.docs.length, lineCount: SRV.lines.length, paymentCount: SRV.payments.length,
          productCount: SRV.products.length, partnerCount: SRV.partners.length,
          warehouseCount: SRV.warehouses.length, memberCount: SRV.members.length,
        };
        if (!since) return Promise.resolve({ data: Object.assign({ at: new Date().toISOString() }, counts), error: null });
        const d = __delta || {};
        return Promise.resolve({ data: Object.assign({ at: new Date().toISOString() }, counts, {
          docs: d.docs || [], lines: d.lines || [], goneDocs: d.goneDocs || [],
          payments: [], gonePayments: [], products: [], partners: [], warehouses: [], members: [],
        }), error: null });
      }
      return Promise.resolve({ data: null, error: null });
    },
  });
  MEMBER = { owner_id: 'u_test', name: '测试管理员', role: 'admin', active: true };
  sessionUid = () => 'u_test';
  SESSION = { user: { id: 'u_test', name: '测试' } };

  // cloud.js 里的两个底座（这里单独给一份，避免把真实云客户端带进来）
  q = async (x) => {
    const r = await x;
    if (r && r.error) {
      const e = new Error(r.error.message || 'stub error');
      if (r.error.code) e.code = String(r.error.code);
      throw e;
    }
    return r ? r.data : null;
  };
  fetchAll = async (table, orderCol) => {    const out = [];
    for (let from = 0; from < 200000; from += 1000) {
      const rows = await q(db().from(table).select('*').order(orderCol).range(from, from + 999));
      if (!rows || !rows.length) break;
      out.push.apply(out, rows);
      if (rows.length < 1000) break;
    }
    return out;
  };
`, ctx);

const run = (code) => vm.runInContext(code, ctx);

(async () => {
  let fails = 0;
  const check = (name, ok, detail = '') => {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  → ' + detail : ''}`);
    if (!ok) fails++;
  };

  /* 1. 首次全量 */
  const first = await run(`(async () => {
    await loadDB();
    return { docs: DB.docs.length, products: DB.products.length, at: !!SYNC_AT };
  })()`);
  check('首次进站：全量加载并记下水位', first.docs > 50 && first.products > 0 && first.at === true,
    `单据 ${first.docs} 张，商品 ${first.products} 个`);

  await new Promise((r) => setTimeout(r, 300)); // 等快照落盘（不阻塞首屏，是异步的）

  /* 2. 再次进站必须走快照 */
  const second = await run(`(async () => {
    __fullBlocked = true;      // 只允许 erp_settings 再查一次，业务表一律不许查
    let threw = '';
    try { await loadDB(); } catch (e) { threw = e.message; }
    __fullBlocked = false;
    return { threw, docs: DB.docs.length };
  })()`);
  check('再次进站：直接读本地快照，不再全量查询业务表',
    second.threw === '' && second.docs === first.docs,
    second.threw || `快照里 ${second.docs} 张单据`);

  /* 3. 增量合并：改一张、删一张 */
  const third = await run(`(async () => {
    // 上一个用例触发过后台同步，先等它收工，避免撞上 SYNC_BUSY
    for (let i = 0; i < 50 && (SYNC_BUSY || !SYNC_AT); i++) await new Promise((r) => setTimeout(r, 20));
    const target = DB.docs[0];
    const row = docToRow(target);
    row.remark = '增量同步改过';
    row.rev = 9;
    const goneId = DB.docs[1].id;
    __delta = { docs: [row], lines: [], goneDocs: [goneId] };
    SRV.docs = SRV.docs.filter((d) => d.id !== goneId);
    // 真实库的外键是 ON DELETE CASCADE，删单据会连明细一起删
    SRV.lines = SRV.lines.filter((l) => l.doc_id !== goneId);
    const before = DB.docs.length;
    await syncDelta();
    return {
      before, after: DB.docs.length,
      gone: !DB.docs.some((d) => d.id === goneId),
      remark: docById(target.id).remark,
      rev: docById(target.id).rev,
      lines: docById(target.id).lines.length,
      linesBefore: target.lines.length,
    };
  })()`);
  check('增量同步：改动被合入、删除被感知、明细不丢',
    third.gone === true && third.remark === '增量同步改过' && third.rev === 9
    && third.after === third.before - 1 && third.lines === third.linesBefore,
    `${third.before} → ${third.after} 张，版本 ${third.rev}，明细 ${third.lines} 行`);

  /* 4. 计数对不上 → 退回全量 */
  const fourth = await run(`(async () => {
    SRV.docs.push(Object.assign({}, SRV.docs[0], { id: 'srv_extra', no: 'SRV-EXTRA' }));
    __delta = { docs: [], lines: [], goneDocs: [] };
    const before = DB.docs.length;
    await syncDelta();                 // 服务端多一张单但增量里没有 → 计数不符
    return { before, after: DB.docs.length };
  })()`);
  check('增量计数对不上时全量重建（把漏掉的单据补回来）',
    fourth.after === fourth.before + 1,
    `${fourth.before} → ${fourth.after} 张`);

  /* 5. 合并校验失败时不能留下改了一半的账套 */
  const atomic = await run(`(() => {
    const target = DB.docs[0];
    const before = { docs: DB.docs.length, remark: target.remark, pay: DB.payments.length };
    const row = docToRow(target);
    row.remark = '不该被写进去';
    const r = {
      docs: [row], lines: [], goneDocs: [],
      docCount: 99999,                                  // 故意给错的计数
      paymentCount: DB.payments.length,
      productCount: DB.products.length,
      partnerCount: DB.partners.length,
      warehouseCount: DB.warehouses.length,
      lineCount: DB.docs.reduce((s, d) => s + d.lines.length, 0),
    };
    const applied = applyDelta(r);
    return {
      applied,
      docsSame: DB.docs.length === before.docs,
      remarkSame: DB.docs[0].remark === before.remark,
      paySame: DB.payments.length === before.pay,
    };
  })()`);
  check('合并校验失败时不改动内存账套（原子性）',
    atomic.applied === false && atomic.docsSame === true && atomic.remarkSame === true && atomic.paySame === true,
    `返回 ${atomic.applied}，单据数不变 ${atomic.docsSame}，备注未被改 ${atomic.remarkSame}`);

  /* 6. 明细总数对不上也要退回全量（单据头没变、底层明细被删的情况） */
  const ghost = await run(`(() => {
    const before = DB.docs.reduce((s, d) => s + d.lines.length, 0);
    const r = {
      docs: [], lines: [], goneDocs: [],
      docCount: DB.docs.length,
      paymentCount: DB.payments.length,
      productCount: DB.products.length,
      partnerCount: DB.partners.length,
      warehouseCount: DB.warehouses.length,
      lineCount: before - 1,                            // 服务端比本地少一行
    };
    return { applied: applyDelta(r), before };
  })()`);
  check('明细总数对不上时拒绝合并（防空明细幽灵行）',
    ghost.applied === false, `本地明细 ${ghost.before} 行，服务端报少 1 行`);

  console.log(`\n${fails === 0 ? '全部通过' : fails + ' 项未通过'}`);
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error('测试异常：', e); process.exit(1); });
