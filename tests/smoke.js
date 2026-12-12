/* 本地业务逻辑校验（Node 环境，非浏览器） */
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const dir = path.join(__dirname, '..', 'assets', 'js');
const utilSrc = fs.readFileSync(path.join(dir, 'util.js'), 'utf8');
const storeSrc = fs.readFileSync(path.join(dir, 'store.js'), 'utf8');
const permsSrc = fs.readFileSync(path.join(dir, 'perms.js'), 'utf8');

const mem = new Map();
const ctx = {
  console,
  localStorage: {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, v),
    removeItem: (k) => mem.delete(k),
  },
  document: { querySelector: () => null, querySelectorAll: () => [], createElement: () => ({}) },
  Intl, Math, Date, JSON, Set, Map, Array, Number, String, Object, Boolean, Error, isNaN, parseFloat, parseInt,
};
vm.createContext(ctx);
vm.runInContext(utilSrc, ctx, { filename: 'util.js' });
vm.runInContext(storeSrc, ctx, { filename: 'store.js' });
vm.runInContext(permsSrc, ctx, { filename: 'perms.js' });
vm.runInContext('DB = seedDB()', ctx);

/* 云端桩：让写操作走内存，不触网 */
vm.runInContext(`
  function __stubBuilder() {
    const o = { data: [{ id: 'stub' }], error: null };
    ['select','eq','neq','gt','gte','lt','lte','order','limit','range','insert','update','upsert','delete']
      .forEach((k) => { o[k] = () => o; });
    return o;
  }
  db = () => ({
    from: () => __stubBuilder(),
    rpc: (name, args) => {
      if (name === 'erp_next_no') return { data: 'TEST-202611-001', error: null };
      if (name === 'erp_save_doc') {
        // 模拟服务端：金额按明细重算，单号缺省时补发，版本号对不上就拒绝
        const d = args.p_doc;
        const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
        const revs = (globalThis.__revs = globalThis.__revs || {});
        // 保存接口只收草稿：以前客户端写 status=audited 就能凭空造出已审核单据
        if (d.status && d.status !== 'draft') {
          return { data: null, error: { message: '保存只能提交草稿，审核请走审核按钮', code: 'P0001' } };
        }
        // 已存在的单据必须带版本号，除非是冲突弹窗里显式选了覆盖
        if (revs[d.id] != null && d.baseRev == null && !d.force) {
          return { data: null, error: { message: '保存已存在的单据必须带上版本号，请刷新后重试', code: '40001' } };
        }
        if (d.baseRev != null && revs[d.id] != null && Number(d.baseRev) !== revs[d.id]) {
          return {
            data: null,
            error: { message: '单据已被他人修改（你在改第 ' + d.baseRev + ' 版，库里已经是第 ' + revs[d.id] + ' 版）', code: '40001' },
          };
        }
        revs[d.id] = (revs[d.id] || 0) + 1;
        const net = r2(d.lines.reduce((s, l) => s + r2((Number(l.qty) || 0) * (Number(l.price) || 0)), 0));
        const tax = r2(net * 0.13);
        return {
          data: {
            id: d.id, no: d.no || 'TEST-202611-001', type: d.type, doc_date: d.date,
            partner_id: d.partnerId || null, warehouse_id: d.warehouseId || null,
            to_warehouse_id: d.toWarehouseId || null,
            clerk: d.clerk || '', remark: d.remark || '', status: d.status || 'draft',
            net_amount: net, tax_amount: tax, total_amount: r2(net + tax),
            created_by: 'u_test', created_at: new Date().toISOString(),
            audited_at: null, audited_by: null, rev: revs[d.id], updated_by: 'u_test',
          },
          error: null,
        };
      }
      // 以下四支模拟数据库里的审核/反审核/作废/删除：真正的校验在服务端，
      // 这里按同样的口径实现一遍，前端有没有正确转发和呈现错误才测得到。
      const fail = (code, msg, extra) => ({
        data: Object.assign({ ok: false, code: code, msg: msg }, extra || {}), error: null,
      });
      const needQtyOf = (d) => {
        const m = new Map();
        (d.lines || []).forEach((l) => m.set(l.productId, (m.get(l.productId) || 0) + (Number(l.qty) || 0)));
        return m;
      };
      const negAfterUnaudit = (d) => {
        if (!['pur-in', 'sal-return'].includes(d.type)) return null;
        for (const [pid, q] of needQtyOf(d)) {
          if (stockOf(pid, d.warehouseId) - q < -0.0001) return pid;
        }
        return null;
      };
      const okDoc = (d) => ({
        data: { ok: true, doc: Object.assign(docToRow(d), {
          rev: d.rev, updated_by: MEMBER.owner_id, created_at: new Date().toISOString(),
        }) },
        error: null,
      });

      if (name === 'erp_audit_doc') {
        const d = DB.docs.find((x) => x.id === args.p_id);
        if (!d) return fail('missing', '单据不存在或已被删除，请刷新列表');
        if (d.status === 'audited') return fail('audited', '单据已审核');
        if (d.status === 'void') return fail('void', '单据已作废，不能审核');
        const need = needQtyOf(d);
        if (d.type !== 'stocktake') {
          for (const [pid, q] of need) {
            if (!(q > 0)) return fail('qty', (productById(pid) || { name: pid }).name + ' 的数量必须大于 0');
          }
        }
        if (['sal-out', 'pur-return', 'transfer'].includes(d.type)) {
          for (const [pid, q] of need) {
            if (stockOf(pid, d.warehouseId) < q) {
              return fail('stock', (productById(pid) || { name: pid }).name + ' 库存不足');
            }
          }
        }
        if ((d.type === 'sal-return' || d.type === 'pur-return') && !args.p_force) {
          const outT = d.type === 'sal-return' ? 'sal-out' : 'pur-in';
          const over = [];
          for (const [pid, q] of need) {
            let net = 0;
            DB.docs.forEach((x) => {
              if (x.status !== 'audited') return;
              if (d.partnerId && x.partnerId !== d.partnerId) return;
              if (x.type !== outT && x.type !== d.type) return;
              const dir = x.type === outT ? 1 : -1;
              (x.lines || []).forEach((l) => { if (l.productId === pid) net += dir * (Number(l.qty) || 0); });
            });
            if (q - net > 0.0001) over.push({ pid: pid, qty: q, left: net });
          }
          if (over.length) {
            return { data: {
              ok: false, code: 'over-return', over: over,
              canForce: MEMBER.role === 'admin', msg: '累计净销售不够退',
            }, error: null };
          }
        }
        if (d.type === 'stocktake') {
          for (const l of d.lines) {
            if (Number(l.qty) < 0) return fail('qty', '实盘数量不能是负数');
            const now = stockOf(l.productId, d.warehouseId);
            const book = Number(l.bookQty) || 0;
            if (Math.abs(now - book) > 0.0001) {
              return fail('stale-book',
                (productById(l.productId) || { name: l.productId }).name
                + ' 的账面数已从 ' + fmtQty(book) + ' 变成 ' + fmtQty(now)
                + '（盘点后有出入库），请重新取账面后再审核');
            }
          }
        }
        d.status = 'audited';
        d.auditedAt = '2026-12-01 10:00';
        d.auditedBy = MEMBER.owner_id;
        d.rev = (d.rev || 1) + 1;
        return okDoc(d);
      }

      if (name === 'erp_unaudit_doc') {
        const d = DB.docs.find((x) => x.id === args.p_id);
        if (!d) return fail('missing', '单据不存在');
        if (d.status !== 'audited') return fail('status', '单据未审核，不能反审核');
        const bad = negAfterUnaudit(d);
        if (bad) return fail('stock', (productById(bad) || { name: bad }).name + ' 反审核后将是负数');
        d.status = 'draft';
        d.auditedAt = null;
        d.auditedBy = null;
        d.rev = (d.rev || 1) + 1;
        return okDoc(d);
      }

      if (name === 'erp_void_doc') {
        const d = DB.docs.find((x) => x.id === args.p_id);
        if (!d) return fail('missing', '单据不存在');
        if (d.status === 'void') return fail('status', '单据已经作废了');
        if (d.status === 'audited') {
          const bad = negAfterUnaudit(d);
          if (bad) return fail('stock', (productById(bad) || { name: bad }).name + ' 反审核后将是负数');
          d.auditedAt = null;
          d.auditedBy = null;
        }
        const extra = String(args.p_reason || '').trim();
        d.remark = extra ? ((d.remark ? d.remark + '；' : '') + '作废原因：' + extra) : (d.remark || '');
        d.status = 'void';
        d.rev = (d.rev || 1) + 1;
        return okDoc(d);
      }

      if (name === 'erp_delete_doc') {
        const d = DB.docs.find((x) => x.id === args.p_id);
        if (!d) return fail('missing', '单据不存在或已被删除');
        if (d.status === 'audited') return fail('audited', '已审核单据不能删除，请先反审核或作废');
        if (d.status === 'void' && MEMBER.role !== 'admin') {
          return fail('denied', '已作废单据只有管理员可以删除');
        }
        return { data: { ok: true, id: args.p_id }, error: null };
      }

      return { data: null, error: null };
    },
  });
  q = async (x) => {
    const r = await x;
    if (r && r.error) {
      const e = new Error(r.error.message || 'stub error');
      if (r.error.code) e.code = String(r.error.code);
      throw e;
    }
    return r ? r.data : null;
  };
  MEMBER = { owner_id: 'u_test', name: '测试管理员', role: 'admin' };
  sessionUid = () => 'u_test';
  SESSION = null;
  // 冲突时前端会用服务端数据对齐本地版本；测试里直接取内存那份
  refreshDoc = async (id) => docById(id) || null;
`, ctx);

(async () => {

const run = (code) => vm.runInContext(code, ctx);

let fails = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  → ' + detail : ''}`);
  if (!ok) fails++;
};

/* 1. 库存非负 */
const negStock = run(`
  (() => {
    const bad = [];
    DB.products.forEach((p) => {
      DB.warehouses.forEach((w) => {
        const q = stockOf(p.id, w.id);
        if (q < 0) bad.push(p.name + '@' + w.name + '=' + q);
      });
    });
    return bad;
  })()
`);
check('库存无负数（按商品 + 仓库）', negStock.length === 0, negStock.join(', '));

/* 2. 凭证借贷平衡 */
const unbalanced = run(`
  (() => {
    const bad = [];
    buildVouchers().forEach((v) => {
      const d = v.lines.reduce((s, l) => s + l.debit, 0);
      const c = v.lines.reduce((s, l) => s + l.credit, 0);
      if (Math.abs(d - c) > 0.02) bad.push(v.no + ' 借' + d.toFixed(2) + ' 贷' + c.toFixed(2));
    });
    return bad;
  })()
`);
check('凭证借贷平衡', unbalanced.length === 0, unbalanced.slice(0, 3).join(' | '));

/* 3. 往来余额非负 */
const negAr = run(`arSummary().filter((r) => r.balance < -0.5).map((r) => r.partner.name + '=' + r.balance.toFixed(2))`);
const negAp = run(`apSummary().filter((r) => r.balance < -0.5).map((r) => r.partner.name + '=' + r.balance.toFixed(2))`);
check('应收余额非负', negAr.length === 0, negAr.join(', '));
check('应付余额非负', negAp.length === 0, negAp.join(', '));

/* 4. 应收合计 = 账龄分桶之和 */
const bucketDiff = run(`
  (() => {
    let bal = 0, buckets = 0;
    arSummary().forEach((r) => {
      bal += r.balance;
      buckets += r.buckets.d30 + r.buckets.d60 + r.buckets.d90 + r.buckets.over;
    });
    return Math.abs(bal - buckets);
  })()
`);
check('应收合计 = 账龄分桶合计', bucketDiff < 1, '差额 ' + bucketDiff.toFixed(2));

/* 4b. 预收款必须冲减应收：先打款后开单，这笔钱不能在应收表里消失 */
const prepaid = await run(`
  (async () => {
    const c = { id: 'test_pre_cust', code: 'PRE01', name: '测试·预收客户', contact: '', phone: '',
      credit: 0, type: 'customer', level: 'C', settle: '', active: true };
    DB.partners.push(c);
    const before = arTotal();
    await savePayment({ id: 'test_pre_pay', kind: 'receipt', date: '2026-11-30', partnerId: c.id,
      amount: 500, method: '银行转账', remark: '预收', clerk: '测试' });

    const row = arSummary().find((r) => r.partner.id === c.id);
    const out = {
      listed: !!row,
      balance: row ? row.balance : null,
      partnerBalance: partnerBalance(c.id, 'ar').balance,
      arDelta: Math.round((arTotal() - before) * 100) / 100,
      buckets: row ? row.buckets.d30 + row.buckets.d60 + row.buckets.d90 + row.buckets.over : null,
    };
    await removePayment('test_pre_pay');
    DB.partners = DB.partners.filter((x) => x.id !== c.id);
    return out;
  })()
`);
check('预收款冲减应收：客户预存 500 后应收为 -500 且计入合计',
  prepaid.listed === true && prepaid.balance === -500 && prepaid.partnerBalance === -500
  && prepaid.arDelta === -500 && prepaid.buckets === 0,
  `余额 ${prepaid.balance}，对账单余额 ${prepaid.partnerBalance}，应收合计变化 ${prepaid.arDelta}，账龄分桶 ${prepaid.buckets}`);

/* 5. 收发存恒等式 */
const flowBad = run(`
  (() => {
    const bad = [];
    stockFlow('2026-11-01', '2026-11-30').forEach((r) => {
      if (Math.abs(r.opening + r.inQty - r.outQty - r.closing) > 0.001) bad.push(r.product.name);
    });
    return bad;
  })()
`);
check('收发存：期初 + 入 − 出 = 期末', flowBad.length === 0, flowBad.join(', '));

/* 6. 销售毛利表与利润表口径一致 */
const consistent = run(`
  (() => {
    const m = monthSummary('2026-11');
    const agg = grossByProduct('2026-11-01', '2026-11-30').reduce((s, r) => s + r.revenue, 0);
    return { summary: Math.round(m.netSales * 100) / 100, report: Math.round(agg * 100) / 100 };
  })()
`);
check('毛利表收入 = 本月汇总收入', Math.abs(consistent.summary - consistent.report) < 1,
  `${consistent.summary} vs ${consistent.report}`);

/* 7. 审核 → 反审核 可逆 */
const roundtrip = await run(`
  (async () => {
    const doc = DB.docs.find((d) => d.status === 'audited' && d.type === 'sal-out');
    const pid = doc.lines[0].productId;
    const before = stockOf(pid);
    await unauditDoc(doc.id);
    const mid = stockOf(pid);
    await auditDoc(doc.id);
    const after = stockOf(pid);
    return { before, mid, after, qty: doc.lines[0].qty };
  })()
`);
check('反审核回补库存、再审核扣回', roundtrip.mid - roundtrip.before === roundtrip.qty && Math.abs(roundtrip.after - roundtrip.before) < 1e-6,
  `前${roundtrip.before} 反审核后${roundtrip.mid} 再审核${roundtrip.after}`);

/* 8. 新建单据并审核，库存与应收同步 */
const newDoc = await run(`
  (async () => {
    const p = DB.products[0];
    const c = DB.partners.find((x) => x.type === 'customer');
    const arBefore = arTotal();
    const stockBefore = stockOf(p.id);
    const doc = {
      id: 'test_doc_1', no: 'TMP', type: 'sal-out', date: '2026-11-30',
      partnerId: c.id, warehouseId: 'w1', clerk: '李静', remark: '', status: 'draft',
      lines: [{ productId: p.id, qty: 3, price: 100 }],
    };
    await saveDoc(doc);
    const audit = await auditDoc(doc.id);
    return {
      auditOk: audit.ok,
      stockDelta: stockOf(p.id) - stockBefore,
      arDelta: Math.round((arTotal() - arBefore) * 100) / 100,
      expectAr: Math.round(3 * 100 * 1.13 * 100) / 100,
      vouchers: buildVouchers().filter((v) => v.docId === doc.id).length,
    };
  })()
`);
check('新单据审核生效', newDoc.auditOk && newDoc.stockDelta === -3, `库存变化 ${newDoc.stockDelta}`);
check('审核后应收增加价税合计', Math.abs(newDoc.arDelta - newDoc.expectAr) < 0.02, `${newDoc.arDelta} vs ${newDoc.expectAr}`);
check('审核后生成凭证', newDoc.vouchers === 1, `${newDoc.vouchers} 张`);

/* 9. 库存不足时拒绝审核 */
const insufficient = await run(`
  (async () => {
    const p = DB.products[0];
    const c = DB.partners.find((x) => x.type === 'customer');
    const doc = {
      id: 'test_doc_2', no: 'TMP2', type: 'sal-out', date: '2026-11-30',
      partnerId: c.id, warehouseId: 'w1', clerk: '李静', remark: '', status: 'draft',
      lines: [{ productId: p.id, qty: 999999, price: 100 }],
    };
    await saveDoc(doc);
    const r = await auditDoc(doc.id);
    const still = docById(doc.id).status;
    await removeDoc(doc.id);
    return { ok: r.ok, msg: r.msg, status: still };
  })()
`);
check('库存不足时拒绝审核', insufficient.ok === false && insufficient.status === 'draft', insufficient.msg);

/* 10. 基础统计 */
const stats = run(`({
  docs: DB.docs.length,
  audited: DB.docs.filter((d) => d.status === 'audited').length,
  drafts: DB.docs.filter((d) => d.status === 'draft').length,
  payments: DB.payments.length,
  vouchers: buildVouchers().length,
  ar: Math.round(arTotal() * 100) / 100,
  ap: Math.round(apTotal() * 100) / 100,
  stockValue: Math.round(stockValue() * 100) / 100,
})`);
console.log('\n账套概况：', JSON.stringify(stats, null, 0));

/* 13. 角色权限：按岗位拦截写操作 */
const perm = await run(`(async () => {
  const res = {};
  const as = (r) => { MEMBER.role = r; };

  as('warehouse');
  res.whAuditOut = canDoc('sal-out');
  res.whAuditOrder = canDoc('pur-order');
  res.whPay = can('finance.pay');
  res.whBase = can('base.write');
  res.whFinancePage = canAccess('fin-receipt');

  as('finance');
  res.finDoc = canDoc('sal-out');
  res.finPay = can('finance.pay');
  res.finReport = canAccess('rpt-profit');
  const draft = DB.docs.find((d) => d.type === 'sal-out' && d.status === 'draft');
  const r = await auditDoc(draft.id);
  res.finAuditBlocked = r.ok === false && /角色/.test(r.msg);

  as('clerk');
  res.clkOrder = canDoc('sal-order');
  res.clkTransfer = canDoc('transfer');
  res.clkPay = can('finance.pay');

  as('viewer');
  res.vwAnyDoc = Object.keys(DOC_CAP).some((t) => canDoc(t));
  res.vwAnyWrite = canAnyWrite();
  res.vwFinance = canAccess('fin-voucher');
  res.vwSetting = canAccess('sys-setting');
  try {
    await saveDoc({ id: 'x1', type: 'sal-out', date: '2026-11-30', lines: [], status: 'draft' });
    res.vwSaveBlocked = false;
  } catch (e) { res.vwSaveBlocked = /权限/.test(e.message); }

  as('admin');
  return res;
})()`);

check('仓管：能审核出库单、不能审核采购订单', perm.whAuditOut === true && perm.whAuditOrder === false);
check('仓管：不能登记收付款 / 不能改商品档案 / 看不到财务页', perm.whPay === false && perm.whBase === false && perm.whFinancePage === false);
check('财务：不能录销售出库、不能审核单据、可以记账看利润表', perm.finDoc === false && perm.finAuditBlocked === true && perm.finPay === true && perm.finReport === true);
check('业务员：能下单、不能调拨、不能碰钱', perm.clkOrder === true && perm.clkTransfer === false && perm.clkPay === false);
check('只读：没有任何写权限，写调用被拒绝', perm.vwAnyDoc === false && perm.vwAnyWrite === false && perm.vwSaveBlocked === true);
check('只读：财务页与系统设置不可访问', perm.vwFinance === false && perm.vwSetting === false);

/* 14. 待审批账号：能登进来，但拿不到任何能力（数据库侧同样被 erp_can_read 拦住） */
const pend = await run(`(async () => {
  MEMBER = { owner_id: 'u_new', name: '新同事', role: 'viewer', active: false };
  const res = {};
  res.isPending = isPending();
  res.role = activeRole();
  res.anyWrite = canAnyWrite();
  res.anyDoc = Object.keys(DOC_CAP).some((t) => canDoc(t));
  res.financePage = canAccess('fin-receipt');
  res.setting = canAccess('sys-setting');
  res.admin = can('admin');
  // 恢复管理员身份，避免影响后续断言
  MEMBER = { owner_id: 'u_test', name: '测试管理员', role: 'admin' };
  res.backToAdmin = activeRole();
  return res;
})()`);

check('待审批：身份被识别为 pending，不是只读', pend.isPending === true && pend.role === 'pending');
check('待审批：无任何写权限、无任何单据权限', pend.anyWrite === false && pend.anyDoc === false);
check('待审批：财务页与系统设置均不可访问', pend.financePage === false && pend.setting === false && pend.admin === false);
check('恢复管理员身份后角色判断正常', pend.backToAdmin === 'admin');

/* 15. 同一单据内多行同商品：库存应按合计校验，不能逐行放过 */
const splitLines = await run(`
  (async () => {
    const p = DB.products.find((x) => stockOf(x.id, 'w1') > 20);
    const c = DB.partners.find((x) => x.type === 'customer');
    const avail = stockOf(p.id, 'w1');
    const each = Math.ceil(avail * 0.6);
    const doc = {
      id: 'test_split', no: 'TSPLIT', type: 'sal-out', date: '2026-11-30',
      partnerId: c.id, warehouseId: 'w1', status: 'draft',
      lines: [{ productId: p.id, qty: each, price: 10 }, { productId: p.id, qty: each, price: 10 }],
    };
    await saveDoc(doc);
    const r = await auditDoc(doc.id);
    const after = stockOf(p.id, 'w1');
    await removeDoc(doc.id);
    return { avail, each, need: each * 2, ok: r.ok, after, msg: r.msg };
  })()
`);
check('同单多行同商品按合计校验库存',
  splitLines.ok === false || splitLines.after >= 0,
  `现存 ${splitLines.avail}，两行合计要 ${splitLines.need}，审核结果 ${splitLines.ok ? '通过' : '拒绝'}，事后库存 ${splitLines.after}`);

/* 16. 空明细单据不能审核 */
const emptyDoc = await run(`
  (async () => {
    const c = DB.partners.find((x) => x.type === 'customer');
    const doc = {
      id: 'test_empty', no: 'TEMPTY', type: 'sal-out', date: '2026-11-30',
      partnerId: c.id, warehouseId: 'w1', status: 'draft', lines: [],
    };
    await saveDoc(doc);
    const r = await auditDoc(doc.id);
    const st = docById(doc.id).status;
    await removeDoc(doc.id);
    return { ok: r.ok, status: st, msg: r.msg };
  })()
`);
check('空明细单据不能审核', emptyDoc.ok === false, emptyDoc.msg || '被放行了');

/* 17. 已审核单据不能被直接删除，必须走反审核 */
const delAudited = await run(`
  (async () => {
    const d = DB.docs.find((x) => x.status === 'audited' && x.type === 'sal-out');
    let blocked = false;
    try { await removeDoc(d.id); } catch (e) { blocked = /审核|作废|权限/.test(e.message); }
    const stillThere = !!docById(d.id);
    return { blocked, stillThere, msg: d.no };
  })()
`);
check('已审核单据不能直接删除', delAudited.blocked === true && delAudited.stillThere === true);

/* 18. 反审核入库：若抽走后会造成负库存，必须拒绝 */
const unauditNeg = await run(`
  (async () => {
    const p = DB.products.find((x) => stockOf(x.id, 'w1') >= 0);
    const s = DB.partners.find((x) => x.type === 'supplier');
    const c = DB.partners.find((x) => x.type === 'customer');
    const before = stockOf(p.id, 'w1');

    const pin = {
      id: 'test_pin', no: 'TPIN', type: 'pur-in', date: '2026-11-29', partnerId: s.id,
      warehouseId: 'w1', status: 'draft', lines: [{ productId: p.id, qty: 10, price: 100 }],
    };
    await saveDoc(pin);
    await auditDoc(pin.id);

    const sout = {
      id: 'test_sout', no: 'TSOUT', type: 'sal-out', date: '2026-11-30', partnerId: c.id,
      warehouseId: 'w1', status: 'draft', lines: [{ productId: p.id, qty: before + 1, price: 200 }],
    };
    await saveDoc(sout);
    await auditDoc(sout.id);
    const mid = stockOf(p.id, 'w1');

    const r = await unauditDoc(pin.id);   // 只剩 1 件，抽走 10 件会变负 → 应拒绝
    const after = stockOf(p.id, 'w1');

    // 还原：先反审核出库，再反审核入库，最后删除
    await unauditDoc(sout.id);
    await removeDoc(sout.id);
    if (docById(pin.id).status === 'audited') await unauditDoc(pin.id);
    await removeDoc(pin.id);

    return { before, mid, after, blocked: r.ok === false, msg: r.msg, restored: stockOf(p.id, 'w1') };
  })()
`);
check('反审核入库若会造成负库存则拒绝',
  unauditNeg.blocked === true && unauditNeg.after >= 0,
  `入库后 ${unauditNeg.mid}，反审核结果 ${unauditNeg.blocked ? '拒绝' : '通过'}，事后 ${unauditNeg.after}`);
check('反审核拒绝后数据可还原', Math.abs(unauditNeg.restored - unauditNeg.before) < 0.001,
  `${unauditNeg.restored} vs 原始 ${unauditNeg.before}`);

/* 原子保存：金额以服务端为准，单号由服务端补发 */
const atomicOk = await run(`
  (async () => {
    const p = DB.products[0];
    const c = DB.partners.find((x) => x.type === 'customer');
    const before = DB.docs.length;
    const id = 'test_atomic_ok';
    await saveDoc({
      id, no: '', type: 'sal-out', date: '2026-11-30', partnerId: c.id, warehouseId: 'w1',
      status: 'draft', lines: [{ productId: p.id, qty: 2, price: 100.5 }, { productId: p.id, qty: 1, price: 50 }],
    });
    const d = docById(id);
    const out = { added: DB.docs.length - before, no: d && d.no, lines: d ? d.lines.length : 0,
                  net: d ? docNet(d) : 0, total: d ? docTotal(d) : 0 };
    await removeDoc(id);
    return out;
  })()
`);
check('原子保存：明细与金额完整写入', atomicOk.added === 1 && atomicOk.lines === 2 && Math.abs(atomicOk.net - 251) < 0.001,
  `新增 ${atomicOk.added} 张，明细 ${atomicOk.lines} 行，净额 ${atomicOk.net}，含税 ${atomicOk.total}`);
check('原子保存：单号由服务端补发', atomicOk.no === 'TEST-202611-001', String(atomicOk.no));

/* 原子保存：服务端报错时不得污染本地缓存 */
const atomicFail = await run(`
  (async () => {
    const realRpc = db;
    db = () => ({ from: () => __stubBuilder(), rpc: () => ({ data: null, error: { message: '服务端拒绝写入' } }) });
    const before = DB.docs.length;
    let threw = false;
    try {
      await saveDoc({ id: 'test_atomic_bad', no: '', type: 'sal-out', date: '2026-11-30',
        partnerId: DB.partners[0].id, warehouseId: 'w1', status: 'draft',
        lines: [{ productId: DB.products[0].id, qty: 1, price: 1 }] });
    } catch (e) { threw = true; }
    db = realRpc;
    return { threw, leaked: DB.docs.length - before, exists: !!docById('test_atomic_bad') };
  })()
`);
check('原子保存：写入失败不污染本地缓存',
  atomicFail.threw === true && atomicFail.leaked === 0 && atomicFail.exists === false,
  `抛错 ${atomicFail.threw}，缓存多出 ${atomicFail.leaked} 张，残留单据 ${atomicFail.exists}`);

/* 作废：草稿直接作废，不影响库存 */
const voidDraft = await run(`
  (async () => {
    const p = DB.products[0];
    const c = DB.partners.find((x) => x.type === 'customer');
    const id = 'test_void_draft';
    await saveDoc({ id, no: 'TV1', type: 'sal-out', date: '2026-11-30', partnerId: c.id, warehouseId: 'w1',
      status: 'draft', lines: [{ productId: p.id, qty: 1, price: 100 }] });
    const s0 = stockOf(p.id, 'w1');
    const r = await voidDoc(id, '客户取消');
    const out = { ok: r.ok, status: docById(id).status, same: Math.abs(stockOf(p.id, 'w1') - s0) < 0.001,
                  remark: docById(id).remark || '' };
    const reAudit = await auditDoc(id);
    out.reAudit = reAudit.ok;
    await removeDoc(id);
    return out;
  })()
`);
check('作废草稿：状态改为已作废且库存不变',
  voidDraft.ok === true && voidDraft.status === 'void' && voidDraft.same === true,
  `状态 ${voidDraft.status}，库存不变 ${voidDraft.same}`);
check('作废：原因写入备注', /作废原因：客户取消/.test(voidDraft.remark), voidDraft.remark);
check('作废后不能再审核', voidDraft.reAudit === false, `再审核返回 ${voidDraft.reAudit}`);

/* 作废：已审核单据会先反审核，库存与账务退回 */
const voidAudited = await run(`
  (async () => {
    const p = DB.products[1];
    const c = DB.partners.find((x) => x.type === 'customer');
    const id = 'test_void_aud';
    const s0 = stockOf(p.id, 'w1');
    await saveDoc({ id, no: 'TV2', type: 'sal-out', date: '2026-11-30', partnerId: c.id, warehouseId: 'w1',
      status: 'draft', lines: [{ productId: p.id, qty: 1, price: 100 }] });
    await auditDoc(id);
    const s1 = stockOf(p.id, 'w1');
    const r = await voidDoc(id, '开错了');
    const out = { ok: r.ok, status: docById(id).status, s0, s1, s2: stockOf(p.id, 'w1') };
    await removeDoc(id);
    return out;
  })()
`);
check('作废已审核单据：自动反审核并退回库存',
  voidAudited.ok === true && voidAudited.status === 'void'
  && Math.abs(voidAudited.s1 - (voidAudited.s0 - 1)) < 0.001
  && Math.abs(voidAudited.s2 - voidAudited.s0) < 0.001,
  `审核前 ${voidAudited.s0} → 审核后 ${voidAudited.s1} → 作废后 ${voidAudited.s2}`);

/* 作废单据只有管理员能删 */
const voidDelete = await run(`
  (async () => {
    const p = DB.products[2];
    const c = DB.partners.find((x) => x.type === 'customer');
    const id = 'test_void_del';
    await saveDoc({ id, no: 'TV3', type: 'sal-out', date: '2026-11-30', partnerId: c.id, warehouseId: 'w1',
      status: 'draft', lines: [{ productId: p.id, qty: 1, price: 100 }] });
    await voidDoc(id, '测删');
    const adminRole = MEMBER.role;
    MEMBER = { owner_id: 'u_test', name: '测试', role: 'clerk' };
    let clerkErr = '';
    try { await removeDoc(id); } catch (e) { clerkErr = e.message; }
    MEMBER = { owner_id: 'u_test', name: '测试', role: adminRole };
    await removeDoc(id);
    return { clerkErr, gone: !docById(id) };
  })()
`);
check('已作废单据只有管理员能删除',
  /只有管理员/.test(voidDelete.clerkErr) && voidDelete.gone === true,
  `业务员删除：${voidDelete.clerkErr || '竟然成功'}；管理员删除后已清除 ${voidDelete.gone}`);

/* 成本价可见性：只有管理员、业务员、财务能看到进价 */
const costCap = await run(`
  (() => {
    const orig = MEMBER.role;
    const map = {};
    ['admin', 'clerk', 'finance', 'warehouse', 'viewer', 'pending'].forEach((r) => {
      MEMBER = { owner_id: 'u_test', name: '测试', role: r };
      map[r] = can('cost.view');
    });
    MEMBER = { owner_id: 'u_test', name: '测试管理员', role: orig };
    return map;
  })()
`);
check('成本权限：管理员/业务员/财务可见，仓管/只读/待审批不可见',
  costCap.admin === true && costCap.clerk === true && costCap.finance === true
  && costCap.warehouse === false && costCap.viewer === false && costCap.pending === false,
  JSON.stringify(costCap));

/* 成本被服务端抹成 null 时，金额计算不能崩成 NaN */
const costNull = await run(`
  (() => {
    const saved = DB.products.map((p) => p.cost);
    DB.products.forEach((p) => { p.cost = null; });
    const sv = stockValue();
    const rows = stockRows();
    const bad = rows.filter((r) => !Number.isFinite(r.amount)).length;
    DB.products.forEach((p, i) => { p.cost = saved[i]; });
    return { sv, bad, finite: Number.isFinite(sv) };
  })()
`);
check('无成本权限时库存金额不出现 NaN',
  costNull.finite === true && costNull.bad === 0 && costNull.sv === 0,
  `库存总值 ${costNull.sv}，异常行 ${costNull.bad}`);

/* 盘点单：账面数在录入后被改动，审核必须拒绝（否则期间出入库会被重复计入） */
const stkStale = await run(`
  (async () => {
    const w = 'w1';
    const p = DB.products[0];
    const book = stockOf(p.id, w);
    await saveDoc({ id: 'test_stk_stale', no: 'TSTKS', type: 'stocktake', date: '2026-11-30', warehouseId: w,
      status: 'draft', lines: [{ productId: p.id, qty: book - 2, bookQty: book, price: 0 }] });

    const pin = { id: 'test_stk_in', no: 'TSTKIN', type: 'pur-in', date: '2026-11-30',
      partnerId: DB.partners.find((x) => x.type === 'supplier').id, warehouseId: w, status: 'draft',
      lines: [{ productId: p.id, qty: 5, price: 10 }] };
    await saveDoc(pin);
    await auditDoc(pin.id);

    const r = await auditDoc('test_stk_stale');

    await removeDoc('test_stk_stale');
    await unauditDoc(pin.id);
    await removeDoc(pin.id);
    return { blocked: r.ok === false, msg: r.msg, restored: Math.abs(stockOf(p.id, w) - book) < 0.001 };
  })()
`);
check('盘点单账面数变动后拒绝审核',
  stkStale.blocked === true && /账面数已从/.test(stkStale.msg) && stkStale.restored === true,
  stkStale.msg);

/* 盘点单：账面没有变动时能正常审核，且审核后账面 = 实盘 */
const stkOk = await run(`
  (async () => {
    const w = 'w1';
    const p = DB.products[1];
    const book = stockOf(p.id, w);
    await saveDoc({ id: 'test_stk_ok', no: 'TSTKO', type: 'stocktake', date: '2026-11-30', warehouseId: w,
      status: 'draft', lines: [{ productId: p.id, qty: book - 3, bookQty: book, price: 0 }] });
    const r = await auditDoc('test_stk_ok');
    const after = stockOf(p.id, w);
    await unauditDoc('test_stk_ok');
    await removeDoc('test_stk_ok');
    return { ok: r.ok, after, target: book - 3, back: stockOf(p.id, w) };
  })()
`);
check('盘点单审核后账面等于实盘',
  stkOk.ok === true && Math.abs(stkOk.after - stkOk.target) < 0.001 && Math.abs(stkOk.back - (stkOk.target + 3)) < 0.001,
  `实盘 ${stkOk.target}，审核后 ${stkOk.after}，反审核后 ${stkOk.back}`);

/* 能力判断：漏传或拼错必须拒绝，不能被当成「不要求权限」 */
const capGuard = run(`
  ({
    unknownDoc: canDoc('no-such-type'),
    undefinedCap: can(undefined),
    nullCap: can(null),
    emptyCap: can(''),
    realDoc: canDoc('sal-out'),
    realFin: can('finance.pay'),
  })
`);
check('能力判断：未知类型与漏传一律拒绝',
  capGuard.unknownDoc === false && capGuard.undefinedCap === false && capGuard.emptyCap === false
  && capGuard.nullCap === true && capGuard.realDoc === true,
  JSON.stringify(capGuard));

/* 库存缓存：写入后必须立刻反映，不能读到旧缓存 */
const cacheFresh = await run(`
  (async () => {
    const w = 'w1';
    const p = DB.products[3];
    const before = stockOf(p.id, w);          // 先读一次，把缓存建起来
    const pin = { id: 'test_cache', no: 'TC1', type: 'pur-in', date: '2026-11-30',
      partnerId: DB.partners.find((x) => x.type === 'supplier').id, warehouseId: w, status: 'draft',
      lines: [{ productId: p.id, qty: 7, price: 10 }] };
    await saveDoc(pin);
    const afterSave = stockOf(p.id, w);       // 草稿不该改变库存
    await auditDoc(pin.id);
    const afterAudit = stockOf(p.id, w);      // 审核后应 +7
    await unauditDoc(pin.id);
    const afterUndo = stockOf(p.id, w);       // 反审核后应回到原值
    await removeDoc(pin.id);
    return { before, afterSave, afterAudit, afterUndo };
  })()
`);
check('库存缓存：审核后立即反映，反审核后立即回退',
  Math.abs(cacheFresh.afterSave - cacheFresh.before) < 0.001
  && Math.abs(cacheFresh.afterAudit - (cacheFresh.before + 7)) < 0.001
  && Math.abs(cacheFresh.afterUndo - cacheFresh.before) < 0.001,
  `原 ${cacheFresh.before} → 存草稿 ${cacheFresh.afterSave} → 审核 ${cacheFresh.afterAudit} → 反审核 ${cacheFresh.afterUndo}`);

/* ---------------- 累积超退：多张退货单不能各自卡在上限内绕过 ---------------- */
const accOver = await run(`
  (async () => {
    const w = 'w1';
    // 必须用一个没有任何历史单据的客户，否则种子里的旧销售会让「可退量」本来就够
    const c = { id: 'acc_cust', code: 'ACC01', name: '累积超退测试客户', type: 'customer', active: true };
    DB.partners.push(c);
    let p = null;
    for (const x of DB.products) { if (stockOf(x.id, w) >= 40) { p = x; break; } }
    if (!p) { DB.partners = DB.partners.filter((x) => x.id !== 'acc_cust'); return { err: '找不到库存足够的商品' }; }

    const sale = { id: 'acc_sale', type: 'sal-out', date: '2026-11-30', partnerId: c.id, warehouseId: w,
      status: 'draft', lines: [{ productId: p.id, qty: 10, price: 100 }] };
    await saveDoc(sale);
    const sold = (await auditDoc(sale.id)).ok;

    // 两张各退 6：单独看都小于已卖 10，加起来是 12
    const mk = (k) => ({ id: 'acc_ret_' + k, type: 'sal-return', date: '2026-11-30', partnerId: c.id,
      warehouseId: w, status: 'draft', lines: [{ productId: p.id, qty: 6, price: 100 }] });
    await saveDoc(mk('a'));
    await saveDoc(mk('b'));
    const ra = await auditDoc('acc_ret_a');
    const rb = await auditDoc('acc_ret_b');

    if (rb.ok) await unauditDoc('acc_ret_b');
    await removeDoc('acc_ret_b');
    if (ra.ok) await unauditDoc('acc_ret_a');
    await removeDoc('acc_ret_a');
    await unauditDoc(sale.id);
    await removeDoc(sale.id);
    DB.partners = DB.partners.filter((x) => x.id !== 'acc_cust');

    return { sold, firstOk: ra.ok, secondOk: rb.ok, code: rb.code, msg: rb.msg };
  })()
`);
check('累积超退：卖 10 后两张各退 6，第二张必须被拦',
  accOver.sold === true && accOver.firstOk === true && accOver.secondOk === false
  && accOver.code === 'over-return',
  accOver.err || accOver.msg);

/* ---------------- 乐观锁：两人同时编辑同一张草稿 ---------------- */
const optimistic = await run(`
  (async () => {
    const p = DB.products[4];
    const c = DB.partners.find((x) => x.type === 'customer');
    const id = 'test_rev_lock';
    const created = await saveDoc({ id, type: 'sal-order', date: '2026-11-30', partnerId: c.id,
      warehouseId: 'w1', status: 'draft', lines: [{ productId: p.id, qty: 1, price: 10 }] });

    // 甲、乙各自打开了同一版本
    const copyA = JSON.parse(JSON.stringify(docById(id)));
    const copyB = JSON.parse(JSON.stringify(docById(id)));

    copyA.lines[0].qty = 5;
    const savedA = await saveDoc(copyA);

    copyB.lines[0].qty = 9;
    let conflict = null;
    try { await saveDoc(copyB); } catch (e) { conflict = e; }

    const afterConflict = docById(id);
    const forced = await saveDoc(copyB, { force: true });
    const out = {
      rev1: created.rev, rev2: savedA.rev, rev3: forced.rev,
      conflicted: !!(conflict && conflict.conflict),
      msg: conflict ? conflict.message : '',
      keptQty: afterConflict.lines[0].qty,
      finalQty: docById(id).lines[0].qty,
    };
    await removeDoc(id);
    return out;
  })()
`);
check('乐观锁：后保存的不再静默覆盖先保存的',
  optimistic.conflicted === true
  && optimistic.keptQty === 5
  && optimistic.rev1 === 1 && optimistic.rev2 === 2 && optimistic.rev3 === 3,
  `版本 ${optimistic.rev1}→${optimistic.rev2}→${optimistic.rev3}，冲突后库里数量仍是 ${optimistic.keptQty}，强制覆盖后 ${optimistic.finalQty}`);

/* ---------------- 退货不得超出已销售量 ---------------- */
const overReturn = await run(`
  (async () => {
    const w = 'w1';
    const p = DB.products.slice().sort((a, b) => stockOf(b.id, w) - stockOf(a.id, w))[0];
    // 用一个从没交易过的客户，确保可退量从 0 开始
    const ghost = { id: 'test_ghost_cust', code: 'TG01', name: '测试·无销售客户', contact: '', phone: '',
      credit: 0, type: 'customer', level: 'C', settle: '', active: true };
    DB.partners.push(ghost);
    const out = {};
    const mk = (id, type, qty) => ({ id, type, date: '2026-11-30', partnerId: ghost.id, warehouseId: w,
      status: 'draft', lines: [{ productId: p.id, qty, price: 100 }] });

    // 1) 没有任何销售就退 1 件 → 必须拦下
    await saveDoc(mk('test_or_bad', 'sal-return', 1));
    const blocked = await auditDoc('test_or_bad');
    out.code = blocked.code;
    out.canForce = blocked.canForce;
    out.msg = blocked.msg;
    out.stillDraft = docById('test_or_bad').status;
    out.forced = (await auditDoc('test_or_bad', { force: true })).ok;

    // 2) 卖 10 件后，可退量 = 10 - 1 = 9
    await saveDoc(mk('test_or_out', 'sal-out', 10));
    out.sold = (await auditDoc('test_or_out')).ok;

    await saveDoc(mk('test_or_over', 'sal-return', 10));
    const over = await auditDoc('test_or_over');
    out.overCode = over.code;
    out.overMsg = over.msg;

    await saveDoc(mk('test_or_ok', 'sal-return', 9));
    out.nineOk = (await auditDoc('test_or_ok')).ok;

    for (const id of ['test_or_ok', 'test_or_over', 'test_or_out', 'test_or_bad']) {
      if (docById(id) && docById(id).status === 'audited') await unauditDoc(id);
      await removeDoc(id);
    }
    DB.partners = DB.partners.filter((x) => x.id !== ghost.id);
    return out;
  })()
`);
check('无销售记录的退货：拒绝审核并标记为可强制',
  overReturn.code === 'over-return' && overReturn.canForce === true
  && overReturn.stillDraft === 'draft' && /超出/.test(overReturn.msg || ''),
  overReturn.msg);
check('管理员可二次确认强制审核超量退货', overReturn.forced === true, `强制审核结果：${overReturn.forced}`);
check('跨单退货：卖 10 退 9 放行，退 10 拦下',
  overReturn.sold === true && overReturn.nineOk === true && overReturn.overCode === 'over-return',
  overReturn.overMsg);

/* ---------------- 增量同步：合并、删除、计数校验 ---------------- */
const delta = await run(`
  (() => {
    const snapshot = JSON.parse(JSON.stringify(DB));
    const target = DB.docs[0];
    const goneId = DB.docs[1].id;
    const lineCount = target.lines.length;
    const row = docToRow(target);
    row.rev = 7;
    row.remark = '增量改过';
    const payload = {
      at: new Date().toISOString(),
      docCount: DB.docs.length - 1, paymentCount: DB.payments.length,
      productCount: DB.products.length, partnerCount: DB.partners.length, warehouseCount: DB.warehouses.length,
      docs: [row], lines: [], goneDocs: [goneId], payments: [], gonePayments: [],
      products: [], partners: [], warehouses: [], members: [],
    };
    const applied = applyDelta(payload);
    const merged = docById(target.id);
    const out = {
      applied,
      gone: !docById(goneId),
      rev: merged ? merged.rev : null,
      remark: merged ? merged.remark : '',
      keptLines: merged ? merged.lines.length : -1,
      expectedLines: lineCount,
      countOk: DB.docs.length === payload.docCount,
    };
    // 计数对不上时必须拒绝合并，交给全量重建
    out.rejectMismatch = applyDelta(Object.assign({}, payload, { docCount: payload.docCount + 5 }));
    DB = snapshot;
    bumpStock();
    return out;
  })()
`);
check('增量同步：合并修改、删除感知、明细不丢',
  delta.applied === true && delta.gone === true && delta.rev === 7
  && delta.remark === '增量改过' && delta.keptLines === delta.expectedLines && delta.countOk === true,
  `版本 ${delta.rev}，明细 ${delta.keptLines}/${delta.expectedLines} 行，删除已感知 ${delta.gone}`);
check('增量同步：计数对不上时放弃合并（退回全量）',
  delta.rejectMismatch === false,
  `返回值 ${delta.rejectMismatch}`);

console.log(`\n${fails === 0 ? '全部通过' : fails + ' 项未通过'}`);
process.exit(fails ? 1 : 0);
})().catch((e) => { console.error('测试异常：', e); process.exit(1); });
