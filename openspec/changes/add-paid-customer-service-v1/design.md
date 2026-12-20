# Design

## Context

本设计基于 `origin/develop@19b3e529` 核查结果并吸收 Round 1（17 项）与 Round 2（11 项）独立审查全部修订，承接 [`proposal.md`](proposal.md) 的业务目标与范围。代码基线关键事实：

- **售后订单会话（`support` + `orderConversations`）**：商家订单会话为 `SupportTicket(channel='merchant')`，挂于 `/api/merchant-support`（`resolveMerchantMember` 实时读取 `Merchant` 与 `MerchantStaff` 并调用 `merchantCapabilities`）。`SupportTicketMessage` 原 `@@unique([authorUserId, requestKey])` 在 `authorUserId=NULL` 时不防重；既有 `support/core.ts` 与 `orderConversations/events.ts` 写系统事件仅填 `authorRole='system'`、`kind='event'`；商家侧查询（`merchantTickets.ts:29-32`）已排除本人发起会话；商家端（`merchantTickets.ts:46`）按 `!firstRespondedAt && firstResponseDueAt < now` 标红，管理端（`adminTickets.ts:30-35`）按 `!platformRespondedAt && escalatedAt + 24h < now` 标红。
- **订单事件同步与补救恢复**：`orders/fulfillment.ts:250` 仅对 `disputed | refunded | closed` 调用 `orderConversations/events.ts`；`orders/disputes.ts:85-129` 的补救提议与接受补救恢复（`delivered`/`processing`）不更新 `SupportTicket.version`。`schema.prisma:1217-1252` 确认 `Order` 具备 9 个决策列，`OrderStatusEvent` 具备单调递增 `id`。
- **通用积分扣退与消费限制**：`wallet` 是真实余额、`PointLot`、`WalletOperation`、`PointLog` 唯一写入者；调用方须先显式执行 `assertSpendingNotRestricted(userId, tx)`（`promotions/points.ts:73-80`），再调 `spendInTx(..., { buckets: ['general'] })`（不足抛 `400 POINT_INSUFFICIENT`）与 `refundInTx`（触硬上限抛 `POINT_BALANCE_HARD_CAP`），`PointLog.orderId` 恒为 `NULL`。
- **平台配置锁与账号治理锁（基线已核实）**：
  - `admin/aiSettings.ts:67` 修改 `AiRuntimeConfig(id=1)` 时获取排他事务锁 `pg_advisory_xact_lock(20261008, 1)`；新增三态开放模式（`csPreSalesMode`/`csTrialMode`/`csPaidPurchaseMode`，于 `SystemConfig.value` 按 `0=off, 1=pilot, 2=all` 整数持久化，领域层转换且缺失/非法值按 `off` 处理）禁止走无锁通用 `PUT /api/admin/config/:key`（`admin/routes.ts:109` 与通用更新服务 `admin/service.ts` `updateSystemConfig` 须显式拒绝这三个受保护键），须经专用管理接口共同获取 `pg_advisory_xact_lock(20261008, 1)`；
  - `accountGovernance/service.ts:30,76`（`createBan`/`releaseBan`）、`merchantGovernance/lifecycle.ts`（`decideMerchant`）与 `support/merchantMembers.ts:179` 均获取排他事务锁 `lockUserRefreshSessionMutations` = `pg_advisory_xact_lock(20260727, userId)`。
  - 这两个既有排他锁可直接与购买/试用/新建售前及 AI 发布事务的**共享锁**（`pg_advisory_xact_lock_shared`）构成零吞吐损耗的线性串行化协议。
- **商品可见性与商家生命周期守卫**：登录用户可见商品要求 `status='active'` 且 `archivedAt IS NULL`（`lib/productCatalog/visibility.ts:130-135`）；`/api/merchant/*` 写路由经 `requireMerchant`（`auth.ts:294-310`）拦截非 `active` 商家，只读白名单由 `merchant/lifecycleGuard.ts` 控制。
- **两处实查基线差异**：`middlewares/auth.ts:254-292` 的 `requireVerifiedEmail` 受 `emailVerificationRequiredForValue`（默认 `0`）控制；`notifications/realtime/protocol.ts:26` 等 4 处白名单缺失 `'support'`。
- **架构守卫（`scripts/architecture-rules.mjs`）**：强制 `wallet` 唯一写入、禁止扩大 `AG-05` 模块环、轮询须走 `lib/leasedCron` 或在 `rowClaimIntervalOwners` 评审登记、日界走 `lib/businessTime`、管理路由全部登记 `adminAuthorization/routesPolicy.ts`。

## Goals / Non-Goals

**Goals:**
- 提供无循环依赖、全局单调偏序无死锁、资金账本严格守恒且跨单隔离、撤权线性串行化的 V1 付费售前与售后客服架构。
- 彻底关闭全额退款留权益、跨购买单误吊销、平台/账号撤权竞态、超限过期任务死锁、自然到期漂移、否定反转/数值错配、老会话未告知外发与 M3/M4 开关错配风险。
- 完整定义接待状态与计时转移表，确保实现零歧义。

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
  - 商家售前工作台：`/api/merchant-support/pre-sales/*`（`authenticate → requireActiveUser → requireVerifiedEmail → resolveMerchantMember`；全部查询排除 `buyerUserId = member.userId`）。
  - 商家付费购买、账单与知识配置：`/api/merchant/customer-service/*`（写操作经 `requireMerchant` 仅限 `active` 店主；只读 `GET /orders*` 与 `GET /entitlements*` 加入 `merchant/lifecycleGuard.ts` 白名单，允许 `suspended` 店主对账）。
  - 管理员接口：`/api/admin/customer-service/*`（`authenticate → requireActiveUser → requireAdmin → requireAdminMfa`），在 `adminAuthorization/routesPolicy.ts` 显式映射 `customer_service.read`、`customer_service.manage`、`customer_service.billing.adjust`。

### 2. 数据模型、关键约束与迁移策略

#### 2.1 账本与连续服务段域（`customerServiceBilling`）

- **`CustomerServicePlan`**：`id`, `code` (UNIQUE, immutable), `label`, `planType` (`trial | paid`), `durationDays` (`> 0`), `includedReplies` (`> 0`), `pricePoints` (`trial=0`, `paid>0`), `version` (`@default(1)`), `status` (`active | inactive`), `sortOrder`, `createdByUserId`, `updatedByUserId`, `createdAt`, `updatedAt`。
- **`CustomerServicePeriodGroup`**（连续服务段不可变收尾锚点）：
  - `id`, `merchantId`, `status` (`active | grace | closed`), `serviceEndedAt?`, `graceCloseAt?`, `createdAt`, `updatedAt`。
  - 部分唯一索引：`CustomerServicePeriodGroup_one_active_per_merchant`: `UNIQUE ("merchantId") WHERE status = 'active'`。
  - **收尾锚点唯一确定公式**：
    - 自然到期无衔接 `scheduled`：`serviceEndedAt = entitlement.endsAt`（**固定原 `endsAt`，绝不用晚到的 `dbNow`**），`graceCloseAt = entitlement.endsAt + 7d`；若执行时已 `dbNow >= graceCloseAt` 直接推进为 `closed`。
    - 试用额度归 `0` 或当前 `active` 被退款吊销（且无 `scheduled`）：`serviceEndedAt = dbNow`，`graceCloseAt = dbNow + 7d`。
  - **逻辑有效状态优先**：在 cron 尚未回填 `PreSalesConversation` 行前，所有准入、全站 `open` 上限、写校验与 AI 检查点一律按 `PeriodGroup` 与当前 `Entitlement` 实时计算逻辑状态（`isLogicallyGrace` / `effectiveGraceCloseAt`）。
- **`CustomerServicePurchaseOrder`**：
  - `id`, `orderNo` (UNIQUE, `businessNumber('MNCS')`), `merchantId`, `buyerUserId`, `planId`, `planCodeSnapshot`, `planTypeSnapshot` (`trial | paid`), `planVersionSnapshot`, `durationDaysSnapshot`, `includedRepliesSnapshot`, `pricePointsSnapshot`, `status` (`completed | refunded_partial | refunded_full`), `idempotencyKey`, `requestPayloadHash` (`Char(64)`), `chargePointLogId?` (UNIQUE, FK RESTRICT), `chargedPoints`, `refundedPoints` (`@default(0)`), `refundPointLogId?` (UNIQUE, FK RESTRICT), `adjustmentDecidedAt?`, `adjustmentByUserId?`, `adjustmentReasonCategory?` (`outage_refund | merchant_cancel | billing_error | goodwill_partial | no_refund`), `adjustmentReason?`, `adjustmentOutageEventId?`, `adjustmentRevokedEntitlement?` (`Boolean?`), `adjustmentIdempotencyKey?`, `adjustmentPayloadHash?`, `createdAt`, `updatedAt`。
  - 约束：`@@unique([merchantId, idempotencyKey])`；部分唯一索引 `one_trial_per_merchant` (`WHERE "planTypeSnapshot" = 'trial'`)；CHECK：`chargedPoints >= 0 AND refundedPoints >= 0 AND refundedPoints <= chargedPoints`；`(chargePointLogId IS NOT NULL) = (chargedPoints > 0)`；`(refundPointLogId IS NOT NULL) = (refundedPoints > 0)`；`(adjustmentReasonCategory = 'outage_refund') = (adjustmentOutageEventId IS NOT NULL)`；`refundedPoints = chargedPoints AND chargedPoints > 0 => adjustmentRevokedEntitlement = true`。
- **`CustomerServiceEntitlement`**：
  - `id`, `merchantId`, `periodGroupId`, `purchaseOrderId` (UNIQUE, FK RESTRICT), `planType` (`trial | paid`), `status` (`scheduled | active | expired | superseded_by_paid | revoked`), `startsAt`, `originalEndsAt`（首次激活或排期时的原未补偿到期日，用于判定延长天数是否已使用）, `endsAt`, `endedAt?`, `endReason?` (`expired_natural | trial_quota_exhausted | superseded_by_paid | admin_revoked`), `includedReplies`, `bonusReplies` (`@default(0)`), `usedReplies` (`@default(0)`), `revokedReplies` (`@default(0)`), `forfeitedReplies` (`@default(0)`), `remainingReplies`, `version` (`@default(0)`), `createdAt`, `updatedAt`。
  - 部分唯一索引：`one_active_per_merchant` (`WHERE status='active'`)、`one_scheduled_per_merchant` (`WHERE status='scheduled'`)。
  - 守恒 CHECK：`remainingReplies >= 0`、各项非负、`remainingReplies = includedReplies + bonusReplies - usedReplies - revokedReplies - forfeitedReplies`、`endsAt >= originalEndsAt > startsAt`。
  - 消耗顺序（FIFO）：先基础额度后补偿额度 → `usedBonusReplies = max(0, usedReplies - includedReplies)`；延长天数已使用判定：`bonusDaysUsed = (endsAt > originalEndsAt) && (dbNow > originalEndsAt)`。
- **`CustomerServiceQuotaLedger`**：
  - `id`, `merchantId`, `entitlementId`, `kind` (`grant | ai_reply_consume | outage_grant | refund_revoke | expire_forfeit`), `delta` (`CHECK delta <> 0`), `remainingAfter` (`>= 0`), `aiTaskId?` (**UNIQUE**), `compensationId?` (UNIQUE nullable), `channel?`, `conversationRef?`, `createdAt` (`Timestamptz(3)`)。
- **`CustomerServiceOutageCompensation`**：
  - `id`, `merchantId`, `purchaseOrderId`, `entitlementId`, `outageEventId`, `bonusDays` (`>= 0`), `bonusReplies` (`>= 0`), `previousEndsAt`, `newEndsAt`, `scheduledPreviousStartsAt?`, `scheduledNewStartsAt?`, `reason`, `adminUserId`, `idempotencyKey`, `requestPayloadHash` (`Char(64)`), `createdAt`。
  - 双重唯一约束：`@@unique([purchaseOrderId, idempotencyKey])`（同 key 重放与同 key 异参 409）+ `@@unique([purchaseOrderId, outageEventId])`（不同 key 同事件 409）；`CHECK (bonusDays > 0 OR bonusReplies > 0)`。

#### 2.2 配置与知识版本域（`merchantCustomerService`）

- **`MerchantCsConfig`**（`merchantId` PK）：`preSalesEnabled`、`preSalesAiEnabled`、`afterSalesAiEnabled`、`aiPaused`、`aiGraceDelaySec`、`activeKnowledgeVersionId?`、单调递增 **`authEpoch Int @default(1)`**；四项草稿字段（第 ① 项含选填纯文本营业时间说明 `serviceHoursText String?`，不做实时在线心跳）+ `draftFaqItems` (JsonB，每条含 `itemKey`、问题、`approvedAnswer` 预批准标准答复、`productId?` 及可选结构化 `assertions`（主体/极性/数值限定）)、`draftHash`、`draftUpdatedAt`、`updatedByUserId`。
- **`MerchantCsKnowledgeVersion`**（不可变）：`id`, `merchantId`, `versionNo`, `snapshotHash`, 四项快照（含 `serviceHoursTextSnapshot?`）+ `faqItemsSnapshot`（含不可变 `itemId`、`productId?`、`approvedAnswer`、`assertions`）, `publishedByUserId`, `publishedAt`, `previewPassId`, `legalConsentVersion`。`@@unique([merchantId, versionNo])`。
- **`MerchantCsPreviewPass`**（零未发布正文）：`id`, `merchantId`, `draftHash`, `promptVersion`, `validatorVersion`, `previewSuiteVersion`, `caseResults`（仅 3 类结论码与时间戳）, `allPassed`, `confirmedByUserId?`, `confirmedAt?`, `createdAt`。

#### 2.3 售前会话域（`preSales`）与售后扩展（`support` + `orderConversations`）

- **`PreSalesConversation`**：`id`, `conversationNo` (`MNPS`), `merchantId`, `buyerUserId`, `servicePeriodGroupId`, `sourceType` (`shop | product`), `initialProductId?`（建单时不可变冻结初始商品来源，永不覆盖）, `sourceProductId?`（当前有效咨询商品，随切换卡更新）, `status` (`open | grace | closed`), `closeReason?`, `closedAt?`, `graceCloseAt?`, `receptionStatus` (`unclaimed | ai_replied | waiting_human | human_active`), `claimedByUserId?`, `claimedAt?`, `claimExpiresAt?`, `latestBuyerMessageId?`, `buyerMessageEpoch`, `clarifyCountTotal`, `clarifyConsecutive`, `lastActivityAt`, `requestKey`, `requestHash` (`Char(64)`), `version`, `createdAt`, `updatedAt`。
  - 关键唯一约束：`@@unique([buyerUserId, requestKey])`（同买家跨服务段建单防重兜底）；部分唯一索引 `PreSalesConversation_one_open_per_buyer_merchant_group`: `UNIQUE ("buyerUserId", "merchantId", "servicePeriodGroupId") WHERE status = 'open'`。
- **`PreSalesMessage`**：`id`, `conversationId`, `authorUserId?`, `authorRole` (`buyer | merchant | system`), `senderType` (`human | ai | system`), `kind` (`message | event | product_card`), `body`, `eventCode?`, `contextProductIdSnapshot?`（服务端派生并写入每条 `kind='message'` 与 `kind='product_card'` 行，不可变保存写入当下有效 `sourceProductId`；店铺通用为 `NULL`）, **`aiDisclosureVersion String?`**, `aiTaskId?` (**UNIQUE**), `knowledgeVersionId?`, `citedKnowledgeItemIds`, `aiGenerationId?`, `requestKey?`, `requestHash?` (`Char(64)`), `createdAt`（V1 售前固定纯文本，入口拒绝一切图片/文件附件上传）。
  - 关键唯一约束与**四分支互斥枚举 CHECK**：部分唯一索引 `PreSalesMessage_author_request_key`（`UNIQUE ("authorUserId", "requestKey") WHERE "authorUserId" IS NOT NULL AND "requestKey" IS NOT NULL`）+ `aiTaskId` UNIQUE；单条四分支互斥 CHECK 保证每行严格命中其一：① 系统事件 `kind='event' AND senderType='system' AND authorRole='system' AND authorUserId IS NULL AND aiTaskId IS NULL`；② 普通人工消息 `kind='message' AND senderType='human' AND authorRole IN ('buyer','merchant') AND authorUserId IS NOT NULL AND aiTaskId IS NULL`；③ 商品上下文切换卡 `kind='product_card' AND senderType='human' AND authorRole='buyer' AND authorUserId IS NOT NULL AND aiTaskId IS NULL AND contextProductIdSnapshot IS NOT NULL`；④ AI 公开回复 `kind='message' AND senderType='ai' AND authorRole='merchant' AND authorUserId IS NULL AND aiTaskId IS NOT NULL`（四分支两两互不相交，合法 `product_card` 可正常插入，所有非法组合均被 DB 拒绝）。
- **`PreSalesContextSwitchReceipt`**（商品上下文切换独立幂等回执，覆盖实际切换与同商品无操作两类成功结果）：`id`, `buyerUserId`, `conversationId`, `requestKey`, `requestHash` (`Char(64)`), `outcome` (`switched | unchanged`), `messageId?`（`switched` 时非空、`unchanged` 时为空）, `createdAt`；约束 `@@unique([buyerUserId, requestKey])` 与 CHECK `(outcome = 'switched' AND "messageId" IS NOT NULL) OR (outcome = 'unchanged' AND "messageId" IS NULL)`。
- **`ConversationReadState`**（参与者级会话阅读游标，支持多端单调前进与跨成员未读隔离）：
  - `id`, `principalUserId`, `participantRole` (`buyer | merchant | admin`), `conversationType` (`pre_sales | support`), `conversationId`, `lastReadMessageId` (`Int @default(0)`), `lastReadAt` (`Timestamptz(3)`), `updatedAt`。
  - 约束与索引：`@@unique([principalUserId, participantRole, conversationType, conversationId])`；索引 `[principalUserId, participantRole, conversationType]`、`[conversationType, conversationId]`；CHECK：`participantRole IN ('buyer','merchant','admin')`、`conversationType IN ('pre_sales','support')`、`lastReadMessageId >= 0`。
  - 写入与分通道未读口径：标记已读接口（`POST /api/pre-sales/:conversationNo/read`、`POST /api/support/tickets/:ticketNo/read`、`POST /api/merchant-support/pre-sales/:conversationNo/read`、`POST /api/merchant-support/tickets/:ticketNo/read`、`POST /api/admin/support-tickets/:ticketNo/read`——须在 `adminAuthorization/routesPolicy.ts:104` 通用写匹配前增加精确例外映射为 `support.read`）先核验实时所有权/在职成员/管理员权限（非本人/跨店 404，商家侧排除 `buyerUserId=member.userId`），将入参 `lastReadMessageId` 钳位至本会话该角色可见最大消息 ID 后执行原子 `INSERT ... ON CONFLICT DO UPDATE SET "lastReadMessageId" = GREATEST(..., EXCLUDED."lastReadMessageId")`。未读统计严守 `AG-01`（按会话 ID 集合的 `groupBy` / 参数化 `GROUP BY`，禁用过滤 `_count`），仅计 `kind='message'` 且 `id > COALESCE(lastReadMessageId, 0)`，并按表持久化字段分别定义：
    - **售前（`PreSalesMessage`，无 `visibility` 列，持久化 `authorRole ∈ {'buyer','merchant','system'}`）**：买家计 `authorRole='merchant'`（含真人与 AI 回复）；商家成员计 `authorRole='buyer'`。
    - **售后与平台工单（`SupportTicketMessage`，含 `visibility`，持久化 `authorRole ∈ {'user','merchant','admin','system'}`）**：发起人/买家（含 `requesterRole='merchant'` 提交平台工单）计 `visibility='public' AND authorRole <> 'system' AND authorUserId IS DISTINCT FROM principalUserId`（排除本人含商家发起人消息，保留 `authorUserId=NULL` 的 AI 公开回复，严格排除全部内部备注）；商家成员（仅 `channel='merchant'` 且排除 `requesterUserId=principalUserId`）计 `(visibility='public' AND authorRole IN ('user','admin')) OR (visibility='merchant_internal' AND authorUserId IS DISTINCT FROM principalUserId)`（用真实持久化角色 `'admin'` 捕获平台介入公开回复，绝不泄露平台 `internal` 备注）；管理员（仅授权可见工单）计 `authorRole IN ('user','merchant')`。提供全站汇总 `GET /api/support/unread-summary` 与商家汇总 `GET /api/merchant-support/unread-summary`。
- **`SupportTicket` 新增列**：`receptionStatus`、`claimedByUserId?`、`claimedAt?`、`claimExpiresAt?`、`latestBuyerMessageId?`、`buyerMessageEpoch`、`clarifyCountTotal`、`clarifyConsecutive`；索引 `[channel, receptionStatus, claimExpiresAt]`。
- **`SupportTicketMessage` 新增列与两步兼容迁移**：新增 `senderType`、`aiDisclosureVersion String?`、`aiTaskId Int? @unique`、`knowledgeVersionId?`、`citedKnowledgeItemIds`、`aiGenerationId?`。
  - 迁移 A（新增列 + 轻 `BEFORE INSERT` 纠正触发器保护滚动部署窗口）+ 同步全仓改造 `support/core.ts`、`orderConversations/events.ts` 及所有系统事件写入口显式传 `senderType='system'`；
  - 迁移 B（全量新代码就位后）：回填历史系统事件为 `'system'` 并 `NOT VALID → VALIDATE` 施加 `senderType` 一致性 CHECK。

#### 2.4 AI 任务、系统元数据与多副本熔断表

- **`CustomerServiceAiTask`**：`id`, `channel`, `conversationId`, `merchantId`, `triggerMessageId`, `buyerMessageEpoch`, `entitlementId`, `knowledgeVersionIdSnapshot`, `configAuthEpochSnapshot`, `runtimeConfigVersionSnapshot`, `sourceProductIdSnapshot?`（售前快照当前 `PreSalesConversation.sourceProductId`，检查点 ② 与 ③ 按 `IS NOT DISTINCT FROM` 复核防同店切换商品泄露）, `orderId?`, `orderStateDigest?`（`Char(64)`，精确覆盖 `Order` 9 个真实决策列：`status, cancelRequestedAt, resolutionReason, disputeRespondBy, remedyProposedAt, remedyRespondBy, disputeEscalatedAt, acceptanceBy, confirmedAt` + `latestOrderStatusEventId`）, `orderLatestEventIdSnapshot?`, `status` (`pending | leased | published | handoff | superseded | discarded_stale | failed_terminal`), `scheduledRunAt`, `leaseToken?`, `leaseUntil?`, `attemptCount`, `maxAttempts` (`@default(2)`), `lastOutcomeCode?`, `aiGenerationId?`, `createdAt`, `updatedAt`, `completedAt?`。
  - `@@unique([channel, conversationId, triggerMessageId])`；部分唯一索引 `UNIQUE ("channel", "conversationId") WHERE status IN ('pending', 'leased')`。
- **`AiRuntimeConfig` 扩展**：`customerServiceAiEnabled`、`customerServiceAiReasoningMode`、`customerServiceAiAudience`（`pilot | all`，配 `Merchant.customerServiceAiPilot`）。
- **`AiGeneration` 扩展**：新增可空 `merchantId Int?`（索引 `[merchantId, feature, createdAt]`），扩展 `feature` / `targetType` / `actorRole`（+ `system`）CHECK，零正文列（`AI-R20`）。
- **`CustomerServiceAiCircuitState`**：PG 持久化多副本熔断状态（`scope`: `'platform' | 'merchant:<id>'`, `state`, 窗口统计, `openedUntil`, `version`, `updatedAt`）。

### 3. 全生命周期状态矩阵、接待状态转移表与全局无死锁偏序

#### 3.1 服务期、连续服务段与跨单隔离矩阵

| 场景 | 权益与 `PeriodGroup` 转移 | 额度流水 | 售前会话影响 |
|---|---|---|---|
| 首次免费试用（无试用史且无付费史） | 新建 `PeriodGroup(active)` + `Entitlement(trial, active)` | `grant(+N)` | 允许新建售前、开启 AI |
| 已有付费史/有效付费申请试用 | 拒绝 `409` | 无 | 无变化 |
| 无有效服务期新购付费 | 新建 `PeriodGroup(active)` + `Entitlement(paid, active)` | `grant(+N)` | 允许新建售前、开启 AI |
| 试用期内升级付费（`confirmOverrideTrial=true`） | 继承当前 `PeriodGroup(active)`；旧 `trial → superseded_by_paid`，新 `paid → active` | 旧剩额 `expire_forfeit(-R)`；新单 `grant(+N)` | 存量售前继续，旧试用任务按 `entitlementId` 失效 |
| 付费期内续费（无 `scheduled`） | 共享 `PeriodGroup(active)`；新建 `Entitlement(paid, scheduled)`（`startsAt=active.endsAt`） | `grant(+N)`（独立账本） | 到期无缝切换，不进收尾 |
| 付费期额度归 `0`（未到 `endsAt`） | 保持 `active`，不提前激活 `scheduled` | `ai_reply_consume(-1)` 至 `0` | 人工售前照常；AI `reply` 与 `clarify` 同停 |
| 试用期额度归 `0` | 同事务 `trial → expired(endedAt=dbNow)` + `PeriodGroup → grace(serviceEndedAt=dbNow, graceCloseAt=dbNow+7d)`（**不锁其他会话**） | `ai_reply_consume(-1)` 至 `0` | 瞬间逻辑进收尾、禁新售前、立停 AI |
| 自然到期（有 `scheduled`） | `old → expired`，`scheduled → active`（cron + 写时惰性切换） | 若有剩额 `expire_forfeit(-R)` | 同 `PeriodGroup`，会话照常 |
| 自然到期（无 `scheduled`） | `active → expired`，`PeriodGroup → grace(serviceEndedAt=原 endsAt, graceCloseAt=原 endsAt+7d)`；若 `dbNow >= graceCloseAt` 直接 `closed` | 若有剩额 `expire_forfeit(-R)` | 瞬间逻辑进收尾，绝不因延迟延长 |
| 收尾期/过期后新购付费 | 新建全新 `PeriodGroup_new(active)` + `Entitlement(paid, active)` | `grant(+N)` | 新段可开新 `open` 会话；旧段 `grace` 按原 `graceCloseAt` 关闭 |
| 仅补天数（`bonusDays>0, bonusReplies=0`） | 补 `active`：`active.endsAt += D`（`originalEndsAt` 不变），有 `scheduled` 时同事务顺延其 `startsAt/originalEndsAt/endsAt += D`；**直接补 `scheduled`**：仅 `scheduled.endsAt += D`（`scheduled.originalEndsAt` 不变以精确保存补偿差值） | **不写额度流水** | 延后不重叠，补偿差值 `endsAt - originalEndsAt` 完整保留 |
| 补额度（`bonusReplies>0`） | `active/scheduled` 增 `bonusReplies` 与 `remainingReplies` | `outage_grant(+B)` | 立即可用 |
| 退款吊销 `active`（无 `scheduled`） | 仅吊销本单 `active → revoked`；`PeriodGroup → grace(serviceEndedAt=dbNow, graceCloseAt=dbNow+7d)` | 剩额（含未用补偿）`refund_revoke(-R)` | 进入 7 天人工收尾 |
| **退款吊销 `active`（有已付 `scheduled` 购买单 B）** | **严禁级联吊销 B**；仅本单 `active → revoked`，同事务保留 B 既有补偿差值 `bonusDuration = B.endsAt - B.originalEndsAt` 并提前激活：`B.startsAt = dbNow`、`B.originalEndsAt = dbNow + B.durationDaysSnapshot * 86400s`、`B.endsAt = B.originalEndsAt + bonusDuration`，`PeriodGroup` 保持 `active` | 仅 A 剩额 `refund_revoke(-R)`；B 额度与既有补偿天数零损耗 | 服务不断档，B 自身购买天数与补偿天数完整保留 |
| 退款吊销 `scheduled`（购买单 B） | 仅 B 置 `revoked`，不影响当前 `active`（A） | B 全额 `refund_revoke(-R)` | 当前 A 照常 |
| 店铺 `suspended` / `restore` | `endsAt` 不顺延；停用期间到期按原 `endsAt` 转 `grace` | 无 | 禁新售前停 AI，存量可人工收尾；解停未到期可手开 |
| 店主 `banned` / 解封 | `endsAt` 不顺延 | 无 | 全成员 403、AI 立停、买家禁发言只读 |

#### 3.2 接待状态与计时字段完整转移表（根治 P2-R2-02）

| 触发事件 | 前置状态 | `receptionStatus` | `claimedByUserId` / `claimedAt` | `claimExpiresAt` | `clarifyConsecutive` | AI 任务 `scheduledRunAt` / 动作 |
|---|---|---|---|---|---|---|
| 买家发首条消息 | 新建 `unclaimed` | `unclaimed` | `null / null` | `null` | `0` | 若允许 AI：`dbNow + max(aiGraceDelaySec, debounceSec)` 入队 |
| 买家追问（`unclaimed`） | `unclaimed` | `unclaimed` | `null / null` | `null` | `0` | 旧活跃任务置 `superseded`；新任务 `max(oldScheduledRunAt, dbNow + debounceSec)` |
| 买家追问（`ai_replied`） | `ai_replied` | `ai_replied` | `null / null` | `null` | 保持 | 旧活跃任务置 `superseded`；新任务 `dbNow + debounceSec` |
| 买家追问（`waiting_human`） | `waiting_human` | `waiting_human` | `null / null` | `null` | 保持 | **不入队 AI**，通知商家 |
| 买家追问（`human_active`） | `human_active` | `human_active` | 保持认领人 | 若原为 `null` 设 `dbNow + humanIdleTimeoutSec`；若非空保留原较早截止时间 | 保持 | **不入队 AI**，通知认领人 |
| 真人点击「认领接待」 | 非 `closed` | `human_active` | `member.userId / dbNow` | 存在未回应买家消息时 `dbNow + humanIdleTimeoutSec`，否则 `null` | `0` | 全部活跃 AI 任务立即置 `superseded` |
| 真人发出公开回复 | 非 `closed` | `human_active` | `member.userId / coalesce(claimedAt, dbNow)` | **`null`**（已回应买家，清空失联倒计时） | `0` | 全部活跃 AI 任务立即置 `superseded` |
| AI 发布实质 `reply` | `unclaimed \| ai_replied` | `ai_replied` | `null / null` | `null` | **`0`**（归零） | 任务置 `published`；同事务扣 1 额度 |
| AI 发布免扣 `clarify` | `unclaimed \| ai_replied` | `ai_replied` | `null / null` | `null` | **`+1`**（且 `total+1`） | 任务置 `published`；不扣有效额度 |
| AI 转人工 / 核验拒 / 熔断 / 回收 | `unclaimed \| ai_replied`（且代次最新） | `waiting_human` | `null / null` | `null` | 保持 | 任务置 `handoff`/`failed_terminal`，通知商家 |
| 真人主动释放 / 客服离职移除 | `human_active` | `waiting_human` | `null / null` | `null` | 保持 | 活跃任务置 `superseded`（若有），通知其他成员，**不触发 AI** |
| 买家点击「一键转人工」 | `unclaimed \| ai_replied` | `waiting_human` | `null / null` | `null` | 保持 | 全部活跃 AI 任务立即 `superseded`（零扣额度），写 `buyer_requested_human` 事件并通知商家，**后续追问永不恢复 AI**（不改工单状态与 24h 介入计时） |
| 买家点击「一键转人工」（幂等保护） | `human_active \| waiting_human` | 保持原态（**绝不踢掉已认领真人**） | 保持 | 保持 | 保持 | 幂等返回，零重复事件/通知（若有残留活跃 AI 任务置 `superseded`） |
| 买家确认「发送此商品」切换售前上下文 | 逻辑 `open` | 保持 | 保持 | 保持 | 保持 | 更新 `sourceProductId`、`buyerMessageEpoch+1`、写 `product_card` 消息，旧商品活跃 AI 任务立即 `superseded`，**不自动入队新 AI** |
| 认领失联扫描命中 | `human_active` 且 `claimExpiresAt IS NOT NULL AND claimExpiresAt <= dbNow` | `waiting_human` | `null / null` | `null` | 保持 | 通知本店其他成员，**不触发 AI** |
| 无回复直接 `resolve` / 关闭 / 升级 / `resolved` 重开 | 对应合法态 | 重开→`waiting_human`；关/解保持或清认领 | 关/解清认领 | `null` | `0` | 全部活跃 AI 任务立即置 `superseded`，**不触发 AI** |

#### 3.3 全局无死锁锁偏序（含平台配置与账号治理共同锁）

```text
0. Buyer PreSales Creation Advisory ('presales-buyer:' || buyerUserId)
0.5 Buyer PreSales Write Idempotency Advisory ('presales-idemp:' || buyerUserId || ':' || requestKey)
1. Order (FOR SHARE / FOR UPDATE)
2. AiRuntimeConfig Platform Lock: pg_advisory_xact_lock[_shared](20261008, 1)
3. Account Governance Lock: pg_advisory_xact_lock[_shared](20260727, uid)  -- 对去重用户集合按 uid ASC
4. Merchant (FOR SHARE / FOR UPDATE)
5. SupportTicket / PreSalesConversation (FOR UPDATE)
6. cs-billing Advisory ('cs-billing:' || merchantId) / PurchaseOrder / MerchantCsConfig (FOR SHARE / FOR UPDATE)
7. CustomerServicePeriodGroup / CustomerServiceEntitlement (FOR UPDATE, id ASC)
7.5 PointAccount (FOR UPDATE, 仅在 wallet 内部)
8. CustomerServiceAiTask (FOR UPDATE)
```

全路径严格单调递增，零反向边（读侧 `2`/`3`/`4`/`6` 使用共享锁，多会话并发发布互不阻塞，仅与管理员关总开关、封禁、停用、店主暂停/回滚排他锁线性串行化）：
- `orders` 既有：`1 → 4` / `1 → 5` ✅
- `updateAiSettings` 与三态模式（`csPreSalesMode`/`csTrialMode`/`csPaidPurchaseMode`）专用管理写入口：`2 (EXCLUSIVE)`（紧急关闭 AI 时在同一排他锁内同步关闭/降级受影响 `csPaidPurchaseMode`，保留人工与历史只读）✅
- `createBan`/`releaseBan` 既有：`3 (EXCLUSIVE)` ✅
- `decideMerchant` 既有：`3 (EXCLUSIVE) → 4 (EXCLUSIVE)` ✅
- `acceptInvite` 既有：`3 (EXCLUSIVE) → merchant-staff → 4 (SHARE)` ✅
- 店主暂停/改开关/发布/回滚：`4 (SHARE) → 6 (MerchantCsConfig EXCLUSIVE, authEpoch+1) → 8 (EXCLUSIVE)` ✅
- 购买/试用/续费：`2 (SHARE，重读平台配置与三态模式) → 3 (SHARE，店主 uid，获锁后重读店主封禁状态) → 4 (SHARE，重验店铺 active 与店主归属) → 6 (cs-billing) → 7 (id ASC) → 7.5 (PointAccount)` ✅
- 退款/停服补偿（共同锁序）：`6 (cs-billing → PurchaseOrder EXCLUSIVE) → 7 (id ASC) → 7.5 (仅正退款)` ✅
- 买家新建售前：`0 → 2 (SHARE，重读三态模式) → 3 (SHARE，买家与店主 uid 去重升序，获锁后重读双方封禁状态) → 4 (SHARE，重验店铺 active 与店主归属) → 6 (MerchantCsConfig SHARE) → 7 (PeriodGroup/Entitlement SHARE)` ✅
- 买家发送售前普通消息：`0.5 (presales-idemp EXCLUSIVE，单键先取防跨表幂等并发) → 3 (SHARE，买家与店主 uid 去重升序，重读封禁态) → 4 (SHARE) → 5 (PreSalesConversation EXCLUSIVE) → 6 (MerchantCsConfig SHARE) → 7 (PeriodGroup/Entitlement SHARE) → 8 (CustomerServiceAiTask EXCLUSIVE)` ✅
- 买家切换同店售前商品（`context-product`）：`0.5 (presales-idemp EXCLUSIVE，与普通售前发言共用同键互斥) → 2 (SHARE，重读三态模式) → 3 (SHARE，买家与店主 uid 去重升序，获锁后重读双方封禁状态) → 4 (SHARE，重验店铺 active 与店主归属) → 5 (PreSalesConversation EXCLUSIVE) → 6 (MerchantCsConfig SHARE) → 7 (PeriodGroup/Entitlement SHARE，校验逻辑仍为 open) → 8 (CustomerServiceAiTask EXCLUSIVE)` ✅
- 买家一键转人工（售前）：`3 (SHARE，买家与店主 uid 去重升序，重读封禁态) → 4 (SHARE，容忍店铺 suspended 存量人工收尾，仅店主封禁 409) → 5 (PreSalesConversation EXCLUSIVE) → 7 (PeriodGroup/Entitlement SHARE，校验未逻辑关闭) → 8 (CustomerServiceAiTask EXCLUSIVE)` ✅
- 买家一键转人工（售后）：`5 (SupportTicket EXCLUSIVE) → 8 (CustomerServiceAiTask EXCLUSIVE)` ✅
- 售后 AI 发布（检查点 ③）：`1 (SHARE) → 2 (SHARE) → 3 (SHARE, uid ASC) → 4 (SHARE) → 5 (EXCLUSIVE) → 6 (MerchantCsConfig SHARE) → 7 (EXCLUSIVE) → 8 (EXCLUSIVE)` ✅
- 售前 AI 发布（检查点 ③）：`2 (SHARE) → 3 (SHARE, uid ASC) → 4 (SHARE) → 5 (EXCLUSIVE) → 6 (MerchantCsConfig SHARE) → 7 (EXCLUSIVE) → 8 (EXCLUSIVE)` ✅
- 正常 Worker 认领（短事务）：仅 `8 (FOR UPDATE SKIP LOCKED)`，提交后事务外调 LLM ✅
- 超限过期任务回收（`cs-ai-task-reaper`）：`5 (EXCLUSIVE) → 8 (EXCLUSIVE)` ✅
- 系统预算预留（短事务，调 LLM 前）：独立 `AI_CS_PLATFORM_BUDGET_LOCK(1) → AI_CS_MERCHANT_BUDGET_LOCK(merchantId)`，不与 0–8 嵌套 ✅

#### 3.4 幂等顺序、双向互斥与独立回收 CAS

1. **停服补偿与退款统一“先重放 → 后互斥/CAS”**：
   - 停服补偿：先查 `(purchaseOrderId, idempotencyKey)` → 同 key 同 payload hash 返回首次记录；同 key 异 hash 返 `409 IDEMPOTENCY_KEY_REUSED`；无同 key 再校验 `(purchaseOrderId, outageEventId)` 冲突、购买单已 `refunded_full` 或同 `outageEventId` 已退款调整（均返 `409`）。
   - 退款调整：先查 `adjustmentIdempotencyKey === key` → 同 key 同 payload hash 重放；同 key 异 hash 返 `409 IDEMPOTENCY_KEY_REUSED`；异 key 且 `adjustmentDecidedAt != null` 返 `409`。前置金额与原因分支校验：① `chargedPoints === 0`（试用单）拒入积分退款返 `409`；② 负数、非整数或 `refundPoints > chargedPoints` 返 `400` 不消耗机会；③ `refundPoints === 0`（强制 `reasonCategory='no_refund'`、`revokeEntitlement=false`）**绝不调用 `wallet.refundInTx`**、不写 `refundPointLogId`，仅落不可变决定与 `AdminLog` 消耗唯一决定；④ `0 < refundPoints < chargedPoints`（`reasonCategory ∈ {outage_refund, merchant_cancel, billing_error, goodwill_partial}`）显式传正整数 `amount: refundPoints` 调用 `wallet.refundInTx`，按 `revokeEntitlement` 处理本单权益；⑤ `refundPoints === chargedPoints`（`reasonCategory ∈ {outage_refund, merchant_cancel, billing_error}`）强制 `revokeEntitlement=true`、校验未消耗补偿、显式传 `amount: chargedPoints` 调 `wallet.refundInTx`（遇 `POINT_BALANCE_HARD_CAP` 整事务回滚不消耗机会）。`outage_refund` 必填 `outageEventId`（其余禁填），与同事件停服补偿双向互斥。
2. **正常 Worker 写回 vs 超限过期任务回收器（根治 P1-R2-01）**：
   - 正常 Worker 认领：`WHERE ((status='pending' AND "scheduledRunAt" <= clock_timestamp()) OR (status='leased' AND "leaseUntil" < clock_timestamp())) AND "attemptCount" < "maxAttempts"`。
   - 正常 Worker 写回 CAS：`WHERE id = $id AND status = 'leased' AND "leaseToken" = $token AND "leaseUntil" > clock_timestamp()`（超租旧 worker 永远无法写回）。
   - 专用回收器 `cs-ai-task-reaper`（`defineLeasedCron`，每分钟）：扫描 `status = 'leased' AND "leaseUntil" <= clock_timestamp() AND "attemptCount" >= "maxAttempts"`，按 `会话(5) → 任务(8)` 锁序执行独立过期回收 CAS：`WHERE id = $id AND status = 'leased' AND "leaseToken" = $expectedLeaseToken AND "leaseUntil" <= clock_timestamp() AND "attemptCount" >= "maxAttempts"`，置 `status = 'failed_terminal'` 释放唯一活跃任务槽位；仅当 `task.buyerMessageEpoch === conv.buyerMessageEpoch` 且会话处于正向允许态时置 `waiting_human` 并通知商家。

3. **售前商品上下文切换（`POST /api/pre-sales/:conversationNo/context-product`）完整幂等与重放顺序**：
   - `requestHash = sha256(canonicalJson({ op: 'pre_sales_context_product', conversationId, productId }))`（绑定操作类型、会话 ID 与目标商品，与普通售前发言 `op: 'pre_sales_message'` 摘要严格隔离）。
   - 事务内按 `0.5→2→3→4→5→6→7→8` 获锁（槽位 `0.5` 与买家发送售前普通消息共用 `pg_advisory_xact_lock(hashtextextended('presales-idemp:' || buyerUserId || ':' || requestKey, 0))` 排他锁直至事务提交，彻底消除跨 `PreSalesContextSwitchReceipt` 与 `PreSalesMessage` 两表的并发幂等竞争）并完成买家所有权（`404`）、无条件验邮与封禁校验后，**优先按 `(buyerUserId, requestKey)` 查询 `PreSalesContextSwitchReceipt` 并交叉核查 `PreSalesMessage`（唯一索引 `P2002` 仍作为兜底防线）**：① 命中 `PreSalesContextSwitchReceipt` 且 `requestHash === hash` 时直接重放既有结果（无论 `switched` 还是 `unchanged`，**绝不重复写卡、绝不把后续已切换的新商品 `C` 覆盖回 `B`、绝不递增 `buyerMessageEpoch`、绝不失效新商品在途 AI 任务**）；② 命中回执但 `requestHash !== hash`（含不同 `productId`、跨会话）或命中 `PreSalesMessage`（与普通发言复用同键）返 `409 IDEMPOTENCY_KEY_REUSED`（普通售前发言同样在槽位 `0.5` 锁内交叉检查 `PreSalesContextSwitchReceipt` 阻断跨操作复用）；③ 未命中时再校验逻辑 `open` 并复用 `lib/productCatalog/visibility.ts` 实时校验目标商品 `status='active' AND archivedAt IS NULL AND merchantId = conversation.merchantId`（跨店或不存在返 `404`，未归档但已下架或已归档返 `409`）；若 `sourceProductId === productId` 持久化 `PreSalesContextSwitchReceipt(outcome='unchanged', messageId=null)` 后返回当前会话快照（不写卡、不改代次、不失效任务），否则更新 `sourceProductId`、`buyerMessageEpoch += 1`、写 `product_card` 消息、写 `PreSalesContextSwitchReceipt(outcome='switched', messageId)` 并立使旧商品活跃 AI 任务 `superseded`。

### 4. AI-safe Projection、出站敏感阻断、极性/事实核验与预算时钟对齐

- **严格分级与告知边界**：`facts`（仅枚举/系统字段）、`declared`（商品作用域过滤后的已发布声明）、`untrusted`（`Product.name`/`Offer.name`/店铺资料/近期公开消息）。Projection 仅纳入 `aiDisclosureVersion` 匹配有效 `privacy` v1.2 且 `createdAt >= aiDisclosureEffectiveAt` 的公开消息；售前历史消息进一步按 `kind='message' AND contextProductIdSnapshot IS NOT DISTINCT FROM currentSourceProductId` 隔离，切换前旧商品对话绝不进入新商品上下文（`product_card` 亦不作为自由文本入模型）；售前建会话/发消息与既有售后两条路径（`SupportNewPage.tsx → createConversation` 建会话首条消息 + `SupportTicketPage.tsx → replyAsRequester` 详情追加消息）均须展示告知并上报 `aiDisclosureVersion`；老会话历史消息或旧客户端未带告知确认的消息不外发（触发消息无告知确认直走人工）。
- **「先扫描原文本 → 再截断 → 再复核最终载荷」**：① 先对**完整未截断**的触发消息、候选历史消息、商品/店铺资料与草稿/知识原文跑敏感扫描（通用高危模式 + 售后内存精确比对本订单真实 `DeliveryRecord`、`purchaseFormAnswers`、买家邮箱）；命中即阻断转 `waiting_human` 不调 provider；② 扫描通过后再截断；③ 对最终 `AiSafe` 载荷二次哨兵/敏感模式复核。诚实声明任意自由文本未知格式漏检风险不可凭规则数学归零，叠加隐私政策与前端防粘贴警示。
- **结构化校验 + 极性/主体事实一致性核验**：
  - `action='reply'`：`replyText` 非空 1–800 字、`citedKnowledgeItemIds` 非空且均属 `productId IS NULL OR productId=currentProductId`、`handoffReason=null`；
  - `action='clarify'`：`remainingReplies >= 1`、`clarifyConsecutive < 1`、`clarifyCountTotal < 2`、`replyText` 非空 1–200 字纯提问、`citedKnowledgeItemIds=[]`、`handoffReason=null`；
  - `action='handoff'`：`replyText=null`、`handoffReason` 非空；
  - **极性一致性与主体-数值配对校验**：除拦截退款/改价/改单承诺与 HTML/外链外，对候选回复中的肯定/否定限定（如“支持/不支持海外/某平台”）与数值/时长/金额声明对照所引用知识条目的主体、极性与数值配对校验；命中否定反转或跨项数值错配即拒绝（或按条目回退店主预批准标准片段），零扣额度转 `handoff`。
- **三检查点完整渠道谓词**：售前须 `preSalesEnabled && preSalesAiEnabled && !aiPaused`（且 `csPreSalesMode` 覆盖该店）；售后须 `afterSalesAiEnabled && !aiPaused`。
- **`runSystemAiTask` 锁内单次 `clock_timestamp()` 对齐（根治 P2-R2-01）**：先取 `平台预算锁(20261219, 1) → 店铺预算锁(20261220, merchantId)`，**获锁后读取单次 `dbNow = SELECT clock_timestamp()`**，以同一个 `dbNow` 计算上海日界 `businessDayStartUtc(businessDateString(dbNow))` 统计 `AiGeneration`（含遗留 `pending` 行）并**显式写入新行 `createdAt = dbNow`**，杜绝跨 23:59:59 → 00:00:01 等锁错账。
- **实时同步信号（`cs.sync`）、脱敏 `support` SSE 投影、主动撤权失效与降级轮询（Owner 2026-12-19 拍板 A1/E5）**：
  - 复用既有 `notifications/realtime`（`NOTIFICATION_REALTIME_CHANNEL` 与 `/api/notifications/stream`），**完整保留 `SPEC-NOTIFY-RT-001` §8.2 契约**（`streamController.ts:126` 在 `notificationEnabled !== 1 || !config.notificationRealtime.enabled` 时仍返 `404`）。
  - **双通道零泄露防线（覆盖 `notification.created(category='support')`、`cs.sync` 及通知列表 REST）**：
    1. 对 `category='support'` 的 `notification.created` SSE 帧，`notifications/service.ts` `getRealtimeEnvelope` 广播前 MUST 先按具体角色与实际能力复核接收者资格（账号未封禁；`recipientRole='merchant'` 时按 `merchantCapabilities(merchant.status, ownerBanned, ownerRole)` 核验该用户仍为 `relatedMerchantId` 的店主或在职 `MerchantStaff`、店主未封禁且具备 `history.read`——故 `suspended` 店铺存量人工会话通知仍合法放行，被移除成员/店主封禁/非成员返回 `null` 丢弃；`recipientRole='admin'` 时核验仍持 `support.read`/`support.handle` 权限，失效返回 `null`），并执行 **SSE 专用最小脱敏投影**：剥离工单号/会话号，将 `title`/`body` 固定为通用无标识摘要、`deeplink` 归一化为按角色泛入口（`/support`、`/merchant-support`、`/admin?tab=support`）、`relatedOrderId` 强制置 `null`（完整工单号/深链/订单 ID 仅经实时鉴权 REST 返回；`notifications/service.ts:84-137` 的通知列表与归档查询对 `category='support'` 同步按上述当前资格过滤或脱敏已失权通知）。
    2. 在 `protocol.ts` 新增严格白名单控制载荷 `PgCsSyncPayload = { v: 1, kind: 'cs_sync', recipientUserId, scope: 'buyer' | 'merchant' | 'admin' }` → SSE 控制帧 `event: cs.sync`、`data: { v: 1, scope }`（无 frame id，**零正文、零会话号、零 PII、零内部备注**），`listener.ts` 免查库直路由 `hub.broadcastCsSync`（与现有 `kind='read'` 同构，滚动部署期间旧节点安全丢弃不崩溃）。
  - **业务变更收件人清单与主动重鉴权失效触发清单**：
    - 业务变更（消息发布、认领/释放、转人工、商品切换、升级）在同一 DB 事务内调 `pg_notify` 发 `cs.sync`：① **售前会话**——买家侧发给未封禁 `buyerUserId`（`scope='buyer'`），商家侧发给具备 `history.read` 的 `merchantMemberIds` 且排除 `buyerUserId` 与已封禁账号（`scope='merchant'`）；② **商家订单售后会话**——买家侧发给未封禁 `requesterUserId`（`scope='buyer'`），商家侧发给具备 `history.read` 的 `merchantMemberIds` 且排除 `requesterUserId` 与已封禁账号（`scope='merchant'`），已升级（`escalatedAt != null`）时同时发给管理员侧；③ **平台工单**——发起人侧发给未封禁 `requesterUserId`（`scope='buyer'`），管理员侧发给 `assigneeUserId` ∪ 持 `support.read`/`support.handle` 的活跃管理员（有界上限 50，`scope='admin'`）。阅读游标推进后 best-effort 向同 `principalUserId` 发 `cs.sync`。
    - **主动重鉴权/撤权失效信号**：`revokeStaff`/`leaveShop` 同事务向原成员发 `cs.sync(scope='merchant')`；`accountGovernance.createBan` 同事务向被封禁账号发 `cs.sync(scope='buyer')`（若为店主同时向本店全部在职成员发 `cs.sync(scope='merchant')`）；`merchantGovernance.decideMerchant` 向店主及全体在职成员发 `cs.sync(scope='merchant')`；`adminAuthorization` 回收 `support.read`/`support.handle` 时向该管理员发 `cs.sync(scope='admin')`。该信号语义为**触发客户端立即重鉴权刷新**：真正失权（被移除/封禁/撤权/无 `history.read`）时 REST 返回 `403`/`404` 立即清空内存旧视图；店铺仅 `suspended`（店主未封禁，依据 `accessPolicy.ts:67` 仍具 `history.read` 与 `orders.existing.write`）时保留存量人工会话界面并同步关闭 AI 与新建售前能力。
  - **前端增量拉取、代际保护与降级轮询**：售前与售后详情/消息接口支持 `afterMessageId`（正整数）增量返回 `id > afterMessageId` 的可见消息及最新会话头。活跃客服页/抽屉在收到 `cs.sync`、`notification.created(category='support')`、`stream.ready` 重连、标签页回前台（`visibilitychange`）、账号切换或健康连接周期校准（`onCalibrationTick`）时，带**会话代际号 + 认证上下文守卫（丢弃晚到旧请求）**增量拉取 REST 并按 `message.id` 去重（浏览历史提示「有新消息」不强制跳底）；SSE 处于 `degraded`/`polling_only`（含 `notificationEnabled=0`）时启用前台可见页轮询兜底（切后台暂停）；REST 返 `401`/`403`/`404` 即刻清空内存会话数据并回收视图。

### 5. 后台任务与架构守卫登记

- **1 个行级租约 Worker**：`server/src/modules/customerServiceAi/worker.ts`（非 `api` 进程运行），在 `scripts/architecture-rules.mjs` `rowClaimIntervalOwners` 显式登记。
- **4 个周期 Cron（全部经 `defineLeasedCron` / `CronLease`）**：
  1. `cs-entitlement-lifecycle`（每分钟）：到期无缝切换 `scheduled → active`，无衔接时按原 `endsAt` 置 `PeriodGroup → grace` 并异步回填会话行。
  2. `cs-presales-grace-close`（每 15 分钟）：关闭已达 `effectiveGraceCloseAt` 的售前会话（`service_grace_ended`）。
  3. `cs-reception-claim-timeout`（每 2 分钟）：释放 `human_active AND claimExpiresAt IS NOT NULL AND claimExpiresAt <= dbNow` 的会话回 `waiting_human`。
  4. `cs-ai-task-reaper`（每分钟）：按独立过期 CAS 回收 `leased AND leaseUntil <= dbNow AND attemptCount >= maxAttempts` 崩溃任务。

### 6. M1–M4 统一三态开关与生产准入矩阵（整数存储 + 共用锁 `20261008`）

全部采用三态模式（`SystemConfig.value` 持久化为整数 `0=off | 1=pilot | 2=all`，缺失/非法值 fail-closed 为 `off`，领域层暴露枚举字符串），专用管理写接口与 `updateAiSettings` 共用排他锁 `pg_advisory_xact_lock(20261008, 1)`（通用 `PUT /api/admin/config/:key` 及其更新服务 `admin/service.ts` `updateSystemConfig` 显式拒绝这三个受保护键）并强交叉校验，紧急关闭 AI 时同锁降级受影响 `csPaidPurchaseMode`，确保**任何能付费的商家必具备完整交付能力**：

| 阶段 | `csPreSalesMode` | `csTrialMode` | `csPaidPurchaseMode` | `customerServiceAiEnabled` / `Audience` | 免费起草/预览开放 | 对外交付保证 |
|---|---|---|---|---|---|---|
| M1 代码部署（人工闭环） | `off` | `off` | `off` | `false` / `pilot` | `off` | 零对外暴露，仅预发验收人工闭环 |
| M2 代码部署（全套合入） | `off` | `off` | `off` | `false` / `pilot` | `off` | 完成全部 10 条阻断用例 + A1–A3 + E1–E5 + L3（编造放行率 0） |
| M3 白名单试点 | `pilot` | `pilot` | `off` | `true` / `pilot` | `pilot` | 仅 `customerServiceAiPilot=true` 店铺可领试用、开售前、起草预览并用 AI；不收积分 |
| M4 正式收费开放 | `all`（或 `pilot` 受限售） | `all`（或 `pilot`） | `all`（或 `pilot`） | `true` / `all`（受限售时 `pilot`） | `all`（或 `pilot`） | 强约束：开启 `csPaidPurchaseMode='all'` 时服务端强制要求 `csPreSalesMode='all' && customerServiceAiEnabled && customerServiceAiAudience='all'`；下单事务二次校验店铺实际交付资格 |

### 7. Astra 10 条阻断验收用例 + A1–A3 与 E1–E5 回归矩阵

| # | 验收项 | 测试层 | 必测场景与反例清单 |
|---|---|---|---|
| 1 | 最后额度竞态 | 后端集成（PG 并发） | ① 付费 `remainingReplies=1` 售前+售后并发；② 双售前并发；③ 试用最后 1 次并发耗尽（无死锁、逻辑立即锚定收尾）；④ 发布与到期 cron / 退款吊销并发 |
| 2 | 人工竞态 | 后端集成 | ① 生成期间真人认领/回复；② 无回复直接 `resolveAsMember` 失效旧任务；③ 客服离职/移除释放认领并失效旧任务；④ 回收器与人工接管/`resolved` 并发不覆盖；⑤ 真人回复清空 `claimExpiresAt` 不误报失联，有未回应新消息超时才释放 |
| 3 | 断线重放与内部重投 | 后端集成 | ① 客户端 `Idempotency-Key`：购买/试用/退款调整/停服补偿（同键同参重放、同键异参 409、不同键同事件 409）/售前建单与发言（含**同键并发发言**与**不同服务段同键重复建单**）；② 购买后停用经 `GET` 恢复；③ 后台 AI 防重：触发消息唯一键、超租未接管旧 worker 拒绝、最后一次尝试崩溃经 `cs-ai-task-reaper` 独立过期 CAS 回收释放槽位、`aiTaskId` 防重 |
| 4 | 首响与介入验证 | 后端集成 | 三段独立计时：① AI 回复后 `firstRespondedAt=null`，满 24h 商家端标红并解锁介入；② 刚介入瞬间管理端不标红；③ 介入后再满 24h 且 `platformRespondedAt=null` 管理端标红；④ 真人补首响后才写 `firstRespondedAt` |
| 5 | 权益交易与双向互斥 | 后端集成 | ① 仅扣 `general` 拒 `checkin`；② `blocksPointSpending` 拒购；③ 余额不足整回滚；④ `PRICE_CHANGED`/`CHECKOUT_CHANGED`；⑤ 全额退款传 `revokeEntitlement=false` 返 400；⑥ **零退款决定（`refundPoints=0, no_refund`）不调钱包零流水并消耗唯一机会，试用单拒入积分退款**；⑦ **B 已获 2 天补偿 → A 退款吊销 → B 提前激活保留 B 自身 2 天补偿（`endsAt = originalEndsAt + bonusDuration`）且绝不级联吊销 B**；⑧ 先补后退（未消耗可整笔撤销 vs 已消耗禁全退）/先退后补/同事件并发互斥；⑨ 纯天数补偿零流水并顺延 `scheduled`；⑩ 退款遇 `POINT_BALANCE_HARD_CAP` 整回滚；⑪ 开放模式不覆盖或并发关 AI 锁竞争时拒购/拒试，且分别请求 `PUT /api/admin/config/csPreSalesMode`、`PUT /api/admin/config/csTrialMode`、`PUT /api/admin/config/csPaidPurchaseMode` 全部拒写 |
| 6 | 隔离验证 | 后端集成 | ① 售前不占工单上限、无介入；② 跨用户/跨店 404；③ 篡改 `productId`/`merchantId` 与归档商品（`archivedAt!=null`）拒建；④ 全局验邮关时未验邮仍返 `403 EMAIL_VERIFICATION_REQUIRED`；⑤ 买家后续成为本店客服排除本人会话；⑥ 跨店并发建售前不破全站上限；⑦ 仅开人工售前（`preSalesAiEnabled=false`）绝不触发 AI |
| 7 | 模型安全植入 | L1 单测 + L2 集成 + L2.5 回放 | ① DB S 级列/内外备注/附件零泄露；② 长文本尾部粘贴真实卡密/表单值/邮箱（先扫描原文再截断）与商品/店铺/草稿/预览含哨兵 → 出站闸门调 provider 前阻断转人工；③ **新客户端首次建售后（`SupportNewPage → createConversation`）带告知可触发 AI，旧客户端首次建售后及老售后无告知历史消息仅走人工不外发**；④ 纯附件转人工；⑤ 合法引用 ID 配跨商品 FAQ、否定反转（不支持海外→支持海外）、数值错配、空串/`null`/超 800 字实质回复全部拦截零扣额度；⑥ 提示注入拦截 |
| 8 | 降级与撤权串行 | 后端集成 + 前端单测 | ① 开关关/Key 故障/超时/5xx/熔断打开人工 100% 可用零扣额度；② **发布、购买/试用与新建售前并发遭遇管理员关全局开关、改三态开放模式（共用锁 `20261008`）或封禁店主/买家（共享锁 `20260727`）**严格线性串行，先提交撤权则发布/下单/新建售前必丢弃或拒绝；③ 检查点 ② 调用前撤权零外发；④ 故障恢复与复位后仅影响新任务 |
| 9 | 配额独立与多副本预算 | 后端集成 | ① 免费起草/预览、付费有效回复、Copilot、Agent 互不串账；② 多副本并发争抢最后 1 次平台/单店上游预算不超发；③ 遗留 `pending` 计入预算；④ **跨上海 23:59:59 → 00:00:01 等锁并发**按获锁后单次 `clock_timestamp()` 准确计入次日 |
| 10 | 版本、时间与防 ABA | 后端集成（显式钉时区） | ① 暂停→恢复与 `v3→v2→v3` 往返（`authEpoch`）均拦旧任务；② 跨服务期任务（`entitlementId`）不计新权益；③ **自然到期遇 cron 延迟 2 小时仍严格锚定原 `endsAt+7d`**、未回填期按逻辑状态执行；④ 收尾第 6 天同买家续费开新 `open` 会话而旧 `grace` 第 7 天准时拒写关闭；⑤ 试用归 0 同步进收尾；⑥ 付费归 0 同停 `reply` 与 `clarify` |
| A1 | 订单补救恢复与往返 | 后端集成 | 生成期间 `delivered→disputed→delivered` 往返或同状态 `disputed` 提议补救，发布前 `orderStateDigest` + `latestOrderStatusEventId` 变化拦截不发消息不扣额度 |
| A2 | 连续追问合并与频控 | 后端集成 | 短时连发 M1/M2/M3 合并推后 `scheduledRunAt`、旧任务 `superseded`；超频转人工；连续 `clarify` 超上限转人工，实质 `reply` 后 `clarifyConsecutive` 归零 |
| A3 | `resolved` 重开与 `senderType` | 后端集成 | `resolved` 重开进 `waiting_human` 禁 AI；历史回填与新增系统事件 `senderType` 均为 `'system'`，DB CHECK 拒错标 |
| E1 | 实时上屏、断线补拉与降级轮询 | 后端集成 + 前端单测 | 同事务写消息经 `cs.sync` 无正文信号触发三端增量拉取（`afterMessageId`）自动上屏去重；**无普通通知时（如客服认领、释放、切换商品卡）仅靠 `cs.sync(scope='buyer')` 驱动买家实时看到接待状态/商品上下文变化**；断线重连 `stream.ready` 自动补拉；`notificationEnabled=0` 或 SSE `degraded`/`polling_only` 时前台可见页轮询兜底、切后台暂停 |
| E2 | 参与者级未读隔离与单调前进 | 后端集成 | 多设备乱序提交 `lastReadMessageId` 经 `GREATEST` 单调前进；超范围/内部备注 ID 被服务端钳位至可见最大 ID；同店客服 A 已读不影响同事 B 未读；内部备注不增买家未读；**平台管理员公开回复已介入订单会话正确计入商家未读（持久化 `authorRole='admin'`）、商家以 `requesterRole='merchant'` 提交平台工单本人消息不计入全站未读、售前普通消息按无 `visibility` 谓词正确计数**；非本人/跨店 `read` 返 `404`；`support.read` 只读管理员可更新本人游标 |
| E3 | 买家一键转人工与不自动恢复 | 后端集成 + 前端单测 | 售前/售后 AI 生成中点击「转人工客服」立使旧任务 `superseded` 零消息零扣额度，后续追问永不自动恢复 AI；重复点击幂等无重复通知；真人已 `human_active` 时点击保持真人不踢人；售后转人工不改工单 `status` 与 24h 平台介入计时 |
| E4 | 同店多商品售前切换防跨品引用 | 后端集成 + 前端单测 | ① 商品 A 开放售前存在在途 AI 任务时，在商品 B 确认「发送此商品」→经 `visibility.ts` 重验 `status='active' AND archivedAt IS NULL` 与店铺归属（跨店 404、**未归档但已下架 409**、已归档 409、同键异参 409）、合法 `product_card` 插入通过四分支 CHECK（非法组合被拒）、立使商品 A 任务失效且 `sourceProductIdSnapshot` 拦旧结果，AI Projection 仅纳入商品 B 上下文消息；② **纯人工 `A→B` 历史消息 `contextProductIdSnapshot` 与 `initialProductId` 不可变保留 A**；③ **`A→B→A` 往返仍拦旧 A 任务**；④ **同键并发、`A→B` 后切 `C` 再乱序重放 `A→B`、同商品无操作 `K→B` 后切 `K2→C` 再乱序重放 `K→B` 均命中 `PreSalesContextSwitchReceipt` 幂等重放不覆盖 `C`；跨不同售前会话并发使用同键 `K` 一边提交 `unchanged` 切换、一边提交普通售前发言时，受槽位 `0.5` 排他锁串行保护严格仅一方成功、另一方返 `409 IDEMPOTENCY_KEY_REUSED`**；⑤ **V1 售前附件请求入口直拒** |
| E5 | 撤权 SSE 零泄露与停用正例 | 后端集成 + 前端单测 | ① 通知落库后、listener 广播前发生客服移除或账号封禁：`getRealtimeEnvelope` 复核失效丢弃，且 `notification.created(category='support')` SSE 脱敏帧与 `cs.sync` 均绝不含工单号/会话号/订单 ID/聊天正文（同步验证通知 REST 列表撤权后过滤/脱敏）；② **真正撤权（`revokeStaff`/`createBan`/管理员撤权）后店铺无任何新消息到来，原健康 SSE 连接收到主动失效 `cs.sync` → 带代际保护触发 REST → `403`/`404` 即刻清空旧视图**；③ **正例：店铺被 `decideMerchant(..., 'suspend')`（店主未封禁）收到 `cs.sync` 重鉴权后保留存量人工售后与截止前存量售前处理能力并同步关闭 AI，不误清人工界面** |

## Risks / Trade-offs

- **[Risk] 任意自由文本中未知格式私密信息无法凭规则数学归零** → Mitigation：零 S 级字段入 Projection + 售后订单真实秘密精确指纹比对 + 完整原文先扫描再截断 + 仅投影告知生效后消息 + 隐私政策与前端明确防粘贴提示。
- **[Risk] 发布事务叠加平台配置与账号治理共享锁** → Mitigation：全部为 `pg_advisory_xact_lock_shared`，多会话并发发布彼此完全共享无互斥，仅在罕见的管理员关总开关或封禁瞬间短暂串行，且模型调用全程在事务外。
- **[Risk] 滚动部署期间旧代码写 `SupportTicketMessage`** → Mitigation：迁移 A 轻触发器保护 + 全入口改造后执行迁移 B 回填与 `VALIDATE CONSTRAINT`。
- **[Risk] `docs/specs/ai-foundation.md` 少量存量偏差** → Mitigation：严格仅修订 Owner 授权的 §3.4，其余偏差记录于 `handoff.md` 上报 Owner。

## Open Questions & V1.5 / V2 路线图边界

以下商业与运营参数不影响本提案的数据契约、状态机、锁序与风控边界，留待试点阶段由 Owner 与运营通过后台数据配置确定：
1. 付费套餐档位数量、每档定价（通用积分）、服务周期天数与包含的有效 AI 回复额度。
2. 免费试用的具体试用时长（天）与试用有效回复额度。
3. 售前/售后默认合并防抖窗口秒数（建议初始 5s）、默认先认领等待秒数（建议初始 15–30s）、以及真人认领失联默认超时分钟数（建议初始 15 分钟）。
4. 平台级与单店级免费起草/预览日配额数值、上游日尝试预算与连续失败率熔断阈值。

*(原第 5 项已于 2026-12-19 拍板关闭：V1 售前固定纯文本，私有图片附件归 V1.5 且永不进模型。)*

**已拍板的后续路线图（仅作演进边界记录，不纳入本 V1 变更实施）**：
- **V1.5（两层人工在线客服完整成型，预估 +18–28 人日）**：买家统一消息中心全量三栏聚合、商家专业多会话接待台与上下文侧栏、邀请接收式定向转接同事（2 分钟有效）、店铺常用语与已发布 FAQ 引用快捷回复、售前私有图片附件、平台人工在线接待台（复用 `SupportTicket` 模型）与平台自营商品人工售前（独立活跃上限不占原 5 个平台工单名额）；明确平台不代未付费商家答商品问题，平台介入沿用原商家售后会话两段 24h 机制。
- **V2（平台 Agent 与治理，预估 +12–20 人日）**：独立提案新增 `docs/specs/ai-foundation.md` `AI-R03-EX2` 授权、平台知识库与发布审核（重要规则双人复核、普通 FAQ 授权发布）、平台 Agent 仅答公开规则与自营公开说明且高危分类（充值异常/退款/封禁申诉/争议裁决/结算等）强制直转人工、平台独立预算与熔断、服务质量统计。
