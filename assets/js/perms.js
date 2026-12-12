/* ============================================================
   perms.js — 角色与权限
   原则：权限只描述「能做什么」，不描述「看到什么」。
   读权限对所有已登录成员开放（单据要协同处理），
   写权限按角色细分，且数据库侧有同样的策略兜底。
   ============================================================ */

/** 角色 → 能力。admin 持有通配符 '*' */
const ROLE_CAPS = {
  admin: ['*'],
  // 业务员：只管业务单据，不碰钱、不碰账、不改档案
  clerk: ['doc.purchaseOrder', 'doc.purchase', 'doc.saleOrder', 'doc.sale', 'cost.view'],
  // 仓管：只管进出库与库内作业，不能下单、不能碰财务，也看不到进价成本
  warehouse: ['doc.purchase', 'doc.sale', 'doc.stock'],   // 库内作业，不含报表（报表含金额）
  // 财务：只管钱与账，不录业务单据（避免自己开单自己收款）
  finance: ['finance.view', 'finance.pay', 'report.sales', 'report.purchase', 'report.stock', 'report.profit', 'cost.view'],
  viewer: [],
  // 待审批：登录成功但管理员未放行，不具备任何能力（数据库侧同样读不到数据）
  pending: [],
};

/** 单据类型 → 需要的写能力 */
const DOC_CAP = {
  'pur-order': 'doc.purchaseOrder',
  'pur-in': 'doc.purchase',
  'pur-return': 'doc.purchase',
  'sal-order': 'doc.saleOrder',
  'sal-out': 'doc.sale',
  'sal-return': 'doc.sale',
  'transfer': 'doc.stock',
  'stocktake': 'doc.stock',
};

/** 路由 → 访问所需能力。null 表示所有登录成员可访问 */
const ROUTE_CAP = {
  dashboard: null,
  'pur-order': null, 'pur-in': null, 'pur-return': null,
  'sal-order': null, 'sal-out': null, 'sal-return': null,
  transfer: null, stocktake: null, 'stock-query': null,
  'fin-receipt': 'finance.view', 'fin-payment': 'finance.view',
  'fin-receivable': 'finance.view', 'fin-payable': 'finance.view',
  'fin-voucher': 'finance.view',
  'rpt-gross': 'report.sales', 'rpt-purchase': 'report.purchase',
  'rpt-stock': 'report.stock', 'rpt-profit': 'report.profit',
  'base-product': null, 'base-partner': null, 'base-warehouse': null,
  'sys-setting': 'admin',
  search: null,
};

const PREVIEW_KEY = 'ymt.previewRole';

/** 管理员可临时以其他角色视角预览，只影响界面判断，不改变真实权限 */
let PREVIEW_ROLE = (function () {
  try {
    const v = sessionStorage.getItem(PREVIEW_KEY);
    return v && ROLE_CAPS[v] ? v : null;
  } catch (e) { return null; }
})();

/** 已登录但尚未被管理员放行 */
function isPending() {
  return !!(MEMBER && MEMBER.active === false);
}

function realRole() {
  if (isPending()) return 'pending';
  return (MEMBER && MEMBER.role) || 'viewer';
}

/** 生效角色：预览优先，但只有管理员能预览 */
function activeRole() {
  return PREVIEW_ROLE && realRole() === 'admin' ? PREVIEW_ROLE : realRole();
}

function inPreview() {
  return !!PREVIEW_ROLE && realRole() === 'admin';
}

function setPreviewRole(role) {
  PREVIEW_ROLE = ROLE_CAPS[role] ? role : null;
  try {
    if (PREVIEW_ROLE) sessionStorage.setItem(PREVIEW_KEY, PREVIEW_ROLE);
    else sessionStorage.removeItem(PREVIEW_KEY);
  } catch (e) { /* 隐私模式下忽略 */ }
}

/** 能力判断 */
function can(cap) {
  // null 是「这一项不要求能力」的显式写法；undefined / '' 表示调用方漏传或拼错，
  // 这种必须判为拒绝，否则 canDoc(未知类型) 会一路放行到服务端才被拦。
  if (cap === null) return true;
  if (!cap) return false;
  if (!MEMBER) return false;
  const caps = ROLE_CAPS[activeRole()] || [];
  return caps.includes('*') || caps.includes(cap);
}

/** 能否录入/审核某类单据 */
function canDoc(type) {
  return can(DOC_CAP[type]);
}

/** 能否审核任何一类单据 */
function canAnyDoc() {
  if (!MEMBER) return false;
  return Object.keys(DOC_CAP).some((t) => can(DOC_CAP[t]));
}

/** 路由的中文名，用于提示「回到 XX」 */
function routeLabel(route) {
  if (typeof NAV !== 'undefined') {
    for (const g of NAV) {
      const hit = g.items.find((i) => i.id === route);
      if (hit) return hit.label;
    }
  }
  return '经营概览';
}

/** 是否具备任何写能力（用于统一提示文案） */
function canAnyWrite() {
  if (!MEMBER) return false;
  return can('doc.purchase') || can('doc.sale') || can('doc.purchaseOrder')
    || can('doc.saleOrder') || can('doc.stock') || can('finance.pay')
    || can('base.write') || can('admin');
}

/** 能否访问某个路由 */
function canAccess(route) {
  return can(ROUTE_CAP[route] === undefined ? null : ROUTE_CAP[route]);
}

/** 某路由的最低可访问角色，用于无权限提示 */
function rolesFor(route) {
  const need = ROUTE_CAP[route];
  if (!need) return ['admin', 'clerk', 'warehouse', 'finance', 'viewer'];
  return Object.keys(ROLE_CAPS).filter((r) => {
    const caps = ROLE_CAPS[r];
    return caps.includes('*') || caps.includes(need);
  });
}

/** 首个可访问的页面，用于回退 */
function firstAllowedRoute() {
  const order = ['dashboard', 'pur-in', 'sal-out', 'stock-query', 'fin-receipt', 'base-product'];
  return order.find((r) => canAccess(r)) || 'dashboard';
}
