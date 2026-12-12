# 云贸通 ERP · 部署指南

面向拿到本仓库的 AI agent 或开发者。**先读这一节选路，其余按需下沉。**

## 0. 选路（30 秒决策）

| 你的目标 | 直接跳到 |
|---|---|
| 只想看看系统长什么样、做演示，不要后端 | [模式 A：本地演示](#模式-a本地演示2-分钟) |
| 要在自己的 WorkBuddy 账号里真正用起来（多人协作、数据持久化、手机验证码登录） | [模式 B：自有云后端](#模式-b自有云后端真正可用) |
| 部署后中文界面/权限/单据有疑问 | [验证清单](#验证清单) |

判据：模式 A 打开就进系统、能操作但刷新即还原；模式 B 看到登录页、数据持久保存到你自己的数据库。**两者不要混用一套配置。**

---

## 模式 A：本地演示（2 分钟）

用途：静态部署、产品演示、UI 审查、给 agent 快速看全貌。**不需要任何密钥或后端。**

步骤：

1. 部署整个仓库为静态站点（任意静态托管：WorkBuddy Sites、GitHub Pages、Vercel、Nginx 均可）；或本地起服务：`python -m http.server 8000`。
2. 访问 `<站点根>/index.html?demo=1`。
3. 确认页面顶部出现橙色提示条「演示模式 · 数据仅存于本机内存」，且**直接进入经营概览，不出现登录页**。

原理：`index.html` 在云 SDK 之后同步加载 `assets/js/demo-cloud.js`；该文件仅在 URL 含 `demo=1` 时用内存桩覆盖 `window.WorkBuddyCloud`。桩数据来自业务代码里的 `seedDB()`（约 90 张单据），与真实界面完全同一套渲染逻辑。

完成判据：能看到左侧全部导航（采购/销售/库存/财务/报表/基础资料/系统设置），且经营概览显示销售额、毛利等数字。

限制：所有写操作只改内存；刷新还原；不发短信、不连数据库；**切勿用于真实业务**。

---

## 模式 B：自有云后端（真正可用）

必须先有一个你自己的 WorkBuddy 云服务应用。**不要复用别人项目里 `assets/js/cloud.js` 的地址和 key**——那是原作者的账套，跨域会被拒（403 origin not allowed）。

### B1. 创建云服务应用

1. 在 WorkBuddy 里新建应用（或让 agent 调用云服务能力创建），拿到 `applicationId`（形如 `wbapp_xxxxxxxx`）。
2. 打开该应用的「云数据库」，记录它给你下发的 **publicConfig**：`endpoint`、`oauthRelayBaseUrl`、`publishableKey`。这三个值只在你自己的应用后台出现，仓库里没有。

完成判据：手里有 `applicationId` + 三个 publicConfig 值。

### B2. 建库

`sql/schema.sql` 是唯一初始化入口，已包含 round4/round5 全部审计加固，从生产账套反向导出。它按 9 段组织：建表 → 索引/外键 → 基础函数 → 业务函数 → 触发器 → RLS → GRANT → POLICY → 种子数据。

执行方式（关键）：用 MCP 工具 `workbuddy_cloudservice_db_exec_sql`，**一次只执行一条语句**，`mode: "migrate"`。整文件约 115 条语句，必须用脚本切分后逐条提交；整文件一次丢进去会报 `cannot insert multiple commands into a prepared statement`。

切分脚本（本地跑，产出有序语句列表）。**必须 dollar-quote 感知**——函数体用 `$function$ ... $function$` 定界，内部含分号，直接 `split(';')` 会把函数切开，报 `unterminated dollar-quoted string`：

```python
import re
sql = open('sql/schema.sql', encoding='utf-8').read()

def split_sql(text):
    """按分号切分，但跳过 $tag$...$tag$ 定界块内的分号"""
    out, buf, i, tag = [], [], 0, None
    while i < len(text):
        if tag:                                   # 在 dollar-quote 块内
            if text.startswith(tag, i):
                buf.append(tag); i += len(tag); tag = None
            else:
                buf.append(text[i]); i += 1
            continue
        if text[i] == '-' and i+1 < len(text) and text[i+1] == '-':  # 行注释
            while i < len(text) and text[i] != '\n': i += 1
            continue
        m = re.match(r'\$([A-Za-z_][A-Za-z0-9_]*)?\$', text[i:])     # 进入 dollar-quote
        if m:
            tag = m.group(0); buf.append(tag); i += len(tag); continue
        if text[i] == ';':
            s = ''.join(buf).strip()
            if s: out.append(s)
            buf = []; i += 1; continue
        buf.append(text[i]); i += 1
    s = ''.join(buf).strip()
    if s: out.append(s)
    return out

parts = split_sql(sql)
print('总语句数:', len(parts))       # 约 115 条
# 把 parts 里的每一条依次作为 sql 参数喂给 exec_sql(mode='migrate')
```

按此切分实测 115 条，逐条执行 0 错误，10 张表全建成。

完成判据：`workbuddy_cloudservice_db_list_tables` 返回 10 张 `erp_*` 表，且全部 `RLSOn=true`（`erp_counters`、`erp_tombstones` 例外，它们只由服务端函数访问）。

> 历史补丁 `sql/2026-12-01-round4-audit.sql` 和 `round5-audit.sql` 已经被合并进 schema.sql，正常初始化**不需要**再单独执行；保留它们只是审计溯源。

### B3. 填前端配置

编辑 `assets/js/cloud.js` 顶部的 `CLOUD_CONFIG`，把 B1 拿到的三个值填进去：

```js
const CLOUD_CONFIG = {
  endpoint: '你的 endpoint',
  oauthRelayBaseUrl: '你的 oauthRelayBaseUrl',
  publishableKey: '你的 publishableKey',
};
```

完成判据：`cloud.js` 里不再出现 `yunmaotong-erp.app.workbuddy.host` 或别人的 key。

### B4. 配置来源白名单（最常见的坑）

新部署域名必须被加入你应用的允许来源（allowed origins / CORS 白名单），否则登录后所有数据库请求返回 **403 origin not allowed**——页面能开、登录页正常，但建单据/查库存全部失败。这个配置在应用后台或创建应用的工具里设置。

完成判据：从部署域名打开页面，浏览器控制台里没有 403；能成功登录。

### B5. 部署前端

把整个仓库部署为静态站点（WorkBuddy Sites / GitHub Pages / Vercel / Nginx）。**普通访问不要带 `demo=1`**，否则会走内存桩而不是你自己的后端。

CDN SDK 已固定在 `0.1.4`（见 `index.html`）；如需升级，改这一处版本号即可。

完成判据：打开站点根路径，看到手机号验证码登录页。

### B6. 首次登录与权限

1. 用你自己的手机号登录：首个账号成为 **admin**，接管整个账套。
2. 后续手机号登录的人默认是 `pending`（待审批），管理员在「系统设置 → 成员权限」放行后才能看到数据。
3. 空账套会进入初始化向导，可选「生成演示账套（约 90 张单据）」或「直接开始建账」。

完成判据：admin 能进入系统并完成一次「新增商品 → 建采购入库单 → 审核 → 现存量查询能看到库存」的闭环。

---

## 验证清单

按此顺序快速验收，任何一步失败都不要继续：

1. **静态资源**：`index.html`、`assets/css/app.css`、`assets/js/*.js` 全部 200。SDK 版本是 `0.1.4`，不是 `@dev`。
2. **演示模式**：`?demo=1` 直接进入经营概览，有橙色提示条，无登录页。
3. **真实模式（若用 B）**：无 `demo` 参数时显示登录页；`cloud.js` 配的是你自己的三个值。
4. **来源白名单**：登录无 403；控制台无 `origin not allowed`。
5. **建库完整性**：10 张表齐全；`erp_save_doc` / `erp_audit_doc` / `erp_sync` 三个函数存在。
6. **业务闭环**：建商品 → 建单 → 审核 → 库存/报表联动正确。

## 常见失败与定位

- **页面能开但登录后所有操作失败 / 403 origin not allowed**：跳过 B4 了，加来源白名单。
- **登录页转圈或提示 SDK 未加载**：CDN 不通；把 `index.html` 里的 SDK 换成本地托管副本，或检查网络。
- **`cannot insert multiple commands into a prepared statement`**：B2 一次喂了多条 SQL；按分号拆开逐条执行。
- **`42501`**：建表后没配 RLS 策略或没 GRANT；回 B2 检查第 7、8 段。
- **演示模式没生效**：URL 少了 `?demo=1`；或 `demo-cloud.js` 没部署到 `assets/js/`。
- **两个模式串味**：清掉浏览器 localStorage 后重试；演示桩不写持久存储，但真实会话会被记住。

## 架构速览（改动前必读）

- `index.html`：单页，同步脚本顺序加载；`app.js` 最后执行启动。改动加载顺序会破坏依赖链。
- `assets/js/cloud.js`：唯一数据入口；所有 DB 访问经 `db()`，所有 RPC 经 `db().rpc()`；配置集中在 `CLOUD_CONFIG`。
- `assets/js/store.js`：`seedDB()` 在业务代码里，演示桩直接复用它；真实数据由 `erp_sync` 拉取。
- `sql/schema.sql`：数据库唯一事实来源；`erp_docs` 是业务唯一事实来源，库存/往来/凭证由函数实时推算，不存冗余表。
- 角色：admin / clerk / warehouse / finance / viewer；首个登录者 admin，其余待审批。

## 自检脚本（可选）

`tests/harness.html`、`tests/smoke.js`、`tests/sync.js`、`tests/page-audit.js` 是本地测试台，只能从 `localhost` 打开（有域名守卫）。用桩云驱动真实界面，不连数据库，适合改 UI 后跑回归。
