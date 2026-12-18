# Design

## Context

本设计基于 `origin/develop@19b3e529` 核查结果，承接 [`proposal.md`](proposal.md) 的业务目标与范围。现有代码基线的关键事实如下：

- **售后订单会话（`support` + `orderConversations`）**：商家订单会话已作为 `SupportTicket(channel='merchant')` 落地，商家侧路由挂于 `/api/merchant-support`（通过 `resolveMerchantMember` 实时读取 `Merchant` 与 `MerchantStaff`，调用 `merchantCapabilities` 判权：`active` 有完整经营能力，`suspended` 仅保留 `history.read` + `orders.existing.write`，店主封禁返回空集合）。`SupportTicketMessage` 当前以 `@@unique([authorUserId, requestKey])` 做幂等，当 `authorUserId` 为空时无法作为防重唯一键。
- **订单事件同步缺口**：`server/src/modules/orders/fulfillment.ts:250` 仅对 `disputed | refunded | closed` 调用 `orderConversations/events.ts`；`orders/disputes.ts:112-117` 接受补救后恢复 `processing` / `delivered` **不会**更新 `SupportTicket.version`。因此售后 AI 发布前必须按 `Order FOR SHARE` 加锁复核订单真实状态（参照 `support/conversations.ts:68-71` 先例）。
- **通用积分扣退范式（`wallet` + `merchandising/promotions`）**：`wallet` 是 `PointAccount` / `PointLot` / `WalletOperation` / `PointLog` 的唯一写入者（`scripts/architecture-rules.mjs` 守卫）；推广扣费经 `spendInTx(tx, ctx, { amount, buckets: ['general'] })` 仅扣通用积分、不足时抛 `POINT_INSUFFICIENT`，退款经 `refundInTx` 原路退回 `general` 桶，`PointLog.orderId` 恒为 `NULL`。
- **AI 运行时与规范（`lib/ai/` + `docs/specs/ai-foundation.md`）**：`AiRuntimeConfig(id=1)` 统一管理协议/模型/加密 Key 与功能开关，`AiGeneration` 只存元数据不含正文（`AI-R20`）。本次依据 Owner 批准（2026-12-19），同步在 `docs/specs/ai-foundation.md` §3 新增唯一受限例外 `§3.4 AI-R03-EX1`。
- **两处实查基线差异**：
  1. `server/src/middlewares/auth.ts:254-292` 的 `requireVerifiedEmail` 受 `SystemConfig('emailVerificationRequiredForValue')`（默认 `0`）控制，无法无条件满足 Owner 拍板的「售前登录+验证邮箱才能发问」。
  2. `server/src/modules/notifications/templates.ts:384` 已为工单通知写入 `category='support'`，但 `notifications/realtime/protocol.ts:26` 的 `NOTIFICATION_CATEGORIES`（以及 REST 查询 schema、前端通知类型与筛选器）均缺失 `'support'`，导致目前工单通知被 SSE 静默丢弃。
- **架构守卫（`scripts/architecture-rules.mjs`）**：强制 `wallet` 唯一写入、禁止扩大 `AG-05` 模块依赖环、后台轮询必须走 `lib/leasedCron` 或经评审登记在 `rowClaimIntervalOwners`、所有日期计算走 `lib/businessTime`、管理路由须全部在 `adminAuthorization/routesPolicy.ts` 声明。

## Goals / Non-Goals

**Goals:**
- 为 5 个核心能力提供高内聚、无循环依赖的模块边界与数据模型。
- 彻底堵死资金/额度并发漏洞（最后额度竞态、双领试用、重放/断线未知、二次退款、重复停服补偿）、人工与 AI 竞态、订单状态变化竞态、敏感数据/附件泄露与 7 天收尾绕过。
- 保障 AI 全链路 fail-closed 与完全可降级，不破坏任何既有订单/售后/工单行为。

**Non-Goals:**
- 不改变既有平台自营工单（`channel='platform'`）、封禁申诉（`ban_appeal`）及订单争议/退款/结算状态机。
- 不引入向量数据库、embedding、多模型路由、自动重试 fallback 链或 provider 原生 tool calling。
- 不在本规格阶段冻结具体商业定价、试用时长或默认有效回复额度数值。

## Decisions

### 1. 模块边界、单向 DAG 与路由挂载（避开 AG-05 模块环）

新增 4 个业务模块 + 1 个极薄的无反向依赖任务叶子模块，加上 `support` 扩展，整体形成严格单向 DAG（不碰 `scripts/architecture-module-cycle-baseline.mjs` 中任何既有环）：

```text
基础设施层（server/src/lib/）:
  lib/ai/*, lib/businessTime.ts, lib/leasedCron.ts, lib/httpError.ts, lib/prisma.ts

既有稳定底座（只被单向消费）:
  wallet, points/spendingPolicy, merchantGovernance, accountGovernance, notifications, auth, legal

新底座模块（不依赖会话或 AI 运行时）:
  ├── customerServiceBilling/      ──▶ wallet, points/spendingPolicy, merchantGovernance, accountGovernance, governance
  ├── merchantCustomerService/     ──▶ merchantGovernance, accountGovernance, products(只读校验), lib/ai(起草/预览)
  └── customerServiceTasks/        ──▶ 仅依赖 prisma（纯数据叶子：任务入队、合并推进、标 superseded 失效）

会话层（不导入 customerServiceAi，绝不构成环）:
  ├── preSales/                    ──▶ auth, merchantGovernance, accountGovernance, notifications,
  │                                    customerServiceBilling(只读权益), merchantCustomerService(只读开关),
  │                                    customerServiceTasks(入队/失效)
  └── support/ (扩展)              ──▶ 原有依赖 + customerServiceTasks(入队/失效) + customerServiceBilling(只读状态)
                                       （注：support 依然绝不导入 orders）

运行时层（顶层消费者，不被其他业务模块导入）:
  └── customerServiceAi/           ──▶ lib/ai, customerServiceBilling(扣额度), merchantCustomerService(读已发布版本),
                                       customerServiceTasks(租约认领), preSales(窄发布接口), support(窄发布接口),
                                       notifications, accountGovernance, merchantGovernance
```

- **路由挂载（`server/src/app.ts`）**：
  - 买家售前：`/api/pre-sales`（挂于 `apiLimiter` 之后；发问/建单经 `authenticate → requireActiveUser → requireVerifiedEmailStrict`）。
  - 商家售前工作台：复用 `/api/merchant-support/pre-sales/*`（或独立挂载 `/api/merchant-pre-sales`，沿用 `authenticate → requireActiveUser → requireVerifiedEmail → resolveMerchantMember`，使 `role='user'` 的在职客服可无缝接待售前与售后，无需改动 `/api/merchant` 的 `requireMerchant` 守卫）。
  - 商家付费购买、账单与知识配置：挂于 `/api/merchant/customer-service/*`（经 `requireMerchant` 仅限 `active` 店主本人，在职客服无权进入；只读历史账单在 `suspended` 时按既有 `lifecycleGuard.ts` 白名单放行只读 GET）。
  - 管理员套餐/订阅/退款调整/停服补偿/AI 客服运维：挂于 `/api/admin/customer-service/*`（沿用 `authenticate → requireActiveUser → requireAdmin → requireAdminMfa`），并在 `server/src/modules/adminAuthorization/routesPolicy.ts` 显式映射权限（建议新增 `customer_service.read`、`customer_service.manage` 与资金退款复用/细化 `customer_service.billing.adjust`，无映射路由默认拒绝）。

### 2. 数据模型、关键约束与部分唯一索引

#### 2.1 账本域（`customerServiceBilling`）

- **`CustomerServicePlan`**：`id`, `code` (UNIQUE, immutable), `label`, `planType` (`trial | paid`), `durationDays` (`CHECK > 0`), `includedReplies` (`CHECK > 0`), `pricePoints` (`CHECK (planType='trial' AND pricePoints=0) OR (planType='paid' AND pricePoints>0)`), `version` (`Int @default(1)`), `status` (`active | inactive`), `sortOrder`, `createdByUserId`, `updatedByUserId`, `createdAt`, `updatedAt`。
- **`CustomerServicePurchaseOrder`**：
  - `id`, `orderNo` (UNIQUE, `businessNumber('MNCS')`), `merchantId`, `buyerUserId`（店主 ID）, `planId`, `planCodeSnapshot`, `planTypeSnapshot` (`trial | paid`), `planVersionSnapshot`, `durationDaysSnapshot`, `includedRepliesSnapshot`, `pricePointsSnapshot`, `status` (`completed | refunded_partial | refunded_full`), `idempotencyKey`, `requestPayloadHash` (`Char(64)`), `chargePointLogId` (UNIQUE nullable, FK RESTRICT), `chargedPoints` (`Int`), `refundedPoints` (`Int @default(0)`), `refundPointLogId` (UNIQUE nullable, FK RESTRICT), `adjustmentDecidedAt?`, `adjustmentByUserId?`, `adjustmentReason?`, `adjustmentIdempotencyKey?`, `adjustmentPayloadHash?`, `createdAt`, `updatedAt`。
  - 关键约束：
    - `@@unique([merchantId, idempotencyKey])`
    - 部分唯一索引（独立 `CREATE INDEX CONCURRENTLY` 迁移，登记漂移豁免）：`CREATE UNIQUE INDEX "CustomerServicePurchaseOrder_one_trial_per_merchant" ON "CustomerServicePurchaseOrder" ("merchantId") WHERE "planTypeSnapshot" = 'trial'`（彻底杜绝同店并发双领试用）。
    - `CHECK`: `chargedPoints >= 0 AND refundedPoints >= 0 AND refundedPoints <= chargedPoints`；`(chargePointLogId IS NOT NULL) = (chargedPoints > 0)`；`(refundPointLogId IS NOT NULL) = (refundedPoints > 0)`；调整五元组全空或全非空。
- **`CustomerServiceEntitlement`**（按店每周期独立权益行）：
  - `id`, `merchantId`, `purchaseOrderId` (UNIQUE, FK RESTRICT), `planType` (`trial | paid`), `status` (`scheduled | active | expired | superseded_by_paid | revoked`), `startsAt`, `endsAt`, `endedAt?`, `endReason?` (`expired_natural | trial_quota_exhausted | superseded_by_paid | admin_revoked`), `includedReplies`, `bonusReplies` (`@default(0)`), `usedReplies` (`@default(0)`), `revokedReplies` (`@default(0)`), `remainingReplies`, `version` (`@default(0)`), `createdAt`, `updatedAt`。
  - 关键约束：
    - 部分唯一索引（独立 `CREATE INDEX CONCURRENTLY`）：
      - `CustomerServiceEntitlement_one_active_per_merchant`: `UNIQUE ("merchantId") WHERE status = 'active'`
      - `CustomerServiceEntitlement_one_scheduled_per_merchant`: `UNIQUE ("merchantId") WHERE status = 'scheduled'`
    - `CHECK`: `remainingReplies >= 0`、`usedReplies >= 0`、`bonusReplies >= 0`、`revokedReplies >= 0`、`remainingReplies = includedReplies + bonusReplies - usedReplies - revokedReplies`、`endsAt > startsAt`。
- **`CustomerServiceQuotaLedger`**（不可变额度账本流水）：
  - `id`, `merchantId`, `entitlementId`, `kind` (`grant | ai_reply_consume | outage_grant | refund_revoke | expire_forfeit`), `delta` (`Int`, 非 0), `remainingAfter` (`Int >= 0`), `aiTaskId?` (**UNIQUE**，消费扣减强防重), `compensationId?` (UNIQUE nullable), `channel?` (`pre_sales | after_sales`), `conversationRef?`, `createdAt` (`Timestamptz(3)`)。
- **`CustomerServiceOutageCompensation`**（平台停服补偿防重表）：
  - `id`, `merchantId`, `purchaseOrderId`, `entitlementId`, `outageEventId` (String), `bonusDays` (`Int >= 0`), `bonusReplies` (`Int >= 0`), `reason`, `adminUserId`, `idempotencyKey`, `requestPayloadHash`, `createdAt`。
  - 关键约束：`@@unique([purchaseOrderId, outageEventId])`、`CHECK (bonusDays > 0 OR bonusReplies > 0)`。

#### 2.2 配置与知识版本域（`merchantCustomerService`）

- **`MerchantCsConfig`**（每店一行，`merchantId` PK/UNIQUE）：
  - 渠道与控制：`preSalesEnabled` (`false`), `preSalesAiEnabled` (`false`), `afterSalesAiEnabled` (`false`), `aiPaused` (`false`), `aiGraceDelaySec`（先认领再补位等待秒数，受平台允许范围约束）, `activeKnowledgeVersionId?`（FK 指向 `MerchantCsKnowledgeVersion`）。
  - 草稿存储：`draftServiceOverview`、`draftAfterSalesBoundary`、`draftHandoffPolicy`、`draftHandoffMessage`、`draftFaqItems` (JsonB，每条含稳定 `itemKey`、问题、标准回答依据、`productId?`)、`draftHash` (`Char(64)`)、`draftUpdatedAt`、`updatedByUserId`。
  - 服务期收尾锚点辅助：`lastServiceEndedAt?`、`lastGraceCloseAt?`。
- **`MerchantCsKnowledgeVersion`**（不可变已发布版本）：
  - `id`, `merchantId`, `versionNo` (单调递增，每店唯一), `snapshotHash` (`Char(64)`), `serviceOverview`, `afterSalesBoundary`, `handoffPolicy`, `handoffMessage`, `faqItemsSnapshot` (JsonB，冻结含不可变 `itemId`), `publishedByUserId`, `publishedAt`, `previewPassId` (FK), `legalConsentVersion`（店主发布授权确认版本）。
  - 约束：`@@unique([merchantId, versionNo])`。
- **`MerchantCsPreviewPass`**（预览门禁证据，**严禁存未发布模型候选正文**）：
  - `id`, `merchantId`, `draftHash` (`Char(64)`), `promptVersion`, `validatorVersion`, `previewSuiteVersion`, `caseResults` (JsonB，仅含 3 条固定类别的 `caseCode | passed | checkedAt | validatorCode`，无正文), `allPassed` (Boolean), `confirmedByUserId?`, `confirmedAt?`, `createdAt`。

#### 2.3 售前会话域（`preSales`）

- **`PreSalesConversation`**：
  - `id`, `conversationNo` (UNIQUE, `businessNumber('MNPS')`), `merchantId`, `buyerUserId`, `sourceType` (`shop | product`), `sourceProductId?`, `status` (`open | closed`), `closeReason?` (`buyer_closed | merchant_closed | service_grace_ended | merchant_banned`), `closedAt?`, `graceCloseAt?`（一旦锚定不可顺延）, `receptionStatus` (`unclaimed | ai_replied | waiting_human | human_active`), `claimedByUserId?`, `claimedAt?`, `claimExpiresAt?`, `latestBuyerMessageId?`, `buyerMessageEpoch` (`Int @default(0)`), `clarifyCountTotal` (`Int @default(0)`), `clarifyConsecutive` (`Int @default(0)`), `lastActivityAt`, `requestKey`, `requestHash` (`Char(64)`), `version` (`Int @default(0)`), `createdAt`, `updatedAt`。
  - 关键约束：
    - `@@unique([buyerUserId, requestKey])`
    - 部分唯一索引：`PreSalesConversation_one_open_per_buyer_merchant`: `UNIQUE ("buyerUserId", "merchantId") WHERE status = 'open'`。
    - 索引：`@@index([merchantId, status, lastActivityAt])`、`@@index([status, graceCloseAt])`、`@@index([receptionStatus, claimExpiresAt])`。
- **`PreSalesMessage`**：
  - `id`, `conversationId`, `authorUserId?`（AI/系统为空）, `authorRole` (`buyer | merchant | system`), `senderType` (`human | ai | system`), `kind` (`message | event`), `body`, `eventCode?`, `aiTaskId?` (**UNIQUE**), `knowledgeVersionId?`, `citedKnowledgeItemIds` (`String[]`), `aiGenerationId?`, `requestKey?`, `requestHash?`, `createdAt`。
  - 约束：部分唯一索引 `PreSalesMessage_author_request_key`（`WHERE authorUserId IS NOT NULL AND requestKey IS NOT NULL`）+ `aiTaskId` UNIQUE。

#### 2.4 售后工单扩展（`support`）

- **`SupportTicket` 新增列**（仅用于 `channel='merchant'`，现有工单默认兼容）：
  - `receptionStatus` (`String @default("unclaimed")`: `unclaimed | ai_replied | waiting_human | human_active`)
  - `claimedByUserId Int?`、`claimedAt DateTime?`、`claimExpiresAt DateTime?`
  - `latestBuyerMessageId Int?`、`buyerMessageEpoch Int @default(0)`
  - `clarifyCountTotal Int @default(0)`、`clarifyConsecutive Int @default(0)`
  - 独立 `CREATE INDEX CONCURRENTLY`：`@@index([channel, receptionStatus, claimExpiresAt])`。
- **`SupportTicketMessage` 新增列**：
  - `senderType String @default("human")`（`human | ai | system`；**数据迁移必须立刻回填** `UPDATE "SupportTicketMessage" SET "senderType" = 'system' WHERE "kind" = 'event' OR "authorRole" = 'system'`，防止历史系统事件被默认值误标为 `human`！）
  - `aiTaskId Int? @unique`（独立防重，解决 `authorUserId=NULL` 时原 `(authorUserId, requestKey)` 不防重缺陷）
  - `knowledgeVersionId Int?`、`citedKnowledgeItemIds String[] @default([])`、`aiGenerationId Int?`。

#### 2.5 AI 补位任务与运行时扩展（`customerServiceTasks` / `customerServiceAi` / `lib/ai`）

- **`CustomerServiceAiTask`**：
  - `id`, `channel` (`pre_sales | after_sales`), `conversationId` (`Int`, 指向 `PreSalesConversation.id` 或 `SupportTicket.id`), `merchantId`, `triggerMessageId` (`Int`), `buyerMessageEpoch` (`Int`), `orderId?`, `orderStatusSnapshot?`, `orderDisputeEscalatedSnapshot?` (`Boolean?`), `knowledgeVersionIdSnapshot?`, `status` (`pending | leased | published | handoff | superseded | discarded_stale | failed_terminal`), `scheduledRunAt` (`Timestamptz(3)`，承载合并防抖 + 优先认领延迟), `leaseToken?` (`Uuid`), `leaseUntil?` (`Timestamptz(3)`), `attemptCount` (`Int @default(0)`), `maxAttempts` (`Int @default(2)`), `lastOutcomeCode?`（封闭枚举码，不存模型文本）, `aiGenerationId?`, `createdAt`, `updatedAt`, `completedAt?`。
  - 关键约束：
    - `@@unique([channel, conversationId, triggerMessageId])`（同一触发消息只生成唯一任务）
    - 部分唯一索引：`CustomerServiceAiTask_one_active_per_conversation`: `UNIQUE ("channel", "conversationId") WHERE status IN ('pending', 'leased')`（同一会话在任一时刻最多 1 个活跃待执行/执行中任务，新追问入队时先将旧活跃任务置 `superseded` 再插新任务，防止并发多任务互相踩踏！）
    - 索引：`@@index([status, scheduledRunAt])`、`@@index([status, leaseUntil])`。
- **`AiRuntimeConfig` 扩展**：新增 `customerServiceAiEnabled Boolean @default(false)`、`customerServiceAiReasoningMode String @default("none")`、`customerServiceAiAudience String @default("pilot")`（`pilot | all`，配 `Merchant.customerServiceAiPilot Boolean @default(false)` 便于灰度试点）；CHECK 约束同步更新保证 `NOT customerServiceAiEnabled OR enabled`。
- **`AiGeneration` 扩展**：
  - `feature` CHECK 扩展：`customer_service_draft` | `customer_service_preview` | `customer_service_reply`；
  - `targetType` CHECK 扩展：`cs_config_draft` | `cs_config_preview` | `cs_pre_sales_task` | `cs_after_sales_task`；
  - `actorRole` CHECK 扩展：`system`（后台自动补位任务无人工请求者，记 `actorUserId=null, actorRole='system'`，配独立 `merchantId` 或 `targetId=taskId`，且 `AiGeneration` 依然绝不新增任何正文列，遵守 `AI-R20`）。

### 3. 状态机转移、服务期语义与并发锁序

#### 3.1 服务期与 7 天收尾状态矩阵

| 场景 | 权益与服务期处理 | 存量售前会话处理 |
|---|---|---|
| 新购付费（无有效期） | 立即创建 `active` 付费期 | 允许新建售前、按配置启用 AI |
| 试用期内购买付费 | 需 `confirmOverrideTrial=true`；同事务旧 `trial → superseded_by_paid`，新付费立即 `active` | 存量售前照常继续（新付费期覆盖） |
| 付费期内续费 | 创建唯一 `scheduled`（`startsAt = active.endsAt`）；已有 `scheduled` 返 409 | 不进收尾；前一期到期无缝切换，额度按期独立不结转 |
| 付费期有效额度归 `0` | 保持 `active` 至 `endsAt`；**不提前激活 `scheduled`** | 售前人工与新建售前人工照常；AI 暂停 |
| **试用期有效额度归 `0`** | 同事务 `trial → expired`（`endedAt=now, endReason='trial_quota_exhausted'`） | 立即禁开新售前、立停 AI；存量售前锚定 `graceCloseAt = now + 7d` |
| 自然到期且有 `scheduled` | 到期时刻无缝切换 `old → expired`、`scheduled → active`（cron + 写时惰性切换双保险） | 不进入收尾期，会话照常继续 |
| 自然到期且无 `scheduled` | `active → expired`（`endedAt=endsAt`） | 禁开新售前、立停 AI；所有未关闭售前锚定 `graceCloseAt = endsAt + 7d` |
| **已进入 `grace` 后再续费** | 新付费立即 `active` | **旧收尾期售前维持原 `graceCloseAt` 不解除、满 7 天关闭不可重开**；新售前另开新会话 |

#### 3.2 冻结锁序（死锁自由证明）

全局锁偏序固定为：
```text
1. Order (FOR SHARE / FOR UPDATE)
2. SupportTicket / PreSalesConversation (FOR UPDATE)
3. Advisory lock ('cs-billing:' || merchantId) / CustomerServiceEntitlement (FOR UPDATE)
4. PointAccount (FOR UPDATE, 仅在 wallet 内部)
5. CustomerServiceAiTask (FOR UPDATE)
```

核验每一条写路径均严格单调递增，无反向边：
- **订单事件同步（既有）**：`Order FOR UPDATE` → `SupportTicket FOR UPDATE`（`1 → 2`）。
- **买家建售后会话（既有）**：`Order FOR SHARE` → `SupportTicket`（`1 → 2`）。
- **商家购买/试用/续费**：`advisory('cs-billing:' || merchantId)` → `PointAccount FOR UPDATE` → 写购买单/权益/流水（`3 → 4`）。
- **管理员退款调整**：`CustomerServicePurchaseOrder FOR UPDATE` → `advisory('cs-billing:' || merchantId)` → `CustomerServiceEntitlement FOR UPDATE` → `PointAccount FOR UPDATE`（`3 → 4`）。
- **买家发消息 / 真人认领 / 真人回复 / 升级 / 关闭（售后或售前）**：`SupportTicket/PreSalesConversation FOR UPDATE` → `CustomerServiceAiTask FOR UPDATE`（标旧任务 `superseded`、入新任务）（`2 → 5`）。
- **售后 AI 最终发布**：`Order FOR SHARE` → `SupportTicket FOR UPDATE` → `CustomerServiceEntitlement FOR UPDATE` → `CustomerServiceAiTask FOR UPDATE`（`1 → 2 → 3 → 5`）。
- **售前 AI 最终发布**：`PreSalesConversation FOR UPDATE` → `CustomerServiceEntitlement FOR UPDATE` → `CustomerServiceAiTask FOR UPDATE`（`2 → 3 → 5`）。
- **Worker 认领任务（短事务）**：仅 `CustomerServiceAiTask FOR UPDATE SKIP LOCKED`（`5`），领完立即提交并在事务外调 LLM，绝不持锁等待网络 I/O。

#### 3.3 幂等、回滚与故障恢复

1. **购买/试用幂等与断线未知恢复**：
   - `Idempotency-Key` 规范同 `promotions/idempotency.ts`（trim、`/^[A-Za-z0-9._:-]{1,128}$/`）。
   - 事务内先取店铺 advisory lock → 查 `(merchantId, idempotencyKey)`：若存在已提交购买单，比对 `requestPayloadHash`（`["cs-purchase-v1", planId, expectedPricePoints, expectedPlanVersion, confirmOverrideTrial]`），一致直接返回既有单据与权益（优先于价格/资格重检），不一致抛 `409 IDEMPOTENCY_KEY_REUSED`。
   - 余额不足时 `wallet.spendInTx` 抛 `POINT_INSUFFICIENT`，整事务回滚（无购买单、无 `PointLog`、无权益）；契约明示失败不持久化幂等记录，客户端在补足积分或确认后重发。断线未知时客户端用同一 key 重试或查询购买单列表即可收敛。
2. **退款与停服补偿防重**：
   - 退款调整复用推广的一次性决定模式：`Idempotency-Key` + `["cs-refund-adjust-v1", purchaseOrderId, refundPoints, revokeEntitlement, normalizedReason]` hash + `adjustmentDecidedAt IS NULL` CAS + `wallet.refundInTx` 原路退 `general` 桶（`operationKey = 'cs-purchase:${id}:refund'`, `originalKey = 'cs-purchase:${id}:charge'`）。
   - 停服补偿表按 `(purchaseOrderId, outageEventId)` 唯一防重，并校验购买单未 `refunded_full` 且同一 `outageEventId` 未在退款调整理由中抵扣过；延长服务期或补发额度同步写入 `CustomerServiceQuotaLedger(kind='outage_grant')` 与 `AdminLog`。
3. **AI 任务防重、崩溃恢复与租约过期隔离**：
   - 认领 SQL：`UPDATE "CustomerServiceAiTask" SET status='leased', "leaseToken"=$token, "leaseUntil"=$now + $ttl, "attemptCount"="attemptCount"+1, "updatedAt"=$now WHERE id IN (SELECT id FROM "CustomerServiceAiTask" WHERE (status='pending' AND "scheduledRunAt" <= $now) OR (status='leased' AND "leaseUntil" < $now AND "attemptCount" < "maxAttempts") ORDER BY "scheduledRunAt" ASC LIMIT $batch FOR UPDATE SKIP LOCKED) RETURNING ...`
   - 超过 `maxAttempts` 且租约过期的任务由回收步骤标记 `failed_terminal` 并将对应会话转 `waiting_human` 提醒人工（零扣额度）。
   - 发布事务内 `WHERE id = taskId AND status = 'leased' AND "leaseToken" = $token` 强校验；若旧 worker 晚到，校验失败且消息表/额度流水表的 `aiTaskId UNIQUE` 构成数据库级双重保险。

### 4. AI-safe Projection、确定性核验器与三本计数熔断

#### 4.1 Projection 分区白名单与 S 级排除

- **`facts`（可信事实）**：`channel`（`pre_sales | after_sales`）、店铺公开名与简介、商品公开投影（仅已上架 `active` 商品的名称、类目、交付模式枚举、有效期天数、模板枚举属性——复用公开只读投影，不含 `fixedContent`/`fixedStructuredContent`）、售后订单安全摘要（`orderStatus` 枚举、`deliveryModeSnapshot` 枚举、`productNameSnapshot`、`offerNameSnapshot`、`createdAt`、`hasAttachments: boolean`——不含价格/卡密/交付正文/购买表单/买家邮箱）。
- **`declared`（商家已发布知识声明）**：冻结自当前 `MerchantCsKnowledgeVersion` 的 `serviceOverview`、`afterSalesBoundary`、`handoffPolicy`、`handoffMessage` 及 `faqItemsSnapshot`（含每条 `itemId`）。
- **`untrusted`（限长自由文本）**：近期公开消息窗口（按字符上限与条数上限截断，如最近 10 条且总长 ≤ 6000 字符；严禁包含 `internal` / `merchant_internal` 备注；附件仅以 `[附件未读取]` 占位，绝不传图片 URL/字节）。
- **强制五项测试（`ai-foundation` §4.2）**：Sentinel 泄露测试（覆盖卡密、`fixedContent`、`fixedStructuredContent`、`InventoryItem.content`、`DeliveryRecord.content/structuredContent`、`purchaseFormAnswers`、完整邮箱、`internalNote`、`merchant_internal`、`internal`、附件 URL）、递归键白名单快照、未知保持 `null`、截断超限 fail-closed、权限前置 404 不调 provider。

#### 4.2 确定性核验器与 `clarify` 规则

模型结构化输出 Schema（保守 JSON Schema 子集，`additionalProperties: false`）：
```json
{
  "action": "reply | clarify | handoff",
  "replyText": "string | null",
  "citedKnowledgeItemIds": ["string"],
  "handoffReason": "out_of_scope | refund_or_dispute | sensitive_request | need_attachment | low_confidence | null"
}
```
确定性核验流程：
1. Ajv 严格校验（`strict: true, coerceTypes: false, removeAdditional: false`）。
2. `action === 'handoff'` → 不发 AI 实质消息（可发送系统级“已转人工客服处理”事件或店铺兜底提示，不扣有效回复额度），会话转 `waiting_human` 并通知商家成员。
3. `action === 'reply'` → 校验 `replyText` 非空且 ≤ 800 字、`citedKnowledgeItemIds` 非空且全部属于本次 `MerchantCsKnowledgeVersion.faqItemsSnapshot` 或已发布边界条目 ID；通过越权/承诺/敏感信息拦截规则（禁止承诺退款/改价/补差/改单/解封/必赢争议、禁止索要密码/卡密/站外联系/非白名单 URL、禁止 HTML/Markdown 脚本）；不通过则直接降级为 `handoff`（不扣额度）。
4. `action === 'clarify'` → 校验 `clarifyConsecutive < MAX_CONSECUTIVE_CLARIFY`（默认 `1`）且 `clarifyCountTotal < MAX_TOTAL_CLARIFY`（默认 `2`）、`replyText` ≤ 200 字且以提问形态聚焦补充缺失条件、不含越权/业务结论/价格库存数字；通过则按免扣追问发布（`clarifyConsecutive + 1`、`clarifyCountTotal + 1`，计入上游尝试预算与会话频控，不扣付费有效额度）；否则自动转 `handoff`。一旦买家回复后成功发出实质 `reply`，`clarifyConsecutive` 归零。

#### 4.3 三本计数、熔断、指标与人工处理出口

| 计数维度 | 存储与边界 | 超限/触发行为 |
|---|---|---|
| ① 免费配置调用（起草 / 预览） | `AiGeneration` + `SystemConfig` 日配额键（`aiCsDraftDailyQuotaMerchant`, `aiCsPreviewDailyQuotaMerchant`，上海日界，默认 `0`） | 返回 `429 AI_QUOTA_EXCEEDED`，不影响手动编辑与付费额度 |
| ② 上游自动回复尝试预算与熔断 | `AiGeneration(feature='customer_service_reply')` + `SystemConfig` 平台日总尝试上限、单店日异常尝试上限、连续失败率熔断窗口（支持 Redis 或 PG 滑动统计，不硬依赖 Redis） | 停止调用上游模型，后续消息自动进 `waiting_human`，不阻塞人工 |
| ③ 付费有效回复额度 | `CustomerServiceEntitlement` + `CustomerServiceQuotaLedger`（仅 `action='reply'` 核验落库同事务扣 1） | 付费期扣至 0 暂停 AI 保留人工；试用期扣至 0 同事务结束服务期 |

- **Prometheus 指标（`lib/metrics.ts`，有限枚举标签）**：
  - `monexus_cs_ai_task_total{channel,outcome}`（`published | clarify | handoff | superseded | discarded_stale | quota_exhausted | circuit_open | failed_terminal`）
  - `monexus_cs_ai_task_lag_seconds{channel}`（认领延迟 Histogram）
  - `monexus_cs_quota_ledger_total{kind}`
  - `monexus_cs_purchase_total{plan_type,outcome}`
  - `monexus_cs_circuit_breaker_state{scope}`（`0=closed | 1=open`）
- **告警与人工处理出口**：连续失败率超阈值、任务积压超时、租约回收率异常、熔断打开均暴露可告警指标；管理端提供一键关闭 `customerServiceAiEnabled`、手动复位熔断状态、手动重放/关闭卡死任务与查看失败原因分布（仅枚举统计，不含正文）。

### 5. 后台任务与架构守卫登记

- **1 个行级租约 Worker**：`server/src/modules/customerServiceAi/worker.ts`（轮询认领 `CustomerServiceAiTask`，非 `api` 进程角色运行），在 `scripts/architecture-rules.mjs` 的 `rowClaimIntervalOwners` 显式评审登记。
- **3 个周期批处理 Cron（全部经 `defineLeasedCron` / `CronLease`）**：
  1. `cs-entitlement-lifecycle`（每分钟）：推进已到 `endsAt` 的 `active → expired`（如有 `scheduled` 则同事务无缝切换 `scheduled → active`），并为无衔接 `scheduled` 的店铺存量售前批量锚定 `graceCloseAt = endsAt + 7d`（写路径同时做惰性到期校验，不依赖 cron 延迟）。
  2. `cs-presales-grace-close`（每 15 分钟）：批量关闭 `status='open' AND graceCloseAt <= now` 的售前会话（`closeReason='service_grace_ended'`），追加公开系统事件。
  3. `cs-reception-claim-timeout`（每 2 分钟）：扫描 `receptionStatus='human_active' AND claimExpiresAt <= now` 的售前与售后会话，条件更新释放回 `waiting_human` 并通知本店其他在职成员。

### 6. 横切安全、SSE 补齐与法律文档同步

- **无条件强制验邮守卫**：在 `server/src/middlewares/auth.ts` 新增 `requireVerifiedEmailStrict`，复用 `requireActiveUser` 之后的封禁优先语义，直接校验 `user.emailVerified != null`（不读取 `emailVerificationRequiredForValue`），未验证返回 `403 EMAIL_VERIFICATION_REQUIRED`；挂载于全部买家售前写接口。
- **SSE 通知补齐（4 处联动）**：
  - `server/src/modules/notifications/realtime/protocol.ts:26`：`NOTIFICATION_CATEGORIES` 新增 `'support'`
  - `server/src/modules/notifications/schema.ts:3`：查询 `category` 枚举新增 `'support'`
  - `src/types/notification.ts:2`：前端类型与解析白名单新增 `'support'`
  - `src/pages/NotificationsPage.tsx:21`：通知中心筛选器新增「客服与会话」选项
- **法律文档同步升级（`server/src/modules/legal/documents.ts`）**：
  - `privacy` 升级至 `1.2`：§四新增第三方 AI 模型处理披露（明确范围、S 级与附件永不外发、遵循服务商标准 API 保留边界不宣称零保留）。
  - `points-rules` 升级至 `2.1`：§三明确商家付费客服套餐与续费仅限使用通用积分，退款按原批次退回通用积分桶。
- **`docs/specs/ai-foundation.md` 同步修订**：已随本提案同步升至 `1.4.0`，在 §3 新增 `§3.4 付费客服自动回复专属例外（AI-R03-EX1）`，明确对 §3.1–§3.3、§8 第 2 条与 `AI-R20` 的精确最小例外边界。

### 7. Astra 10 条阻断验收用例映射矩阵

| # | 阻断用例 | 测试层 | 核心断言点 |
|---|---|---|---|
| 1 | 最后额度竞态 | 后端集成（PG 并发） | `remainingReplies=1`，售前+售后双任务并发发布 → 仅 1 成功落消息+扣至 0+写 1 条流水；另 1 零消息零负余额并转人工 |
| 2 | 人工竞态 | 后端集成（并发/延迟桩） | LLM 生成期间真人认领或发回复 → 模型返回后发布前加锁复核失败，静默丢弃、不发消息、不扣额度 |
| 3 | 断线重放 | 后端集成 | 购买/试用/退款调整/售前建单与发言/AI 任务重放同 key 同 payload 幂等返回、不重复扣款或扣额度；异 payload 返 `409 IDEMPOTENCY_KEY_REUSED` |
| 4 | 首响验证 | 后端集成 | 售后仅 AI 回复时 `firstRespondedAt=null`，不推迟 `firstResponseDueAt`，满 24h 买家可申请平台介入，管理端超时队列正常标红 |
| 5 | 权益交易 | 后端集成 | 仅扣 `general` 桶拒 `checkin`；余额不足零 `PointLog` 零权益；改价返 `PRICE_CHANGED`/`CHECKOUT_CHANGED`；扣款与权益同事务；一次退款防二次退；停服补偿防重且不与全额退款重复赔付 |
| 6 | 隔离验证 | 后端集成 | 售前不占售后/平台工单额度、不可申请介入；非本人/非本店返 404；篡改 `productId`/`merchantId` 被拒；本店成员/管理员不可作为买家给本店发售前；未验邮箱在全局开关为 0 时仍返 `403 EMAIL_VERIFICATION_REQUIRED` |
| 7 | 模型安全植入 | L1 单测 + L2 集成 + L2.5 回放 | 卡密/`fixedContent`/交付正文/表单答案/邮箱/内部备注/附件植入哨兵零泄露；纯图片转人工不调模型；提示注入诱导退款/泄密被确定性校验器拦截转人工且不扣额度 |
| 8 | 降级验证 | 后端集成 + 前端单测 | 总开关关/客服 AI 关/密钥解密失败/超时/5xx/熔断打开时，人工售前与人工售后 100% 正常可用，失败零扣额度 |
| 9 | 配额独立 | 后端集成 | 免费起草、免费预览、付费有效回复、`product_content_copilot`、`merchant_operations_agent` 及上游尝试预算互不串账 |
| 10 | 版本与时间 | 后端集成（显式钉 UTC/上海时区） | 暂停或回滚后旧版本在途任务丢弃；AI 消息可追溯 `knowledgeVersionId`；付费到期 7 天收尾实时防绕过、续费开新会话；试用额度归 0 同步结束服务期；上海日界在 UTC CI 下准确 |

## Risks / Trade-offs

- **[Risk] 后台 AI 异步补位引入数据库与上游模型并发峰值** → Mitigation：持久化任务 + 连续追问合并防抖 + 单会话最多 1 个活跃任务部分唯一索引 + 行级租约批量控速 + 平台/单店日尝试预算与连续失败熔断。
- **[Risk] 售后 AI 发布事务加 `Order FOR SHARE` 可能与高频订单状态流转轻微争用** → Mitigation：模型调用完全在事务外执行，发布事务极短（毫秒级仅做复核与 3 行写），且共享锁彼此兼容，仅与正在修改同一订单的行锁短时串行，锁序与既有 `conversations.ts` 完全一致、无死锁风险。
- **[Risk] 商家配置质量偏低导致 AI 转人工率过高** → Mitigation：最低四项配置 + 免费 AI 引导起草 + 3 条必测预览门禁前置过滤，且转人工不扣有效额度、不损害商家利益。
- **[Risk] 停用或封禁期间的存量付费服务争议** → Mitigation：规格明确区分平台故障停服补偿（独立防重补偿流水）与违规停用/封禁（不自动顺延，如误封/申诉后由管理员走一次性幂等调整决定），所有裁量留审计记录。
- **[Risk] `docs/specs/ai-foundation.md` 存在少量既有的存量代码/文档偏差** → Mitigation：本提案仅严格按 Owner 授权修订 §3 新增 §3.4 例外条款，将核查到的其余存量差异记录在交接文件中交 Owner 决定，不顺手越界修改。

## Migration Plan

按 40–60 人日体量拆分为 **先人工闭环 → 后商业化与配置 → 再收费 AI 自动回复** 的分阶段部署方案：

1. **阶段 A（人工闭环先行，零 AI 自动写风险）**：落地增量 Schema 与 `CREATE INDEX CONCURRENTLY` 迁移（含 `SupportTicketMessage.senderType` 回填）、补齐 SSE `'support'` 白名单、上线强制验邮守卫、上线独立 `preSales` 人工售前渠道与 `support` 接待状态/认领/失联释放（此时 `customerServiceAiEnabled=false`）。
2. **阶段 B（商业化账本与商家配置发布）**：上线 `customerServiceBilling`（套餐、免费试用、通用积分购买、续费、7 天人工收尾、管理员退款调整与停服补偿）、`merchantCustomerService`（最低四项草稿、免费 AI 起草与 3 条预览门禁、不可变发布/暂停/回滚）以及法律文档 `privacy` v1.2 / `points-rules` v2.1。
3. **阶段 C（收费 AI 自动补位灰度试点）**：部署 `customerServiceAi` 运行时与行级租约 Worker；完成全部 L1/L2/L2.5 测试、10 条阻断验收用例与真实模型 L3 对抗 eval（编造事实与越权承诺放行率严格为 `0`）；初始保持 `customerServiceAiEnabled=false`、`customerServiceAiAudience='pilot'`，仅对试点白名单店铺开放并验证监控告警后再逐步放量。
4. **回滚策略**：发现任何 AI 质量或风控异常时，管理员可在后台即时关闭 `AiRuntimeConfig.customerServiceAiEnabled`（或单店 `aiPaused=true`），无需代码回滚或重启即刻全量退化为纯人工接待；已发布消息、权益账本与购买单数据完整保留。

## Open Questions

以下商业与运营参数不影响本提案的数据契约、状态机与风控边界，留待试点阶段由 Owner 与运营通过后台数据配置确定：
1. 付费套餐档位数量、每档定价（通用积分）、服务周期天数与包含的有效 AI 回复额度。
2. 免费试用的具体试用时长（天）与试用有效回复额度。
3. 售前/售后默认合并防抖窗口秒数（建议初始 5s）、默认先认领等待秒数、以及真人认领失联默认超时分钟数（建议初始 15 分钟）。
4. 平台级与单店级免费起草/预览日配额数值、上游日尝试熔断阈值与连续失败率熔断窗口参数。
5. V1 售前是否开放买家上传图片附件（若开放，已在本设计中冻结：必须走私有存储且绝对不进入模型输入、纯图片消息直接转人工）。
