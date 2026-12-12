/* ============================================================
   store.js — 数据模型 / 种子账套 / 库存与账款推算
   设计原则：单据是唯一事实来源。库存、应收应付、凭证全部实时推算，
   不做冗余落库，因此「审核 / 反审核」天然一致，不存在对不上账的可能。
   ============================================================ */

const DB_KEY = 'yunmaotong.erp.v1';

const TAX_RATE = 0.13;

const DOC_TYPES = {
  'pur-order': { name: '采购订单', prefix: 'CGDD', group: 'purchase', partner: 'supplier', effect: null, priceMode: 'cost' },
  'pur-in': { name: '采购入库单', prefix: 'CGRK', group: 'purchase', partner: 'supplier', effect: 'in', ap: 1, voucher: 'purchase', priceMode: 'cost' },
  'pur-return': { name: '采购退货单', prefix: 'CGTH', group: 'purchase', partner: 'supplier', effect: 'out', ap: -1, voucher: 'purchase-return', priceMode: 'cost' },
  'sal-order': { name: '销售订单', prefix: 'XSDD', group: 'sale', partner: 'customer', effect: null, priceMode: 'price' },
  'sal-out': { name: '销售出库单', prefix: 'XSCK', group: 'sale', partner: 'customer', effect: 'out', ar: 1, voucher: 'sale', priceMode: 'price' },
  'sal-return': { name: '销售退货单', prefix: 'XSTH', group: 'sale', partner: 'customer', effect: 'in', ar: -1, voucher: 'sale-return', priceMode: 'price' },
  'transfer': { name: '库存调拨单', prefix: 'KCDB', group: 'stock', partner: null, effect: 'transfer' },
  'stocktake': { name: '库存盘点单', prefix: 'KCPD', group: 'stock', partner: null, effect: 'stocktake' },
};

/* ---------------- 存取（云端） ----------------
   DB 是内存缓存，唯一事实来源是云数据库。
   任何写入都必须先落库成功，再更新缓存；不允许只改内存。
   -------------------------------------------------- */

let DB = null;
let MEMBER = null;          // { owner_id, name, role }
let DB_STATE = 'idle';      // idle | loading | ready | error

const ROLE_LABEL = { admin: '管理员', clerk: '业务员', warehouse: '仓管', finance: '财务', viewer: '只读', pending: '待审批' };

/** 写权限统一走 perms.js 的能力判断 */
function canWrite(cap) {
  return cap ? can(cap) : canAnyWrite();
}

function typeName(t) { return DOC_TYPES[t] ? DOC_TYPES[t].name : t; }

function requireWrite(cap) {
  if (cap && !can(cap)) {
    throw new Error('你的角色没有这项操作权限（当前：' + (ROLE_LABEL[activeRole()] || activeRole()) + '），请联系管理员调整。');
  }
  if (!cap && !canAnyWrite()) {
    throw new Error('当前账号为只读权限，不能录入或修改数据。请联系管理员授权。');
  }
}

function tsToLocal(ts) {
  if (!ts) return null;
  const d = new Date(ts);
  if (isNaN(d.getTime())) return String(ts).slice(0, 16).replace('T', ' ');
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function rowToDoc(r) {
  return {
    id: r.id, no: r.no, type: r.type, date: r.doc_date,
    partnerId: r.partner_id, warehouseId: r.warehouse_id, toWarehouseId: r.to_warehouse_id,
    clerk: r.clerk || '', remark: r.remark || '', status: r.status,
    createdAt: tsToLocal(r.created_at), auditedAt: tsToLocal(r.audited_at),
    createdBy: r.created_by, auditedBy: r.audited_by,
    // 乐观锁版本号：保存时带回去，服务端发现对不上就拒绝，避免后保存的覆盖先保存的
    rev: r.rev === null || r.rev === undefined ? null : Number(r.rev),
    updatedBy: r.updated_by || null,
    lines: [],
  };
}

function docToRow(d) {
  return {
    id: d.id, no: d.no, type: d.type, doc_date: d.date,
    partner_id: d.partnerId || null,
    warehouse_id: d.warehouseId || null,
    to_warehouse_id: d.toWarehouseId || null,
    clerk: d.clerk || '', remark: d.remark || '', status: d.status,
    net_amount: docNet(d), tax_amount: docTax(d), total_amount: docTotal(d),
    audited_at: d.auditedAt ? localToTs(d.auditedAt) : null,
    audited_by: d.auditedBy || null,
  };
}

/** 'YYYY-MM-DD HH:MM' → ISO（按本地时区解释） */
function localToTs(s) {
  const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/);
  if (!m) return null;
  return new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0)).toISOString();
}

function rowToPayment(r) {
  return {
    id: r.id, no: r.no, kind: r.kind, date: r.pay_date, partnerId: r.partner_id,
    amount: Number(r.amount) || 0, method: r.method || '', remark: r.remark || '', clerk: r.clerk || '',
  };
}

/* ---------------- 行 → 内存对象的统一映射（全量与增量共用） ---------------- */

function mapProduct(p) {
  return {
    id: p.id, code: p.code, name: p.name, spec: p.spec, unit: p.unit, category: p.category,
    // 无成本权限时服务端返回 null，这里保持 null，不伪装成 0，避免被当真实成本参与计算
    cost: p.cost === null || p.cost === undefined ? null : (Number(p.cost) || 0),
    price: Number(p.price) || 0, safe: Number(p.safe) || 0,
    openings: p.openings || {},
    opening: Object.values(p.openings || {}).reduce((s, v) => s + (Number(v) || 0), 0),
    active: p.active,
  };
}

function mapPartner(p) {
  return {
    id: p.id, code: p.code, name: p.name, contact: p.contact, phone: p.phone,
    credit: Number(p.credit) || 0, type: p.type, level: p.level, settle: p.settle, active: p.active,
  };
}

function mapWarehouse(w) {
  return { id: w.id, code: w.code, name: w.name, keeper: w.keeper, address: w.address, active: w.active };
}

function mapUser(m) {
  return { id: m.owner_id, name: m.name || '未命名', role: ROLE_LABEL[m.role] || m.role, active: m.active };
}

function mapLine(l) {
  return {
    productId: l.product_id,
    qty: Number(l.qty) || 0,
    price: Number(l.price) || 0,
    bookQty: l.book_qty === null || l.book_qty === undefined ? undefined : Number(l.book_qty),
    remark: l.remark || '',
  };
}

function mapMeta(st) {
  return st ? {
    company: st.company, shortName: st.short_name, taxNo: st.tax_no,
    periodStart: st.period_start, taxRate: Number(st.tax_rate),
    address: st.address, phone: st.phone, accountant: st.accountant, currency: st.currency,
  } : {
    company: '未设置公司名称', shortName: '云贸通', taxNo: '', periodStart: todayISO(),
    taxRate: TAX_RATE, address: '', phone: '', accountant: '', currency: '人民币',
  };
}

const byCode = (a, b) => String(a.code || '').localeCompare(String(b.code || ''));
const byDateNo = (a, b) => (a.date + a.no).localeCompare(b.date + b.no);

/** 就地按 id 覆盖或追加，避免整表重建 */
function upsertById(list, rows) {
  if (!rows || !rows.length) return list;
  const idx = new Map(list.map((r, i) => [r.id, i]));
  rows.forEach((r) => {
    const i = idx.get(r.id);
    if (i === undefined) list.push(r);
    else list[i] = r;
  });
  return list;
}

/** 部分网关会把 jsonb 原样当字符串返回，这里统一兼容 */
function parseJson(v) {
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); } catch (e) { return null; }
}

function shiftIso(iso, ms) {
  const t = new Date(iso).getTime();
  return isNaN(t) ? null : new Date(t + ms).toISOString();
}

/* ---------------- 本地快照（IndexedDB） ----------------
   以前每次进站都要把全部单据拉一遍，万级单据会明显卡首屏。
   现在把上次同步到的快照存在本地：进站先用快照点亮界面，
   再用 erp_sync 只取「水位之后变过的行」，增量合进内存。
   增量计数和本地对不上就退回全量重建 —— 宁可慢一次，不能算错账。
   ------------------------------------------------------ */

const SNAPSHOT_DB = 'ymt-erp-snapshot';
const SNAPSHOT_STORE = 'snapshots';
const SNAPSHOT_MAX_AGE = 7 * 24 * 3600 * 1000;

let SYNC_AT = null;          // 水位：上次同步拿到的服务端时间（已留容错）
let SYNC_BUSY = false;
let onSyncApplied = null;    // app.js 注入：增量落地后刷新界面

function snapshotKey() {
  const uid = typeof sessionUid === 'function' ? sessionUid() : null;
  return 'v1:' + (uid || 'anon') + ':' + ((MEMBER && MEMBER.role) || '-');
}

/** 测试台用桩数据，不能让上一次的缓存串味 */
function snapshotEnabled() {
  if (typeof window !== 'undefined' && window.__NO_SNAPSHOT) return false;
  return typeof indexedDB !== 'undefined' && !!indexedDB;
}

/** 本地缓存只是加速手段，任何一步卡住都不能把启动拖死：统一加超时兜底 */
function withTimeout(promise, ms, fallback) {
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => { if (!done) { done = true; resolve(fallback); } }, ms);
    promise.then((v) => { if (!done) { done = true; clearTimeout(timer); resolve(v); } },
      () => { if (!done) { done = true; clearTimeout(timer); resolve(fallback); } });
  });
}

function idbOpen() {
  const open = new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined' || !indexedDB) return resolve(null);
      const req = indexedDB.open(SNAPSHOT_DB, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(SNAPSHOT_STORE)) req.result.createObjectStore(SNAPSHOT_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch (e) { resolve(null); }
  });
  return withTimeout(open, 1200, null);
}

async function snapshotGet(key) {
  const idb = await idbOpen();
  if (!idb) return null;
  const read = new Promise((resolve) => {
    try {
      const rq = idb.transaction(SNAPSHOT_STORE, 'readonly').objectStore(SNAPSHOT_STORE).get(key);
      rq.onsuccess = () => resolve(rq.result || null);
      rq.onerror = () => resolve(null);
    } catch (e) { resolve(null); }
  });
  return withTimeout(read, 1500, null);
}

async function snapshotPut(key, val) {
  const idb = await idbOpen();
  if (!idb) return false;
  const write = new Promise((resolve) => {
    try {
      const tx = idb.transaction(SNAPSHOT_STORE, 'readwrite');
      tx.objectStore(SNAPSHOT_STORE).put(val, key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch (e) { resolve(false); }
  });
  return withTimeout(write, 3000, false);
}

async function readSnapshot() {
  if (!snapshotEnabled()) return null;
  const snap = await snapshotGet(snapshotKey());
  if (!snap || !snap.db || !snap.at) return null;
  const d = snap.db;
  // 结构不全的快照直接丢弃，宁可全量一次，也不能拿半个账套去算账
  if (!d.meta || !Array.isArray(d.docs) || !Array.isArray(d.products) || !Array.isArray(d.partners)
    || !Array.isArray(d.warehouses) || !Array.isArray(d.payments) || !Array.isArray(d.users)) return null;
  if (Date.now() - Number(snap.savedAt || 0) > SNAPSHOT_MAX_AGE) return null; // 放太久直接全量
  return snap;
}

async function writeSnapshot() {
  if (!DB || !SYNC_AT || !snapshotEnabled()) return;
  await snapshotPut(snapshotKey(), { at: SYNC_AT, db: DB, savedAt: Date.now() });
}

/** 退出登录时抹掉本机账套副本：共用电脑换人用，不该把上一个人的账留在本地 */
async function dropSnapshot() {
  if (typeof indexedDB === 'undefined' || !indexedDB) return;
  await new Promise((resolve) => {
    try {
      const req = indexedDB.deleteDatabase(SNAPSHOT_DB);
      req.onsuccess = resolve;
      req.onerror = resolve;
      req.onblocked = resolve;
    } catch (e) { resolve(); }
  });
}

/* ---------------- 全量加载 ---------------- */

/**
 * 商品列表：成本价是列级敏感信息，行级策略挡不住。
 * 有成本权限的走原表（字段齐全），没有的走 RPC，服务端把 cost 抹成 null。
 */
async function fetchProducts() {
  if (can('cost.view')) return fetchAll('erp_products', 'code');
  const rows = parseJson(await q(db().rpc('erp_list_products')));
  return Array.isArray(rows) ? rows : [];
}

async function loadFull() {
  DB_STATE = 'loading';
  try {
    const [st, wh, pr, pt, docs, lines, pays, mem] = await Promise.all([
      q(db().from('erp_settings').select('*').eq('id', 1).maybeSingle()),
      fetchAll('erp_warehouses', 'code'),
      fetchProducts(),
      fetchAll('erp_partners', 'code'),
      fetchAll('erp_docs', 'doc_date'),
      fetchAll('erp_doc_lines', 'id'),
      fetchAll('erp_payments', 'pay_date'),
      fetchAll('erp_members', 'created_at'),
    ]);

    const byId = new Map();
    docs.forEach((r) => { const d = rowToDoc(r); byId.set(d.id, d); });
    lines.forEach((l) => {
      const d = byId.get(l.doc_id);
      if (d) d.lines.push(mapLine(l));
    });

    DB = {
      v: 2,
      meta: mapMeta(st),
      warehouses: wh.map(mapWarehouse),
      products: pr.map(mapProduct),
      partners: pt.map(mapPartner),
      users: mem.filter((m) => m.active).map(mapUser),
      docs: Array.from(byId.values()).sort(byDateNo),
      payments: pays.map(rowToPayment).sort(byDateNo),
    };
    DB_STATE = 'ready';
    bumpStock();
  } catch (e) {
    DB_STATE = 'error';
    throw e;
  }

  await markWatermark();
  writeSnapshot();   // 落盘不阻塞首屏；写失败下次重新全量即可
  return DB;
}

/** 记下水位：以服务端时间为准，往前留 5 秒容错，避免刚好卡在提交瞬间的行被漏掉 */
async function markWatermark() {
  try {
    const meta = parseJson(await q(db().rpc('erp_sync', { p_since: null })));
    SYNC_AT = meta && meta.at ? shiftIso(meta.at, -5000) : null;
  } catch (e) {
    SYNC_AT = null; // 后端还没这个函数时退回「每次全量」
  }
}

/* ---------------- 入口：先快照后增量 ---------------- */

async function loadDB(opts = {}) {
  if (!opts.full) {
    const snap = await readSnapshot();
    if (snap) {
      DB = snap.db;
      SYNC_AT = snap.at;
      DB_STATE = 'ready';
      bumpStock();
      syncDelta({ background: true }); // 界面先用快照点亮，最近的变动随后补上
      return DB;
    }
  }
  return loadFull();
}

/* ---------------- 增量同步 ---------------- */

function applyDelta(r) {
  if (!DB) return false;

  /* 先在副本上把整批算完，校验通过了才写回 DB。
     以前是边改边校验，一旦计数对不上，DB 已经被改了一半 ——
     退回全量之前的这一小段时间里，界面显示的是错的账；
     要是全量那一步再失败，错的账就一直留在内存里。 */

  const docMap = new Map(DB.docs.map((d) => [d.id, d]));
  (r.goneDocs || []).forEach((id) => docMap.delete(id));

  const changed = new Map();
  (r.docs || []).forEach((row) => {
    const d = rowToDoc(row);
    d.lines = [];
    changed.set(d.id, d);
  });

  const touched = new Map();
  (r.lines || []).forEach((l) => {
    const d = changed.get(l.doc_id);
    if (!d) return;
    d.lines.push(mapLine(l));
    touched.set(l.doc_id, (touched.get(l.doc_id) || 0) + 1);
  });

  changed.forEach((d, id) => {
    if (!touched.get(id)) {
      const old = docMap.get(id);
      if (old) d.lines = old.lines; // 服务端没回明细时沿用本地那份
    }
    docMap.set(id, d);
  });

  const nextDocs = Array.from(docMap.values()).sort(byDateNo);

  let nextPayments = DB.payments;
  if (r.payments || r.gonePayments) {
    const payMap = new Map(DB.payments.map((p) => [p.id, p]));
    (r.gonePayments || []).forEach((id) => payMap.delete(id));
    (r.payments || []).forEach((row) => payMap.set(row.id, rowToPayment(row)));
    nextPayments = Array.from(payMap.values()).sort(byDateNo);
  }

  const nextProducts = upsertById(DB.products.slice(), (r.products || []).map(mapProduct)).sort(byCode);
  const nextPartners = upsertById(DB.partners.slice(), (r.partners || []).map(mapPartner)).sort(byCode);
  const nextWarehouses = upsertById(DB.warehouses.slice(), (r.warehouses || []).map(mapWarehouse)).sort(byCode);

  const nextUsers = DB.users.slice();
  (r.members || []).forEach((m) => {
    const i = nextUsers.findIndex((u) => u.id === m.owner_id);
    if (!m.active) { if (i >= 0) nextUsers.splice(i, 1); return; }
    const u = mapUser(m);
    if (i >= 0) nextUsers[i] = u; else nextUsers.push(u);
  });

  // 计数对不上说明有删除没被感知到（或水位过期）：整批丢弃，交给全量重建。
  // 明细总数也要比，否则单据头没变、底层明细被删时光看单据数发现不了。
  const same = (a, b) => Number(a) === Number(b);
  const lineTotal = nextDocs.reduce((s, d) => s + (d.lines ? d.lines.length : 0), 0);
  if (!same(nextDocs.length, r.docCount)
    || !same(nextPayments.length, r.paymentCount)
    || !same(nextProducts.length, r.productCount)
    || !same(nextPartners.length, r.partnerCount)
    || !same(nextWarehouses.length, r.warehouseCount)
    || (r.lineCount != null && !same(lineTotal, r.lineCount))) {
    return false;
  }

  DB.docs = nextDocs;
  DB.payments = nextPayments;
  DB.products = nextProducts;
  DB.partners = nextPartners;
  DB.warehouses = nextWarehouses;
  DB.users = nextUsers;
  bumpStock();
  return true;
}

function deltaHasChanges(r) {
  const n = (a) => (Array.isArray(a) ? a.length : 0);
  return !!(n(r.docs) || n(r.goneDocs) || n(r.payments) || n(r.gonePayments)
    || n(r.products) || n(r.partners) || n(r.warehouses) || n(r.members));
}

async function syncDelta(opts = {}) {
  if (!DB || !SYNC_AT || SYNC_BUSY) return DB;
  SYNC_BUSY = true;
  try {
    let r = null;
    try {
      r = parseJson(await q(db().rpc('erp_sync', { p_since: SYNC_AT })));
    } catch (e) {
      if (opts.background) return DB; // 后台同步失败不打扰用户，下次再试
      throw e;
    }
    if (!r || !r.at) return DB;
    const changed = deltaHasChanges(r);
    if (!applyDelta(r)) {
      await loadFull();
      if (onSyncApplied) onSyncApplied();
      return DB;
    }
    SYNC_AT = shiftIso(r.at, -1500);
    // 没有任何变动就不落盘、不重绘，避免每分钟白刷一次界面
    if (changed) {
      await writeSnapshot();
      if (onSyncApplied) onSyncApplied();
    }
    return DB;
  } finally {
    SYNC_BUSY = false;
  }
}

/** 从服务端重取一张单据（冲突后用它把本地版本对齐） */
async function refreshDoc(id) {
  const rows = await q(db().from('erp_docs').select('*').eq('id', id).limit(1));
  const row = rows && rows[0];
  if (!row) {
    DB.docs = DB.docs.filter((d) => d.id !== id);
    bumpStock();
    return null;
  }
  const lines = await q(db().from('erp_doc_lines').select('*').eq('doc_id', id).order('line_no'));
  const d = rowToDoc(row);
  d.lines = (lines || []).map(mapLine);
  return replaceLocalDoc(d);
}

/** 账套是否已建账（基础资料是否为空） */
function isDBEmpty() {
  return !DB || (!DB.products.length && !DB.docs.length && !DB.partners.length);
}

/* ---------------- 种子数据 ---------------- */

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function seedDB() {
  const rnd = makeRng(20261201);
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
  const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));

  const warehouses = [
    { id: 'w1', code: 'CK01', name: '中心仓', keeper: '陈刚', address: '厂区 A 区 1 号库' },
    { id: 'w2', code: 'CK02', name: '二号仓', keeper: '陈刚', address: '厂区 B 区 2 号库' },
    { id: 'w3', code: 'CK03', name: '待检仓', keeper: '王倩', address: '质检中心旁' },
  ];

  const products = [
    { id: 'p01', code: 'WJ-1001', name: '不锈钢法兰 DN50', spec: '304 / PN16', unit: '件', category: '法兰管件', cost: 68, price: 128, opening: 620, safe: 150 },
    { id: 'p02', code: 'WJ-1002', name: '碳钢弯头 DN80', spec: '20# / 90°', unit: '件', category: '法兰管件', cost: 42, price: 89, opening: 780, safe: 200 },
    { id: 'p03', code: 'WJ-1003', name: '不锈钢球阀 Q11F', spec: 'DN25 / 16P', unit: '个', category: '阀门', cost: 96, price: 168, opening: 410, safe: 120 },
    { id: 'p04', code: 'WJ-1004', name: '六角螺栓', spec: 'M16×60 / 8.8级', unit: '盒', category: '紧固件', cost: 26, price: 45, opening: 900, safe: 200 },
    { id: 'p05', code: 'WJ-1005', name: '深沟球轴承', spec: '6205-2RS', unit: '套', category: '传动件', cost: 18, price: 32, opening: 1200, safe: 300 },
    { id: 'p06', code: 'WJ-1006', name: '聚四氟垫片', spec: 'DN50 / 3mm', unit: '包', category: '法兰管件', cost: 12, price: 22, opening: 640, safe: 150 },
    { id: 'p07', code: 'WJ-1007', name: '无缝钢管', spec: 'Φ57×3.5 / 20#', unit: '米', category: '型材', cost: 55, price: 82, opening: 520, safe: 160 },
    { id: 'p08', code: 'WJ-1008', name: '三相异步电机', spec: 'Y2-90L-4 / 1.5kW', unit: '台', category: '电机', cost: 680, price: 1080, opening: 64, safe: 20 },
    { id: 'p09', code: 'WJ-1009', name: '硬齿面减速机', spec: 'R87 / 速比 35', unit: '台', category: '传动件', cost: 1650, price: 2380, opening: 38, safe: 12 },
    { id: 'p10', code: 'WJ-1010', name: '滚子链', spec: '08B-1 / 1.5m', unit: '米', category: '传动件', cost: 15, price: 28, opening: 860, safe: 200 },
    { id: 'p11', code: 'WJ-1011', name: '抗磨液压油', spec: 'L-HM46 / 18L', unit: '桶', category: '辅材', cost: 210, price: 320, opening: 180, safe: 60 },
    { id: 'p12', code: 'WJ-1012', name: '中性硅酮密封胶', spec: '300ml / 白色', unit: '支', category: '辅材', cost: 8, price: 16, opening: 1500, safe: 400 },
  ];

  const customers = [
    ['KH-001', '宁波华翔机电有限公司', '周敏', '138****6621', 300000],
    ['KH-002', '苏州恒信设备制造', '李国栋', '139****8803', 200000],
    ['KH-003', '青岛海川重工集团', '孙磊', '137****2145', 500000],
    ['KH-004', '无锡金鼎传动科技', '吴倩', '136****7728', 150000],
    ['KH-005', '杭州联合机电安装', '郑海涛', '135****3390', 250000],
    ['KH-006', '常州鑫源五金经营部', '王丽', '133****5567', 80000],
    ['KH-007', '上海远洋贸易有限公司', '陈志强', '131****4412', 400000],
    ['KH-008', '合肥中盛机械配件', '刘洋', '130****9081', 120000],
  ].map(([code, name, contact, phone, credit], i) => ({
    id: 'c0' + (i + 1), code, name, contact, phone, credit, type: 'customer',
    level: i < 3 ? 'A' : i < 6 ? 'B' : 'C', settle: i % 2 ? '月结30天' : '现款现货',
  }));

  const suppliers = [
    ['GYS-001', '温州永盛管件制造', '林建平', '138****1102'],
    ['GYS-002', '宁波精工阀门厂', '胡明', '139****2233'],
    ['GYS-003', '常州标准件总厂', '张涛', '137****4455'],
    ['GYS-004', '上海传动科技', '徐立', '136****6677'],
    ['GYS-005', '台州机电设备', '黄伟', '135****8899'],
    ['GYS-006', '江苏特钢材料', '沈斌', '133****1122'],
  ].map(([code, name, contact, phone], i) => ({
    id: 's0' + (i + 1), code, name, contact, phone, credit: 0, type: 'supplier',
    level: 'A', settle: i % 2 ? '月结60天' : '月结30天',
  }));

  const partners = [...customers, ...suppliers];

  // 期初库存按仓库拆分为 65% / 35%，避免单据抽查仓库时出现负库存
  products.forEach((p) => {
    const w1 = Math.round(p.opening * 0.65);
    p.openings = { w1, w2: p.opening - w1, w3: 0 };
  });

  const users = [
    { id: 'u1', name: '张伟', role: '采购主管', dept: '采购部' },
    { id: 'u2', name: '李静', role: '销售主管', dept: '销售部' },
    { id: 'u3', name: '王敏', role: '财务主管', dept: '财务部' },
    { id: 'u4', name: '陈刚', role: '仓库主管', dept: '仓储部' },
  ];

  const db = {
    v: 1,
    meta: {
      company: '云贸通商贸有限公司',
      shortName: '云贸通',
      taxNo: '91330200MA2XXXXX7Q',
      periodStart: '2026-06-01',
      taxRate: TAX_RATE,
      address: '宁波市鄞州区工业园 12 号',
      phone: '0574-8888 6666',
      accountant: '王敏',
      currency: '人民币',
    },
    products, partners, warehouses, users,
    docs: [],
    payments: [],
  };

  /* ---- 生成 6~11 月单据 ---- */
  const months = ['2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11'];
  const seqMap = {};
  const nextNo = (type, date) => {
    const key = type + monthOf(date);
    seqMap[key] = (seqMap[key] || 0) + 1;
    return `${DOC_TYPES[type].prefix}-${monthOf(date).replace('-', '')}-${String(seqMap[key]).padStart(3, '0')}`;
  };
  const dayIn = (m) => `${m}-${String(int(1, 28)).padStart(2, '0')}`;

  const clerks = { purchase: '张伟', sale: '李静', stock: '陈刚' };

  function makeDoc(type, date, opts = {}) {
    const def = DOC_TYPES[type];
    const lineCount = opts.lineCount || int(1, 3);
    const used = new Set();
    const lines = [];
    for (let i = 0; i < lineCount; i++) {
      let p = pick(products);
      let guard = 0;
      while (used.has(p.id) && guard++ < 8) p = pick(products);
      used.add(p.id);
      const isReturn = type.endsWith('return');
      const isOrder = type.endsWith('order');
      const qty = isReturn ? int(1, 6) : isOrder ? int(5, 25) : def.group === 'sale' ? int(4, 40) : int(10, 90);
      let price;
      if (def.priceMode === 'cost') price = Math.round(p.cost * (0.94 + rnd() * 0.12) * 100) / 100;
      else if (def.priceMode === 'price') price = Math.round(p.price * (0.92 + rnd() * 0.16) * 100) / 100;
      else price = p.cost;
      lines.push({ productId: p.id, qty, price, remark: '' });
    }
    const partnerPool = def.partner === 'customer' ? customers : def.partner === 'supplier' ? suppliers : [];
    const doc = {
      id: uid('d'),
      no: nextNo(type, date),
      type,
      date,
      partnerId: partnerPool.length ? pick(partnerPool).id : null,
      warehouseId: pick(warehouses).id,
      toWarehouseId: null,
      clerk: opts.clerk || clerks[def.group] || '陈刚',
      remark: '',
      lines,
      status: opts.status || 'audited',
      createdAt: date + ' 09:' + String(int(10, 55)).padStart(2, '0'),
      auditedAt: opts.status === 'draft' ? null : date + ' 16:20',
    };
    if (type === 'transfer') {
      doc.warehouseId = 'w1';
      doc.toWarehouseId = rnd() > 0.5 ? 'w2' : 'w3';
    }
    if (type === 'stocktake') {
      doc.warehouseId = pick(warehouses).id;
      lines.forEach((l) => {
        l.bookQty = l.qty;
        l.qty = l.qty + int(-3, 3);
      });
    }
    db.docs.push(doc);
    return doc;
  }

  months.forEach((m, mi) => {
    const isLast = mi === months.length - 1;
    const draftRatio = isLast ? 0.42 : 0;

    // 采购入库
    for (let i = 0; i < int(4, 6); i++) {
      makeDoc('pur-in', dayIn(m), { status: rnd() < draftRatio ? 'draft' : 'audited' });
    }
    // 销售出库
    for (let i = 0; i < int(8, 11); i++) {
      makeDoc('sal-out', dayIn(m), { status: rnd() < draftRatio ? 'draft' : 'audited' });
    }
    // 订单
    makeDoc('pur-order', dayIn(m), { status: 'audited', lineCount: int(2, 3) });
    makeDoc('sal-order', dayIn(m), { status: 'audited', lineCount: int(2, 3) });
    // 退货
    if (rnd() > 0.45) makeDoc('pur-return', dayIn(m), { status: 'audited' });
    if (rnd() > 0.4) makeDoc('sal-return', dayIn(m), { status: 'audited' });
    // 调拨 / 盘点
    if (rnd() > 0.5) makeDoc('transfer', dayIn(m), { status: 'audited', lineCount: int(1, 2) });
    if (rnd() > 0.7) makeDoc('stocktake', dayIn(m), { status: 'audited', lineCount: int(1, 2) });
  });

  // 排序：日期升序，便于凭证编号稳定
  db.docs.sort((a, b) => (a.date + a.no).localeCompare(b.date + b.no));

  /* ---- 收付款 ---- */
  const paySeq = {};
  function makePayment(kind, date, partner, amount) {
    const key = kind + monthOf(date);
    paySeq[key] = (paySeq[key] || 0) + 1;
    db.payments.push({
      id: uid('pay'),
      no: `${kind === 'receipt' ? 'SKD' : 'FKD'}-${monthOf(date).replace('-', '')}-${String(paySeq[key]).padStart(3, '0')}`,
      kind, date, partnerId: partner.id, amount: Math.round(amount),
      method: pick(['银行转账', '银行承兑', '电汇', '现金']),
      remark: kind === 'receipt' ? '货款回收' : '支付货款',
      clerk: '王敏',
    });
  }

  months.forEach((m) => {
    const endOfMonth = m + '-31';
    const outstanding = (partnerId, isAr) => {
      const plus = isAr ? ['sal-out'] : ['pur-in'];
      const minus = isAr ? ['sal-return'] : ['pur-return'];
      let bal = 0;
      db.docs.forEach((d) => {
        if (d.status !== 'audited' || d.partnerId !== partnerId || d.date > endOfMonth) return;
        if (plus.includes(d.type)) bal += docTotal(d);
        if (minus.includes(d.type)) bal -= docTotal(d);
      });
      db.payments.forEach((p) => {
        if (p.partnerId === partnerId && p.kind === (isAr ? 'receipt' : 'payment') && p.date <= endOfMonth) bal -= p.amount;
      });
      return bal;
    };

    customers.forEach((c) => {
      const bal = outstanding(c.id, true);
      if (bal < 800 || rnd() > 0.6) return;
      const pay = Math.min(bal, Math.round(bal * (0.35 + rnd() * 0.5)));
      makePayment('receipt', `${m}-${String(int(20, 28)).padStart(2, '0')}`, c, pay);
    });
    suppliers.forEach((s) => {
      const bal = outstanding(s.id, false);
      if (bal < 800 || rnd() > 0.55) return;
      const pay = Math.min(bal, Math.round(bal * (0.3 + rnd() * 0.5)));
      makePayment('payment', `${m}-${String(int(16, 27)).padStart(2, '0')}`, s, pay);
    });
  });

  db.payments.sort((a, b) => (a.date + a.no).localeCompare(b.date + b.no));

  balanceOpenings(db);
  settleNegatives(db);

  return db;
}

/** 修正种子数据中「收付款超额」导致的负数往来余额，保证演示数据干净 */
function settleNegatives(db) {
  const total = (partnerId, isAr) => {
    const plus = isAr ? ['sal-out'] : ['pur-in'];
    const minus = isAr ? ['sal-return'] : ['pur-return'];
    let bal = 0;
    db.docs.forEach((d) => {
      if (d.status !== 'audited' || d.partnerId !== partnerId) return;
      if (plus.includes(d.type)) bal += docTotal(d);
      if (minus.includes(d.type)) bal -= docTotal(d);
    });
    db.payments.forEach((p) => {
      if (p.partnerId === partnerId && p.kind === (isAr ? 'receipt' : 'payment')) bal -= p.amount;
    });
    return bal;
  };

  [true, false].forEach((isAr) => {
    db.partners.forEach((pt) => {
      let bal = total(pt.id, isAr);
      let guard = 0;
      while (bal < -0.5 && guard++ < 20) {
        const kind = isAr ? 'receipt' : 'payment';
        const pay = [...db.payments].reverse().find((p) => p.partnerId === pt.id && p.kind === kind && p.amount > 0);
        if (!pay) break;
        if (pay.amount + bal >= 0) {
          pay.amount = Math.round((pay.amount + bal) * 100) / 100;
          bal = 0;
        } else {
          bal += pay.amount;
          db.payments = db.payments.filter((p) => p !== pay);
        }
      }
      if (bal < -0.5) {
        // 仍为负：说明退货单超过原销售，直接压缩最近一张退货单
        const minusType = isAr ? 'sal-return' : 'pur-return';
        const doc = [...db.docs].reverse().find((d) => d.type === minusType && d.partnerId === pt.id && d.status === 'audited');
        if (doc) db.docs = db.docs.filter((d) => d !== doc);
      }
    });
  });
}

/** 抬高各仓库期初，确保演示数据里不出现负库存 */
function balanceOpenings(db) {
  db.warehouses.forEach((w) => {
    db.products.forEach((p) => {
      let run = (p.openings && p.openings[w.id]) || 0;
      let min = run;
      db.docs.forEach((d) => {
        if (d.status !== 'audited') return;
        docStockEffect(d).forEach((e) => {
          if (e.productId === p.id && e.warehouseId === w.id) {
            run += e.delta;
            if (run < min) min = run;
          }
        });
      });
      if (min < 0) {
        const add = Math.ceil(-min / 10) * 10 + 20;
        p.openings[w.id] = (p.openings[w.id] || 0) + add;
        p.opening += add;
      }
    });
  });
}

/* ---------------- 基础查询 ---------------- */

const productById = (id) => DB.products.find((p) => p.id === id);
const partnerById = (id) => DB.partners.find((p) => p.id === id);
const userNameById = (id) => { const u = (DB.users || []).find((x) => x.id === id); return u ? u.name : null; };
const warehouseById = (id) => DB.warehouses.find((w) => w.id === id);
const docById = (id) => DB.docs.find((d) => d.id === id);
const customers = () => DB.partners.filter((p) => p.type === 'customer');
const suppliers = () => DB.partners.filter((p) => p.type === 'supplier');

/* ---------------- 金额 ---------------- */

const lineAmount = (l) => Math.round((Number(l.qty) || 0) * (Number(l.price) || 0) * 100) / 100;
const docNet = (d) => d.lines.reduce((s, l) => s + lineAmount(l), 0);
const docTax = (d) => Math.round(docNet(d) * TAX_RATE * 100) / 100;
const docTotal = (d) => Math.round((docNet(d) + docTax(d)) * 100) / 100;
const docQty = (d) => d.lines.reduce((s, l) => s + (Number(l.qty) || 0), 0);

/* ---------------- 库存推算 ---------------- */

/** 单据对库存的影响：返回 [{productId, warehouseId, delta}] */
function docStockEffect(doc) {
  const t = doc.type;
  const out = [];
  if (['pur-in', 'sal-return'].includes(t)) {
    doc.lines.forEach((l) => out.push({ productId: l.productId, warehouseId: doc.warehouseId, delta: Number(l.qty) || 0 }));
  } else if (['pur-return', 'sal-out'].includes(t)) {
    doc.lines.forEach((l) => out.push({ productId: l.productId, warehouseId: doc.warehouseId, delta: -(Number(l.qty) || 0) }));
  } else if (t === 'transfer') {
    doc.lines.forEach((l) => {
      out.push({ productId: l.productId, warehouseId: doc.warehouseId, delta: -(Number(l.qty) || 0) });
      out.push({ productId: l.productId, warehouseId: doc.toWarehouseId, delta: Number(l.qty) || 0 });
    });
  } else if (t === 'stocktake') {
    doc.lines.forEach((l) => {
      const delta = (Number(l.qty) || 0) - (Number(l.bookQty) || 0);
      out.push({ productId: l.productId, warehouseId: doc.warehouseId, delta });
    });
  }
  return out;
}

/* 库存表缓存：stockOf 会在列表渲染里被逐行调用，
   不缓存的话每次都要全量重算，数据量大时页面直接卡住。
   任何改动单据状态/期初的操作都必须调 bumpStock()。 */
let _stockRev = 0;
let _stockCache = null;

function bumpStock() { _stockRev++; }

function buildStockMap(until, from) {
  const map = new Map();
  const add = (k, v) => map.set(k, (map.get(k) || 0) + v);

  if (!from) {
    const firstWh = DB.warehouses.length ? DB.warehouses[0].id : 'w1';
    DB.products.forEach((p) => {
      if (p.openings && Object.keys(p.openings).length) {
        Object.entries(p.openings).forEach(([wid, v]) => add(`${p.id}|${wid}`, Number(v) || 0));
      } else if (Number(p.opening)) {
        add(`${p.id}|${firstWh}`, Number(p.opening));
      }
    });
  }
  DB.docs.forEach((d) => {
    if (d.status !== 'audited') return;
    if (from && d.date < from) return;
    if (until && d.date > until) return;
    docStockEffect(d).forEach((e) => add(`${e.productId}|${e.warehouseId}`, e.delta));
  });
  return map;
}

/** 现存量表：Map "productId|warehouseId" -> qty */
function stockMap({ until = null, from = null } = {}) {
  // 带时间区间的查询用得少，不缓存，避免缓存键过多
  if (until || from) return buildStockMap(until, from);
  if (_stockCache && _stockCache.rev === _stockRev && _stockCache.db === DB) return _stockCache.map;
  const map = buildStockMap(null, null);
  _stockCache = { rev: _stockRev, db: DB, map };
  return map;
}

function stockOf(productId, warehouseId = null, opts = {}) {
  const map = stockMap(opts);
  if (warehouseId) return map.get(`${productId}|${warehouseId}`) || 0;
  return DB.warehouses.reduce((s, w) => s + (map.get(`${productId}|${w.id}`) || 0), 0);
}

function stockRows() {
  const map = stockMap();
  const rows = [];
  DB.products.forEach((p) => {
    DB.warehouses.forEach((w) => {
      rows.push({
        product: p,
        warehouse: w,
        qty: map.get(`${p.id}|${w.id}`) || 0,
        cost: p.cost,
        amount: (map.get(`${p.id}|${w.id}`) || 0) * (p.cost || 0),
      });
    });
  });
  return rows;
}

function stockValue() {
  return DB.products.reduce((s, p) => s + stockOf(p.id) * (p.cost || 0), 0);
}

function lowStockList() {
  const rows = [];
  DB.products.forEach((p) => {
    const q = stockOf(p.id);
    if (q < p.safe) rows.push({ product: p, qty: q, safe: p.safe, gap: p.safe - q });
  });
  return rows.sort((a, b) => (a.qty / a.safe) - (b.qty / b.safe));
}

/** 近 N 天没有出库、但仍有库存的商品（呆滞） */
function slowMovers(days = 30) {
  const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
  const moved = new Set();
  DB.docs.forEach((d) => {
    if (d.status !== 'audited' || d.date < since) return;
    if (!['sal-out', 'pur-return', 'transfer'].includes(d.type)) return;
    d.lines.forEach((l) => moved.add(l.productId));
  });
  return DB.products
    .filter((p) => !moved.has(p.id) && stockOf(p.id) > 0)
    .map((p) => ({ product: p, qty: stockOf(p.id), amount: stockOf(p.id) * p.cost }))
    .sort((a, b) => b.amount - a.amount);
}

/* ---------------- 应收 / 应付 ---------------- */

const CUSTOMER_IN_TYPES = ['sal-out'];
const CUSTOMER_OUT_TYPES = ['sal-return'];
const SUPPLIER_IN_TYPES = ['pur-in'];
const SUPPLIER_OUT_TYPES = ['pur-return'];

/** 某往来单位的应收（或应付）明细：按单据 FIFO 冲销已收（已付）款 */
function partnerOpenDocs(partnerId, kind) {
  const isAr = kind === 'ar';
  const plusTypes = isAr ? CUSTOMER_IN_TYPES : SUPPLIER_IN_TYPES;
  const minusTypes = isAr ? CUSTOMER_OUT_TYPES : SUPPLIER_OUT_TYPES;

  const docs = DB.docs
    .filter((d) => d.status === 'audited' && d.partnerId === partnerId && (plusTypes.includes(d.type) || minusTypes.includes(d.type)))
    .sort((a, b) => a.date.localeCompare(b.date));

  let pool = DB.payments
    .filter((p) => p.partnerId === partnerId && p.kind === (isAr ? 'receipt' : 'payment'))
    .reduce((s, p) => s + p.amount, 0);

  const rows = [];
  docs.forEach((d) => {
    const amount = docTotal(d) * (minusTypes.includes(d.type) ? -1 : 1);
    let settled = 0;
    if (amount > 0 && pool > 0) {
      settled = Math.min(pool, amount);
      pool -= settled;
    }
    rows.push({
      doc: d,
      amount,
      settled: amount > 0 ? settled : 0,
      open: amount > 0 ? amount - settled : amount,
      days: daysBetween(d.date, todayISO()),
    });
  });
  return { rows, prepaid: pool };
}

function partnerBalance(partnerId, kind) {
  const { rows, prepaid } = partnerOpenDocs(partnerId, kind);
  const balance = rows.reduce((s, r) => s + r.open, 0) - prepaid;
  return { balance, rows, prepaid };
}

function arSummary() {
  return customers().map((c) => {
    const { rows, prepaid } = partnerBalance(c.id, 'ar');
    const buckets = { d30: 0, d60: 0, d90: 0, over: 0 };
    let open = 0;
    rows.forEach((r) => {
      if (r.open > 0.005) open += r.open;
    });
    rows.forEach((r) => {
      if (r.open <= 0.005) return;
      if (r.days <= 30) buckets.d30 += r.open;
      else if (r.days <= 60) buckets.d60 += r.open;
      else if (r.days <= 90) buckets.d90 += r.open;
      else buckets.over += r.open;
    });
    // 余额 = 未结应收 − 预收：只加正数的话，客户先打款后开单，
    // 这笔钱在应收表里彻底看不见，应收总额就虚高了
    const balance = Math.round((open - (prepaid || 0)) * 100) / 100;
    return { partner: c, balance, open, prepaid: prepaid || 0, buckets, lastDate: rows.length ? rows[rows.length - 1].doc.date : null };
  }).filter((r) => Math.abs(r.balance) > 0.005);
}

function apSummary() {
  return suppliers().map((s) => {
    const { rows, prepaid } = partnerBalance(s.id, 'ap');
    const buckets = { d30: 0, d60: 0, d90: 0, over: 0 };
    let open = 0;
    rows.forEach((r) => {
      if (r.open > 0.005) open += r.open;
    });
    rows.forEach((r) => {
      if (r.open <= 0.005) return;
      if (r.days <= 30) buckets.d30 += r.open;
      else if (r.days <= 60) buckets.d60 += r.open;
      else if (r.days <= 90) buckets.d90 += r.open;
      else buckets.over += r.open;
    });
    const balance = Math.round((open - (prepaid || 0)) * 100) / 100;
    return { partner: s, balance, open, prepaid: prepaid || 0, buckets, lastDate: rows.length ? rows[rows.length - 1].doc.date : null };
  }).filter((r) => Math.abs(r.balance) > 0.005);
}

function arTotal() { return arSummary().reduce((s, r) => s + r.balance, 0); }
function apTotal() { return apSummary().reduce((s, r) => s + r.balance, 0); }

/* ---------------- 凭证推算 ---------------- */

const SUBJECTS = {
  ar: '1122 应收账款',
  ap: '2202 应付账款',
  inv: '1405 库存商品',
  income: '6001 主营业务收入',
  cost: '6401 主营业务成本',
  vatIn: '2221 应交税费 — 进项税额',
  vatOut: '2221 应交税费 — 销项税额',
};

function docVoucher(doc) {
  const net = docNet(doc);
  const tax = docTax(doc);
  const gross = docTotal(doc);
  const cost = doc.lines.reduce((s, l) => s + (Number(l.qty) || 0) * (productById(l.productId)?.cost || 0), 0);
  const partner = partnerById(doc.partnerId);

  if (doc.type === 'pur-in') {
    return {
      date: doc.date, source: doc.no,
      summary: `采购入库 ${partner ? partner.name : ''}`,
      lines: [
        { subject: SUBJECTS.inv, debit: net, credit: 0 },
        { subject: SUBJECTS.vatIn, debit: tax, credit: 0 },
        { subject: SUBJECTS.ap, debit: 0, credit: gross },
      ],
    };
  }
  if (doc.type === 'pur-return') {
    return {
      date: doc.date, source: doc.no,
      summary: `采购退货 ${partner ? partner.name : ''}`,
      lines: [
        { subject: SUBJECTS.ap, debit: gross, credit: 0 },
        { subject: SUBJECTS.inv, debit: 0, credit: net },
        { subject: SUBJECTS.vatIn, debit: 0, credit: tax },
      ],
    };
  }
  if (doc.type === 'sal-out') {
    return {
      date: doc.date, source: doc.no,
      summary: `销售出库 ${partner ? partner.name : ''}`,
      lines: [
        { subject: SUBJECTS.ar, debit: gross, credit: 0 },
        { subject: SUBJECTS.income, debit: 0, credit: net },
        { subject: SUBJECTS.vatOut, debit: 0, credit: tax },
        { subject: SUBJECTS.cost, debit: cost, credit: 0 },
        { subject: SUBJECTS.inv, debit: 0, credit: cost },
      ],
    };
  }
  if (doc.type === 'sal-return') {
    return {
      date: doc.date, source: doc.no,
      summary: `销售退货 ${partner ? partner.name : ''}`,
      lines: [
        { subject: SUBJECTS.income, debit: net, credit: 0 },
        { subject: SUBJECTS.vatOut, debit: tax, credit: 0 },
        { subject: SUBJECTS.ar, debit: 0, credit: gross },
        { subject: SUBJECTS.inv, debit: cost, credit: 0 },
        { subject: SUBJECTS.cost, debit: 0, credit: cost },
      ],
    };
  }
  return null;
}

function buildVouchers() {
  const list = [];
  const seq = {};
  DB.docs
    .filter((d) => d.status === 'audited' && DOC_TYPES[d.type].voucher)
    .sort((a, b) => a.date.localeCompare(b.date))
    .forEach((d) => {
      const v = docVoucher(d);
      if (!v) return;
      const m = monthOf(d.date).replace('-', '');
      seq[m] = (seq[m] || 0) + 1;
      list.push({ ...v, no: `记-${m}-${String(seq[m]).padStart(3, '0')}`, type: d.type, docId: d.id });
    });
  return list;
}

/* ---------------- 统计 ---------------- */

function docsInMonth(month, types = null, onlyAudited = true) {
  return DB.docs.filter((d) =>
    monthOf(d.date) === month &&
    (!onlyAudited || d.status === 'audited') &&
    (!types || types.includes(d.type))
  );
}

function monthSummary(month) {
  const sales = docsInMonth(month, ['sal-out']);
  const salesReturn = docsInMonth(month, ['sal-return']);
  const purchase = docsInMonth(month, ['pur-in']);
  const netSales = sales.reduce((s, d) => s + docNet(d), 0) - salesReturn.reduce((s, d) => s + docNet(d), 0);
  const netPurchase = purchase.reduce((s, d) => s + docNet(d), 0);
  const cost = sales.reduce((s, d) => s + d.lines.reduce((a, l) => a + (Number(l.qty) || 0) * (productById(l.productId)?.cost || 0), 0), 0)
    - salesReturn.reduce((s, d) => s + d.lines.reduce((a, l) => a + (Number(l.qty) || 0) * (productById(l.productId)?.cost || 0), 0), 0);
  return {
    netSales, netPurchase, cost,
    gross: netSales - cost,
    grossRate: netSales ? ((netSales - cost) / netSales) * 100 : 0,
    saleCount: sales.length,
    purchaseCount: purchase.length,
  };
}

function grossByProduct(from, to) {
  const map = new Map();
  DB.docs.forEach((d) => {
    if (d.status !== 'audited' || !['sal-out', 'sal-return'].includes(d.type)) return;
    if (from && d.date < from) return;
    if (to && d.date > to) return;
    const sign = d.type === 'sal-out' ? 1 : -1;
    d.lines.forEach((l) => {
      const p = productById(l.productId);
      if (!p) return;
      const cur = map.get(p.id) || { product: p, qty: 0, revenue: 0, cost: 0 };
      cur.qty += sign * (Number(l.qty) || 0);
      cur.revenue += sign * lineAmount(l);
      cur.cost += sign * (Number(l.qty) || 0) * p.cost;
      map.set(p.id, cur);
    });
  });
  return Array.from(map.values())
    .map((r) => ({ ...r, gross: r.revenue - r.cost, rate: r.revenue ? ((r.revenue - r.cost) / r.revenue) * 100 : 0 }))
    .sort((a, b) => b.revenue - a.revenue);
}

function stockFlow(from, to) {
  return DB.products.map((p) => {
    let opening = p.opening;
    let inQty = 0;
    let outQty = 0;
    DB.docs.forEach((d) => {
      if (d.status !== 'audited') return;
      docStockEffect(d).forEach((e) => {
        if (e.productId !== p.id) return;
        if (from && d.date < from) opening += e.delta;
        else if (to && d.date > to) return;
        else if (e.delta > 0) inQty += e.delta;
        else outQty += -e.delta;
      });
    });
    return { product: p, opening, inQty, outQty, closing: opening + inQty - outQty };
  }).filter((r) => r.opening || r.inQty || r.outQty || r.closing);
}

function lastNMonths(n, endMonth = currentMonth()) {
  const [y, m] = endMonth.split('-').map(Number);
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(y, m - 1 - i, 1);
    out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  }
  return out;
}

function pendingDocs() {
  return DB.docs.filter((d) => d.status === 'draft').sort((a, b) => b.date.localeCompare(a.date));
}

/* ---------------- 单据写入（云端） ---------------- */

/** 单号由数据库计数器发放，并发录入不会撞号 */
async function nextDocNo(type, date) {
  return q(db().rpc('erp_next_no', { p_prefix: DOC_TYPES[type].prefix, p_period: monthOf(date) }));
}

function replaceLocalDoc(doc) {
  const idx = DB.docs.findIndex((d) => d.id === doc.id);
  if (idx >= 0) DB.docs[idx] = doc;
  else DB.docs.push(doc);
  DB.docs.sort((a, b) => (a.date + a.no).localeCompare(b.date + b.no));
  bumpStock();
  return doc;
}

/**
 * 保存单据：表头与明细在数据库函数里同一个事务内写完，
 * 中途任何一步失败都会整体回滚，不会留下「有单头没明细」的脏单据。
 * 单据号与三个金额也由服务端计算，前端传入的金额一律作废。
 *
 * 多方同时编辑同一张草稿时，靠 baseRev 做乐观锁：
 * 服务端发现版本号不是最新的就拒绝，绝不静默覆盖别人的修改。
 * opts.force = 明确知道冲突、仍要用自己的版本覆盖时才传。
 */
async function saveDoc(doc, opts = {}) {
  requireWrite(DOC_CAP[doc.type]);
  const payload = Object.assign({}, doc, { lines: doc.lines.slice() });
  if (!payload.status) payload.status = 'draft';
  const baseRev = opts.force ? null : (payload.rev === null || payload.rev === undefined ? null : Number(payload.rev));

  let row;
  try {
    row = await q(db().rpc('erp_save_doc', {
      p_doc: {
        id: payload.id,
        no: payload.no || null,
        type: payload.type,
        date: payload.date,
        partnerId: payload.partnerId || null,
        warehouseId: payload.warehouseId || null,
        toWarehouseId: payload.toWarehouseId || null,
        clerk: payload.clerk || '',
        remark: payload.remark || '',
        status: payload.status,
        baseRev: baseRev,
        // 显式覆盖（用户在冲突弹窗里选了「覆盖」）时服务端会跳过版本校验；
        // 不传的话，不带版本号保存已存在单据会被直接拒绝。
        force: !!opts.force,
        lines: payload.lines.map((l) => ({
          productId: l.productId,
          qty: Number(l.qty) || 0,
          price: Number(l.price) || 0,
          bookQty: l.bookQty === undefined || l.bookQty === null || l.bookQty === '' ? null : Number(l.bookQty),
          remark: l.remark || '',
        })),
      },
    }));
  } catch (e) {
    if (!opts.force && isStaleError(e)) {
      const fresh = await refreshDoc(payload.id).catch(() => null);
      const err = new Error(e.message || '这张单据已被他人修改');
      err.conflict = true;
      err.fresh = fresh;
      err.draft = payload;
      throw err;
    }
    throw e;
  }

  if (!row) throw new Error('保存失败：服务端没有返回单据');

  // 以服务端返回的表头为准（单号、金额、版本号都取服务端的），明细用本次提交的内容
  const saved = rowToDoc(row);
  saved.lines = payload.lines.map((l) => Object.assign({}, l));
  return replaceLocalDoc(saved);
}

/** 版本冲突 / 单据被删：服务端用 SQLSTATE 40001 表示，消息里也有固定措辞 */
function isStaleError(e) {
  if (!e) return false;
  const code = String(e.code || '');
  if (code.indexOf('40001') >= 0) return true;
  return /已被他人(修改|删除)/.test(String(e.message || ''));
}

async function removeDoc(id) {
  const target = docById(id);
  if (!target) throw new Error('单据不存在');
  requireWrite(DOC_CAP[target.type]);

  // 状态判断交给服务端：本地缓存可能已经过期，
  // 曾经存在「本地以为是草稿、实际已被审核」时把已审核单据删掉的窗口。
  const res = parseJson(await q(db().rpc('erp_delete_doc', { p_id: id })));
  if (!res || !res.ok) throw new Error((res && res.msg) || '删除失败');

  DB.docs = DB.docs.filter((d) => d.id !== id);
  bumpStock();
}

/* ---------------- 退货数量上限 ----------------
   卖 10 件却能退 20 件，会让库存虚增、应收虚减。
   这里按「往来单位 + 商品」的累计净流量卡住：
   可退量 = 已审核进货/销售 − 已审核退货。
   跨单退货是正常业务（上月买、本月退），所以不绑定原单据，只卡总量。
   -------------------------------------------------- */

function overReturnMsg(d, over) {
  const sale = d.type === 'sal-return';
  const p = d.partnerId ? partnerById(d.partnerId) : null;
  const who = p ? (sale ? '客户「' + p.name + '」' : '供应商「' + p.name + '」') : '未指定往来单位';
  const head = who + (sale ? '的累计净销售不够退：' : '的累计净入库不够退：');
  const rows = over.slice(0, 3).map((o) => {
    const prod = productById(o.pid);
    return `${prod ? prod.name : o.pid} 本单退 ${fmtQty(o.qty)}，最多可退 ${fmtQty(Math.max(o.left, 0))}，超出 ${fmtQty(o.qty - o.left)}`;
  });
  const tail = over.length > 3 ? `（另有 ${over.length - 3} 个商品同样超出）` : '';
  return head + rows.join('；') + tail + '。'
    + (sale ? '可退量 = 已审核销售出库 − 已审核销售退货。' : '可退量 = 已审核采购入库 − 已审核采购退货。');
}

async function auditDoc(id, opts = {}) {
  const d = docById(id);
  if (!d) return { ok: false, msg: '单据不存在' };
  if (!canDoc(d.type)) return { ok: false, msg: '你的角色不能审核' + typeName(d.type) };
  if (d.status === 'audited') return { ok: false, msg: '单据已审核' };
  if (d.status === 'void') return { ok: false, msg: '单据已作废，不能审核' };
  if (!d.lines || !d.lines.length) return { ok: false, msg: '单据没有明细，不能审核' };

  // 库存够不够、退货超没超、盘点账面还对不对，全部由数据库在事务里回答。
  // 前端算的只是即时提示，真正把关的必须是服务端 —— 否则两个人同时审核
  // 两张单，各自都看到「库存够」，库存就成负数了。
  let res;
  try {
    res = parseJson(await q(db().rpc('erp_audit_doc', { p_id: id, p_force: !!opts.force })));
  } catch (e) {
    return { ok: false, msg: e.message };
  }
  if (!res || typeof res !== 'object') return { ok: false, msg: '审核失败，请重试' };
  if (!res.ok) {
    const out = { ok: false, msg: res.msg || '审核失败', code: res.code };
    if (res.code === 'over-return' && Array.isArray(res.over) && res.over.length) {
      out.over = res.over;
      out.canForce = !!res.canForce;
      out.msg = overReturnMsg(d, res.over) + (out.canForce
        ? '确属无源退货（历史数据、赠品退回等）可再次确认强制审核。'
        : '请先核实数量，或让管理员处理。');
    }
    return out;
  }

  if (!applyServerDoc(d, res.doc)) {
    d.status = 'audited';
    d.auditedAt = tsToLocal(new Date().toISOString());
    d.auditedBy = sessionUid();
  }
  bumpStock();
  return { ok: true };
}

/**
 * 用服务端返回的表头覆盖本地那份（明细仍沿用本地已加载的，服务端只回表头）。
 * 版本号、审核时间这些一律以服务端为准，否则下次保存会拿旧版本号去撞锁。
 */
function applyServerDoc(local, row) {
  if (!row || typeof row !== 'object') return false;
  const fresh = rowToDoc(row);
  fresh.lines = local.lines;
  Object.assign(local, fresh);
  return true;
}

async function unauditDoc(id) {
  const d = docById(id);
  if (!d) return { ok: false, msg: '单据不存在' };
  if (!canDoc(d.type)) return { ok: false, msg: '你的角色不能反审核' + typeName(d.type) };
  if (d.status !== 'audited') return { ok: false, msg: '单据未审核' };

  // 反审核会把已入库的货抽回去，会不会做成负库存由服务端在锁内判断
  let res;
  try {
    res = parseJson(await q(db().rpc('erp_unaudit_doc', { p_id: id })));
  } catch (e) {
    return { ok: false, msg: e.message };
  }
  if (!res || !res.ok) return { ok: false, msg: (res && res.msg) || '反审核失败，请重试' };

  if (!applyServerDoc(d, res.doc)) {
    d.status = 'draft';
    d.auditedAt = null;
    d.auditedBy = null;
  }
  bumpStock();
  return { ok: true };
}

/**
 * 作废单据：单据记录保留，但不再参与库存与账务计算。
 * 已审核的会先反审核（把库存和往来退回去），再标记作废，两步在同一个入口完成，
 * 避免用户先去点反审核、忘了作废，留下一张还在账上的单据。
 */
async function voidDoc(id, reason) {
  const d = docById(id);
  if (!d) return { ok: false, msg: '单据不存在' };
  if (!canDoc(d.type)) return { ok: false, msg: '你的角色不能作废' + typeName(d.type) };
  if (d.status === 'void') return { ok: false, msg: '单据已经作废了' };

  // 已审核的由服务端在同一事务里先反审核再作废：
  // 任一步失败整单不动，不会留下「库存退了、单子还在账上」的中间态。
  let res;
  try {
    res = parseJson(await q(db().rpc('erp_void_doc', { p_id: id, p_reason: String(reason || '') })));
  } catch (e) {
    return { ok: false, msg: e.message };
  }
  if (!res || !res.ok) return { ok: false, msg: (res && res.msg) || '作废失败，请重试' };

  if (!applyServerDoc(d, res.doc)) {
    d.status = 'void';
    d.auditedAt = null;
    d.auditedBy = null;
  }
  bumpStock();
  return { ok: true, msg: '已作废' };
}

async function nextPaymentNo(kind, date) {
  return q(db().rpc('erp_next_no', { p_prefix: kind === 'receipt' ? 'SKD' : 'FKD', p_period: monthOf(date) }));
}

async function savePayment(pay) {
  requireWrite('finance.pay');
  const isNew = !DB.payments.some((p) => p.id === pay.id);
  const payload = Object.assign({}, pay);
  if (isNew) payload.no = await nextPaymentNo(payload.kind, payload.date);
  await q(db().from('erp_payments').upsert({
    id: payload.id, no: payload.no, kind: payload.kind, pay_date: payload.date,
    partner_id: payload.partnerId || null, amount: Number(payload.amount) || 0,
    method: payload.method || '', remark: payload.remark || '', clerk: payload.clerk || '',
  }, { onConflict: 'id' }));
  const idx = DB.payments.findIndex((p) => p.id === payload.id);
  if (idx >= 0) DB.payments[idx] = payload;
  else DB.payments.push(payload);
  DB.payments.sort((a, b) => (a.date + a.no).localeCompare(b.date + b.no));
  return payload;
}

async function removePayment(id) {
  requireWrite('finance.pay');
  await q(db().from('erp_payments').delete().eq('id', id));
  DB.payments = DB.payments.filter((p) => p.id !== id);
}

/* ---------------- 基础资料写入（云端） ---------------- */

async function saveProduct(p) {
  requireWrite('base.write');
  const openings = Object.assign({}, p.openings || {});
  const want = Number(p.opening) || 0;
  const cur = Object.values(openings).reduce((s, v) => s + (Number(v) || 0), 0);
  if (Math.abs(want - cur) > 0.0001) {
    const firstWh = DB.warehouses.length ? DB.warehouses[0].id : 'w1';
    openings[firstWh] = (Number(openings[firstWh]) || 0) + (want - cur);
  }
  const row = {
    id: p.id, code: p.code, name: p.name, spec: p.spec || '', unit: p.unit || '件',
    category: p.category || '', cost: Number(p.cost) || 0, price: Number(p.price) || 0,
    safe: Number(p.safe) || 0, openings: openings,
  };
  await q(db().from('erp_products').upsert(row, { onConflict: 'id' }));
  p.openings = openings;
  p.opening = want;
  const idx = DB.products.findIndex((x) => x.id === p.id);
  if (idx >= 0) DB.products[idx] = p;
  else DB.products.push(p);
  bumpStock();   // 期初变了，库存缓存必须失效
  return p;
}

async function savePartner(p) {
  requireWrite('base.write');
  const row = {
    id: p.id, code: p.code, name: p.name, contact: p.contact || '', phone: p.phone || '',
    credit: Number(p.credit) || 0, type: p.type, level: p.level || 'B', settle: p.settle || '',
  };
  await q(db().from('erp_partners').upsert(row, { onConflict: 'id' }));
  const idx = DB.partners.findIndex((x) => x.id === p.id);
  if (idx >= 0) DB.partners[idx] = p;
  else DB.partners.push(p);
  return p;
}

async function saveWarehouse(w) {
  requireWrite('base.write');
  await q(db().from('erp_warehouses').upsert({
    id: w.id, code: w.code, name: w.name, keeper: w.keeper || '', address: w.address || '',
    active: w.active !== false,
  }, { onConflict: 'id' }));
  const idx = DB.warehouses.findIndex((x) => x.id === w.id);
  if (idx >= 0) DB.warehouses[idx] = w;
  else DB.warehouses.push(w);
  return w;
}

async function saveSettings(meta) {
  requireWrite('admin');
  await q(db().from('erp_settings').upsert({
    id: 1,
    company: meta.company || '', short_name: meta.shortName || '',
    tax_no: meta.taxNo || '', period_start: meta.periodStart || null,
    tax_rate: Number(meta.taxRate) || 0.13,
    address: meta.address || '', phone: meta.phone || '',
    accountant: meta.accountant || '', currency: meta.currency || '人民币',
    updated_at: new Date().toISOString(),
  }, { onConflict: 'id' }));
  DB.meta = meta;
  return meta;
}

/** 成员列表（管理员可见全部，用于授权） */
async function fetchMembers() {
  return q(db().from('erp_members').select('*').order('created_at'));
}

async function setMemberRole(ownerId, role, active) {
  const patch = { role: role };
  if (typeof active === 'boolean') patch.active = active;
  const rows = await q(db().from('erp_members').update(patch).eq('owner_id', ownerId).select());
  if (!rows || !rows.length) throw new Error('修改失败：只有管理员可以调整权限');
  return rows[0];
}

/** 单独启用 / 停用成员（不改变角色）。停用即立刻失去全部读写权限 */
async function setMemberActive(ownerId, active) {
  const rows = await q(db().from('erp_members').update({ active: !!active }).eq('owner_id', ownerId).select());
  if (!rows || !rows.length) throw new Error('操作失败：只有管理员可以调整成员状态');
  return rows[0];
}


/* ---------------- 账套初始化（仅管理员） ---------------- */

function requireAdmin() {
  if (!can('admin')) {
    throw new Error('只有管理员可以执行账套初始化操作');
  }
}

/** 生成 6 个月演示账套，写入云端 */
async function seedDemoData() {
  requireAdmin();
  const demo = seedDB();

  await q(db().from('erp_warehouses').upsert(demo.warehouses.map((w) => ({
    id: w.id, code: w.code, name: w.name, keeper: w.keeper || '', address: w.address || '',
  })), { onConflict: 'id' }));

  await q(db().from('erp_products').upsert(demo.products.map((p) => ({
    id: p.id, code: p.code, name: p.name, spec: p.spec || '', unit: p.unit || '件',
    category: p.category || '', cost: p.cost, price: p.price, safe: p.safe, openings: p.openings || {},
  })), { onConflict: 'id' }));

  await q(db().from('erp_partners').upsert(demo.partners.map((p) => ({
    id: p.id, code: p.code, name: p.name, contact: p.contact || '', phone: p.phone || '',
    credit: p.credit || 0, type: p.type, level: p.level || 'B', settle: p.settle || '',
  })), { onConflict: 'id' }));

  await q(db().from('erp_docs').upsert(demo.docs.map(docToRow), { onConflict: 'id' }));

  const lines = [];
  demo.docs.forEach((d) => d.lines.forEach((l, i) => lines.push({
    doc_id: d.id, line_no: i + 1, product_id: l.productId,
    qty: Number(l.qty) || 0, price: Number(l.price) || 0,
    book_qty: l.bookQty === undefined || l.bookQty === null ? null : Number(l.bookQty),
    remark: l.remark || '',
  })));
  for (let i = 0; i < lines.length; i += 400) {
    await q(db().from('erp_doc_lines').insert(lines.slice(i, i + 400)));
  }

  if (demo.payments.length) {
    await q(db().from('erp_payments').upsert(demo.payments.map((p) => ({
      id: p.id, no: p.no, kind: p.kind, pay_date: p.date, partner_id: p.partnerId,
      amount: p.amount, method: p.method || '', remark: p.remark || '', clerk: p.clerk || '',
    })), { onConflict: 'id' }));
  }

  await q(db().rpc('erp_sync_counters'));
  await saveSettings(demo.meta);
  SYNC_AT = null;
  await loadDB({ full: true });   // 整库重建，必须全量，不能沿用本地快照
}

/** 清空全部业务数据（不删成员账号）
 *  必须走服务端函数：以前是前端一张表一张表删，删到一半失败就会留下
 *  半空的账套（有商品没单据、有单据没明细），而且已审核单据不允许直接删。 */
async function clearAllData() {
  requireAdmin();
  const res = parseJson(await q(db().rpc('erp_clear_all')));
  if (res && res.ok === false) throw new Error(res.msg || '清空失败，请重试');
  SYNC_AT = null;
  await loadDB({ full: true });
}
