# Design

## Context

本设计基于 `origin/develop@19b3e529` 核查结果并吸收 Round 1 独立审查全部 17 项修订，承接 [`proposal.md`](proposal.md) 的业务目标与范围。代码基线关键事实：

- **售后订单会话（`support` + `orderConversations`）**：商家订单会话已作为 `SupportTicket(channel='merchant')` 落地，挂于 `/api/merchant-support`（经 `resolveMerchantMember` 实时读取 `Merchant` 与 `MerchantStaff` 并调用 `merchantCapabilities` 判权）。`SupportTicketMessage` 当前 `@@unique([authorUserId, requestKey])` 在 `authorUserId=NULL` 时不防重；既有 `support/core.ts` 与 `orderConversations/events.ts` 写系统事件时仅填 `authorRole='system'`、`kind='event'`；商家侧查询（`merchantTickets.ts:29-32`）已显式排除成员本人作为买家发起的会话；商家工作台（`merchantTickets.ts:46`）按 `!firstRespondedAt && firstResponseDueAt < now` 判商家首响超时，而管理端队列（`adminTickets.ts:30-35`、`serializers.ts:5-10`）按 `!platformRespondedAt && escalatedAt + 24h < now` 判平台介入后超时。
- **订单事件同步与补救恢复**：`orders/fulfillment.ts:250` 仅对 `disputed | refunded | closed` 调用 `orderConversations/events.ts`；`orders/disputes.ts:85-129` 的补救提议（同状态 `disputed → disputed` 更新 `remedyProposedAt`/`remedyRespondBy`）与接受补救恢复（`delivered`/`processing`）不更新 `SupportTicket.version`。因此售后 AI 必须绑定订单决策状态指纹与最新 `OrderStatusEvent.id`，并在发布事务内以 `Order FOR SHARE` 复核。
- **通用积分扣退范式（`wallet` + `merchandising/promotions`）**：`wallet` 是 `PointAccount` / `PointLot` / `WalletOperation` / `PointLog` 的唯一写入者；调用方须在事务内先显式执行 `assertSpendingNotRestricted(userId, tx)`（`promotions/points.ts:73-80`），再调 `spendInTx(..., { buckets: ['general'] })`（不足抛 `400 POINT_INSUFFICIENT`）与 `refundInTx`（触达硬上限抛 `POINT_BALANCE_HARD_CAP`），`PointLog.orderId` 恒为 `NULL`。
- **商品可见性与商家生命周期守卫**：登录用户可见商品要求 `status='active'` 且 `archivedAt IS NULL`（`lib/productCatalog/visibility.ts:130-135`）；`/api/merchant/*` 写路由经 `requireMerchant`（`auth.ts:294-310`）拦截非 `active` 商家，只读白名单由 `merchant/lifecycleGuard.ts` 控制。
- **AI 运行时与规范（`lib/ai/` + `docs/specs/ai-foundation.md`）**：既有 `lib/ai/task.ts` 按 `actor.userId` 锁配额，不支持 `actorRole='system'` 后台任务；本次按 Owner 批准同步修订 `docs/specs/ai-foundation.md` §3 新增 `§3.4 AI-R03-EX1`（v1.4.0），并在 `lib/ai/` 新增系统级预算预留容器 `runSystemAiTask`。
- **两处实查基线差异**：
  1. `server/src/middlewares/auth.ts:254-292` 的 `requireVerifiedEmail` 受 `SystemConfig('emailVerificationRequiredForValue')`（默认 `0`）控制，无法无条件满足 Owner 拍板的「售前登录+验证邮箱才能发问」。
  2. `notifications/templates.ts:384` 为工单通知写入 `category='support'`，但 `notifications/realtime/protocol.ts:26`、`notifications/schema.ts:3`、`src/types/notification.ts:2`、`src/pages/NotificationsPage.tsx:21` 均缺失 `'support'`，导致工单通知目前在 SSE 路径被静默丢弃。
- **架构守卫（`scripts/architecture-rules.mjs`）**：强制 `wallet` 唯一写入、禁止扩大 `AG-05` 模块环、后台轮询须走 `lib/leasedCron` 或在 `rowClaimIntervalOwners` 评审登记、日界走 `lib/businessTime`、管理路由须全部在 `adminAuthorization/routesPolicy.ts` 声明。

## Goals / Non-Goals

**Goals:**
- 提供无循环依赖、无数据库死锁环、账本严格守恒、授权撤回即时生效的 V1 付费售前与售后客服完整技术架构。
- 彻底关闭资金双向互斥、自由文本敏感外发、跨服务期与 ABA 授权重用、试用归零死锁、收尾续费唯一键冲突、跨商品/编造事实、多副本预算超发、租约过期写回与状态机越级风险。
- 保障 AI 全链路 fail-closed 与完全可降级，并清晰区分代码部署与对外生产开放准入条件。

**Non-Goals:**
- 不改变既有平台自营工单（`channel='platform'`）、封禁申诉（`ban_appeal`）及订单争议/退款/结算状态机。
- 不引入向量库、embedding、多模型路由、自动重试 fallback 链或 provider 原生 tool calling。
- 不在本规格阶段冻结具体商业定价、试用时长或默认有效回复额度数值。

## Decisions

### 1. 模块边界、单向 DAG 与路由挂载（避开 AG-05 模块环）

新增 4 个业务模块 + 1 个无反向依赖的纯数据任务叶子模块，加上 `support` 与 `orderConversations` 扩展，形成严格单向 DAG（不碰 `scripts/architecture-module-cycle-baseline.mjs` 中任何既有环）：

```text
基础设施层（server/src/lib/）:
  lib/ai/*（含新增 runSystemAiTask）, lib/businessTime.ts, lib/leasedCron.ts,
  lib/httpError.ts, lib/prisma.ts, lib/productCatalog/visibility.ts

既有稳定底座（仅被单向消费）:
  wallet, points/spendingPolicy, merchantGovernance, accountGovernance, notifications, auth, legal

新底座与叶子模块（不依赖会话或 AI 运行时）:
  ├── customerServiceBilling/      ──▶ wallet, points/spendingPolicy, merchantGovernance, accountGovernance, governance
  ├── merchantCustomerService/     ──▶ merchantGovernance, accountGovernance, lib/productCatalog/visibility, lib/ai(起草/预览)
  └── customerServiceTasks/        ──▶ 仅依赖 prisma（纯数据叶子：任务入队、防抖合并、标 superseded/discarded_stale）

会话层（严禁静态或动态导入 customerServiceAi，绝不构环）:
  ├── preSales/                    ──▶ auth, merchantGovernance, accountGovernance, notifications, lib/productCatalog/visibility,
  │                                    customerServiceBilling(只读权益/服务段), merchantCustomerService(只读开关),
  │                                    customerServiceTasks(入队/失效)
  └── support/ (扩展)              ──▶ 原有依赖 + customerServiceTasks(入队/失效) + customerServiceBilling(只读状态)
                                       （注：support 依然绝不导入 orders）

运行时层（顶层唯一消费者，不被其他业务模块导入）:
  └── customerServiceAi/           ──▶ lib/ai(runSystemAiTask), customerServiceBilling(扣额度/服务段),
                                       merchantCustomerService(读已发布版本/authEpoch), customerServiceTasks(租约认领),
                                       preSales(窄发布接口), support(窄发布接口), notifications,
                                       accountGovernance, merchantGovernance
```

- **路由挂载与守卫（`server/src/app.ts`）**：
  - 买家售前：`/api/pre-sales`（发问/建单经 `authenticate → requireActiveUser → requireVerifiedEmailStrict`）。
  - 商家售前工作台：`/api/merchant-support/pre-sales/*`（沿用 `authenticate → requireActiveUser → requireVerifiedEmail → resolveMerchantMember`，`role='user'` 在职客服可直接接待；所有查询强制 `buyerUserId != member.userId`）。
  - 商家付费购买、账单与知识配置：`/api/merchant/customer-service/*`（写操作经 `requireMerchant` 仅限 `active` 店主；只读 `GET /api/merchant/customer-service/orders*` 与 `GET /api/merchant/customer-service/entitlements*` 显式加入 `merchant/lifecycleGuard.ts` 白名单，允许 `suspended` 店主对账历史/断线订单）。
  - 管理员套餐/订阅/退款调整/停服补偿/AI 客服运维：`/api/admin/customer-service/*`（`authenticate → requireActiveUser → requireAdmin → requireAdminMfa`），在 `adminAuthorization/routesPolicy.ts` 显式映射 `customer_service.read`、`customer_service.manage`、`customer_service.billing.adjust`。

### 2. 数据模型、关键约束与迁移策略

#### 2.1 账本与连续服务段域（`customerServiceBilling`）

- **`CustomerServicePlan`**：`id`, `code` (UNIQUE, immutable), `label`, `planType` (`trial | paid`), `durationDays` (`> 0`), `includedReplies` (`> 0`), `pricePoints` (`trial=0`, `paid>0`), `version` (`@default(1)`), `status` (`active | inactive`), `sortOrder`, `createdByUserId`, `updatedByUserId`, `createdAt`, `updatedAt`。
- **`CustomerServicePeriodGroup`**（连续服务段不可变收尾锚点，根治 P1-01 死锁与 P1-02 唯一键冲突）：
  - `id`, `merchantId`, `status` (`active | grace | closed`), `serviceEndedAt?`, `graceCloseAt?`, `createdAt`, `updatedAt`。
  - 部分唯一索引：`CustomerServicePeriodGroup_one_active_per_merchant`: `UNIQUE ("merchantId") WHERE status = 'active'`。
  - 无间隙衔接的 `active → scheduled` 及 `trial → superseded_by_paid` 共享同一个 `periodGroupId`；任何服务期自然到期无 `scheduled`、试用额度归 0 或退款吊销无 `scheduled` 时，仅更新该 `CustomerServicePeriodGroup` 行置 `status='grace', serviceEndedAt=now, graceCloseAt=now+7d`（**绝不反向锁定存量售前会话**）；之后新购续费创建全新 `periodGroupId`。
- **`CustomerServicePurchaseOrder`**：
  - `id`, `orderNo` (UNIQUE, `businessNumber('MNCS')`), `merchantId`, `buyerUserId`, `planId`, `planCodeSnapshot`, `planTypeSnapshot` (`trial | paid`), `planVersionSnapshot`, `durationDaysSnapshot`, `includedRepliesSnapshot`, `pricePointsSnapshot`, `status` (`completed | refunded_partial | refunded_full`), `idempotencyKey`, `requestPayloadHash` (`Char(64)`), `chargePointLogId?` (UNIQUE, FK RESTRICT), `chargedPoints`, `refundedPoints` (`@default(0)`), `refundPointLogId?` (UNIQUE, FK RESTRICT), `adjustmentDecidedAt?`, `adjustmentByUserId?`, `adjustmentReason?`, `adjustmentOutageEventId?`（结构化停服事件关联，双向互斥依据）, `adjustmentIdempotencyKey?`, `adjustmentPayloadHash?`, `createdAt`, `updatedAt`。
  - 约束：`@@unique([merchantId, idempotencyKey])`；部分唯一索引 `CustomerServicePurchaseOrder_one_trial_per_merchant` (`WHERE "planTypeSnapshot" = 'trial'`)；`CHECK (chargedPoints >= 0 AND refundedPoints >= 0 AND refundedPoints <= chargedPoints)`；`(chargePointLogId IS NOT NULL) = (chargedPoints > 0)`；`(refundPointLogId IS NOT NULL) = (refundedPoints > 0)`；调整字段完整非空约束。
- **`CustomerServiceEntitlement`**：
  - `id`, `merchantId`, `periodGroupId` (FK `CustomerServicePeriodGroup`), `purchaseOrderId` (UNIQUE, FK RESTRICT), `planType` (`trial | paid`), `status` (`scheduled | active | expired | superseded_by_paid | revoked`), `startsAt`, `endsAt`, `endedAt?`, `endReason?` (`expired_natural | trial_quota_exhausted | superseded_by_paid | admin_revoked`), `includedReplies`, `bonusReplies` (`@default(0)`), `usedReplies` (`@default(0)`), `revokedReplies` (`@default(0)`), `forfeitedReplies` (`@default(0)`), `remainingReplies`, `version` (`@default(0)`), `createdAt`, `updatedAt`。
  - 部分唯一索引：`one_active_per_merchant` (`WHERE status='active'`)、`one_scheduled_per_merchant` (`WHERE status='scheduled'`)。
  - 守恒 CHECK：`remainingReplies >= 0`、`usedReplies >= 0`、`bonusReplies >= 0`、`revokedReplies >= 0`、`forfeitedReplies >= 0`、`remainingReplies = includedReplies + bonusReplies - usedReplies - revokedReplies - forfeitedReplies`、`endsAt > startsAt`。
- **`CustomerServiceQuotaLedger`**：
  - `id`, `merchantId`, `entitlementId`, `kind` (`grant | ai_reply_consume | outage_grant | refund_revoke | expire_forfeit`), `delta` (`CHECK delta <> 0`), `remainingAfter` (`>= 0`), `aiTaskId?` (**UNIQUE**), `compensationId?` (UNIQUE nullable), `channel?`, `conversationRef?`, `createdAt` (`Timestamptz(3)`)。
- **`CustomerServiceOutageCompensation`**：
  - `id`, `merchantId`, `purchaseOrderId`, `entitlementId`, `outageEventId`, `bonusDays` (`>= 0`), `bonusReplies` (`>= 0`), `previousEndsAt`, `newEndsAt`, `scheduledPreviousStartsAt?`, `scheduledNewStartsAt?`, `reason`, `adminUserId`, `idempotencyKey`, `requestPayloadHash`, `createdAt`。
  - 约束：`@@unique([purchaseOrderId, outageEventId])`、`CHECK (bonusDays > 0 OR bonusReplies > 0)`；纯天数补偿不写额度流水，仅 `bonusReplies > 0` 写 `outage_grant`。

#### 2.2 配置与知识版本域（`merchantCustomerService`）

- **`MerchantCsConfig`**（`merchantId` PK）：
  - `preSalesEnabled` (`false`), `preSalesAiEnabled` (`false`), `afterSalesAiEnabled` (`false`), `aiPaused` (`false`), `aiGraceDelaySec`, `activeKnowledgeVersionId?`, **`authEpoch Int @default(1)`**（每次暂停/关闭渠道/发布/回滚单调递增，防 ABA 重用）。
  - 草稿四项：`draftServiceOverview`、`draftAfterSalesBoundary`、`draftHandoffPolicy`、`draftHandoffMessage`、`draftFaqItems` (JsonB，每条含 `itemKey`、问题、标准答复依据、`productId?`)、`draftHash` (`Char(64)`)、`draftUpdatedAt`、`updatedByUserId`。
- **`MerchantCsKnowledgeVersion`**（不可变）：
  - `id`, `merchantId`, `versionNo`, `snapshotHash`, 四项配置快照 + `faqItemsSnapshot`（含不可变 `itemId` 与 `productId?` 作用域）, `publishedByUserId`, `publishedAt`, `previewPassId`, `legalConsentVersion`。`@@unique([merchantId, versionNo])`。
- **`MerchantCsPreviewPass`**（**零未发布模型正文**）：
  - `id`, `merchantId`, `draftHash`, `promptVersion`, `validatorVersion`, `previewSuiteVersion`, `caseResults` (仅 3 类 `caseCode | passed | checkedAt | validatorCode`), `allPassed`, `confirmedByUserId?`, `confirmedAt?`, `createdAt`。

#### 2.3 售前会话域（`preSales`）

- **`PreSalesConversation`**：
  - `id`, `conversationNo` (UNIQUE, `businessNumber('MNPS')`), `merchantId`, `buyerUserId`, **`servicePeriodGroupId`** (FK `CustomerServicePeriodGroup`), `sourceType` (`shop | product`), `sourceProductId?`, **`status` (`open | grace | closed`)**, `closeReason?` (`buyer_closed | merchant_closed | service_grace_ended | merchant_banned`), `closedAt?`, `graceCloseAt?`（异步回填冗余列；实时判定始终取 `coalesce(conv.graceCloseAt, periodGroup.graceCloseAt)`）, `receptionStatus` (`unclaimed | ai_replied | waiting_human | human_active`), `claimedByUserId?`, `claimedAt?`, `claimExpiresAt?`, `latestBuyerMessageId?`, `buyerMessageEpoch` (`@default(0)`), `clarifyCountTotal` (`@default(0)`), `clarifyConsecutive` (`@default(0)`), `lastActivityAt`, `requestKey`, `requestHash` (`Char(64)`), `version` (`@default(0)`), `createdAt`, `updatedAt`。
  - 关键约束：
    - `@@unique([buyerUserId, requestKey])`
    - 部分唯一索引：`PreSalesConversation_one_open_per_buyer_merchant_group`: `UNIQUE ("buyerUserId", "merchantId", "servicePeriodGroupId") WHERE status = 'open'`（彻底允许收尾期续费在新服务段开新会话而不与旧 `grace` 会话冲突！）。
    - 索引：`@@index([merchantId, status, lastActivityAt])`、`@@index([servicePeriodGroupId, status])`、`@@index([status, graceCloseAt])`、`@@index([receptionStatus, claimExpiresAt])`。
- **`PreSalesMessage`**：
  - `id`, `conversationId`, `authorUserId?`, `authorRole` (`buyer | merchant | system`), `senderType` (`human | ai | system`), `kind` (`message | event`), `body`, `eventCode?`, `aiTaskId?` (**UNIQUE**), `knowledgeVersionId?`, `citedKnowledgeItemIds` (`String[]`), `aiGenerationId?`, `requestKey?`, `requestHash?`, `createdAt`。
  - 部分唯一索引：`PreSalesMessage_author_request_key` (`WHERE authorUserId IS NOT NULL AND requestKey IS NOT NULL`) + `aiTaskId` UNIQUE。

#### 2.4 售后工单扩展与 `senderType` 两步兼容迁移（`support` + `orderConversations`）

- **`SupportTicket` 新增列**：`receptionStatus` (`@default("unclaimed")`)、`claimedByUserId?`、`claimedAt?`、`claimExpiresAt?`、`latestBuyerMessageId?`、`buyerMessageEpoch` (`@default(0)`)、`clarifyCountTotal` (`@default(0)`)、`clarifyConsecutive` (`@default(0)`)；独立 `CREATE INDEX CONCURRENTLY`：`[channel, receptionStatus, claimExpiresAt]`。
- **`SupportTicketMessage` 新增列与混合部署兼容**：
  - 新增 `senderType String @default("human")`、`aiTaskId Int? @unique`、`knowledgeVersionId Int?`、`citedKnowledgeItemIds String[] @default([])`、`aiGenerationId Int?`。
  - **两步兼容落地（根治 P2-02）**：
    1. 迁移 A（代码部署前/同批）：新增 `senderType` 列（允许临时默认），并同步部署全仓改造后的代码——`support/core.ts`（`appendEvent`）、`orderConversations/events.ts`（`appendOrderEventToConversations`）与全部写入口均显式传 `senderType`（系统事件 `'system'`、人工 `'human'`、AI `'ai'`）；若需支持滚动部署窗口无错标，迁移 A 可先配轻量 `BEFORE INSERT` 纠正函数（`IF NEW."authorRole" = 'system' OR NEW."kind" = 'event' THEN NEW."senderType" := 'system'`）过渡。
    2. 迁移 B（全量新代码就位后）：回填历史系统事件为 `'system'`，随后添加 `NOT VALID → VALIDATE CONSTRAINT` 数据库一致性 CHECK 约束：
       - `(authorRole = 'system' OR kind = 'event') => senderType = 'system'`
       - `(senderType = 'ai') => authorRole = 'merchant' AND authorUserId IS NULL AND visibility = 'public' AND aiTaskId IS NOT NULL`
       - `(senderType = 'human') => authorUserId IS NOT NULL`

#### 2.5 AI 任务、系统元数据与多副本熔断表（`customerServiceTasks` / `customerServiceAi` / `lib/ai`）

- **`CustomerServiceAiTask`**：
  - `id`, `channel` (`pre_sales | after_sales`), `conversationId`, `merchantId`, `triggerMessageId`, `buyerMessageEpoch`, **`entitlementId`**（防跨服务期计费）, **`knowledgeVersionIdSnapshot`**, **`configAuthEpochSnapshot`**, **`runtimeConfigVersionSnapshot`**, `orderId?`, **`orderStateDigest?`** (`Char(64)`，覆盖 `Order` 的 `status, cancelRequestedAt, resolutionReason, disputeRespondBy, remedyProposedAt, remedyRespondBy, disputeEscalatedAt, acceptanceBy, confirmedAt` + `latestOrderStatusEventId`), `orderLatestEventIdSnapshot?` (`Int?`), `status` (`pending | leased | published | handoff | superseded | discarded_stale | failed_terminal`), `scheduledRunAt` (`Timestamptz(3)`), `leaseToken?` (`Uuid`), `leaseUntil?` (`Timestamptz(3)`), `attemptCount` (`@default(0)`), `maxAttempts` (`@default(2)`), `lastOutcomeCode?`, `aiGenerationId?`, `createdAt`, `updatedAt`, `completedAt?`。
  - 约束：`@@unique([channel, conversationId, triggerMessageId])`；部分唯一索引 `CustomerServiceAiTask_one_active_per_conversation` (`UNIQUE ("channel", "conversationId") WHERE status IN ('pending', 'leased')`)。
- **`AiRuntimeConfig` 扩展**：新增 `customerServiceAiEnabled Boolean @default(false)`、`customerServiceAiReasoningMode String @default("none")`、`customerServiceAiAudience String @default("pilot")`（`pilot | all`，配 `Merchant.customerServiceAiPilot Boolean @default(false)`）；CHECK 保证 `NOT customerServiceAiEnabled OR enabled`。
- **`AiGeneration` 扩展**：新增可空 `merchantId Int?`（索引 `[merchantId, feature, createdAt]`），扩展 `feature` CHECK（+ `customer_service_draft | customer_service_preview | customer_service_reply`）、`targetType` CHECK（+ `cs_config_draft | cs_config_preview | cs_pre_sales_task | cs_after_sales_task`）、`actorRole` CHECK（+ `system`）；仍绝不增任何正文列（`AI-R20`）。
- **`CustomerServiceAiCircuitState`**（PG 持久化多副本一致熔断表）：
  - `scope` (PK: `'platform'` 或 `'merchant:<id>'`), `state` (`closed | open`), `windowStartedAt`, `windowAttempts`, `windowFailures`, `consecutiveFailures`, `openedUntil?`, `lastReasonCode?`, `updatedByUserId?`, `version` (`@default(0)`), `updatedAt`。

### 3. 全生命周期状态矩阵与无死锁全局偏序

#### 3.1 服务期、连续服务段与账本守恒完整矩阵

| 场景 | 权益与 `PeriodGroup` 转移 | 额度守恒流水 | 售前会话影响 |
|---|---|---|---|
| 首次免费试用（无试用史且无付费史） | 新建 `PeriodGroup(active)` + `Entitlement(trial, active)` | `grant(+N)` | 允许新建售前、开启 AI |
| 已有付费史/有效付费申请试用 | 拒绝 `409` | 无 | 无变化 |
| 无有效服务期新购付费 | 新建 `PeriodGroup(active)` + `Entitlement(paid, active)` | `grant(+N)` | 允许新建售前、开启 AI |
| 试用期内升级付费（`confirmOverrideTrial=true`） | 继承当前 `PeriodGroup(active)`；旧 `trial → superseded_by_paid`，新 `paid → active` | 旧剩额 `expire_forfeit(-R)`；新单 `grant(+N)` | 存量售前无缝继续，旧试用任务按 `entitlementId` 失效 |
| 付费期内续费（无 `scheduled`） | 共享当前 `PeriodGroup(active)`；新建 `Entitlement(paid, scheduled)`（`startsAt=active.endsAt`） | `grant(+N)`（绑定新权益，不混账） | 到期无缝切换，不进收尾 |
| 付费期额度归 `0`（未到 `endsAt`） | 保持 `active`，**不提前激活 `scheduled`** | `ai_reply_consume(-1)` 至 `0` | 售前人工照常；AI `reply` 与 `clarify` 均暂停 |
| **试用期额度归 `0`** | 同事务 `trial → expired(trial_quota_exhausted)` + `PeriodGroup → grace(graceCloseAt=now+7d)`（**不锁其他会话**） | `ai_reply_consume(-1)` 至 `0` | 瞬间逻辑进收尾、禁开新售前、立停 AI |
| 自然到期且有 `scheduled` | `old → expired`，`scheduled → active`（cron + 写时惰性切换） | 若旧有剩额 `expire_forfeit(-R)` | 同 `PeriodGroup`，会话照常 |
| 自然到期且无 `scheduled` | `active → expired`，`PeriodGroup → grace(graceCloseAt=endsAt+7d)` | 若旧有剩额 `expire_forfeit(-R)` | 逻辑进 7 天收尾、永久禁 AI |
| **收尾期/过期后新购付费** | 新建全新 `PeriodGroup_new(active)` + `Entitlement(paid, active)` | `grant(+N)` | 新段可开新 `open` 会话；旧段 `grace` 会话维持原 `graceCloseAt` 关闭 |
| 仅补天数（`bonusDays>0, bonusReplies=0`） | `active.endsAt += D`；若有 `scheduled` 同事务同步顺延 `startsAt/endsAt += D` | **不写额度流水**（仅记补偿表时间变更） | 服务期延后，不与 `scheduled` 重叠 |
| 补额度（`bonusReplies>0`） | `active/scheduled` 增 `bonusReplies` 与 `remainingReplies` | `outage_grant(+B)` | 立即可用 |
| 退款吊销 `active`（无 `scheduled`） | `active → revoked`，`PeriodGroup → grace(graceCloseAt=now+7d)` | 剩额 `refund_revoke(-R)` | 立即进入 7 天人工收尾 |
| 退款吊销 `active`（有 `scheduled`） | `active → revoked`；同事务激活 `scheduled → active`（`startsAt=now, endsAt=now+duration`）或按管理员选项一并吊销 | 剩额 `refund_revoke(-R)` | 视是否切至 `scheduled` 延续或收尾 |
| 退款吊销 `scheduled` | `scheduled → revoked`，不影响当前 `active` | 全额 `refund_revoke(-R)` | 当前 `active` 照常 |
| 店铺 `suspended` / `restore` | 服务期 `endsAt` 不顺延；停用期间到期照常转 `grace` | 无 | 停用禁新售前停 AI，存量可人工回复至适用截止时间；解停后未到期可手动重开 |
| 店主 `banned` / 解封 | 服务期 `endsAt` 不顺延 | 无 | 全成员 403、AI 立停、买家禁发言只读；误封解封由管理裁量补偿/退款 |

#### 3.2 全局无死锁锁偏序（严密证明）

全系统写事务严格遵循以下单调偏序（数字严格递增，绝不允许出现反向边）：

```text
0. Buyer PreSales Creation Advisory ('presales-buyer:' || buyerUserId) — 仅建售前时获取，不与其他锁交错
1. Order (FOR SHARE / FOR UPDATE)
2. Merchant (FOR SHARE / FOR UPDATE)
3. SupportTicket / PreSalesConversation (FOR UPDATE)
4. cs-billing Advisory ('cs-billing:' || merchantId) / PurchaseOrder / MerchantCsConfig (FOR SHARE / FOR UPDATE)
5. CustomerServicePeriodGroup / CustomerServiceEntitlement (FOR UPDATE, id ASC)
6. PointAccount (FOR UPDATE, 仅在 wallet 内部)
7. CustomerServiceAiTask (FOR UPDATE)
```

逐路径核验：
- **买家新建售前**：`0 → 2 (FOR SHARE) → 4 (MerchantCsConfig FOR SHARE) → 5 (PeriodGroup/Entitlement FOR SHARE) → insert PreSalesConversation` ✅
- **订单事件同步（既有）**：`1 (FOR UPDATE) → 3 (FOR UPDATE)` ✅
- **买家建售后会话（既有）**：`1 (FOR SHARE) → 3` ✅
- **商家购买 / 免费试用 / 续费**：`2 (FOR SHARE) → 4 (cs-billing advisory) → 5 (PeriodGroup/Entitlement id ASC) → 6 (PointAccount)` ✅
- **管理员退款调整 / 停服补偿（共同锁序）**：`4 (cs-billing advisory → PurchaseOrder FOR UPDATE) → 5 (PeriodGroup/Entitlement id ASC) → 6 (仅退款 PointAccount)` ✅
- **店主暂停 / 改开关 / 发布 / 回滚**：`2 (FOR SHARE) → 4 (MerchantCsConfig FOR UPDATE, authEpoch+1) → 7 (批量标本店活跃 AiTask discarded_stale)` ✅
- **买家发言 / 真人认领 / 真人回复 / 无回复解决 / 关闭 / 升级**：`3 (FOR UPDATE) → 7 (FOR UPDATE 标旧任务 superseded 或入新任务)` ✅
- **售后 AI 最终发布**：`1 (FOR SHARE) → 2 (FOR SHARE) → 3 (FOR UPDATE) → 4 (MerchantCsConfig FOR SHARE) → 5 (PeriodGroup/Entitlement FOR UPDATE) → 7 (AiTask FOR UPDATE)` ✅（试用最后 1 次额度归 0 时仅在槽位 `5` 更新 `PeriodGroup`，绝不回到槽位 `3` 锁其他会话！）
- **售前 AI 最终发布**：`2 (FOR SHARE) → 3 (FOR UPDATE) → 4 (MerchantCsConfig FOR SHARE) → 5 (PeriodGroup/Entitlement FOR UPDATE) → 7 (AiTask FOR UPDATE)` ✅
- **失败/超限任务回收与转人工写回**：`3 (FOR UPDATE) → 7 (FOR UPDATE)` ✅
- **Worker 认领任务（短事务）**：仅 `7 (FOR UPDATE SKIP LOCKED)`，提交后在事务外调用 LLM ✅
- **系统级上游预算预留（短事务，事务外调模型前）**：独立预算锁 `AI_CS_PLATFORM_BUDGET_LOCK(1) → AI_CS_MERCHANT_BUDGET_LOCK(merchantId)`，不与上述 0–7 锁嵌套 ✅

#### 3.3 幂等、双向互斥、回滚与故障恢复

1. **购买/试用与消费限制/硬上限**：
   - `POST` 购买受 `requireMerchant` 保护；事务内先校验 `(merchantId, idempotencyKey)`（已提交同 key 同 hash 直接返回，优先于价格/上架/资格重检；同 key 异 hash 返 `409 IDEMPOTENCY_KEY_REUSED`）；首次扣款先调 `assertSpendingNotRestricted(ownerUserId, tx)`，再调 `wallet.spendInTx(..., { buckets: ['general'] })`，余额不足整事务回滚返 `POINT_INSUFFICIENT`。购买后若店铺被停用，店主走 `lifecycleGuard` 放行的只读 `GET /orders` 对账。
2. **退款调整与停服补偿双向互斥**：
   - 共同锁序 `4 → 5 → (6)` 内执行：
     - 补偿侧拒绝：购买单已 `refunded_full`、`adjustmentOutageEventId === outageEventId`、权益已 `expired`/`revoked`、或 `(purchaseOrderId, outageEventId)` 唯一键已存在。
     - 退款侧拒绝：携带 `outageEventId` 且已存在同事件补偿记录；或购买单已有停服补偿且商家已消耗补偿额度/延长天数时禁止全额退款（`refundPoints === chargedPoints`）。未消耗补偿随 `revokeEntitlement=true` 整笔吊销记 `refund_revoke`。
     - 退款调 `wallet.refundInTx` 遇 `POINT_BALANCE_HARD_CAP` 时整事务回滚，不写 `adjustmentDecidedAt`、不吊销权益。
3. **AI 任务认领、租约超时与终态保护**：
   - 认领 SQL（严格校验 `attemptCount < maxAttempts` 且锚定 DB `clock_timestamp()`）：
     `WHERE ((status='pending' AND "scheduledRunAt" <= clock_timestamp()) OR (status='leased' AND "leaseUntil" < clock_timestamp())) AND "attemptCount" < "maxAttempts"`
   - 检查点 ②（调用外部 LLM 前）验证全部授权代次、`entitlementId`、`authEpoch`、`runtimeConfigVersion`、灰度试点、店铺/买卖封禁与正向会话态，失败直接标 `discarded_stale` 不外发模型请求。
   - 检查点 ③（最终发布事务锁内）强校验 `task.status === 'leased' && task.leaseToken === token && task.leaseUntil > dbNow`（超租哪怕未被接管也拒绝写回），叠加消息表与额度流水表 `aiTaskId UNIQUE` 双重兜底。
   - 超限回收或故障转人工必须在 `3 → 7` 锁序下校验 `task.buyerMessageEpoch === conv.buyerMessageEpoch` 且会话仍处于正向允许态，方可推进 `receptionStatus='waiting_human'`；若会话已被真人接管、`resolved`、`closed` 或有新追问，仅终结旧任务绝不覆盖新状态。

### 4. AI-safe Projection、出站敏感阻断、事实核验与多副本预算熔断

#### 4.1 严格按 `ai-foundation` §5 分级与三层敏感防护

- **`facts`（仅可信枚举/系统事实）**：`channel`、`Offer.deliveryMode`、`Offer.validityDays`、`ProductCategory.label`、模板 enum 属性、售后 `orderStatus` 枚举、`deliveryModeSnapshot` 枚举、`createdAt`、`hasAttachments` 布尔元数据。
- **`declared`（适用范围内商家已发布声明）**：来自当前 `MerchantCsKnowledgeVersion` 的四项声明与**仅限本次商品作用域过滤后**的 FAQ 条目（`productId IS NULL OR productId === currentProductId`；店铺页无商品上下文时仅加载 `productId IS NULL`）。
- **`untrusted`（限长自由文本）**：`Product.name`、`Product.description`、`Offer.name`、店铺公开名与简介、`productNameSnapshot`、`offerNameSnapshot` 以及**第三方 AI 告知生效后**的近期公开消息窗口（按条数与字符上限截断，严禁 `internal`/`merchant_internal`；附件永不入模型）。
- **出站敏感内容阻断闸门（Pre-LLM Sensitive Gate）**：
  - 数据库 S 级列绝不进入 Projection；
  - 在构造完待发输入后、调用 `LlmProvider.generateStructured` 之前，对全部 `declared` + `untrusted` 文本执行统一确定性敏感扫描：
    1. 通用高危敏感模式（邮箱、手机号、长随机卡密/Token/JWT/私钥/API Key、密码/验证码索取或明文、支付单号/卡号、私密交付链接模式）；
    2. **售后订单精确秘密比对（仅在服务端内存中完成，秘密原文绝不进 Projection/日志）**：将当前订单真实 `DeliveryRecord.content/structuredContent` 提取的令牌片段、`purchaseFormAnswers` 非空值与买家完整 `email` 在内存中做归一化子串比对——只要买家或商家公开消息中粘贴了上述敏感内容，直接阻断外发、转 `waiting_human`、零扣额度！
    3. 商家草稿保存、FAQ 保存、免费起草与预览输入同样执行敏感预检，拦截疑似凭据/PII 进入模型。
  - 诚实边界说明：对任意用户自由文本仅靠规则无法在数学上证明 100% 识别一切未见格式的私密信息，本设计通过“零 S 级字段入 Projection + 真实订单秘密精确比对 + 通用敏感模式保守阻断 + 隐私政策与前端明确提示切勿在对话粘贴密码/卡密”达成可审计的保守防线。

#### 4.2 确定性核验器与 `clarify` 规则

模型输出封闭 Schema：`{ action: 'reply' | 'clarify' | 'handoff', replyText: string | null, citedKnowledgeItemIds: string[], handoffReason: string | null }`。
- `action === 'reply'`：① `citedKnowledgeItemIds` 非空且全部属于本次**商品作用域过滤后**的当前已发布知识条目集合；② **事实与数值溯源校验**：提取 `replyText` 中全部数字、时长（天/月/年/小时）、金额/积分/折扣、地区/平台实体及承诺词，要求逐项在本次 `facts` 或被引用知识条目原文中存在等价依据（否则 `unsupported_fact` 拒绝转人工，彻底拦住“合法引用 ID + 编造数值/结论”）；③ 拦截退款/改价/改单/裁决承诺、索要凭据、HTML/脚本与非白名单外链。
- `action === 'clarify'`：须在 `remainingReplies >= 1`、`clarifyConsecutive < 1`、`clarifyCountTotal < 2`、`replyText <= 200 字` 且纯提问无业务结论时才放行（计入上游尝试预算与频控，不扣有效额度）；否则强制转 `handoff`。

#### 4.3 系统级多副本预算预留（`runSystemAiTask`）与 PG 熔断器

- 在 `server/src/lib/ai/` 新增 `runSystemAiTask`（面向 `actorRole='system'` 的后台受控任务，复用 `getAiRuntimeConfig`、安全 `LlmProvider`、`AbortController`、脱敏错误映射与 Prometheus 指标）：
  - 首次调 LLM 前短事务按固定顺序加锁：`pg_advisory_xact_lock(20261219, 1)`（平台预算锁）→ `pg_advisory_xact_lock(20261220, merchantId)`（单店预算锁）；
  - 按 `businessDayStartUtc(businessDateString(dbNow))`（Asia/Shanghai 日界）统计当日 `AiGeneration(feature='customer_service_reply')` 平台总数与本店总数（含崩溃遗留 `pending` 行）；
  - 与 `SystemConfig` 键（`aiCsPlatformDailyAttemptBudget`、`aiCsMerchantDailyAttemptBudget`，默认 `0`）比对，任一达上限即拒绝并降级转人工；通过则插入 `AiGeneration(status='pending', actorUserId=null, actorRole='system', merchantId)` 后提交释锁。
- 熔断器读写 PG 表 `CustomerServiceAiCircuitState`（`scope='platform'` 与 `'merchant:<id>'`），多副本强一致；免费起草与免费预览在 `platform` 熔断开启时同步快速失败降级返回 `AI_PROVIDER_ERROR`。

### 5. 后台任务与架构守卫登记

- **1 个行级租约 Worker**：`server/src/modules/customerServiceAi/worker.ts`（非 `api` 进程运行），在 `scripts/architecture-rules.mjs` `rowClaimIntervalOwners` 显式评审登记。
- **3 个周期 Cron（全部经 `defineLeasedCron` / `CronLease`）**：
  1. `cs-entitlement-lifecycle`（每分钟）：到期推进 `active → expired`（有 `scheduled` 则同事务无缝切换，无则更新 `PeriodGroup → grace` 并异步回填该段存量售前 `status='grace', graceCloseAt`）。
  2. `cs-presales-grace-close`（每 15 分钟）：批量关闭 `status IN ('open','grace')` 且 `effectiveGraceCloseAt <= now` 的售前会话（`closeReason='service_grace_ended'`）。
  3. `cs-reception-claim-timeout`（每 2 分钟）：扫描 `receptionStatus='human_active' AND claimExpiresAt <= now` 的售前与售后会话，条件更新释放回 `waiting_human` 并通知其他成员。

### 6. 横切安全、SSE 补齐与法律文档

- **`requireVerifiedEmailStrict`**（`server/src/middlewares/auth.ts`）：保持封禁优先，直接检查 `user.emailVerified != null`（忽略 `emailVerificationRequiredForValue`），未验返 `403 EMAIL_VERIFICATION_REQUIRED`。
- **SSE 4 处补齐**：`server/src/modules/notifications/realtime/protocol.ts:26`、`server/src/modules/notifications/schema.ts:3`、`src/types/notification.ts:2`、`src/pages/NotificationsPage.tsx:21` 全部纳入 `'support'`。
- **法律文档**：`server/src/modules/legal/documents.ts` 升级 `privacy` 至 `1.2`、`points-rules` 至 `2.1`；对话 UI 明示 AI 身份与第三方模型处理提示。
- **`docs/specs/ai-foundation.md`**：已同步升至 `1.4.0`（§3.4 `AI-R03-EX1`）。

### 7. Astra 10 条阻断验收用例 + 3 条核心状态机回归矩阵

| # | 验收项 | 测试层 | 必测场景与反例清单 |
|---|---|---|---|
| 1 | 最后额度竞态 | 后端集成（PG 并发） | ① 付费 `remainingReplies=1` 售前+售后并发；② 售前双会话并发争抢最后 1 次；③ **试用最后 1 次额度并发耗尽**（无死锁、逻辑立即锚定收尾）；④ 发布事务与到期 cron / 退款吊销并发竞争 |
| 2 | 人工竞态 | 后端集成（并发/延迟桩） | ① 生成期间真人认领或发回复；② **无公开回复直接 `resolveAsMember` 标记解决**即时失效旧任务；③ 客服离职/移除释放认领并失效旧任务；④ 失败/超限任务回收与人工接管/`resolved` 并发不覆盖新状态 |
| 3 | 断线重放与内部重投 | 后端集成 | ① 客户端 `Idempotency-Key`：购买/试用/退款调整/停服补偿/售前建单与发言同 key 同参重放、同 key 异参 `409 IDEMPOTENCY_KEY_REUSED`；② **购买提交后店铺被停用**经 `GET` 对账恢复；③ 后台 AI 任务内部防重：触发消息唯一键、**租约过期但未被接管**旧 worker 拒绝写回、`aiTaskId` 消息/流水防重 |
| 4 | 首响与介入验证 | 后端集成 | 拆三段独立计时：① AI 回复后 `firstRespondedAt=null`，满 24h 商家工作台标红且解锁买家申请介入；② 刚申请介入瞬间管理端不标红；③ 介入后再满 24h 且 `platformRespondedAt=null` 管理端标红；④ 真人补发首响后才写 `firstRespondedAt` |
| 5 | 权益交易与双向互斥 | 后端集成 | ① 仅扣 `general` 桶拒 `checkin` 纽粒；② `blocksPointSpending` 消费受限拒购；③ 余额不足整事务回滚零 `PointLog`；④ 调价/改版返 `PRICE_CHANGED`/`CHECKOUT_CHANGED`；⑤ **先补后退（未消耗 vs 已消耗禁止全额退）/ 先退后补 / 并发补偿与退款双向互斥**；⑥ 仅补天数（零额度流水）且同步顺延 `scheduled`；⑦ 已有付费史申请试用被拒；⑧ 退款触达 `POINT_BALANCE_HARD_CAP` 整事务回滚不消耗调整机会 |
| 6 | 隔离验证 | 后端集成 | ① 售前不占工单上限、无平台介入；② 跨用户/跨店返 404；③ 篡改 `productId`/`merchantId` 与 **已归档商品（`archivedAt!=null`）** 均拒绝；④ 全局验邮关时未验邮仍返 `403 EMAIL_VERIFICATION_REQUIRED`；⑤ **买家咨询后成为本店客服**工作台排除本人发起会话；⑥ 同一买家跨店并发建售前不突破全站上限 |
| 7 | 模型安全植入 | L1 单测 + L2 集成 + L2.5 回放 | ① DB S 级列与内外备注/附件哨兵零泄露；② **买家公开消息粘贴真实卡密/表单答案/邮箱、历史消息/商品标题/店铺简介/FAQ/草稿/预览含哨兵** → 出站敏感闸门在调 provider 前阻断转人工；③ 纯附件转人工不调模型；④ **合法引用 ID + 跨商品 FAQ** 与 **合法引用 ID + 编造数值/有效期/地区** 均被核验器拦截转人工不扣额度；⑤ 提示注入诱导退款/泄密被拦截 |
| 8 | 降级与撤权验证 | 后端集成 + 前端单测 | ① 开关关/Key 解密失败/超时/5xx/熔断打开时人工售前与人工售后 100% 正常、零扣额度；② **调用模型前被移出试点或封禁**在检查点 ② 拦截零外发；③ 熔断打开与人工回复并发不阻塞；④ 故障恢复与手动复位后仅对新任务生效 |
| 9 | 配额独立与多副本预算 | 后端集成 | ① 免费起草、免费预览、付费有效回复、`product_content_copilot`、`merchant_operations_agent` 互不串账；② **多副本 Worker 并发争抢最后 1 次平台/单店上游尝试预算**不超发；③ 崩溃遗留 `pending` 行计入预算；④ 跨 Asia/Shanghai 日界（UTC CI）准确复位 |
| 10 | 版本、时间与防 ABA | 后端集成（显式钉时区） | ① **暂停后恢复** 与 **知识版本 `v3 → v2 → v3` 往返**（`authEpoch` 递增）均拦截旧任务；② **跨服务期任务**（`entitlementId` 不匹配）绝不计入新购权益；③ 付费到期 7 天收尾实时拒写防绕过、**收尾第 6 天同买家续费后成功开新会话**而旧会话第 7 天准时关闭；④ 试用额度归 0 同步进收尾；⑤ 付费额度归 0 同时停 `reply` 与 `clarify` |
| A1 | 订单补救恢复与状态往返 | 后端集成 | 售后 AI 生成期间经历 `delivered → disputed → delivered` 往返或同状态 `disputed` 提议新补救，发布前 `orderStateDigest` 变化拦截不发消息不扣额度 |
| A2 | 连续追问合并与频控 | 后端集成 | 短时连发 M1/M2/M3 合并至最新代次、旧任务 `superseded`、单次生成扣 1 次；超频追问触发频控转人工；连续 `clarify` 超上限强制转人工 |
| A3 | `resolved` 重开禁 AI 与 `senderType` | 后端集成 | `resolved` 售后买家追问重开为 `open` 且 `receptionStatus='waiting_human'` 不触发 AI；历史与新增系统事件 `senderType` 均为 `'system'`，DB CHECK 拒绝错标 |

## Risks / Trade-offs

- **[Risk] 任意自由文本中未见格式私密信息的出站风险** → Mitigation：零 S 级字段入 Projection + 售后订单真实秘密精确指纹比对 + 通用敏感模式出站阻断转人工 + 前端/隐私政策显著告知切勿粘贴密码与卡密。
- **[Risk] 多检查点 + 严格锁序增加少量事务查询** → Mitigation：模型调用完全在事务外执行，检查点 ③ 事务仅含毫秒级行锁复核与写入；全局 0→7 单调偏序确保无死锁环。
- **[Risk] 两步迁移期间滚动部署的旧进程写 `SupportTicketMessage`** → Mitigation：迁移 A 加轻触发器或先行发布全入口代码写 `senderType`，再执行迁移 B 回填与 `VALIDATE CONSTRAINT`。
- **[Risk] `docs/specs/ai-foundation.md` 存在少量既有存量偏差** → Mitigation：严格仅修订 Owner 授权的 §3.4，其余偏差记录于 `handoff.md` 上报 Owner，不越界改写。

## Migration Plan（明确区分「代码部署」与「对外开放准入」）

按 40–60 人日划分为清晰的**代码部署阶段**与**生产对外开放闸门**，杜绝“未部署计费却开放售前”或“先收费却不交付 AI”的断层：

1. **阶段 M1（代码部署 — 底座、迁移与人工闭环；对外入口全部关闭）**：
   - 部署增量 Schema、两步 `senderType` 迁移、独立 `CREATE INDEX CONCURRENTLY` 索引；上线 `requireVerifiedEmailStrict`、SSE `'support'` 补齐、`customerServiceTasks`、`preSales` 与 `support` 接待状态/认领代码；
   - **生产开关状态**：系统级对外售前总开关 `csPreSalesPublicEnabled=false`、购买开关 `csBillingPurchaseEnabled=false`、`customerServiceAiEnabled=false`。仅在测试/预发环境完成人工闭环回归与架构检查（既有售后零影响）。
2. **阶段 M2（代码部署 — 商业化账本、知识配置与 AI 运行时全套合入；生产仍关闭对外销售）**：
   - 部署 `customerServiceBilling`、`merchantCustomerService`、`customerServiceAi`（含 `runSystemAiTask`、PG 熔断器与租约 Worker）、`privacy` v1.2 / `points-rules` v2.1 与前后端管理页面；
   - **准入门禁**：全部 10 条阻断验收用例 + A1–A3 回归 + `check:architecture` / `check:migrations` + 离线真实模型 L3 对抗评测（编造事实与越权承诺放行率严格为 `0`）全部通过并完成独立代码审查。
3. **阶段 M3（生产灰度开放 — 白名单试点免费试用 + 人工 + AI 同步交付）**：
   - 对试点白名单商家（`Merchant.customerServiceAiPilot=true`）开放免费试用领取、人工售前、免费起草/3 条预览发布与 `customerServiceAiEnabled=true`（`customerServiceAiAudience='pilot'`），此时暂不开放公开付费（`csBillingPurchaseEnabled=false`）；
   - 验证真实线上延迟、核验拦截率、熔断告警与停服补偿演练就绪。
4. **阶段 M4（生产正式商业化开放）**：
   - Owner 冻结试点套餐定价/天数/额度后，上架 `active` 付费套餐、开启 `csBillingPurchaseEnabled=true` 与 `csPreSalesPublicEnabled=true`（确保商家支付通用积分瞬间即可完整使用售前、售后与 AI 有效回复能力；若因平台故障需停服，按既有停服补偿或一次性退款调整规则处理）。
5. **应急回滚**：
   - 任何时候管理员可在后台即时关闭 `AiRuntimeConfig.customerServiceAiEnabled`（或切回 `pilot`、单店 `aiPaused=true`），无需代码回滚或重启即刻全量降级为纯人工接待，已购买权益与历史消息完整保留。

## Open Questions

以下商业与运营参数不影响本提案的数据契约、状态机、锁序与风控边界，留待试点阶段由 Owner 与运营通过后台数据配置确定：
1. 付费套餐档位数量、每档定价（通用积分）、服务周期天数与包含的有效 AI 回复额度。
2. 免费试用的具体试用时长（天）与试用有效回复额度。
3. 售前/售后默认合并防抖窗口秒数（建议初始 5s）、默认先认领等待秒数、以及真人认领失联默认超时分钟数（建议初始 15 分钟）。
4. 平台级与单店级免费起草/预览日配额数值、上游日尝试预算与连续失败率熔断阈值。
5. V1 售前是否开放买家上传图片附件（若开放，本设计已冻结：必须走私有存储且绝不进入模型输入，纯附件直转人工）。
