# Handoff: add-paid-customer-service-v1

- Spec / 契约: `openspec/changes/add-paid-customer-service-v1/`（同步修订 `docs/specs/ai-foundation.md` §3.4）
- 审查记录:
  - Round 1（`19b3e529..53d2bbb8`，固定 Astra review 线）：`REQUEST_CHANGES`（3 P0 + 9 P1 + 4 P2 + 1 P3 = 17 findings）。
  - Round 2（`53d2bbb8..da5f13c8`，固定 Astra review 线）：`REQUEST_CHANGES`（关闭 9 项，剩余/新归并 3 P0 + 6 P1 + 2 P2 = 11 findings）。
  - Round 3（`da5f13c8..fe7fcea1`，固定 Astra review 线）：`REQUEST_CHANGES`（关闭 7 项，剩余/新增 1 P0 + 3 P1 + 2 P2 = 6 findings）。
  - Round 4（`fe7fcea1..e121738b`，Owner 授权快速复核，固定 Astra review 线）：`REQUEST_CHANGES`（**0 P0**、1 P1 + 1 P2 = 2 findings；Round 3 的 6 项中 5 项完全关闭，`P1-R3-01` 部分关闭）。
  - **Round 4 后修订（本提交）**：已针对 `P1-R4-01`（购买/试用/续费与买家新建售前补入槽位 3 账号治理共享锁 `20260727` 并获锁重读封禁状态）与 `P2-R4-01`（统一纠正通用配置拒写实际路由为 `PUT /api/admin/config/:key` 及 `admin/service.ts` `updateSystemConfig` 拒写 + 三条实际 URL 拒写回归测试）完成最小增量修订，待最后一轮定向复核关闭。
- 写入负责人: Neon 主线程（更新时间 2026-12-19）
- 分支 / worktree: `feat/add-paid-customer-service-v1` / `/root/projects/worktrees/paid-customer-service-spec`
- Base: `origin/develop@19b3e5290a23e97366ff59c67c3f0d87ae46446f`；已验证 revision: 本次最终提交
- 隔离资源: 仅规格提案变更，未连接测试库、未启动开发服务或容器

## 已完成（附证据）

- 全套 OpenSpec 提案产物（`proposal.md`、5 份 `specs/*/spec.md`、`design.md`、`tasks.md`、`handoff.md`）与 `docs/specs/ai-foundation.md` §3.4（v1.4.0）同步修订。
- 完成与固定 Astra 方案线的架构对齐，以及与固定 Astra review 线的三轮独立只读审查和全量修订：
  - Round 3 全部 6 项精准增量修订（最小 diff，未改写已通过章节）：
    1. **P0-R3-01（保留预续期 B 自身天数补偿）**：提前激活 `scheduled` 购买单 B 时先取 `bonusDuration = B.endsAt - B.originalEndsAt`，再置 `B.startsAt = dbNow`、`B.originalEndsAt = dbNow + B.durationDaysSnapshot * 86400s`、`B.endsAt = B.originalEndsAt + bonusDuration`；直接向 `scheduled` 补天数时保持 `originalEndsAt` 不变、仅延 `endsAt`；阻断用例 #5 补充守恒回归。
    2. **P1-R3-01 & P2-R3-01（三态模式整数存储 + 共用平台配置锁 `20261008`）**：`csPreSalesMode` / `csTrialMode` / `csPaidPurchaseMode` 于 `SystemConfig.value` 按 `0=off, 1=pilot, 2=all` 整数存储（缺/非法按 `off`），通用配置写接口拒写（见 R4 `P2-R4-01` 精确到 `PUT /api/admin/config/:key`），专用管理写接口与 `updateAiSettings` 共用排他锁 `pg_advisory_xact_lock(20261008, 1)`（紧急关 AI 同锁降级受影响 `csPaidPurchaseMode`）；购买、试用、新建售前及 AI 发布检查点 ③ 均先取共享锁 `pg_advisory_xact_lock_shared(20261008, 1)` 后重读配置。
    3. **P1-R3-02（恢复完整零退款分支与 `reasonCategory` 金额约束）**：试用单 `chargedPoints=0` 拒入返 `409`；负/非整/超额返 `400` 不耗机会；`refundPoints=0`（限 `no_refund`, `revokeEntitlement=false`）绝不调用 `wallet.refundInTx` 仅落不可变决定；正退款显式传 `amount` 调 `wallet.refundInTx`。
    4. **P1-R3-03（售后首条消息告知端到端路径）**：在 `tasks.md`（3.3、7.1）、`design.md` 与 `customer-service-ai-runtime/spec.md` 明确改造 `SupportNewPage.tsx → src/api/support.ts(createConversation multipart DTO) → support/schema.ts & conversations.ts:98-101` 首条消息告知与 `aiDisclosureVersion` 落库，与 `SupportTicketPage.tsx` 详情追加路径并列，阻断用例 #7 补齐新旧客户端首次建售后对照测试。
    5. **P2-R3-02（恢复 3 项被精简的具体约束定义）**：在 `design.md` 精确恢复 `PreSalesConversation @@unique([buyerUserId, requestKey])`、`PreSalesMessage_author_request_key` 部分唯一索引，以及 `orderStateDigest` 逐一列出的 9 个 `Order` 真实列名 + `latestOrderStatusEventId`。

  - Round 4 剩余 2 项精准增量修订（最小 diff，其余已关闭项保持原样）：
    1. **P1-R4-01（购买与新建售前补齐账号治理共享锁 `20260727`）**：在 `design.md`（§3.3 锁序第 184、186 行与阻断用例 #8）、`tasks.md`（3.2、4.1）及 `billing`/`pre-sales` 规格中补入槽位 3：`购买/试用/续费` 为 `2 → 3(店主 uid 共享锁，获锁重读封禁态) → 4 → 6 → 7 → 7.5`，`买家新建售前` 为 `0 → 2 → 3(买家与店主 uid 去重升序共享锁，获锁重读双方封禁态) → 4 → 6 → 7`，与 `accountGovernance/service.ts:28-55` 排他锁严格线性串行且保持全局单调无死锁。
    2. **P2-R4-01（通用配置拒写实际路由 `PUT /api/admin/config/:key`）**：将 `design.md`、`tasks.md` 与 `billing/spec.md` 中对通用写路由的引用统一纠正为真实路由 `PUT /api/admin/config/:key`（`admin/routes.ts:109`），明确通用更新服务 `admin/service.ts` `updateSystemConfig` 显式拒绝 `csPreSalesMode`/`csTrialMode`/`csPaidPurchaseMode`，并新增分别请求三条实际 URL 的拒写回归测试。

## 待完成

- 推送本提交更新 PR #491（`feat/add-paid-customer-service-v1` → `develop`），并对本次修复范围执行最终一轮定向只读复核（Round 5）。
- 交由 Owner 审阅 PR #491 并拍板试点留白参数（不合并、不部署）。

## 已批准的设计决策

- Owner 拍板（2026-12-19，本任务指令）全部 5 条。
- Astra 方案线对齐（2026-12-19）及 Astra review 线 Round 1–3 全部修订意见。

## 风险与阻断（及核查到的存量基线差异）

- **核查到的存量代码/文档差异（遵循 AGENTS.md §1，未顺手改写无关章节，特此上报 Owner）**：
  1. `docs/specs/ai-foundation.md` §15.1 要求 `AI_ENABLED=true` 缺 Key 时启动 `process.exit(1)`，而实际 `server/src/config/index.ts:958-960` 故意不做启动中止、改由 `runtimeConfig.ts:10` 运行时置 `credentialError=true`。
  2. `AiRuntimeConfig.merchantAgentAudience` 与 `Merchant.agentPilot` 已合入代码但未写入 `ai-foundation.md` §15.2；`server/package.json` 固定 `undici@7.30.2` 而文档 §6.2 写 `7.29.0`；`ai-foundation.md` §6.1 代码片段与 §14 指标表略落后于实现；`server/src/lib/ai/README.md` 过时。
  3. 既有通知链路中 `notifications/realtime/protocol.ts:26` 等 4 处白名单缺失 `'support'` 导致工单通知目前未走 SSE，已纳入本提案任务 2.2 联动修复。
- **试点留白参数（待 Owner/运营试点前定稿）**：套餐档位定价/天数/有效额度、免费试用时长与额度、默认防抖/优先认领等待与失联超时、免费起草/预览日配额与上游熔断阈值、V1 售前是否开放图片附件。

## 验证记录

| 命令 | 结果（exit code） | revision |
|---|---|---|
| `openspec validate add-paid-customer-service-v1 --strict` | PASS（exit 0，零 warning） | `53d2bbb8`、`da5f13c8`、`fe7fcea1`、`e121738b`、Round 4 修复提交 |
| `git diff --check 19b3e529..HEAD` | PASS（exit 0） | `53d2bbb8`、`da5f13c8`、`fe7fcea1`、`e121738b`、Round 4 修复提交 |

## 未运行 / 无法验证

- 本次仅交付 OpenSpec 规格提案与 `docs/specs/ai-foundation.md` §3.4 同步修订，未修改任何业务代码、数据库迁移或前端源码，因此未运行前后端构建、单元测试、PostgreSQL 集成测试、真实模型 L3 评测或 E2E。

## 下一步

- 完成 Round 5 定向只读复核后，向 Owner 汇报 PR #491 状态、评审结论与试点留白参数清单；获批后再按 `tasks.md` 阶段 M1 → M2 → M3 → M4 排期实施。
