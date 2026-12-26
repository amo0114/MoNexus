# 00 — 当前代码、Worktree 与开发进度基线（G0-A）

> **评审定位**：G0（独立调研与现状审计）+ G1（架构重设计与 OpenSpec 修订草案）；**本轮禁止进入大规模 G2 编码，M2 实施暂停等待 Owner 放行**。
> **基线日期与修订记录**：2026-12-19 首次基线（方案 A′ 于固定 Astra Review 线 Round 6 获 `APPROVE`，提交 `e4192bb7`）；**2026-12-20 按 Owner C1 修订决策升级为「方案 A″ + S-0」**（V1 保持零新外部依赖线性客服流水线，Phase 0 预埋四件套契约与 9 个三角色高级场景演进依据，写死写工具/挂起恢复触发图编排 PoC 条件）。
> **主笔与协同**：Neon 主线程（`gemini-4-neon xhigh`）主笔，已与固定 Astra 方案线（run 7 对齐 A′、run 8 对齐 A″ + S-0）达成共识，并经固定 Astra Review 线独立复核。

---

## 1. Git 仓库、分支、Worktree 与并发冲突基线（G0-A 实测）

通过只读执行 `git rev-parse`、`git worktree list`、`git status` 核实真实状态：

| 项目 | 实测真实值 |
|---|---|
| 主仓库路径 | `/root/projects/MoNexus-new`（本地旧 `develop` 指针 `644a9ea6`，**严禁触碰**） |
| 评审隔离 Worktree | `/root/projects/worktrees/cs-arch-review-g0-g1` |
| 当前分支与 HEAD | `docs/cs-architecture-review-g0-g1` @ `eae61824f33bef19a1210b755c86c5be3c148bf3` |
| `origin/develop` HEAD | `eae61824f33bef19a1210b755c86c5be3c148bf3`（`Merge pull request #494 from amo0114/feat/unified-panel-shell-nav`） |
| 历史合入里程碑 | PR #491（`3f90c272` OpenSpec 提案）→ PR #492（`b9aa3edf` A1–C7 增补）→ PR #493（`95f2b404` **M1 后端人工闭环基座**）→ PR #494（`eae61824` 全站 `PanelNav`/`PanelShell` 导航统一） |
| 生产代码未提交改动 | **0**（本 worktree 仅在 `docs/architecture/cs-review-g0-g1/` 新增评审文档，未改任何既有跟踪文件） |

### 宿主机全部现有 Worktree 盘点（确认无 M2/M3 并发写入冲突）

| Worktree 路径 | 分支 / Commit | 状态与冲突评估 |
|---|---|---|
| `/root/projects/worktrees/cs-arch-review-g0-g1` | `docs/cs-architecture-review-g0-g1` (`eae61824`) | **本评审独占隔离工作区**，仅写 `docs/architecture/cs-review-g0-g1/` |
| `/root/projects/MoNexus-new` | `develop` (`644a9ea6`) | 落后 `origin/develop`，不触碰 |
| `/root/projects/worktrees/paid-customer-service-m1` | `feat/paid-customer-service-m1` (`fea840ac`) | 对应 PR #493，**已合入 `develop`**（不触碰） |
| `/root/projects/worktrees/paid-customer-service-spec` | `feat/add-paid-customer-service-v1` (`e006d01d`) | 对应 PR #491，**已合入 `develop`** |
| `/root/projects/worktrees/paid-customer-service-v1-addendum` | `docs/paid-customer-service-v1-addendum` (`1f93bbd4`) | 对应 PR #492，**已合入 `develop`** |
| `/root/projects/worktrees/unified-panel-shell-nav` | `feat/unified-panel-shell-nav` (`f881f90e`) | 对应 PR #494，**已合入 `develop`** |
| `/root/projects/worktrees/pr481-review-fix` / `pr484-review-fix` / `pr485-review-fix` | 历史修复分支 | 均已完结，无其他 Agent 正在实施 M2/M3 |

**后续 G2 可能发生热点冲突的核心文件**：[`server/prisma/schema.prisma`](../../../server/prisma/schema.prisma)、[`server/src/app.ts`](../../../server/src/app.ts)、[`server/src/main.ts`](../../../server/src/main.ts)、[`server/src/lib/metrics.ts`](../../../server/src/lib/metrics.ts)、[`server/src/lib/systemConfig.ts`](../../../server/src/lib/systemConfig.ts)、[`server/src/lib/ai/runtimeConfig.ts`](../../../server/src/lib/ai/runtimeConfig.ts)、[`server/src/lib/ai/featurePolicy.ts`](../../../server/src/lib/ai/featurePolicy.ts)、[`server/src/lib/ai/task.ts`](../../../server/src/lib/ai/task.ts)、[`scripts/architecture-rules.mjs`](../../../scripts/architecture-rules.mjs)、[`server/src/modules/portable-backups/service.ts`](../../../server/src/modules/portable-backups/service.ts)、[`openspec/changes/add-paid-customer-service-v1/`](../../../openspec/changes/add-paid-customer-service-v1/)。

---

## 2. 实际技术栈、部署拓扑与 CI/CD 核实

全部基于仓库真实文件（不混淆配置存在与生产实时观测）：

| 维度 | 真实配置与版本 | 仓库证据（相对路径） |
|---|---|---|
| **运行时约束** | Node `>=22 <23`（本机实测 `v22.23.1`）、npm `>=10 <11` | [`.nvmrc`](../../../.nvmrc)、[`scripts/check-runtime.mjs`](../../../scripts/check-runtime.mjs)、[`package.json`](../../../package.json) |
| **前端包（根目录）** | React `^18.3.1`、Vite `^6.4.6`、Zustand `^5.0.0`、Tailwind、Axios、Vitest、Playwright | [`package.json`](../../../package.json) |
| **后端包（`server/`）** | Express `^4.22.3`、Prisma `^6.2.0` / CLI `^6.19.3`、`pg ^8.23.0`、`ioredis ^5.11.1`、`zod 4.6.7`、`ajv 8.20.0`、`openai 7.28.0`（精确锁）、`undici 7.30.2`（精确锁）、`pino ^10.3.1`、`prom-client ^15.1.3`、`@sentry/node ^10.78.0` | [`server/package.json`](../../../server/package.json) |
| **Docker Compose 生产拓扑** | `postgres:16-alpine`（`2g` RAM，G0-D 实测内置 `pg_trgm`/`unaccent`/`btree_gin`/`pgcrypto`，**不含 `pgvector`**）；共享 `redis:7-alpine`（`256m` RAM，`--appendonly yes --appendfsync everysec`）；双后端进程 `server`（`PROCESS_ROLE=api`，`1g`，`stop_grace_period: 15s`，`NOTIFICATION_REALTIME_ENABLED` 默认 **`false`**，`NOTIFICATION_REALTIME_MAX_CONNECTIONS` 默认 **`1000`**）+ `server-worker`（`PROCESS_ROLE=worker`，`1.5g`，`stop_grace_period: 25s`，`main.ts` `forceExitTimer=20s`）；`web` 容器仅监听端口 `80`（TLS 由外层反代终结）；可选 MinIO 与 Prometheus `v3.5.0` / Alertmanager `v0.30.0` | [`docker-compose.prod.yml`](../../../docker-compose.prod.yml)（`:261-268, :510-511`）、[`server/src/main.ts`](../../../server/src/main.ts)（`:59-160`） |
| **Nginx 反代配置** | `listen 80;`；精确匹配 `location = /api/notifications/stream`（`proxy_buffering off`、`X-Accel-Buffering no`、`proxy_read_timeout 5m`）；CSP `connect-src 'self' https://challenges.cloudflare.com`；**无 WebSocket upgrade 路由** | [`nginx.conf`](../../../nginx.conf)（`:7, :32, :66-85`） |
| **CI/CD 工作流** | [`.github/workflows/`](../../../.github/workflows/) 共 11 份：`ci.yml`（含前端/架构/迁移/6 分片后端集成测试/可选 `run-e2e` 标签触发 E2E 与必需门禁 `CI OK`）、`cd.yml`、`deploy.yml`、`compose-production-deploy.yml`、`staging-deploy.yml`、`docker-publish.yml`、`backup.yml`、`production-monitoring-rehearsal.yml`、`alert-routing-test.yml`、`sentry-alert-check.yml`、`value-policy-staging-governance.yml` | [`.github/workflows/`](../../../.github/workflows/) |

---

## 3. OpenSpec `add-paid-customer-service-v1` 现状检查

- **路径存在且未归档**：位于 [`openspec/changes/add-paid-customer-service-v1/`](../../../openspec/changes/add-paid-customer-service-v1/)，含 `proposal.md`、`design.md`、`tasks.md`、`handoff.md` 与 5 份子规格。
- **关联基础规格**：[`docs/specs/ai-foundation.md`](../../../docs/specs/ai-foundation.md) v1.4.0（含 §3.4 `AI-R03-EX1`），存在 4 组存量代码/文档偏差（见 [`08-migration-plan.md`](08-migration-plan.md) §5）。
- **任务完成真相**：M1（`tasks.md §§1–3`）代码已随 PR #493 合入 `develop`（对外开关全关）；M2–M4（`tasks.md §§4–8`）完全未编码。

---

## 4. 严格六态能力盘点矩阵（区分代码存在、自动测试、本轮已运行与生产观测）

> **诚实证据纪律**：本轮为只读架构评审，**未访问真实线上生产主机或生产数据库，也未在本轮重新执行 `npm test`/后端集成测试**。下表严格区分「代码已合入」「仓库已有自动化测试与 PR #493/#494 CI 历史通过记录」「生产运行态（本轮无实测观测，仅以默认配置标注）」。

| 能力模块 | 具体子能力 | 六态分类 | 仓库代码 / 测试证据 | 生产证据与真实差距 |
|---|---|---|---|---|
| **既有工单与基础业务** | 商品、订单、履约、钱包、售后/平台工单 | **`已实现 / 已有自动测试`**（生产核心模块，线上运行态未在本轮直测） | [`server/src/modules/support/`](../../../server/src/modules/support/)、[`server/src/modules/wallet/`](../../../server/src/modules/wallet/) | 既有核心域；生产当前实时开关不在本只读审计可见范围内 |
| **实时通知与 `cs.sync`** | SSE 流 + PG `LISTEN/NOTIFY` + 零正文 `cs.sync` + 前端 4 页撤权清空 | **`已测试`（代码+测试合入，默认配置关）** | [`server/src/modules/notifications/realtime/`](../../../server/src/modules/notifications/realtime/)（1,513L）、[`server/src/lib/realtimeCsSync.ts`](../../../server/src/lib/realtimeCsSync.ts)、[`src/pages/SupportCsSyncRevocation.test.tsx`](../../../src/pages/SupportCsSyncRevocation.test.tsx) | ① `docker-compose.prod.yml:261` 中 `NOTIFICATION_REALTIME_ENABLED` 默认 **`false`**，不能凭配置文件断言 Cloudflare 生产实测已开；② **前端 `src/` 当前搜索 `afterMessageId` 为 0 命中**（后端增量接口已测，前端三端增量收敛尚未在 `src/` 落地，归 M4） |
| **既有非客服 AI** | `lib/ai/`（**12 个非测试 TS 文件共 1,034 LOC**）、商品 Copilot、商家经营 Agent | **`已测试`**（按后台开关/试点控） | [`server/src/lib/ai/`](../../../server/src/lib/ai/)、[`server/src/modules/catalog/contentCopilot/`](../../../server/src/modules/catalog/contentCopilot/)、[`server/src/modules/merchant/agent/`](../../../server/src/modules/merchant/agent/) | `AI_FEATURES` 尚未登记 `customer_service_*`；且 `compatibleProvider.ts:57-72` 未对 Chat/Anthropic 统一传 `store:false` |
| **CS 数据库基座** | 15 张 CS 新表 + 5 扩展表 + 12 迁移 + 降级备份兼容 | **`已测试`**（开关默认 `0/false`） | [`server/prisma/schema.prisma`](../../../server/prisma/schema.prisma)（`:3949-4368`）、[`server/src/modules/portable-backups/service.ts`](../../../server/src/modules/portable-backups/service.ts)（`:403-482`） | `CustomerServiceAiTask` 缺 `status='leased'` 非空 CHECK |
| **售前人工闭环** | `/api/pre-sales` 与 `/api/merchant-support/pre-sales`、严格验邮、切品卡、`/handoff`、`graceCloseCron` | **`已测试`**（开关默认 `0`） | [`server/src/modules/preSales/`](../../../server/src/modules/preSales/)（2,640 LOC）、[`pre-sales-conversations.test.ts`](../../../server/src/__tests__/pre-sales-conversations.test.ts) | 入队检查点 ① 缺 Key 与熔断校验（`S4`/`P0-08a`） |
| **售后 M1 扩展** | `senderType`、接待态解耦、`/handoff`、`afterMessageId`（后端）、阅读游标、`claimTimeoutCron`、窄 `aiPublish` | **`已测试`**（开关默认 `0`） | [`server/src/modules/support/`](../../../server/src/modules/support/)、[`support-after-sales-ai.test.ts`](../../../server/src/__tests__/support-after-sales-ai.test.ts) | 入队检查点 ① 缺 Key/熔断与上游锁序（`S4`/`P0-08a`）；`claim/release` 尚无他人已认领拒抢占或仅认领人/店主释放限制（见 `P2-01`） |
| **AI 任务表与入队** | `CustomerServiceAiTask` 入队、防抖 `supersede`、失效 `discard` | **`部分实现未验证`** | [`server/src/modules/customerServiceTasks/service.ts`](../../../server/src/modules/customerServiceTasks/service.ts)（190 LOC） | **仅有生产端，无消费 Worker 与 `cs-ai-task-reaper`** |
| **计费与配置只读辅助** | `readEntitlement.ts`（286L）、`readConfig.ts`（104L） | **`已实现`** | [`customerServiceBilling/readEntitlement.ts`](../../../server/src/modules/customerServiceBilling/readEntitlement.ts)、[`merchantCustomerService/readConfig.ts`](../../../server/src/modules/merchantCustomerService/readConfig.ts) | 纯只读辅助，无任何写入 API |
| **商业化计费写链路** | 套餐 CRUD、试用、通用积分购买、续费、退款调整、停服补偿、`cs-entitlement-lifecycle` | **`仅设计`** | [`specs/customer-service-billing/spec.md`](../../../openspec/changes/add-paid-customer-service-v1/specs/customer-service-billing/spec.md) | 仓库零代码（M2） |
| **商家配置与发布门禁** | 四项草稿、敏感预检、免费起草、3 条预览四指纹门禁、发布/回滚、`authEpoch` 递增 | **`仅设计`** | [`specs/merchant-customer-service-config/spec.md`](../../../openspec/changes/add-paid-customer-service-v1/specs/merchant-customer-service-config/spec.md) | 仓库零代码（M2） |
| **客服 AI 运行时** | `customerServiceAi/` 整个目录、`runSystemAiTask`、Worker、回收器、敏感闸门、极性核验器、熔断器、`Test-L3` 评测 | **`仅设计`** | [`specs/customer-service-ai-runtime/spec.md`](../../../openspec/changes/add-paid-customer-service-v1/specs/customer-service-ai-runtime/spec.md) | `server/src/modules/customerServiceAi/` 目录不存在（M3） |
| **前端 M4 客服界面** | 买家全站入口/售前抽屉、前端 `afterMessageId` 增量拉取、商家配置与计费页、双通道售前工作台、管理端 CS 面板 | **`仅设计`** | [`openspec/changes/add-paid-customer-service-v1/tasks.md`](../../../openspec/changes/add-paid-customer-service-v1/tasks.md)（§7） | 仓库零代码（M4） |
| **远期演进能力** | V1.5（三栏工作台、转接邀请、常用语、售前图片、平台自营售前）；V2+（三角色 9 个高级 Agent 场景、通用图编排端口、持久化检查点、确认凭证与调用审计运行时） | **`仅设计`** | [`openspec/changes/add-paid-customer-service-v1/design.md`](../../../openspec/changes/add-paid-customer-service-v1/design.md)（`:303-305`）、本评审 [`04`](04-target-architecture.md) / [`06`](06-ai-agent-and-knowledge.md) | 仓库零通用图编排/检查点/确认凭证代码；V1 仅在 Phase 0 冻结契约、M3 落 TS 接口与线性适配器，V2 触发后再按独立规格实装 |
| **裸 `setInterval` 后台任务** | 未经 `CronLease` 或行租约的裸定时器 | **`已废弃`** | [`scripts/architecture-rules.mjs`](../../../scripts/architecture-rules.mjs)（`:80-92, :227-228`） | 被 `AG-03` 架构检查禁止 |
