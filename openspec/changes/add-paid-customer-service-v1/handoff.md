# Handoff: add-paid-customer-service-v1

- Spec / 契约: `openspec/changes/add-paid-customer-service-v1/`（同步修订 `docs/specs/ai-foundation.md` §3.4）
- 审查记录:
  - Round 1（固定快照 `19b3e529..53d2bbb8`，固定 Astra review 线）：`REQUEST_CHANGES`（3 P0 + 9 P1 + 4 P2 + 1 P3 = 17 findings），已全量吸收修订至新快照待复核。
- 写入负责人: Neon 主线程（更新时间 2026-12-19）
- 分支 / worktree: `feat/add-paid-customer-service-v1` / `/root/projects/worktrees/paid-customer-service-spec`
- Base: `origin/develop@19b3e5290a23e97366ff59c67c3f0d87ae46446f`；已验证 revision: 待提交 Round 2 修订快照
- 隔离资源: 仅规格提案变更，未连接测试库、未启动开发服务或容器

## 已完成（附证据）

- 源码与规格基线核查（`origin/develop@19b3e529`）：核对 `support`、`orderConversations`、`merchandising/promotions`、`wallet`、`lib/ai`、`admin/aiSettings`、`legal`、`notifications/realtime`、`middlewares/auth.ts`、`merchantGovernance/accessPolicy.ts`、`merchant/lifecycleGuard.ts`、`lib/productCatalog/visibility.ts`、`scripts/architecture-rules.mjs`、`schema.prisma` 与 `docs/specs/ai-foundation.md`。
- 与固定 Astra 方案线完成 6 项核心架构拍板点对齐，产出 Round 1 提案快照 `53d2bbb8`。
- 经固定 Astra review 线执行 Round 1 独立只读评审，收到 17 条 findings（3 P0 / 9 P1 / 4 P2 / 1 P3），已全部根治修订：
  - **P0-01**：退款与停服补偿统一共用锁序（`cs-billing advisory → PurchaseOrder → PeriodGroup/Entitlement(id ASC) → PointAccount`），新增结构化 `adjustmentOutageEventId` 与双向互斥（已消耗补偿禁全额退，同 `outageEventId` 双向拒 409）。
  - **P0-02**：严格按 `ai-foundation` §5 重分 `facts`/`declared`/`untrusted`（`Product.name`/`Offer.name`/店铺简介归 `untrusted`），增加三层敏感防线与出站敏感内容阻断闸门（通用敏感模式 + 售后内存精确比对真实交付/表单/邮箱指纹），限定仅投影第三方告知后安全公开消息，明确诚实防线边界。
  - **P0-03**：引入 `MerchantCsConfig.authEpoch` 单调递增防 ABA（`暂停→恢复`、`v3→v2→v3`）、任务绑定 `entitlementId` / `configAuthEpochSnapshot` / `runtimeConfigVersionSnapshot`、三检查点（入队 / 调 LLM 前 / 发布锁内）+ `Merchant FOR SHARE` / `MerchantCsConfig FOR SHARE` 串行化、明确 `customerServiceAiAudience`/`pilot` 校验与 `grace` 永久禁 AI。
  - **P1-01 & P1-02**：引入 `CustomerServicePeriodGroup` 不可变收尾锚点与售前 `status='open'|'grace'|'closed'` + 部分唯一索引 `UNIQUE(buyerUserId, merchantId, servicePeriodGroupId) WHERE status='open'`；试用最后 1 次额度耗尽仅更新 `PeriodGroup` 不反向锁他会话（彻底消死锁），收尾第 6 天同买家续费可在新服务段开新会话不冲突。
  - **P1-03**：纯天数补偿不写额度流水且同步顺延 `scheduled`；补全 `active`/`scheduled` 退款吊销、`expired` 历史单禁复活、付费史禁试用、及含 `forfeitedReplies` 的全生命周期额度守恒流水矩阵。
  - **P1-04**：明确 `POST` 购买受 `requireMerchant` 保护，`suspended` 后经 `lifecycleGuard` 放行的只读 `GET /orders` 对账；显式调用 `assertSpendingNotRestricted` 及 `POINT_BALANCE_HARD_CAP` 整事务回滚。
  - **P1-05**：输入与输出双侧限定商品作用域 FAQ（`productId IS NULL OR productId=currentProductId`），核验器新增数字/时长/金额/地区/承诺事实溯源校验防编造。
  - **P1-06**：在 `lib/ai/` 新增面向 `actorRole='system'` 的 `runSystemAiTask`（`平台预算锁 → 店铺预算锁` 原子统计上海日界含遗留 `pending` 行并预留），`AiGeneration` 新增 `merchantId`，熔断状态落地 PG `CustomerServiceAiCircuitState` 保证多副本一致。
  - **P1-07**：售后任务绑定 `orderStateDigest`（覆盖 `Order` 9 个真实决策列 + `latestOrderStatusEventId`），精准捕获补救提议与 `delivered→disputed→delivered` 往返。
  - **P1-08**：认领两分支均限 `attemptCount < maxAttempts` 且锚定 DB 时钟；发布锁内强校验 `leaseUntil > dbNow`；终态回收共用 `会话 → 任务` 锁序与代次守卫，严禁覆盖人工接管/`resolved`/新追问。
  - **P1-09**：定义 AI 正向允许集合；`remainingReplies=0` 同时停 `reply` 与 `clarify`；无回复直接 `resolveAsMember`、关闭、升级均即时失效旧任务。
  - **P2-01..04 & P3-01**：验收 #4 拆为三段独立 24h 计时断言；`senderType` 补全全系统事件写入口、两步兼容迁移与 DB CHECK；补齐归档商品 `archivedAt=null` 校验、成员排除本人发起售前、停用/解停/封禁期限与买家并发全站上限锁；清晰划分代码部署（M1–M2）与对外开放闸门（M3–M4）；补全 `tasks.md` 真实回归测试命令与 10 条阻断验收全部反例 + A1–A3 矩阵。

## 待完成

- 运行 `openspec validate add-paid-customer-service-v1 --strict` 与 `git diff --check`。
- 提交 Round 2 修订快照，推送至远端分支并创建 PR 到 `develop`，并向固定 Astra review 线汇报闭环（或按需触发复核确认）。

## 已批准的设计决策

- Owner 拍板（2026-12-19，本任务指令）全部 5 条。
- Astra 方案线对齐（2026-12-19）及 Astra review 线 Round 1 全部 17 条 findings 根治修订。

## 风险与阻断（及核查到的存量基线差异）

- **核查到的存量代码/文档差异（遵循 AGENTS.md §1，未顺手改写无关章节，特此上报 Owner）**：
  1. `docs/specs/ai-foundation.md` §15.1 要求 `AI_ENABLED=true` 缺 Key 时启动 `process.exit(1)`，而实际 `server/src/config/index.ts:958-960` 故意不做启动中止、改由 `runtimeConfig.ts:10` 运行时置 `credentialError=true`。
  2. `AiRuntimeConfig.merchantAgentAudience`（`pilot | all`）与 `Merchant.agentPilot` 已合入代码但未写入 `ai-foundation.md` §15.2；`server/package.json` 固定 `undici@7.30.2` 而文档 §6.2 写 `7.29.0`；`ai-foundation.md` §6.1 代码片段与 §14 指标表略落后于 §6.4/实现；`server/src/lib/ai/README.md` 过时。
  3. 既有通知链路中 `notifications/realtime/protocol.ts:26` 等 4 处白名单缺失 `'support'` 导致工单通知目前未走 SSE，已纳入本提案任务 2.2 联动修复。
- **试点留白参数（待 Owner/运营试点前定稿）**：套餐档位定价/天数/有效额度、试用时长与额度、防抖合并窗口与认领失联默认时长、免费起草/预览日配额与熔断阈值、V1 售前是否开放图片附件。

## 验证记录

| 命令 | 结果（exit code） | revision |
|---|---|---|
| `openspec validate add-paid-customer-service-v1 --strict` | PASS（exit 0，零 warning） | `53d2bbb8` |
| `git diff --check` | PASS（exit 0） | `53d2bbb8` |
| `openspec validate add-paid-customer-service-v1 --strict`（Round 2 修订） | PASS（exit 0，零 warning） | 本次 Round 2 提交 |
| `git diff --check`（Round 2 修订） | PASS（exit 0） | 本次 Round 2 提交 |

## 未运行 / 无法验证

- 本次仅提交 OpenSpec 规格提案与 `ai-foundation.md` §3.4 修订，不修改业务代码与迁移，故未运行前后端编译、单测、后端集成测试或 E2E。

## 下一步

- 运行 `openspec validate add-paid-customer-service-v1 --strict` 与 `git diff --check`，提交 Round 2 修订快照，复核无阻断问题后推送分支并创建 PR 到 `develop`。
