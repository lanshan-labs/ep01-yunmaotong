/* ============================================================
   cloud.js — 云服务客户端 / 登录态 / 数据访问底座
   数据全部存放在云端 PostgreSQL，本文件是唯一入口。
   页面代码不直接写 fetch，也不自行拼 SQL。
   ============================================================ */

/* 由云服务开通时下发的 publicConfig 原样带入，请勿改写或另造 */
const CLOUD_CONFIG = {
  endpoint: 'https://yunmaotong-erp.app.workbuddy.host',
  oauthRelayBaseUrl: 'https://www.workbuddy.cn/v2/genie-baas/oauth',
  publishableKey: 'wbpk_hGsjpUSt9oYdZadApDlYfI_LUO47lKF5Jxhk64fPgWMnG3HEo01qd8E',
};

let __cloud = null;

/** 单例客户端：Auth / Database / Storage 共用 */
function getCloud() {
  if (__cloud) return __cloud;
  const factory = window.WorkBuddyCloud && window.WorkBuddyCloud.createWorkBuddyCloud;
  if (typeof factory !== 'function') {
    throw new Error('云服务 SDK 未加载，请检查网络后刷新页面');
  }
  __cloud = factory({
    endpoint: CLOUD_CONFIG.endpoint,
    oauthRelayBaseUrl: CLOUD_CONFIG.oauthRelayBaseUrl,
    publishableKey: CLOUD_CONFIG.publishableKey,
  });
  return __cloud;
}

const db = () => getCloud().database;
const auth = () => getCloud().auth;

/* ---------------- 错误处理 ---------------- */

function friendlyError(err) {
  if (!err) return '操作失败，请重试';
  const code = err.code || (err.error && err.error.code);
  if (String(code).indexOf('40001') >= 0) return err.message || '单据已被他人修改，请刷新后重试';
  if (code === '42501') return '没有权限执行该操作（只读账号，或单据已被他人审核）';
  if (code === '23505') return '编号已被占用，请刷新后重新保存';
  if (code === '23503') return '该数据正被单据引用，或所引用的档案已不存在（可改为停用，或先处理相关单据）';
  if (code === '42P01') return '数据表缺失，请联系系统管理员';
  if (code === '23502') return '有必填项没填，请检查单据头和明细行';
  if (code === '23514') return '数据不符合校验规则：数量或金额不能为负数';
  if (err.kind === 'unauthenticated' || err.kind === 'invalid_grant') return '登录已过期，请重新登录';
  if (err.kind === 'network' || err.kind === 'backend-unavailable') return '网络异常，请稍后重试';
  return err.message || '操作失败，请重试';
}

/** 保留原始错误码：上层要靠 40001 区分「版本冲突」和普通失败 */
function toError(err) {
  const code = err && (err.code || (err.error && err.error.code));
  const e = new Error(friendlyError(err));
  if (code) e.code = String(code);
  e.raw = err;
  return e;
}

/** 解包 { data, error }，出错即抛出带中文提示的 Error */
async function q(builder) {
  let res;
  try {
    res = await builder;
  } catch (e) {
    throw toError(e);
  }
  if (res && res.error) throw toError(res.error);
  return res ? res.data : null;
}

/* ---------------- 分页取全量（PostgREST 默认单次上限 1000 行） ---------------- */

async function fetchAll(table, orderCol, ascending = true) {
  const pageSize = 1000;
  const out = [];
  for (let from = 0; from < 200000; from += pageSize) {
    const rows = await q(
      db().from(table).select('*').order(orderCol, { ascending }).range(from, from + pageSize - 1)
    );
    if (!rows || !rows.length) break;
    out.push.apply(out, rows);
    if (rows.length < pageSize) break;
  }
  return out;
}

/* ---------------- 登录态 ---------------- */

let SESSION = null;

async function restoreSession() {
  const { data, error } = await auth().getSession();
  SESSION = error ? null : data;
  return SESSION;
}

function currentSession() { return SESSION; }

/** 不同 provider 的用户对象字段不完全一致，id / uid 都兼容 */
function sessionUid() {
  const u = SESSION && SESSION.user;
  if (!u) return null;
  return u.id || u.uid || null;
}

/** 首次登录自动建成员档案：第一个登录的人成为管理员，后续为只读待授权 */
async function bootstrapMember(name) {
  const role = await q(db().rpc('erp_bootstrap', { p_name: name || '' }));
  return role || 'viewer';
}

async function fetchMember() {
  if (!SESSION) return null;
  const uid = sessionUid();
  if (!uid) return null;
  const rows = await q(db().from('erp_members').select('*').eq('owner_id', uid).limit(1));
  return (rows && rows[0]) || null;
}

async function signOut() {
  try { await auth().signOut(); } catch (e) { /* 忽略 */ }
  SESSION = null;
}

/* ---------------- 登录方式：手机验证码 ---------------- */

let pendingPhoneOtp = null;

async function sendPhoneCode(phone) {
  if (!/^1\d{10}$/.test(phone)) throw new Error('请输入正确的 11 位手机号');
  const { data, error } = await auth().sendOtp({ phone });
  if (error) throw new Error(friendlyError(error));
  pendingPhoneOtp = { phone: phone, verificationId: data.verificationId, isExistingUser: data.isExistingUser };
  return pendingPhoneOtp;
}

async function submitPhoneCode(phone, token) {
  const pending = pendingPhoneOtp;
  if (!pending || pending.phone !== phone) throw new Error('请先获取该手机号的验证码');
  const { data, error } = await auth().verifyOtp({
    phone: pending.phone,
    verificationId: pending.verificationId,
    isExistingUser: pending.isExistingUser,
    token: token,
  });
  if (error) throw new Error(friendlyError(error));
  pendingPhoneOtp = null;
  SESSION = data;
  return data;
}
