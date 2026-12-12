# ep01-yunmaotong

懒闪 LANSHAN 第 01 期开源作品｜小微商贸业财税一体化系统（采销存联动 · 自动借贷凭证 · 利润表 · 5 角色审批权限 · MIT 免费开源）

## 快速开始

**先读 [DEPLOY.md](DEPLOY.md)** —— 里面有两条路，按目标选：

- 只想看效果：`部署静态站 → 访问 index.html?demo=1`，无需后端，2 分钟进系统。
- 要真正使用：按 DEPLOY.md 模式 B 接入**你自己的** WorkBuddy 云服务、跑 `sql/schema.sql` 建库、配置来源白名单。

> ⚠️ `assets/js/cloud.js` 里的 endpoint / publishableKey 属于原作者账套，直接部署会因跨域被拒。**部署前必须换成自己的**（模式 A 演示除外）。

## 项目结构

```
index.html                单页应用入口（同步脚本链，顺序勿改）
assets/js/cloud.js        云服务唯一入口；CLOUD_CONFIG 集中配置
assets/js/demo-cloud.js   演示模式内存桩（仅 ?demo=1 生效）
assets/js/store.js        状态、同步、seedDB() 演示数据生成器
assets/js/pages*.js       20 个路由的界面实现
sql/schema.sql            ★ 完整建库脚本（含审计加固，唯一初始化入口）
sql/2026-12-01-*.sql      历史审计补丁（溯源用，已被 schema.sql 合并）
tests/                    本地测试台（仅 localhost 可用）
DEPLOY.md                 部署指南（先读这个）
```

## 架构要点

- 纯前端 + 云 PostgreSQL；无后端服务代码。
- `erp_docs` 单据表是唯一事实来源；库存、往来账、凭证由数据库函数实时推算，不存冗余。
- 五角色权限：admin / clerk / warehouse / finance / viewer；首个登录者自动成为管理员，其余待审批。
- 云服务 SDK 固定在 `0.1.4`，避免 `@dev` 标签漂移。

## 许可

MIT —— 见 [LICENSE](LICENSE)。
