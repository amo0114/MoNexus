# Design

## Context

本设计基于 `origin/develop@19b3e529` 核查结果并吸收 Round 1（17 项）、Round 2（11 项）、V1 在线体验增补与 **2026-12-20 Phase 0 架构评审同步修订（Owner 批准 C1 方案 A″ + S-0、C2 8 项增量修订与 M-02 方案 A、C3 `ai-foundation.md` v1.4.1；M1 PR #493 已于 `95f2b404` 合入 `develop`）**，承接 [`proposal.md`](proposal.md) 的业务目标与范围。代码基线关键事实：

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
基础设施层（server/src/lib/，严禁反向导入 modules/*，遵守 architecture-rules.mjs）:
  lib/pgRowLeaseWorker.ts（M3a 新增：无状态薄行租约执行循环，零业务导入）,
  lib/ai/*（既有模型底座 + M2a AI_OUTBOUND_HARD_DISABLED + M2b csQuota.ts 平台→单店共享免费配额
            + M2b csCircuitBreaker.ts 下沉共享熔断读写 CustomerServiceAiCircuitState
            + M3a lib/ai/agent/* 纯基础设施 TS 契约端口 + M3b runSystemAiTask 外呼许可线性化）,
  lib/businessTime.ts, lib/leasedCron.ts, lib/httpError.ts, lib/prisma.ts,
  lib/productCatalog/visibility.ts, lib/csLocks.ts, lib/supportCsSync.ts

既有稳定底座（仅被单向消费）:
  wallet, points/spendingPolicy, merchantGovernance, accountGovernance, notifications, auth, legal

新底座与叶子模块（不依赖会话或 AI 运行时）:
  ├── customerServiceBilling/      ──▶ wallet, points/spendingPolicy, merchantGovernance, accountGovernance, governance, lib/ai(硬开关)
  ├── merchantCustomerService/     ──▶ merchantGovernance, accountGovernance, lib/productCatalog/visibility,
  │                                    lib/ai(起草/预览 + csQuota + csCircuitBreaker + 硬开关)
  └── customerServiceTasks/        ──▶ 仅依赖 prisma（纯数据叶子：任务入队、统一防抖防饥饿、标 superseded/discarded_stale）

会话层（严禁静态或动态导入 customerServiceAi，绝不构环）:
  ├── preSales/                    ──▶ auth, merchantGovernance, accountGovernance, notifications, lib/productCatalog/visibility,
  │                                    customerServiceBilling(只读权益/服务段), merchantCustomerService(只读开关),
  │                                    customerServiceTasks(入队/失效), lib/ai/csCircuitBreaker(M3a 闭合 S4)
  └── support/ (扩展)              ──▶ 原有依赖 + customerServiceTasks(入队/失效) + customerServiceBilling(只读状态)
                                       + lib/ai/csCircuitBreaker(M3a 闭合 S4)（注：support 依然绝不导入 orders）

运行时层（顶层唯一消费者，不被其他业务模块导入）:
  └── customerServiceAi/           ──▶ lib/pgRowLeaseWorker, lib/ai(runSystemAiTask + csCircuitBreaker + agent 契约端口),
                                       linearCsPipeline.ts(实现 AgentOrchestrator，启动断言 Tool-L0 空工具目录),
                                       projection.ts(只读白名单，零 S 级、零钱包余额), outboundGate.ts(独立内存敏感指纹比对器),
                                       validator.ts, worker.ts, reaperCron.ts,
                                       customerServiceBilling(扣额度/服务段), merchantCustomerService(读已发布版本/authEpoch),
                                       customerServiceTasks(租约认领), preSales(窄发布接口), support(窄发布接口),
                                       notifications, accountGovernance, merchantGovernance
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
- **`MerchantCsKnowledgeVersion`**（不可变）：`id`, `merchantId`, `versionNo`, `snapshotHash`, 四项快照（含 `serviceHoursTextSnapshot?`）+ `faqItemsSnapshot`（含不可变 `itemId`、稳定 `itemKey`、规范化内容指纹 `contentHash` 与 `contentHashVersion`、`productId?`、`approvedAnswer`、`assertions`；V1 不在快照写入虚假默认嵌入模型或维度）, `publishedByUserId`, `publishedAt`, `previewPassId`, `legalConsentVersion`。`@@unique([merchantId, versionNo])`。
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
- **`CustomerServiceAiCircuitState`**：PG 持久化多副本熔断状态（`scope`: `'platform' | 'merchant:<id>' | 'merchant_burn:<id>'` 三域隔离，`state`, 窗口统计, `openedUntil`, `version`, `updatedAt`），由下沉至基础设施层的 `server/src/lib/ai/csCircuitBreaker.ts` 统一读写，供 `merchantCustomerService`/`preSales`/`support`/`customerServiceAi`/`admin` 单向调用，避免 `AG-05` 模块依赖环。

#### 2.5 迁移补强（`M-01a/M-01b`、`M-02` 方案 A）与 V2 高级 Agent 预埋四件套逻辑契约（策略 S-0，V1 零额外迁移）

> **策略声明（Owner 2026-12-20 批准 C1 `方案 A″ + S-0` 与 C2 `M-02` 方案 A）**：以下四件套仅作为 **Phase 0 冻结的逻辑能力契约与参考 Prisma 蓝图**（绝不作为 V1 数据库 Requirement，不提前建空表，物理 DDL 留待 V2 隔离 PoC 后由专项 OpenSpec 定案）；**绝不复用或向 `CustomerServiceAiTask` 塞入通用工作流列（如无用 `workflowRunId`）**，避免污染 V1 客服任务的强绑定外键与部分唯一索引。

1. **V1 剩余数据库迁移清单（M2 零迁移；M3 仅 2 份单语句安全迁移）**：
   - **`M-01a` + `M-01b`（Phase 2 (M3a)，拆两份单语句迁移以隔离事务边界，避免 Prisma 单事务延长 `ACCESS EXCLUSIVE`）**：
     - `M-01a`：`ALTER TABLE "CustomerServiceAiTask" ADD CONSTRAINT "CustomerServiceAiTask_leased_fields_check" CHECK ("status" <> 'leased' OR ("leaseToken" IS NOT NULL AND "leaseUntil" IS NOT NULL)) NOT VALID;`
     - `M-01b`：`ALTER TABLE "CustomerServiceAiTask" VALIDATE CONSTRAINT "CustomerServiceAiTask_leased_fields_check";`
     - 执行前巡检 `status='leased' AND ("leaseToken" IS NULL OR "leaseUntil" IS NULL)`（异常行先置 `discarded_stale`），经 `npm --prefix server run db:migrate:deploy` 锁超时入口部署；若出现 `P3009` 须先备份并查 `_prisma_migrations` 与 `pg_constraint`（约束已落地且定义一致用 `--applied`，不存在或校验失败清理后用 `--rolled-back`，严禁删已登记迁移文件）。
   - **`M-02` 防饥饿锚点定案为默认方案 A（零新迁移，含统一商品上下文边界与确定性抑制处理水位）**：在 `enqueueCsAiTaskInTx` 中统一定义当前上下文分段下界 **`contextSegmentStartId`**（售前为最近一条 `PreSalesMessage(kind='product_card').id`，无则为 `0`；售后为 `0`——**`product_card` 作为上下文区间分界但自身绝不计入买家文本锚点**），并定义 **`lastProcessedBuyerBoundary = max(contextSegmentStartId, 最近有效 AI/真人公开回复处理边界, 当前分段同上下文已完成合法抑制任务 triggerMessageId)`**（排除普通 `superseded` 与撤权 `discarded_stale`，严禁以展示型 `kind='event'` 系统事件 ID 作唯一水位）；随后直接查询单会话满足 **`id > lastProcessedBuyerBoundary` 且同商品上下文**（售前附加 `contextProductIdSnapshot IS NOT DISTINCT FROM currentSourceProductId`）的最早**有效买家文本消息** `createdAt`（`kind = 'message'` 且买家角色，严格排除系统事件、内部备注与 `product_card`）作为 `burstStartedAt`，不新增列（彻底防止「商品 A 抑制后切 B」或「`A→B→A`」误选旧商品消息缩短新段人工等待期）；Phase 2 (M3a) 同步改造售后消息写入（`support/conversations.ts`、`support/tickets.ts`），与售前一致使用锁后统一数据库时钟 `dbNow` 显式写入 `SupportTicketMessage.createdAt`，消除首条消息等锁导致的时钟锚点漂移（零新迁移）。
   - **`M-03`（既定待办 `P1-01`，非本阶段业务发布）**：待全部 API/Worker 升级 M1 且回滚窗口关闭后，独立发布迁移清理 `SupportTicketMessage_sync_sender_type_trg`。

2. **Phase 0 冻结的四件套逻辑契约、参考 Prisma 蓝图与 Phase 2 (M3a/M3b) 代码落点**：
   - **代码落点（零新外部包、零新表）**：
     - `server/src/lib/ai/agent/{contracts,checkpoint,tools,confirmation,audit,orchestrator}.ts`（Phase 2 (M3a)）：纯基础设施 TS 契约与纯函数单测（严禁反向导入 `modules/*`，由 `scripts/architecture-rules.mjs` 守卫；V1 不建无调用方的持久化仓储或确认 API）。
     - `server/src/modules/customerServiceAi/linearCsPipeline.ts`（Phase 2 (M3b)）：业务层实现 `AgentOrchestrator` 端口，启动硬断言 `Tool-L0` 空注册表（`registeredTools.length === 0`）。
   - **四项逻辑能力与参考蓝图（物理表留待 V2 PoC 后定案，且全部受 `AI-R03` / `AI-R04` / `AI-R20` 约束）**：
     1. **`AgentWorkflowRun` + `AgentWorkflowCheckpoint`（对齐 LangGraph `BaseCheckpointSaver` `put()`/`getTuple()`/`list()`/`putWrites()` 语义）**：
        - `AgentWorkflowRun`：`workflowType`、`workflowVersion`、发起者、执行主体、租户作用域、状态、运行版本、截止时间、取消原因、恢复代次；
        - `AgentWorkflowCheckpoint`：`runId`、namespace、`checkpointId`、`parentId`、`schemaVersion`、并发 CAS、兼容 `pendingWrites` 与 **`CheckpointSafe<T>`** 品牌类型；
        - **`CheckpointSafe<T>` 全通道拒序列化守卫**：通过 `AiSafe<T>` 出站核验绝不等于可入检查点库；默认禁止持久化买家对话正文、AI 生成草稿/摘要正文、购买表单答案（`formAnswers`）、外部履约敏感目标（`extensionInput`/`xboardAccountLinkId`）、卡密与密码，默认仅允许状态枚举、版本号、不可变知识版本 ID 与 Opaque Ref（恢复期必重鉴权；未来 V2 如需按固定 Schema 增加具备明确范围、单位与用途约束的数字、布尔或时间戳字段，须经 V2 专项 OpenSpec 审批并补齐全通道序列化哨兵测试，且 AI 提取字段须另行满足 `AI-R20`），且序列化拒绝守卫须同时覆盖 `state`、`metadata`、`pendingWrites`、`interrupt` payload、`resume` value、SDK 异常、回调/tracing、备份、日志与 Sentry。
     2. **判别联合 `AgentToolRegistry`（工具分级 `Tool-L0 ~ Tool-L3`）**：
        - `Tool-L0`（`mode: 'none'`，工具目录必须为空；V1 客服唯一允许）；`Tool-L1`（`mode: 'read_only'`，无写副作用）；`Tool-L2`（`mode: 'propose_action'`，仅产待确认结构化意图提案，禁直接写业务表）；**`Tool-L3`（资金/发卡密/退款/改单/改钱包库存/结算/封禁/权限/裁决）永久禁止注册进模型工具目录，且绝不可借单次确认降级为 `Tool-L2`**。
        - 所有注册工具强制声明 `allowedRoles`、审计策略、幂等域、双投影 `{ observation, evidenceCard }` 与**服务端认证上下文注入身份参数**（忽略/拒绝模型传入的身份字段）。
     3. **`AgentConfirmation`（意图绑定与防重放凭证，严守 `AI-R04`，绝不成为第二套审批系统）**：
        - **签发与挂起物理分离**：因图引擎 `interrupt()` 恢复时从节点开头重执行，强制拓扑为 `只读查询与报价 → [如需表单/履约目标：业务端先填写校验并获取权威摘要] → 独立确定性签发节点（按 (workflowRunId, stepId, intentVersion) 唯一约束幂等签发/复用唯一 confirmationNonce 与 businessOperationKey） → 独立挂起节点（interrupt 释放全部 DB 事务与行锁） → 真人直连既有业务 HTTP 接口显式确认 → 既有业务服务同事务原子消费并落权威 businessResultRef → 图恢复只读收敛`。重新报价递增 `intentVersion` 并原子撤销旧确认。
        - 分离建模 `initiatorUserId` / `approverUserId` / `effectiveRole`，记录 `actionType`、`toolVersion`、`policyVersion`、目标与乐观锁版本、二次认证强度、`confirmationNonce`（**V2 计划扩展字段，既有 `POST /api/orders` 尚未解析**）、`expiresAt`/`revokedAt`、`businessOperationKey`、`businessResultRef`、`status`/`consumedAt`。
        - **订单域唯一权威指纹与跨 24h 恢复**：订单场景必须复用 `orders/service.ts` & `orders/idempotency.ts` 唯一权威 `IdempotencyFingerprint` + `computeRequestDigest`（涵盖 `formAnswers`/`extensionInput`/`xboardAccountLinkId`/`expectedXboardTargetVersion`，敏感原值仅在确定性业务边界参与摘要，绝不进模型/图/检查点）；因既有订单幂等成功记录仅保留 24h，**V2 计划将确认消费、权威 `businessResultRef` 持久化与业务提交纳入原子一致语义，并使结果映射保留期覆盖跨天恢复窗**（当前订单接口尚无此跨 24h 映射，留待 V2 专项 OpenSpec 实施）。
        - **四类错误精确分流（严防双重扣款）**：① 已证明未提交业务拒绝（`400` 售罄、`409 PRICE_CHANGED`/`CHECKOUT_CHANGED`/`LEGAL_AGREEMENT_STALE`、纽粒失配或通用积分用量增加）→ 撤销旧确认、递增 `intentVersion` 重报价；② **订单层 `409 CONFLICT`（含 `in_flight` 处理中与同键异参）、网络超时、结果未知 → 严禁撤销旧确认、严禁换键重签重下，保留原操作键只读查权威结果收敛**；③ 确认层 `409 IDEMPOTENCY_KEY_REUSED` → 仅拒本次异参请求，保留原意图核查路径；④ 跨清理窗或映射缺失无法证明结果 → **fail-closed 转人工核查（`failed_unknown_requires_human`），严禁任何自动重做（含同键重做）**。
     4. **`AgentToolCallAudit`（生产零明文审计，与 `Test-L2/Test-L2.5` 回放严格分离）**：
        - 仅记录工具名与版本、步骤序号、逻辑调用 ID、尝试次数、确认引用、脱敏结果码、耗时、受控 HMAC 摘要与 `businessResultRef`；`Test-L2/Test-L2.5` 独立使用合成或人工脱敏夹具回放，绝不依赖生产审计重建原文。

#### 2.6 V1 应用层词法基线、知识库向量化选型、增量/双写重索引与向量表预埋蓝图（Owner 2026-12-20 增补，保持 S-0 零额外 V1 迁移）

> **边界与分层声明**：当前生产数据库镜像为 `postgres:16-alpine`（不含 `pgvector` 扩展），**V1（M1–M4）严格保持零向量库、零嵌入外呼、零 PG 扩展与零额外物理表**；**V1 词法检索基线写死为应用层零扩展 `unigram + bigram` 查询覆盖率确定性打分器**（放弃 PostgreSQL `pg_trgm`，因实测中文短句场景下约半数常见问法三元组得分为 `0`；如内部合成小样本参考：`pg_trgm` Top-1 约 `33%` vs 应用层 `unigram + bigram` 覆盖率 Top-1 约 `88%` / `Recall@3` 约 `96%`——**明确标注为小样本内部参考，不作为生产验收性能承诺**）。未来仅当正式脱敏离线 `Test-L3` 证实该**应用层词法基线**召回不足且嵌入方案相对该基线带来显著净增益时，另立专项 V2 `pgvector` OpenSpec Change 激活，**严禁拿 `pg_trgm` 当稻草人对照**。为消除未来切换返工，Phase 0 按三层预埋冻结完整契约：
> - **L1 知识快照与检索字段固化（Phase 1 (M2b) 零迁移直接落地）**：在既有 `MerchantCsKnowledgeVersion.faqItemsSnapshot` JSONB 逐条固化不可变 `itemId`、稳定 `itemKey`、`question`、可选 `keywords`、发布时商家确认的可选 `questionVariants`（问法变体）、`approvedAnswer`、`assertions`，以及规范化内容指纹 `contentHash`（SHA-256 hex）与 `contentHashVersion`；**严禁在 `MerchantCsKnowledgeVersion` 主表提前添加可空 `embeddingModel`/`embeddingVersion`/`embeddingDimension` 列**（同一版本在模型迁移期须并发绑定多个向量空间，主表建列会造成一对一建模错误），亦不在 V1 快照中写入虚假默认模型或维度。
> - **L2 向量数据契约与参考 Prisma 蓝图（本节 Phase 0 冻结）**：冻结独立 `EmbeddingProfile` 与 `MerchantCsKnowledgeEmbedding` 全部预埋字段（含 `embeddingModel` / `embeddingVersion` / `embeddingDimension`）、唯一约束、增量复用与双写切流协议。
> - **L3 物理向量存储（独立 V2 OpenSpec Change）**：切换至 `pgvector/pgvector:0.8.7-pg16`（经备份恢复演练）、安装扩展、建物理表/索引、落增量任务/回填与切流。

0. **V1 应用层 `unigram + bigram` 查询覆盖率词法基线（Phase 1 M2b 共享纯函数，零 PG 扩展）**：
   - **代码落点、双候选输入来源与消除 M2b→M3 依赖倒置（`P1-R7-01`）**：在 Phase 1 (M2b) 新建共享纯函数基础设施文件 **`server/src/lib/ai/csLexicalRetrieval.ts`**（零 DB 查询、零 `modules/*` 导入、零 LLM 调用，仅接受调用方已完成权限与商品过滤的安全候选集合），由 **M2b 固定 3 类预览测试**与 **M3b 正式客服运行时**复用同一版本的分词器、打分器与候选裁切规则（严禁在 M3 重复实现导致草稿预览与线上召回漂移）；将 `retrievalPolicyVersion` 纳入既有 `previewSuiteVersion` 版本治理（规则实质升级即自动作废旧预览通过记录，零新物理列）。**显式区分两类调用方候选来源（不得以 `activeKnowledgeVersionId` 硬性阻断首次草稿预览或误读旧版本）**：
     - **M2b 固定 3 类预览来源**：`merchantCustomerService` 完成店主鉴权后，严格读取绑定当前 `draftHash` 的 `MerchantCsConfig.draftFaqItems` 候选集（支持新店首次发布前 `activeKnowledgeVersionId = null`，且已有 v1 时预览 v2 草稿绝不回退或混入旧已发布版本），按 `merchantId` 与预览商品作用域（`productId IS NULL OR productId = previewProductId`）硬过滤，并以草稿条目稳定临时引用标识（`itemKey`）送入共享纯打分器与预览 Prompt；
     - **M3b 正式运行来源**：`customerServiceAi` 按 `merchantId + activeKnowledgeVersionId + (productId IS NULL OR productId = currentProductId)`（售前叠加 `visibility.ts` 有效商品态）硬过滤不可变 `MerchantCsKnowledgeVersion.faqItemsSnapshot`，并以不可变 `itemId` 作为引用标识送入共享纯打分器与生成 Prompt。
   - **检索输入与生成模型输入严格拆分（降低 Token 与提示注入面）**：

     | FAQ 字段 | 参与服务端词法打分 | 注入客服生成 Prompt | 约束与治理边界 |
     |---|---:|---:|---|
     | `question`（标题/标准问法） | **是** | **是** | 必填纯文本，经敏感预检与 3 类预览门禁 |
     | `keywords`（关键词列表） | **是** | **否** | 选填，最多 `10` 项、每项 `<= 24` 字，去重非空，经敏感预检、计入 `draftHash` 与 `contentHash`；不可作为独立事实引用 |
     | `questionVariants`（商家确认问法变体） | **是** | **否** | 选填，最多 `8` 条、每条 `<= 80` 字，可手动填或由免费 AI 起草建议但**必经店主显式确认保存入草稿 → 敏感预检 → `draftHash` → 3 类预览门禁 → 不可变发布**；**变体仅表达同义问法，绝不承载原答案未覆盖的新增承诺、限制或数值**（后置事实核验仅依入模 `question` + `approvedAnswer` + `assertions`，不得凭变体词句放行承诺） |
     | `approvedAnswer` / `assertions` | 否 | **是** | 承载权威答复与极性/数值核验依据 |
     | 引用标识（运行态 `itemId` / 预览态 `itemKey`）与 `productId` | 排序与硬过滤 | **必要引用标识入模** | 运行态过滤 `merchantId + activeKnowledgeVersionId + (productId IS NULL OR productId = currentProductId)`；预览态过滤当前 `draftHash` 草稿与预览商品作用域；发往 LLM 仅投喂必要引用标识 + `question` + `approvedAnswer` + `assertions` |

     同时在 M2b 冻结单店 FAQ 总条数（如 `<= 200` 条）与草稿总字符上限（如 `<= 100,000` 字符），防止超大知识库拖垮应用层遍历；兼容缺少 `keywords`/`questionVariants` 的历史不可变快照按空数组参与检索，绝不改写历史不可变记录。
   - **可复现打分规则（整数基点计算，严禁跨字段拼接虚假 bigram）**：
     - **检索规范化 ≠ 知识指纹规范化**：检索时执行 NFKC、大小写折叠、全半角与空白/标点归一化（**严禁消除否定词、数值、地区与型号/版本差异**）；知识指纹 `contentHash` 另行坚持 NFC + 规范 JSON，二者解耦不混用。
     - **查询词元抽取**：以**当前触发消息为主查询**（禁无边界拼接历史消息扩大召回）；对 CJK 字符提取去重 `unigram`（基础权重 `1`）与相邻 `bigram`（基础权重 `3`），对连续 ASCII 字母数字提取完整词元（基础权重 `3`，保留如 `GPT-4` / `iOS18` 等型号/版本边界）；对每条 FAQ 的 `question`、各 `questionVariants[i]`、各 `keywords[j]` **分别独立抽取词元集合**（严禁将多字段拼接成一个字符串产生跨字段虚假 bigram）。
     - **覆盖率公式（整数基点 `0..10000` 排序与阈值比较，待 `Test-L3` 校准初值）**：查询中同一词元重复出现不加权；单条 FAQ 对同一查询词元仅取最高字段贡献（`question = 100%`、`questionVariants = 90%`、`keywords = 70%`，不因重复堆砌关键词或变体条数虚高）；`coverage = Σ(查询词元权重 × 当前 FAQ 最佳字段贡献) / Σ(查询词元权重)`。
     - **门槛、破平与预算协同**：空查询、单通用汉字、纯停用词或无有效词元不得产生高置信命中；低于最低相关性门槛的条目（含商品专属条目）不强行保留；同分破平顺序固定为 **`商品专属优先 → 稳定 itemKey 字典序`**（预览与正式运行统一按稳定 `itemKey` 破平，`itemId` 仅承担正式引用身份，彻底杜绝同分且预算仅容一条时预览与线上召回顺序漂移）；排序后按 §2.7 确定性预算**整条进出**产出 `retainedKnowledgeItemIds`（基础退换/转人工边界核心声明独立必留）。

1. **嵌入模型选型矩阵与数据出境/评测治理（V2 激活前以离线脱敏 `Test-L3` 实测为准）**：

   | 候选模型 | 原生 / 默认维度 | 输入长度 | 官方参考价格 / 百万 input tokens | 数据出境与部署要点 | V2 推荐定位（待 `Test-L3` 实测验证） |
   |---|---:|---:|---|---|---|
   | **阿里云百炼 `text-embedding-v4`**（OpenAI 兼容 `/embeddings`） | 默认 `1,024`（支持 `2048/1536/1024/768/512/256/128/64`） | `8,192` | 北京地域约 `¥0.5` | **不可仅凭品牌推定合规**：须优先选择境内接入地域且推理部署范围符合要求的配置，启用前核验数据处理条款、传输路径与实际推理地域 | **中文主站云端首选 PoC**（1,024 维落在 `vector` HNSW 索引上限内） |
   | **OpenAI `text-embedding-3-small`** | 原生 `1,536`（支持 `dimensions` 缩维，如 `1,024`/`1,536`） | `8,192` | `$0.02` | 海外云 API 涉数据出境，须符合 `ai-foundation.md` §6.3 非 ZDR 保留口径与独立隐私披露审查 | 低成本多语言候选 |
   | **OpenAI `text-embedding-3-large`** | 原生 `3,072`（支持 `dimensions` 缩维） | `8,192` | `$0.13` | 同上；原生 3,072 维超 `pgvector` `vector` 类型 HNSW 索引上限，须缩维 `<=2000` 或采用 `halfvec(3072)` | 高召回对照组 |
   | **本地自托管 `BAAI/bge-m3`**（MIT 许可） | `1,024`（Dense，另支持 Sparse/ColBERT） | `8,192` | 自托管算力成本 | 数据不出境、零按量 API 账单；但内存占用与 CPU 延迟受硬件/批量/量化影响大（当前无项目实测，不作容量承诺），在单机 8 GB 宿主新增异构推理服务会违背 `ai-foundation.md` §2.2 最小部署面 | 未来有强数据不出境要求且具备独立推理节点时的本地备选 |

   - **`pgvector 0.8` 索引能力上限说明**：`vector` 类型 HNSW/IVFFlat 索引上限为 **2,000 维**、`halfvec` 为 **4,000 维**（均为索引能力限制，非存储绝对上限）；首选 **1,024 维**为工程起点。
   - **独立离线 `Test-L3` 评测对照与 V2 立项三条件（禁止拿 `pg_trgm` 当稻草人）**：不得在未实测前把某模型标注为“实测最优”；正式脱敏评测集**严禁与商家配置的 `questionVariants` 直接重合**（防召回率虚高），覆盖中文口语/错别字、中英文商品名混排、相似 SKU 区分、激活失败与售后边界、无答案问题，分别输出应用层 `unigram + bigram` 正式基线与候选嵌入方案的 `Top-1`、`Recall@3`、`Recall@5`、`MRR@5`、无答案误命中率、**跨店/跨商品错误召回及错误引用（必须为 `0`，独立于召回率评分）**、预算裁切后真实入模 Recall、实质答复正确率、P95 延迟与单位查询成本。V2 `pgvector` 立项必须同时满足三条件：① 应用层 `unigram + bigram` 正式基线低于预设业务评测门槛；② 同一独立评测集证实嵌入方案相对该应用层基线带来实质净增益；③ 跨店/跨品错误引用为 `0` 且通过成本、隐私与备份恢复门禁。
   - **端口与出站安全门禁**：V2 在 `server/src/lib/ai/` 下抽象 `EmbeddingProvider` 基础设施端口（复用 SSRF DNS 钉扎 `createAiFetch`、独立超时、`maxRetries: 0`、封闭错误码、`AI_OUTBOUND_HARD_DISABLED` 硬开关，严禁反向导入业务模块）。**买家查询向量化单独治理**：买家提问发往 Embedding Provider 本身即第三方外呼（即使后续未调生成模型），必须同时满足有效 `aiDisclosureVersion` 与授权上下文、`outboundGate.ts` 先扫未截断原文再截断复扫、`AI_OUTBOUND_HARD_DISABLED`、独立超时与配额、零原文日志与**零原始查询向量持久化**、故障/撤权安全回退；明确隔离**离线知识嵌入预算、在线查询嵌入预算、生成模型预算**三本账，向量调用绝不扣减商家有效回复权益；现有 `AI-R03-EX1` 不自动授权新增第三方嵌入数据处理，V2 独立 Change 须明确隐私披露覆盖范围。

2. **增量更新、内容复用 vs 版本归属、即时失效与五态双写切流**：
   - **区分内容身份与版本归属（发布扫描 `O(N)`、新增嵌入 `O(Δ)`）**：
     - 冻结不可变 **`EmbeddingProfile`**，其规范化指纹 **`embeddingProfileKey`** 覆盖全部 8 项影响向量兼容性的维度：`provider`、`model`、`modelVersion`、`dimension`、`documentTemplateVersion`、`queryTemplateVersion`、`normalizationVersion`、`distanceMetric`；业务内容规范化由独立 **`contentHashVersion` + `contentHash`** 表达（严格区分于检索时 NFKC 规范化：`contentHash = SHA-256(canonicalJson({ productId, question, keywords, questionVariants, approvedAnswer, assertions }))`，明确定义空值、Unicode NFC 规范化、对象键排序以及 `keywords`/`questionVariants`/`assertions` 的去重与稳定规范顺序——增删关键词或问法变体必同时改变 `draftHash` 与 `contentHash`，任一规范规则升级必递增 `contentHashVersion`）。
     - **常规知识版本发布（增量，非全量重嵌）**：发布 `v(N+1)` 时对比新旧条目集合（扫描比对 `O(N)`），仅对新增或内容变更的子集执行嵌入外呼（`O(Δ)`）；同店跨版本复用必须严格匹配**四元复用键 `(merchantId, embeddingProfileKey, contentHashVersion, contentHash)`**——命中则零嵌入 API 调用复用既有向量值，且**必须为 `v(N+1)` 建立独立版本归属绑定**（初版单表复制向量值，规模扩大后可拆内容向量缓存表与版本绑定表，**严禁跨商家复用，亦严禁跨 `contentHashVersion` 无条件复用**，V2 须补跨摘要版本禁复用测试）；删除条目不建立新版本绑定。发布事务绝不持 DB 锁调外部嵌入 API，异步构建完成前检索无缝回退作用域全量/词法召回（`AI-R05`）。
   - **删除 / 下架 / 归档 / 回滚即时失效与受控生命周期**：
     - **SQL 作用域过滤 ≠ HNSW 物理预过滤**：检索 SQL 必须始终强制前置 `merchantId = $mid AND knowledgeVersionId = $activeKnowledgeVersionId AND embeddingProfileKey = $activeProfileKey AND status = 'ready' AND (productId IS NULL OR productId = $currentProductId)`（售前叠加 `visibility.ts` 验 `status='active' AND archivedAt IS NULL`）保证**跨租户/跨品绝对零泄露**（即使召回不足也绝不可放宽过滤补齐 Top-K）；召回完整性方面，小规模知识库优先作用域过滤后精确向量搜索，规模增长后再评估 HNSW + `pgvector 0.8` iterative scan、分区或部分索引；召回条目必须**回表关联当前不可变 FAQ 快照同步核对 `itemId`、`contentHashVersion` 与 `contentHash`**，绝不信任向量表内冗余旧文本。
     - 向量作为受控派生数据治理（非匿名数据）：`pending`/`failed` 绝不参与召回；删除、暂停、撤权、下架与版本切换经查询及授权谓词瞬间失效；历史回滚若目标版本仍在保留窗未 GC 则立即命中，否则降级词法并触发增量补嵌；`defineLeasedCron` GC 仅清理不再被任何有效版本、在途回填任务或回滚窗口引用的向量；备份恢复后默认硬禁外呼并核对 profile 兼容性与覆盖率。
   - **模型 / 版本 / 维度切换五态双写切流（严禁原地覆盖或并发发布假阳性切换）**：
     ```text
     OLD_ACTIVE → DUAL_WRITE_BACKFILL → VERIFY_AND_CATCH_UP → NEW_ACTIVE_ROLLBACK_WINDOW → OLD_PROFILE_GC
     ```
     ① **版本集合串行化与修订号（V2 启用向量切流协议时激活，V1 零迁移）**：影响有效知识版本集合的写操作（发布、回滚、归档）按严格单调锁序前置获取 `Slot 2 (SHARE)`（`2 SHARE → 4 SHARE → 6 EX → 8 EX`）并递增单调的 **`embeddingCoverageRevision`**，与切流的 `Slot 2 (EXCLUSIVE)` 严格串行化；② 开启双写时递增 **`embeddingMigrationEpoch`**（迁移代次）并创建目标 profile 空间/索引（不同维度使用独立维度表或定长列/按需 `halfvec`）；③ `DUAL_WRITE_BACKFILL` 期间全部发布、回滚、归档同时维护新旧两套目标（读路径仍 100% 走旧 profile）；④ 后台受租约、限速、离线预算与 `AI_OUTBOUND_HARD_DISABLED` 保护的幂等回填 Worker 写回时同时校验**租约 + 目标 `embeddingProfileKey` + `generationEpoch`（迁移代次）CAS**（防止迟到回填或同一 profile 再次启用时的旧代次任务覆写）；⑤ `VERIFY_AND_CATCH_UP` 锁外扫描核验当下全部有效知识版本的目标 profile 100% 覆盖率及离线 `Test-L3` 召回门槛，并记录扫描对应的 `(embeddingMigrationEpoch, targetProfileKey, embeddingCoverageRevision)`；⑥ 切流短事务在 `Slot 2 (EXCLUSIVE)` 获锁后**仅对 `(embeddingMigrationEpoch, targetProfileKey, embeddingCoverageRevision)` 执行原子 CAS**并更新配置指针（绝不在锁内全量扫描或调嵌入 API）——若期间有并发发布/回滚/归档导致 `embeddingCoverageRevision` 或代次变化，立即拒绝切流并退回 `VERIFY_AND_CATCH_UP`（V2 须补「覆盖率 100% 核验后、切流前并发发布被拒」验收反例）；⑦ `NEW_ACTIVE_ROLLBACK_WINDOW` 期间保持旧 profile 增量更新直至回滚窗结束再进入 `OLD_PROFILE_GC`（若因成本必须切流瞬间停写旧 profile，则显式约定回滚时先降级词法召回并补齐差集，不承诺即时全量向量回滚）。

3. **向量表预埋字段参考 Prisma 蓝图（Phase 0 冻结字段语义，V2 独立迁移纯加法落地）**：
   - **`MerchantCsKnowledgeEmbedding`（参考蓝图，V1 零建表）**：
     - 预埋模型元信息字段：`embeddingProvider String`、`embeddingModel String`、`embeddingVersion String`、`embeddingDimension Int`（`CHECK > 0`）、`documentTemplateVersion String`、`queryTemplateVersion String`、`normalizationVersion String`、`distanceMetric String`（如 `cosine`）、`embeddingProfileKey String`（上述 8 项规范化生成）；
     - 归属与指纹字段：`merchantId Int`、`knowledgeVersionId Int`、`knowledgeItemId String`、`productId Int?`、`contentHashVersion String`、`contentHash String @db.Char(64)`；
     - 生命周期与可空向量载荷字段：`status String`（`pending | ready | failed`，CHECK：`status <> 'ready' OR (embedding IS NOT NULL AND readyAt IS NOT NULL)`，**严禁用零向量占位表达 `pending`/`failed`**）、`readyAt DateTime? @db.Timestamptz(3)`、`lastErrorCode String?`、`generationEpoch Int`、`embedding Unsupported("vector")?`（**可空**；V2 实际列按目标 profile 采用可空定长 `vector(N)` 或 `halfvec(N)`）、`createdAt`/`updatedAt`；
     - 关键索引：`@@unique([merchantId, knowledgeVersionId, knowledgeItemId, embeddingProfileKey])`（版本归属唯一）、`@@index([merchantId, embeddingProfileKey, contentHashVersion, contentHash])`（同店同 profile 同摘要版本跨版本内容复用，禁跨店/跨摘要版本无条件复用）、`@@index([merchantId, knowledgeVersionId, embeddingProfileKey, productId, status])`（查询作用域过滤）。
   - **配置侧预埋指针（V2 接入 `AiRuntimeConfig` 或受 `Slot 2` 保护的独立配置表）**：`activeEmbeddingProfileKey String?`、`backfillEmbeddingProfileKey String?`、`embeddingMigrationEpoch Int`、`embeddingCoverageRevision BigInt`（V1 为空/未启用）。

#### 2.7 上下文压缩策略、短期记忆与长期记忆设计及预埋字段蓝图（Owner 2026-12-20 增补，保持 S-0 零额外 V1 迁移）

> **三层分层与合规边界声明**（采用「V1 实施层 / Phase 0 契约层 / 未来激活层」命名，不引入裸 `L1/L2/L3` 避免与 `Prompt-L*`/`Tool-L*`/`Test-L*` 混淆）：
> - **V1 实施层（Phase 2 (M3) 零新迁移直接落地）**：在 `customerServiceAi/projection.ts` 落地确定性上下文预算分配器、完整性保护的近期消息滑窗与既有权威会话列实时投影；在 `server/src/lib/ai/agent/contracts.ts` 仅预留**领域无关**的通用上下文/记忆端口类型与安全守卫（严禁在 `lib/ai/agent/` 写入客服特有字段、锁序或商品 SQL）。**V1 严格禁止调用滚动摘要模型（包括即时生成后再喂给客服模型的无落库摘要），严格禁止持久化任何 AI 滚动摘要与长期记忆，绝不放宽 `AI-R03`、`AI-R03-EX1`、`AI-R20` 与 `ai-foundation.md` §8**。
> - **Phase 0 契约层（本节冻结）**：冻结上下文压缩、滚动摘要、短期工作记忆与四作用域长期记忆（`buyer_global` / `buyer_shop` / `merchant_shop` / `merchant_owner_personal`）的完整设计规则、门禁、隔离与参考 Prisma 预埋字段蓝图（V1 零建表、零迁移）。
> - **未来激活层（V1.5 / V2 独立专项 OpenSpec Change）**：按实际业务触发另立独立变更——须同步审批 **`AI-R20`（结构化摘要/确认记忆留存例外）与 `ai-foundation.md` §8 第 3 条（核验派生摘要作为后续受限模型输入授权）**（严禁修改 §3.4 `AI-R03-EX1`），升级 `privacy` 至 `v1.3+`（明示范围/保留期/跨店隔离/关闭与删除权，禁回溯老会话），同步交付用户与店主自助查看/编辑/删除/关闭控制面、物理迁移及专项并发安全测试。

1. **上下文压缩策略（三维度解耦、`AI-R13` 预算策略与滚动摘要蓝图）**：
   - **明确区分三个正交维度（不矛盾、不混用）**：

     | 维度 | 冻结规则 |
     |---|---|
     | **指令优先级** | 保持既有 `Prompt-L0 > Prompt-L1 > Prompt-L2 > Prompt-L3 > Prompt-L4`；平台安全与业务红线不可被任何下层指令覆盖 |
     | **事实权威性** | **实时 PG 领域事实（`Prompt-L3 facts`）> 当前生效不可变知识版本 `activeKnowledgeVersionId`（`Prompt-L2 declared`）> 近期未压缩原文（`Prompt-L4 recentVerbatimTurns`）> 滚动摘要（严格 `untrusted` 派生视图）> 长期记忆偏好提示（仅表达/非交易偏好）** |
     | **预算保留优先级** | `平台规则与输出 Schema` → `实时领域事实与必要会话状态` → `当前买家触发消息（语义完整）` → `商家核心边界与整条 FAQ` → `近期原文滑窗` → `未来滚动摘要` → `未来长期偏好` |

     - **四条事实冲突与权威铁律**：① 商家 FAQ 声称「支持退款」绝不能覆盖当前订单是否具备退款资格的领域事实判断；② 买家近期原文可纠正滚动摘要，但绝不能凭买家原文改变数据库订单或权益状态；③ 未知的实时事实必须保持 `null`（`AI-R15`），绝不用历史摘要、商家话术或长期记忆填补；④ **历史 AI 回复不具备事实权威性，绝不可升级为 `facts`，亦绝不可作为 `citedKnowledgeItemIds` 知识引用来源**。
   - **`AI-R13` 预算策略、四态区分与触发消息语义完整护栏（付费客服 feature 专属契约，V1 Phase 2 (M3b) 落地；既有 Copilot 与经营 Agent 维持各自既有结构与预算口径不变）**：
     - **固定保留三大结构分区**：付费客服出站 `AiSafe<T>` 始终保留 `facts`、`declared`、`untrusted` 三个结构分区，严禁静默丢弃整个分区；`recentVerbatimTurns`、未来 `rollingSummary` 与未来 `longTermMemoryHints` 均作为 `untrusted` 内的可选槽位并携带结构化裁切信息。
     - **内存态 `ContextBudgetReport`（零正文，供观测与测试，不入 DB 原文）**：`{ policyVersion, maxContextChars, maxInputTokens, reservedOutputTokens, safetyMarginTokens, estimatedInputTokens, finalContextChars, truncated, omittedSections, droppedHistoricalTurns, droppedKnowledgeItems }`；出站 Context 仅携必要裁切标记，**严禁通过标记泄露未授权或已关闭的记忆是否存在**。
     - **四态严格区分**：① 从未具备该数据 → `null` 或空集合；② 功能未授权或已关闭 → 按无数据处理，**不向模型透露原因**；③ 因预算省略已授权数据 → `truncated: true` 与允许的省略标识；④ 必要分区无法完整容纳 → **`AI-R13` fail-closed 拒绝外呼**（零 `AiGeneration`、零上游尝试预算占用、零商家有效额度扣减，转 `waiting_human`）。
     - **当前触发消息语义完整、整条 FAQ 与按 `action` 判别的本次入模引用集合护栏**：先经 `outboundGate.ts` 对完整未截断原文完成敏感扫描（即使当前触发消息超单条预算，亦须先完成未截断敏感扫描后再转人工）；预算缩减时优先裁切历史原文、摘要、偏好与低相关 FAQ。**当前触发消息作为语义完整的必要输入，不做容易反转否定语义的普通尾部硬截断**（例如「我想退款……但已解决不需要退了」截去后半句将造成严重误判）——当当前触发消息超过单条安全预算无法完整保留语义，或裁切全部可选槽位后必要分区仍超特征硬上限时，直接 **fail-closed 转 `waiting_human`** 零外呼。**FAQ 严格整条进出**（基础退换/转人工边界核心声明独立必留；按 §2.6.0 `csLexicalRetrieval.ts` 得分排序，绝不半截腰斩单条 FAQ 造成极性或数值残缺），投影器在服务端内存保留本次实际入模条目集合 **`retainedKnowledgeItemIds`**。发布核验器严格按 **`action` 判别引用契约**（`P1-R6-01`）：① 仅 **`action='reply'`** 强制要求 `citedKnowledgeItemIds` 非空且严格满足 `citedKnowledgeItemIds ⊆ retainedKnowledgeItemIds`（引用属当前已发布版本但已被预算裁切掉的同商品条目或伪造非空引用一律拦截）；② **`action='clarify'`** 强制 `citedKnowledgeItemIds=[]` 且满足全部既定免扣澄清条件；③ **`action='handoff'`** 强制 `replyText=null`、`citedKnowledgeItemIds=[]`、`handoffReason` 非空。显式区分两类 `retainedKnowledgeItemIds = []` 空集来源（词法检索零命中，或检索有命中但预算裁切后全部候选被剔除）：**两种空集下均禁止全部 `action='reply'`，但仍允许满足全部确定性条件的 `action='clarify'`（零扣额度）或合法 `action='handoff'`**。近期原文滑窗从最近向前整条纳入（上限 `12` 条，**不包含且不重复计入当前触发消息**），滑出更早历史时置 `truncated: true`。
     - **工程预算起始值与上下文硬顶安全初值（待 `Test-L3` 校准，非现有配置事实）**：

       | 参数 / 分区 | 建议初值 / 软目标占比 | 硬顶与裁切规则 |
       |---|---:|---|
       | `maxContextChars` / `maxInputTokens` | `12,000` 字符 / `8,192` tokens | 付费客服最终序列化请求体硬上限；实际输入上限取 `min(featureMaxInputTokens, modelContextWindow - maxOutputTokens - safetyMarginTokens)` |
       | `maxOutputTokens` / `safetyMarginTokens` | `1,024` / `512` tokens | 输出与协议开销预留，绝不挤占 |
       | 当前触发消息单条预算 / 近期滑窗上限 | `2,000` 字符 / `12` 条 | 触发消息优先语义完整保留（超限先扫敏再直转人工）；近期滑窗不含触发消息 |
       | 平台规则与输出 Schema / 实时事实与会话状态 | `20%` / `10%` | 必要分区，不可裁切 |
       | 当前买家触发消息 | `15%` | 仅出现一次，超单条预算直转人工 |
       | 商家知识与 FAQ | `30%` | 核心边界必留，FAQ 整条进出并输出 `retainedKnowledgeItemIds` |
       | 近期原文滑窗 | `20%` | 从最近向前整条纳入（最多 `12` 条） |
       | 未来滚动摘要 / 未来长期偏好（V1 未启用） | `4%` / `1%` | 可最先整体省略（V1 让渡给近期原文与 FAQ） |

       字符硬顶严格可验；多协议无精确 tokenizer 时的 Token 估算属保守门禁（**不宣称为所有自定义模型 tokenizer 的严格数学上界**），模型上下文窗口未知/不足或估算超限时 fail-closed 拒调模型；若真实 `AiGeneration.inputTokens` 持续显著高于估算值则触发告警并暂停未经验证的模型配置。**所有廉价防护（渠道日限额、频控、熔断、模板降级）必须先于昂贵模型调用**，未来 V1.5/V2 滚动摘要绝不得为已触达限额或熔断的请求执行。
   - **长会话滚动摘要蓝图与增量协议（V1 禁止调用含即时无落库摘要；V1.5/V2 独立 Change 激活）**：
     - **双重规则授权前置**：未来滚动摘要持久化触及 `AI-R20`，而将摘要重新送入后续客服模型调用同时触及 **`ai-foundation.md` §8 第 3 条**（禁止模型输出作为其他调用参数），独立 Change 必须同时显式审批这两项边界，绝不修改当前 §8 冻结规则或 §3.4。
     - **既有代码披露差异核实与 AI 回复准入边界**：已核实 `server/src/modules/preSales/aiPublish.ts:25` 与 `server/src/modules/support/aiPublish.ts:26` 均未向 AI 公开回复写入 `aiDisclosureVersion`；因此不可假设全部公开消息天然带买家披露版本。V1 严格按逐消息披露证据过滤（缺失有效披露证据绝不外发，严禁凭单条已披露消息推定整段历史获授）；V2 若需纳入已发布 AI 回复，须在独立 Spec 明确来源授权链、知识版本与可再处理依据，且**已失效知识版本下的历史 AI 回复默认不进入新摘要**。
     - **统一记忆治理代次快照 `MemoryGovernanceSnapshot` 与单删派生一致性（`P2-R7-01`）**：① **`ConversationContextSummary`（滚动摘要）严格禁止消费或内嵌任何长期偏好内容**（仅压缩当前会话已披露对话原文，与长期记忆完全正交，单删任一长期偏好天然零污染摘要）；② 所有可能消费或受记忆授权影响的派生对象与在途任务，统一冻结适用作用域的完整治理快照 `{ globalConsentEpoch, globalMemoryGeneration, shopConsentEpoch?, shopMemoryGeneration?, merchantOwnerEpoch?, referencedMemoryKeys: Array<{ scope, purpose, category, memoryKey, keyDeletionVersion }> }`（仅逻辑键与整数代次，零明文，符合 `CheckpointSafe<T>`；摘要与未引用偏好的检查点该列表为空，凡引用长期偏好的 V2 检查点或工作记忆必须登记实际消费的全部逻辑键及其当时 `keyDeletionVersion`）；**无论是创建首条摘要、合并更新摘要（联合 `summaryRevision` CAS）、还是恢复检查点，都必须在同一受保护短事务内复核作用域代次并逐项核验 `referencedMemoryKeys` 的当前 `keyDeletionVersion`，任一代次失配（含单删其所依赖的偏好 A）立即丢弃不写回，同时保持同作用域其他未被删除的权威偏好 B 有效**。
     - **增量滚动协议与防并发/防漂移约束**：`读取当前授权与完整 MemoryGovernanceSnapshot → 确定连续待压缩历史区间（与近期原文滑窗严格不重叠，严禁跨越未披露历史分界） → 检旧摘要/权限/披露/商品/订单快照 → 完整未截断敏感扫描与独立摘要预算预留（受 AI_OUTBOUND_HARD_DISABLED 保护，绝不扣商家有效回复权益额度） → 释放 DB 锁调摘要模型 → 封闭结构化输出核验与二次敏感扫描 → 短事务重鉴权 + 完整 MemoryGovernanceSnapshot 复核 + summaryRevision CAS（首条摘要以单会话单活跃部分唯一索引 + 无既有活跃行断言原子创建） → 成功写入/替换或丢弃过期结果`。同一来源区间与旧 `summaryRevision` 至多接受一次新结果，迟到旧任务只能丢弃不可覆写；新消息到达只要原覆盖前缀与授权代次仍有效不必一律废弃旧前缀摘要；达到 `rollCount` 上限时从仍获授权源消息重建，无法安全重建则丢弃；摘要失败降级纯原文滑窗，主回复链路绝不等待摘要完成（`AI-R05`）；未来摘要行锁须严格置于会话、配置与权益锁之后，严禁持摘要锁反向申请领域锁（具体槽位留待 V2 定案）。
     - **`ConversationContextSummary` 预埋字段参考 Prisma 蓝图（V1 零建表）**：
       - 归属与防 ABA 锚点：`id`、`channel`（对齐既有 `CustomerServiceAiTask`/`CsTaskChannel` 枚举 **`pre_sales | after_sales`**，其中 `after_sales` 严格限定为商家订单售后会话 `SupportTicket.channel = 'merchant'`，绝不纳入平台自营工单 `platform` 或 `ban_appeal`）、`conversationId Int`、`merchantId Int`、`buyerUserId Int`、`sourceProductIdSnapshot Int?`、**`productContextEpoch Int`**（独立商品上下文代次或最近有效 `product_card` 消息 ID，根治 `A→B→A` 复活旧商品摘要，区别于普通追问也递增的 `buyerMessageEpoch`）、`knowledgeVersionIdSnapshot Int?`、`configAuthEpochSnapshot Int`、完整 **`MemoryGovernanceSnapshot` 字段**（`globalConsentEpochSnapshot Int`、`globalMemoryGenerationSnapshot Int`、`shopConsentEpochSnapshot Int?`、`shopMemoryGenerationSnapshot Int?`、`merchantOwnerEpochSnapshot Int?`）、`orderStateDigestSnapshot String? @db.Char(64)`、`latestOrderStatusEventIdSnapshot Int?`；
       - 增量区间与版本控制：`sourceFromMessageId Int`、`coveredUpToMessageId Int`（增量游标，不单独承担授权判断）、`coveredMessageEpoch Int`（覆盖时业务代次快照）、`summaryRevision Int @default(1)`（并发写回 CAS）、`rollCount Int @default(1)`、`summarySchemaVersion String`、`promptVersion String`、`summarizerModel String`、`summarizerVersion String`、`disclosureVersion String`、`retentionPolicyVersion String`；
       - 受控内容与生命周期：`structuredSummaryJson Json?`（仅 `status = 'active'` 时非空，仅封闭结构化短字段、零 S 级/卡密/金额/退款结论；退出 `active` 时置 `NULL` 清除明文，CHECK `(status = 'active') = ("structuredSummaryJson" IS NOT NULL)`）、`summaryCharCount Int`、`estimatedTokens Int`、`status String`（`active | invalidated | expired`）、`invalidatedReason String?`、`invalidatedAt DateTime? @db.Timestamptz(3)`、`expiresAt DateTime @db.Timestamptz(3)`、`createdAt`/`updatedAt`；
       - 关键约束与索引：单会话仅允许一条活跃摘要（`UNIQUE (channel, "conversationId") WHERE status = 'active'`，彻底规避可空列 `NULL` 唯一陷阱；切商品、关会话、撤权或记忆清空立即将旧活跃行置 `invalidated` 并清空 `structuredSummaryJson`），创建首条摘要、读取与写回 CAS 强制在受保护事务内联合校验完整 `MemoryGovernanceSnapshot`、`productContextEpoch`、`sourceProductIdSnapshot IS NOT DISTINCT FROM $currentProductId`、`knowledgeVersionIdSnapshot`、`configAuthEpochSnapshot` 与 `summaryRevision`（根治 `A→B→A` 复活、删除后旧派生回写与并发覆写），另建 `[expiresAt]` 定期物理清理索引与 `[buyerUserId]` 账号注销清理索引。

2. **短期记忆（会话内任务状态与已确认事实的结构化留存）**：
   - **严格数据类型与持久化分层（严守 `AI-R15`/`AI-R16` 与 §2.5 `CheckpointSafe<T>` 默认拒绝边界）**：

     | 数据类别 | 内存可用 | V2 Checkpoint 可保存（默认仅枚举/版本/知识版本 ID/Opaque Ref） | 可进入 `facts` |
     |---|---|---|---|
     | 当前订单、商品与权益实时状态 | 是 | 仅 Opaque Ref 与版本 | **重查 PG 并重鉴权后允许** |
     | 确定性完成的业务步骤（`system_verified`） | 是 | 枚举与 `businessResultRef`（时间戳需 V2 Schema 审批） | **重查后允许** |
     | 买家自述设备类型 / 结构化槽位 | 是 | 默认仅封闭枚举或 Opaque Ref（**禁自由字符串**；有限数字/布尔/时间戳须经 V2 专项审批按固定 Schema 限范围/单位/用途并过全通道序列化测试） | **否** |
     | 未解决问题清单 | 是 | 仅固定 `questionCode[]` 枚举 | **否** |
     | 买家自由文本描述 | 仅按披露允许 | **禁止** | **否** |
     | 模型推断的故障原因 | 仅临时建议 | **默认禁止** | **否** |
     | 已填写购买表单（`formAnswers`） | **禁止入模型** | **禁止** | **否** |

   - **四项硬防线与 V1/V2 落点**：① `completedCheckSteps[]` 强制区分 `system_verified` 与 `user_reported`；② `authoritativeFactRefs` 仅供服务端恢复重查，**严禁将数据库主键、摘要哈希或内部版本号直接暴露给模型**（同理，V1 的 `initialProductId` 仅用于审计与历史核验，切商品后不入当前模型上下文；`orderStateDigest` 仅作服务端一致性校验，不作模型可见事实）；③ **双重合规声明**：任何突破 §2.5 `CheckpointSafe<T>` 默认枚举/版本/Opaque Ref 范围的数字、布尔或时间戳字段均须 V2 专项审批 + 全通道序列化哨兵测试；且若槽位由 AI 提取，**即便为结构化枚举，在 V2 仍须独立评审 `AI-R20` 留存授权，绝不可凭 `CheckpointSafe<T>` 类型品牌自动获得 `AI-R20` 豁免**；④ **V1 零新表零新列**（纯实时投影既有会话权威列），V2 嵌入 `AgentWorkflowCheckpoint` 的 `CheckpointSafe<SessionWorkingMemory>` 子载荷（预埋逻辑字段：`workingMemorySchemaVersion`, `conversationRef { channel('pre_sales'|'after_sales'), conversationId, merchantId }`, `productContextEpoch`, 完整 **`memoryGovernanceSnapshot`**（含逐项 `referencedMemoryKeys[]` 与 `keyDeletionVersion`，恢复期必在事务内重验，任一引用键单删或作用域代次变更立弃）, `activeTaskType?`, `activeTaskStage?`, `authoritativeFactRefs`, `unverifiedSlots[] { slotKey, value(默认封闭枚举/Opaque Ref；V2 审批后可限范围数字/布尔), verified: false, sourceMessageId }`, `completedCheckSteps[] { stepCode, verificationKind }`, `questionCodes[]`, `expiresAt`），切商品、人工接管、会话关闭、记忆治理代次/引用键变更或超 TTL 失效清理，绝不自动晋升为长期记忆。

3. **长期记忆（作用域隔离、交易事实边界、防间接泄露、防删除复活与 `AI-R20` 协调）**：
   - **交易事实与偏好严格解耦（核实 `schema.prisma` 真实字段）**：
     - 续费周期与订阅到期时间属易变交易事实，权威真源在 `Order`（`Order.validityDaysSnapshot` / `Order.renewalOfOrderId`，`schema.prisma:1289-1292`）与 **`DeliveryRecord.expiresAt`（`schema.prisma:1649-1652`）**，**严禁抄写为静态长期记忆文本**；因 `DeliveryRecord` 同时承载 S 级 `content`/`structuredContent`，**未来买家续费助手必须通过订单领域提供的确定性脱敏接口仅获取授权后的到期日期与续费资格，严禁让 AI Projection 直接查询或接收完整 `DeliveryRecord`**。
     - 严格区分三类概念：“我喜欢提前 7 天提醒” = **偏好（长期记忆）**；“我的订阅 12 月 31 日到期” = **实时业务事实（领域接口）**；“我允许系统自动续费” = **独立交易授权（严禁由记忆偏好推导）**。
     - 商家话术同样二分：退款政策、金额承诺、服务期限与 FAQ 事实**必须经既有 `MerchantCsKnowledgeVersion`（四项草稿 + 3 条预览门禁 + `authEpoch`）发布**，长期记忆绝不可旁路审核或覆盖 `Prompt-L0/L1`；语言风格与礼貌结束语限**预设枚举**（禁自由文本绕过审核）；**店铺可继承配置（`merchant_shop`）与店主个人经营习惯严格分离**——个人经营报表周期/关注指标归独立个人偏好域（`merchant_owner_personal`，绑定 `(ownerUserId, merchantId)`），严禁写入 `merchant_shop`。
   - **作用域强逻辑隔离矩阵与封闭 `purpose → allowedAudience` 映射（数据库查询与服务端授权强制逻辑隔离，跨租户/跨店返回 `404`）**：

     | 作用域 `scope` | 归属与默认状态 | 允许 `purpose` → `allowedAudience`（封闭映射）与防泄露红线 |
     |---|---|---|
     | **`buyer_global`** | 买家本人（`ownerUserId`, `merchantId=NULL`） | `buyer_assistant` → `buyer_self_assistant_only`；仅买家本人平台助手可读、买家可写删；**绝对禁止向任何商家端或商家 AI 客服 Prompt 暴露** |
     | **`buyer_shop`** | 买家本人按店独立（`ownerUserId`, `merchantId`；**默认关闭，按店明确授权**） | `buyer_chat_style` → `buyer_shop_cs_runtime_only`；仅限该买家在该指定店铺已授权服务；经 SQL 强制 `(ownerUserId, merchantId)` 逻辑隔离，店铺 A 与店铺 B 零互通；商家后台无原始买家画像视图；**防通过 AI 回复间接暴露画像**：① 仅允许自然适配语气/详略，严禁宣称、枚举或解释已保存哪些记忆；② 首发仅开放低风险语言/详略等表达偏好，设备信息等具画像价值字段须单独评估；③ 严禁向模型暴露列举、导出或查询记忆来源的工具 |
     | **`merchant_shop`** | 店铺可继承配置（`merchantId`, `ownerUserId=NULL`） | **仅限** `merchant_cs_style` → `merchant_cs_runtime_and_owner_staff_readonly`；仅本店 `active` 未封禁 `owner` 读写删、在职 `staff` 按权限只读，非本店 `404`；**严禁存放店主个人经营习惯**，绝不跨店共享 |
     | **`merchant_owner_personal`** *(独立个人偏好域)* | 店主个人经营习惯（`(ownerUserId, merchantId)`，随换主/离职立废） | **仅限** `merchant_ops_pref` → `owner_self_workbench_only`；仅该在任店主本人经营助手可读/写/删；**严禁进入买家聊天 Prompt、严禁对普通在职客服可见、店主变更后绝不继承并立废** |

   - **严格写入门禁（`AI-R03`）与删除/关闭防并发复活及防 ABA 机制**：
     - **严禁 LLM 静默后台写长期记忆**；合法写入仅限 `user_explicit`（买家显式设置）、`merchant_explicit`（店主显式设置）与 `ai_confirmed_proposal`（V2 `Tool-L2` 提案经归属方在 UI 显式确认后由确定性业务接口落库）；写入前强制执行五重门禁（总开关与同意版本 → Ajv 封闭白名单 Schema 禁大段自由文本 → `outboundGate.ts` 敏感/注入/越权承诺扫描 → 作用域唯一键幂等与条数上限 → 零正文元数据审计与 TTL）。
     - **并发删除复活与同键删除重建防 ABA 护栏（三正交代次：`consentEpoch` + `memoryGeneration` + 独立单键 `keyDeletionVersion` + `merchantOwnerEpoch` + `expectedMemoryId/expectedVersion`）**：
       - **严格冻结三类正交代次语义（`P2-R6-01`）**：① **`consentEpoch`**（置于 `AiMemoryPreference`）：授权变更、撤回或重新同意时递增；② **`memoryGeneration`**（置于 `AiMemoryPreference`）：作用域级清空、关闭或批量失效时递增（买家全量关闭/清空同时递增 `buyer_global` 主控与全部既有 `buyer_shop` 行代次；所有 `buyer_shop` 读/写/摘要合并/检查点恢复必须联合校验 `buyer_global` 主控与本店 `buyer_shop` 完整 `MemoryGovernanceSnapshot`）；③ **`keyDeletionVersion`**（置于独立逻辑键持久治理槽位蓝图 `AgentLongTermMemoryKeyState`，按完整归属 + `scope` + `purpose` + `category` + `memoryKey` 唯一）：单个逻辑键删除或过期退出 `active` 时单调递增、**永不回退**，且**单项删除绝不递增作用域级 `memoryGeneration`**（同作用域其他活跃偏好 B 以及 `buyer_global` 单删后的 `buyer_shop` 偏好均保持有效；物理清理已删除/过期历史行绝不抹除或回退 `keyDeletionVersion`；首次创建同一逻辑键槽位必须依赖完整作用域唯一约束与原子创建/认领，防止两个并发首创同时以 `keyDeletionVersion=0` 通过检查）；另保留 **`merchantOwnerEpoch`**（店铺换主递增）。
       - **更新提案与新建提案严格区分防 ABA**：① **更新类提案**必须绑定不可复用的 **`expectedMemoryId + expectedVersion`** 以及当时完整 `MemoryGovernanceSnapshot`（含该键 `keyDeletionVersion`）执行 CAS，**严禁 CAS 失配后退化为 upsert**（彻底阻断「提案生成基于 `id=10,v1` → 单删递增 `keyDeletionVersion` → 用户同键重建 `id=11,v1` → 旧提案晚到确认覆盖新偏好」ABA）；② **新建类提案**必须绑定当时完整 `MemoryGovernanceSnapshot`（含目标键当时 `keyDeletionVersion`）且断言目标键当前不存在活跃行，严禁借「当前无 `active` 行」绕过期间已发生的删除或清空/重建；
       - **退出活跃即清正文与不可逆清理**：所有读取、写入、摘要创建/合并与检查点恢复必须在受保护事务内校验对应治理代次；记忆退出 `active`（`deleted` 或 `expired`）时**强制将 `valueJson` 置 `NULL` 清除明文**（仅留无内容治理代次与必要审计，绝不留可恢复明文副本）；删除后重新开启绝不自动恢复旧记忆；数据库备份恢复不得复活过期同意或已被删除的记忆。
   - **全生命周期治理规则**：
     - **买家注销**：清理本人 `buyer_global`/`buyer_shop` 记忆、偏好、键代次及派生摘要，保留依法或按既有规则须保存的交易订单与协议证据；
     - **买家撤回授权**：即时停用，递增 `consentEpoch`/`memoryGeneration` 并清空记忆正文及派生数据；
     - **店铺暂停（`suspended`）**：禁止该店记忆注入、更新及自动处理，保留既有允许的人工业务路径；
     - **店铺关闭**：按明确保留策略清理店铺作用域记忆、个人经营偏好与派生摘要；
     - **客服离职或撤权**：立即失去访问资格，不删除仍归店铺或买家所有的记录；
     - **店主变更**：递增 `merchantOwnerEpoch`，强制失效并清空原店主 `merchant_owner_personal` 个人经营偏好（绝不继承），并要求新店主重新确认 `merchant_shop` 管理授权。
   - **与 `AI-R20` 摘要留存规则的协调**：
     - **V1 零放宽**：保持 `AI-R20` 与 §3.4 `AI-R03-EX1` 原文零改动，不落库任何 AI 滚动摘要与 AI 提取长期记忆；
     - **未来 V1.5/V2 激活前置**：① 纯用户/店主显式提交的封闭枚举配置属业务偏好设置（仍须零敏感、零正文进日志/Sentry）；② AI 滚动摘要（`ConversationContextSummary`）与 `ai_confirmed_proposal` 确认文本均实质触及 `AI-R20`（滚动摘要回灌模型同时触及 §8），激活前必须另立专项 OpenSpec 审批受限例外（严禁改 §3.4）、升级 `privacy` 至 `v1.3+`（明示用途、范围、跨店隔离、保留期限、关闭开关与删除权，仅对新授权生效、禁回溯老会话），并同步交付用户/店主自助查看、编辑、单删、按店清空、全量清空与总开关停用控制面；③ **`AiGeneration`、应用日志、Sentry、Prometheus 指标与未确认候选继续 100% 严守 `AI-R20` 零正文**。
   - **长期记忆预埋字段参考 Prisma 蓝图（V1 零建表）**：
     - **`AiMemoryPreference`**：`id`、`principalType` (`buyer | merchant`)、`scope` (`buyer_global | buyer_shop | merchant_shop | merchant_owner_personal`)、`ownerUserId Int?`、`merchantId Int?`、`enabled Boolean @default(false)`、`consentVersion String?`、`consentGrantedAt DateTime? @db.Timestamptz(3)`、`consentEpoch Int @default(1)`、`memoryGeneration Int @default(1)`、`merchantOwnerEpoch Int @default(1)`、`revokedAt DateTime? @db.Timestamptz(3)`、`updatedAt`；配四分支归属 CHECK（`buyer_global` 必 `principalType='buyer' AND ownerUserId IS NOT NULL AND merchantId IS NULL`；`buyer_shop` 必 `principalType='buyer' AND ownerUserId IS NOT NULL AND merchantId IS NOT NULL`；`merchant_shop` 必 `principalType='merchant' AND ownerUserId IS NULL AND merchantId IS NOT NULL`；`merchant_owner_personal` 必 `principalType='merchant' AND ownerUserId IS NOT NULL AND merchantId IS NOT NULL`）与四条作用域部分唯一索引（`UNIQUE ("ownerUserId") WHERE scope='buyer_global'`、`UNIQUE ("ownerUserId","merchantId") WHERE scope='buyer_shop'`、`UNIQUE ("merchantId") WHERE scope='merchant_shop'`、`UNIQUE ("ownerUserId","merchantId") WHERE scope='merchant_owner_personal'`）。
     - **`AgentLongTermMemoryKeyState`** *(独立单键持久代次槽位蓝图，防部分唯一索引丢失墓碑代次)*：`id`、`ownerType`、`scope`、`ownerUserId Int?`、`merchantId Int?`、`purpose String`、`category String`、`memoryKey String`、`keyDeletionVersion Int @default(0)`、`updatedAt`；按四作用域建全量唯一索引（首次创建经 `INSERT ... ON CONFLICT DO NOTHING` + `SELECT ... FOR UPDATE` 原子认领，单键删除或过期退出 `active` 时递增 `keyDeletionVersion` 且清理历史非活跃行绝不删除或回退此槽位）。
     - **`AgentLongTermMemory`**：`id`、`ownerType` (`buyer | merchant`)、`scope` (`buyer_global | buyer_shop | merchant_shop | merchant_owner_personal`)、`ownerUserId Int?`、`merchantId Int?`、`purpose String`、`allowedAudience String`（按上表封闭映射强制 CHECK 绑定 `(scope, purpose, allowedAudience)`）、`category String`、`memoryKey String`、`schemaVersion String`、`valueJson Json?`（CHECK：`(status = 'active') = ("valueJson" IS NOT NULL)`，退出 `active` 必清正文）、`version Int @default(1)`、完整 `MemoryGovernanceSnapshot` 快照列（`globalConsentEpochSnapshot Int?`、`globalMemoryGenerationSnapshot Int?`、`consentEpochSnapshot Int`、`memoryGenerationSnapshot Int`、`keyDeletionVersionSnapshot Int`、`merchantOwnerEpochSnapshot Int?`）、`sourceKind` (`user_explicit | merchant_explicit | ai_confirmed_proposal`)、`sourceChannel String?`（`pre_sales | after_sales`）、`sourceConversationId Int?`、`confirmedByUserId Int?`、`confirmedAt DateTime? @db.Timestamptz(3)`、`consentVersion String`、`status` (`active | deleted | expired`)、`lastUsedAt DateTime? @db.Timestamptz(3)`、`expiresAt DateTime? @db.Timestamptz(3)`、`deletedAt DateTime? @db.Timestamptz(3)`、`createdAt`/`updatedAt`；
     - **关键约束与索引**：四分支归属 CHECK + `(scope, purpose, allowedAudience)` 封闭映射 CHECK + 活跃正文互斥 CHECK + 提案必有确认人与时间 CHECK（`sourceKind <> 'ai_confirmed_proposal' OR ("confirmedByUserId" IS NOT NULL AND "confirmedAt" IS NOT NULL)`）+ **四条作用域部分唯一索引**（`buyer_global`: `UNIQUE ("ownerUserId", category, "memoryKey") WHERE scope='buyer_global' AND status='active'`；`buyer_shop`: `UNIQUE ("ownerUserId", "merchantId", category, "memoryKey") WHERE scope='buyer_shop' AND status='active'`；`merchant_shop`: `UNIQUE ("merchantId", category, "memoryKey") WHERE scope='merchant_shop' AND status='active'`；`merchant_owner_personal`: `UNIQUE ("ownerUserId", "merchantId", category, "memoryKey") WHERE scope='merchant_owner_personal' AND status='active'`——**严禁使用 `expiresAt > now()` 作部分唯一索引条件**，读侧即时排除到期行、写侧在锁内先将已到期未 GC 旧行置 `expired` 并清 `valueJson=NULL` 并递增 `keyDeletionVersion` 再写入防唯一索引误冲突）+ `[expiresAt]` 清理索引 + `[ownerUserId]` 注销清理索引。
     - **V2 专项必补并发与治理验收反例**（独立 Change 激活时强制纳入）：① 同作用域存在活跃偏好 A、B → 单删 A 仅递增 A 的 `keyDeletionVersion` 并清正文，B 持续有效可读，同时重建同键 A 后旧 A 提案被 `expectedMemoryId + expectedVersion + keyDeletionVersion` 拒写且不退化 upsert；② 单删 `buyer_global` 单项不影响 `buyer_shop` 偏好，而全局撤权/清空仍递增全局 `consentEpoch`/`memoryGeneration` 使全部关联按店偏好与摘要失效；③ 并发首创同一逻辑键槽位仅一方胜出，旧新建提案在删除后晚到被 `keyDeletionVersion` 拒写不复活（墓碑清理不回退代次）；④ 滚动摘要禁止消费长期偏好，且引用偏好 A 的 V2 检查点/工作记忆在 A 被单删后因 `referencedMemoryKeys` 逐项 `keyDeletionVersion` 核验失配而立弃（同时同作用域权威偏好 B 仍有效）；⑤ 首条摘要创建与增量合并期间触发全局/按店记忆清空或撤权后旧摘要丢弃零落库；⑥ 店主变更后 `merchantOwnerEpoch` 递增、旧店主 `merchant_owner_personal` 立即失效清空且 `merchant_shop` 须新店主重授权。

#### 2.8 上下文硬顶、分渠道频次防滥用、确定性模板降级、低水位告警与异常消耗熔断（Owner 2026-12-20 修正版，保持 S-0 零额外 V1 迁移）

> **Owner 修正版核心取舍（冻结不变量）**：① **不设单买家占商家权益百分比上限，不引入权益在途预占复杂度**（诚实声明：该产品取舍允许单名买家在渠道日限额内向同一店铺消耗多笔回复，极小/试用套餐仍可能被单名买家耗尽，绝不对外宣称「保证任何单人无法耗尽商家额度」）；② **单会话不硬切总轮次或小时轮次**，改为由 **上下文字符/Token 硬顶 + 压缩策略（V1 确定性上下文预算/滑窗，V1.5/V2 独立 Change 启用滚动摘要），仍超硬上限则 fail-closed 转人工 `waiting_human`**（仍受渠道日限额、上游预算与商家权益约束，既有免扣澄清上限 `clarifyConsecutive < 1` / `clarifyCountTotal < 2` 保持防免费无限追问）；③ **任何防滥用措施绝不自动结案（不改 `status`）、绝不改变人工首响 `firstRespondedAt`、绝不影响 24h 平台介入资格、绝不阻塞正常人工售前/售后沟通**。

1. **五类独立保护口径与 `SystemConfig` 可调初值（零新表、零新迁移）**：

   | 保护维度 | `SystemConfig` 参数与安全初值（范围） | 权威数据源与计量口径 |
   |---|---|---|
   | **上下文硬顶** | 见 §2.7（`12,000` 字符 / `8,192` 输入 tokens / 单触发 `2,000` 字符 / 近期 `12` 条） | 投影后最终序列化请求体；仍超硬顶按 `AI-R13` 拒调模型转 `waiting_human` |
   | **单买家售前日限额** | `csAiBuyerDailyLimitPreSales` = `20`（`1..500`） | `AiGeneration`（`feature='customer_service_reply'`, `actorRole='system'`, `actorUserId=NULL`, `targetType='cs_pre_sales'`, `createdAt=锁后 dbNow`）上海自然日 `[dayStart, nextDayStart)` 计数（含 `pending`/成功/失败/未知） |
   | **单买家售后日限额（放宽）** | `csAiBuyerDailyLimitAfterSales` = `50`（`1..1000`，强制 `>= PreSales`） | 同上但 `targetType='cs_after_sales'` 且匹配 `SupportTicket.channel='merchant'` 与买家 `requesterUserId`；**售前与售后独立计数互不挤占**；若遇历史非法配置（售后 < 售前），整组拒用并回退已验证安全默认值（禁取 `min()` 压低售后阈值） |
   | **售后 AI 补位分钟频控** | `csAfterSalesBuyerRateLimitPerMin` = `30`（`1..300`） | 补齐售后缺少买家级分钟频控缺口（售前已有 `csPreSalesBuyerRateLimitPerMin=12`）；**仅停 AI 入队或降级人工，绝不向售后发言接口返 HTTP 429、不阻塞投诉/补证/介入** |
   | **重复/无意义消息模板降级** | `csAiSuppressionConsecutiveLimit` = `3`；`csAiSuppressionNoticeCooldownSec` = `60` | Worker 确定性预检写入透明系统事件（零模型、零扣额），按已完成抑制任务轮次计连续次数 |
   | **商家额度低水位与耗尽告警** | `csAiQuotaLowWatermarkPercent` = `20`（`1..99`） | 检查点 ③ `ai_reply_consume` 扣减穿越阈值，经 `Notification` 唯一键每权益每档一次通知店主 |
   | **商家异常消耗熔断** | `csAiMerchantBurnWindowMin` = `10`、`csAiMerchantBurnMinCount` = `15`、`csAiMerchantBurnPercentOfEntitlement` = `30`、`csAiMerchantBurnCooldownMin` = `30` | 复用 `CustomerServiceAiCircuitState` 独立作用域 `merchant_burn:<merchantId>`，仅按滑窗付费消耗与具备发布资格的在途任务作异常信号 |

2. **单买家分渠道日限额线性化与 S-0 性能门禁**：
   - **不新增买家级咨询锁，不污染 `AiGeneration.actorUserId`**：保持 `actorRole='system'`、`actorUserId=NULL`，经 `targetType + targetId` 关联渠道会话并校验商家归属与买家身份；按检查点 ①（会话锁内快速预检减少无谓入队）→ Worker 无锁预检 → 检查点 ②（`Slot -1` 线性化短事务内单次 `dbNow` 权威统计，不反向拿锁）三层把关。检查点 ② 超限则**整事务回滚许可（零 `AiGeneration`、零外呼）**，随后仅由当前合法租约持有者另起短事务 CAS 处置（转 `waiting_human`，绝不覆盖人工接管/终态）。
   - **检查点 ③ 严禁以 `used >= limit` 重复判定日限额**：当前合法任务自身的外呼许可已包含在当日 `AiGeneration` 计数中，避免误丢第 20 次售前或第 50 次售后合法回复；检查点 ③ 继续复核授权、熔断、版本与有效额度即可。
   - **S-0 诚实性能门禁**：计数查询仅读必要列且触达阈值即停扫（`LIMIT`），在 Staging 使用高频买家、跨店买家与大商家数据执行 `EXPLAIN ANALYZE` 并观测 `Slot -1` `lock_wait_ms`、`hold_ms` 与许可 P95/P99；仅当实测违背排队 SLA 时，再立独立增量变更补充专用索引或聚合表，本轮不提前破坏 S-0。

3. **重复/无意义消息确定性模板降级与 M-02 处理水位升级**：
   - **防抖窗后保守检测（零模型、零额度、零绕过 `AI-R21` 指纹库）**：在防抖合并窗到期后的 Worker 确定性预检阶段执行（确保「在吗」后 `1.5s` 补充真实问题正常合并、绝不误抑制）；归一化与短窗重复判定仅在服务端内存执行，不持久化原始消息普通 SHA-256 指纹。**严格保守排除高误判输入**：① 「不行」「没用」「退款」「卡住了」等负向/售后诉求；② 上轮 AI 发出 `clarify` 后的「是/否」等简短回答；③ 激活报错码、规格编号、短商品名；④ **刚收到 AI 答复后再次提出同一问题**（视为问题未解决，优先直接转 `waiting_human` 而非模板敷衍）。
   - **严格匹配数据库 CHECK 的透明系统事件**：售前写 `PreSalesMessage(kind='event', senderType='system', authorRole='system', authorUserId=null, aiTaskId=null, eventCode='ai_suppressed_meaningless' | 'ai_suppressed_duplicate', body=服务型引导文案)`（对齐 `migration.sql:408` 四分支 CHECK，严禁写非法 `kind='system_event'`）；售后写 `SupportTicketMessage(kind='event', senderType='system', authorRole='system', visibility='public', authorUserId=null, aiTaskId=null, eventCode=...)`（对齐 `20261219111100` CHECK）。模板文案保持服务性引导（如提示补充商品名称或具体问题，绝不指责买家灌水）；不计 AI 回复、不扣额度、不增澄清次数、不写 `firstRespondedAt`、不改 24h SLA。
   - **并发写回、冷却与连续上限**：抑制写回严守 **`Slot 5 (EX) → Slot 8 (EX)`**，锁内校验最新 `buyerMessageEpoch`、触发消息、`leaseToken`、有效租约（`leaseUntil > clock_timestamp()`）与正向接待态（绝不覆盖并发真人接管或新追问），将任务置 `status='discarded_stale'`、`lastOutcomeCode IN ('suppressed_meaningless','suppressed_duplicate')` 并记录 `completedAt`；若距上次同会话抑制提示未满 `csAiSuppressionNoticeCooldownSec`（`60s`），省略系统事件写入以防刷屏但**任务终态与处理水位照常推进**；按已完成抑制任务轮次（幂等重放不重复计）连续达到 `csAiSuppressionConsecutiveLimit`（`3`）轮后转 `waiting_human`（实质咨询、人工接管或商品切换重置连续计数）。
   - **M-02 处理水位与商品上下文统一边界修订（零新迁移，`P2-R7-02`）**：将 `enqueueCsAiTaskInTx` 的上下文分段下界统一定义为 **`contextSegmentStartId`**（售前为最近 `PreSalesMessage(kind='product_card').id` 或 `0`；售后为 `0`，**`product_card` 划分新商品上下文边界但自身绝不计入 `burstStartedAt`**），处理水位定义为 **`lastProcessedBuyerBoundary = max(contextSegmentStartId, 最近有效 AI/真人公开回复处理边界, 当前分段同上下文已完成合法抑制任务 triggerMessageId)`**（排除普通 `superseded` 与撤权 `discarded_stale`，**严禁以系统事件消息 ID 作为唯一处理水位**）；候选买家文本查询必须同时限定 **`id > lastProcessedBuyerBoundary`** 与同商品上下文（售前 `contextProductIdSnapshot IS NOT DISTINCT FROM currentSourceProductId`），确保「商品 A 抑制后切 B」与「`A→B→A` 切回」均不会误选旧段消息导致新段人工优先等待期缩短或提前到期。

4. **商家额度低水位与耗尽告警（零新迁移、店主专属实时鉴权）**：
   - **穿越判定（每权益每档一次）**：在检查点 ③ 扣减 1 次有效回复额度（引用 `customer-service-billing/spec.md` 同事务守恒扣减契约）后，按 `T = includedReplies + bonusReplies`、`threshold = ceil(T * csAiQuotaLowWatermarkPercent / 100)` 判定：`low = (T > 1) && (beforeRemaining > threshold) && (afterRemaining <= threshold) && (afterRemaining > 0)`；`exhausted = (beforeRemaining > 0) && (afterRemaining === 0)`。
   - **专用通知入口、店主专属鉴权与去重**：在 M3 新增类型化通知入口 `emitCsEntitlementAlert`（不复用订单专用通用 `emit`，内部复用既有持久化、去重、延期归档与 `pg_notify`），写入 `Notification(category='support', recipientRole='merchant', recipientUserId=Merchant.userId, relatedMerchantId=merchantId)`，并设立**店主专属事件集**（`cs.quota_low_merchant`、`cs.quota_exhausted_merchant`、`cs.burn_breaker_opened_merchant`）：在 REST 列表/详情/未读与 SSE `getRealtimeEnvelope` 广播前**实时复核当前 `Merchant.userId === principalUserId` 且未封禁**（防止店主变更或原店主降级为普通 `staff` 后凭 `history.read` 泄露账单/熔断告警；SSE 脱敏帧绝不暴露确切剩余额度、买家身份或消费轨迹，确切额度仅由店主鉴权 REST 返回）。复用 `Notification` 唯一约束 `(recipientUserId, eventType, dedupeKey)`（`schema.prisma:241`）按 `cs-quota-low:<entitlementId>:p<pct>`、`cs-quota-exhausted:<entitlementId>`、`cs-burn:<merchantId>:<openVersion>` 幂等去重（每权益每档一次，补偿增加 `bonusReplies` 不重复刷屏，续费新权益自动重新计数）。
   - **事务边界声明**：同事务按 `Slot 7 EX → Slot 8 EX → 写公开消息与消费流水 → 穿越判定 → emitCsEntitlementAlert 去重写入 → pg_notify → COMMIT`（进入 Slot 7 后严禁反向获取 Slot 2/3/3.5/4；命中唯一键去重正常提交，真正的通知持久化或 `pg_notify` 异常导致整笔发布原子回滚；`notificationEnabled=false` 时跳过创建通知，商家中心与工作台仍展示实时剩余额度与低水位状态）。

5. **商家异常消耗熔断（`merchant_burn:<merchantId>`，零新迁移、检查点 ③ 触顶原子提交与检查点 ② 二段提交）**：
   - **三域隔离与纯异常检测信号**：复用 `CustomerServiceAiCircuitState`，严格隔离 `platform`（平台供应商故障）、`merchant:<merchantId>`（商家上游错误）与 **`merchant_burn:<merchantId>`**（商家付费消耗异常），互不污染。统一定义有效滑窗下界 **`effectiveWindowStart = max(dbNow - csAiMerchantBurnWindowMin, burnState.windowStartedAt)`**（管理员 MFA 复位与 `half_open → closed` 恢复均将 `windowStartedAt` 更新为 `dbNow`，防止复位前旧消费流水立即误二次触发）。`merchant_burn` 分子为 **`burnObserved = 当前权益在 [effectiveWindowStart, dbNow] 内有效付费消耗（CustomerServiceQuotaLedger.kind='ai_reply_consume'，复用既有 `(entitlementId, createdAt, id)` 索引）+ 当前仍具备合法发布资格的已许可在途任务数`**（显式界定：在途任务数**仅为异常检测信号，绝不扣减 `remainingReplies`、不冻结额度、不写预占流水**，且严格排除已失效/超租/换主/终态/已形成消费流水的任务；上游供应商失败激增由平台/单店上游预算与错误率告警独立治理，不误触消耗熔断）。触发阈值为 `burnObserved >= max(csAiMerchantBurnMinCount, ceil(T * csAiMerchantBurnPercentOfEntitlement / 100))`（诚实声明：`T < minCount` 的小/试用套餐不靠该大额阈值触发，由渠道日限额、模板降级、上游尝试预算与低水位告警共同保护）。
   - **防竞态、零崩溃窗口原子落库与固定三域锁序（闭合 `P1-R8-01`）**：
     - **固定 Slot 9 三域加锁顺序（不依赖 DB locale 排序）**：所有需同时检查多域熔断的事务严格按 **`merchant:<id> → merchant_burn:<id> → platform`** 顺序加锁；独立恢复/管理复位仅持目标域 `9 EX` 严禁获取 `0..8` 更低槽位。
     - **检查点 ③ 发布事务内原子触顶开熔断（彻底消除 Worker 崩溃与滑窗边沿滑出漏报）**：检查点 ③ 在持有 `... → 7 (Entitlement EX) → 8 (AiTask EX)` 后（`Slot 7 EX` 已天然串行同店全部发布与检查点 ② `7 SHARE`），按固定三域顺序获取 `merchant:<id> SHARE → 确保 merchant_burn:<id> 行存在（INSERT ... ON CONFLICT DO NOTHING）后取 merchant_burn:<id> EX → platform SHARE`：① 若任一域已处于有效 `open`（`openedUntil > dbNow`），立即中止发布、零消息、零扣商家额度（且**当前合法任务绝不因自身在途计数而自我判定为超限**）；② 正常落公开消息、扣 1 次额度并写 `CustomerServiceQuotaLedger(kind='ai_reply_consume', createdAt=dbNow)`；③ 以同一 `dbNow` 复用 `(entitlementId, createdAt, id)` 索引统计 `[effectiveWindowStart, dbNow]` 已消费数——若本笔第 N 次消费触达阈值（含 `t=0,120,…,480,599` 滑窗边沿第 15 笔），**在同一发布 ACID 事务内原子将 `merchant_burn:<id>` 置 `open(openedUntil = dbNow + cooldown, version + 1)` 并经 `emitCsEntitlementAlert` 按 `cs-burn:<merchantId>:<openVersion>` 落库一次店主告警**（提交前崩溃则消费未成立；提交后即刻终止 Worker 且无后续新请求时，熔断状态与首次告警均已持久落库，绝不因延迟扫描滑出窗口而漏报）；若原态为 `half_open` 且未超阈，同事务原子收敛为 `closed(windowStartedAt = dbNow, openedUntil = null, version + 1)`。
     - **检查点 ② 在途突发二段提交与 `Slot 7` 串行去重**：检查点 ② 已持 `Slot 7 SHARE` 后以**单条一致性快照 SQL** 汇总 `[effectiveWindowStart, dbNow]` 已消费与合法在途（防止任务从在途转为已发布消费时漏计或重计）；若触发阈值，**先整事务回滚许可（严守 `S1a`，严禁在回滚事务内写熔断或通知）** → 独立治理短事务按 `4 SHARE → 6 SHARE → 7 SHARE → 9 (merchant_burn:<id> EX)` 重核并 CAS 置 `open` + 发一次店主告警 → 另由合法租约持有者 CAS 处置任务转 `waiting_human`。因检查点 ③（`7 EX`）与检查点 ② 治理事务（`7 SHARE`）在 `Slot 7` 严格串行：无论哪一方先将熔断置 `open`，另一方复核见 `state='open'` 即不重复打开、不重复发告警；即使第二步尚未提交，后续检查点 ② 仍实时重算窗口防超发。
     - **复位与半开探测**：店主仅可查看原因/恢复时间或主动暂停本店 AI，**不可**提前强解异常消耗熔断；仅授权管理员经 MFA + 审计原因可提前复位（同步置 `state='closed'`、`openedUntil=null`、`windowStartedAt=dbNow` 避免复位前旧流水误二次触发）；冷却到期自动 `half_open` 时，在检查点 ② 外呼许可短事务按固定三域锁序获取 `Slot 9 (merchant_burn:<id> EX)` 经 `version` CAS 一次至多放行 `1` 笔真实合格任务探测（严禁逆序获取更低槽位，绝不为探测合成额外收费回复），复位绝不自动恢复已转 `waiting_human` 历史会话。

6. **成本归因、缺失 `usage` 与低基数观测**：
   - `AiGeneration.inputTokens`/`outputTokens` 均允许 `NULL`：**严禁将 `NULL` 折算为零成本**；报表严格拆列「已知 Token 用量」「`usage` 缺失调用次数」「外呼结果未知次数」「已发布计费回复数」「免费澄清数」「生成后失效或被拦截数」。
   - 低基数指标（登记于 `docs/specs/ai-foundation.md` §14，零高基数 ID 标签）：`monexus_cs_ai_guard_rejections_total{channel,reason}`、`monexus_cs_ai_suppressions_total{channel,reason}`、`monexus_cs_ai_burn_breaker_trips_total`、`monexus_cs_ai_usage_missing_total{feature}`、`monexus_cs_ai_context_estimated_tokens{channel}`（Histogram）。管理端 Top 异常买家报表仅限授权管理员查看；商家后台仅展示本店消耗合计、低水位/异常趋势与处置建议，不暴露跨店买家画像。
   - **V2 精确成本账单参考蓝图（V1 仅承诺 Token 与尝试归因）**：预埋 `estimatedCostMicros BigInt?`、`currency String?`、`pricingTableVersion String?`、`pricingEffectiveAt DateTime?`、`usageSource String`、`costStatus String`（不同币种独立核算、严禁跨币种直接相加，整数最小单位并冻结舍入规则）。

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
| 买家发首条消息 | 新建 `unclaimed` | `unclaimed` | `null / null` | `null` | `0` | 若允许 AI：按统一单调防抖防饥饿公式入队（`burstStartedAt = dbNow`，化简为 `dbNow + max(aiGraceDelaySec, debounceSec)`） |
| 买家追问（`unclaimed`） | `unclaimed` | `unclaimed` | `null / null` | `null` | `0` | 旧活跃任务置 `superseded`；按统一公式入队 `max(humanGraceFloor, min(dbNow + debounceSec, debounceUpperBound))`（`humanGraceFloor = burstStartedAt + aiGraceDelaySec`） |
| 买家追问（`ai_replied`） | `ai_replied` | `ai_replied` | `null / null` | `null` | 保持 | 旧活跃任务置 `superseded`；按统一公式入队 `max(burstStartedAt, min(dbNow + debounceSec, burstStartedAt + effectiveMaxWait))` |
| 买家追问（`waiting_human`） | `waiting_human` | `waiting_human` | `null / null` | `null` | 保持 | **不入队 AI**，通知商家 |
| 买家追问（`human_active`） | `human_active` | `human_active` | 保持认领人 | 若原为 `null` 设 `dbNow + humanIdleTimeoutSec`；若非空保留原较早截止时间 | 保持 | **不入队 AI**，通知认领人 |
| 真人点击「认领接待」（M3a 补多客服守卫） | 非 `closed`（他人已 `human_active` 时见下方守卫） | `human_active` | 首次认领 / 本人幂等 / 店主显式 `takeover:true` → `member.userId / dbNow` | 存在未回应买家消息时 `dbNow + humanIdleTimeoutSec`，否则 `null` | `0` | 全部活跃 AI 任务立即置 `superseded`（清空本轮防饥饿锚点） |
| 真人发出公开回复（M3a 补多客服守卫；售后内部备注不触接管） | 非 `closed`（他人已 `human_active` 时见下方守卫） | `human_active` | 首次认领 / 本人 / 店主显式 `takeover:true` → `member.userId / coalesce(claimedAt, dbNow)` | **`null`**（已回应买家，清空失联倒计时） | `0` | 全部活跃 AI 任务立即置 `superseded`（清空本轮防饥饿锚点；已成功回复同键重放绝不重新接管或覆盖后续认领人） |
| AI 发布实质 `reply` | `unclaimed \| ai_replied` | `ai_replied` | `null / null` | `null` | **`0`**（归零） | 任务置 `published`；同事务扣 1 额度（结束本轮防饥饿锚点） |
| AI 发布免扣 `clarify` | `unclaimed \| ai_replied` | `ai_replied` | `null / null` | `null` | **`+1`**（且 `total+1`） | 任务置 `published`；不扣有效额度（结束本轮防饥饿锚点） |
| AI 转人工 / 核验拒 / 熔断 / 回收 | `unclaimed \| ai_replied`（且代次最新） | `waiting_human` | `null / null` | `null` | 保持 | 任务置 `handoff`/`failed_terminal`，通知商家（结束本轮防饥饿锚点） |
| 真人主动释放（M3a 限认领人或 `owner`）/ 客服离职移除 | `human_active` | `waiting_human` | `null / null` | `null` | 保持 | 活跃任务置 `superseded`（若有），通知其他成员，**不触发 AI** |
| 买家点击「一键转人工」 | `unclaimed \| ai_replied` | `waiting_human` | `null / null` | `null` | 保持 | 全部活跃 AI 任务立即 `superseded`（零扣额度），写 `buyer_requested_human` 事件并通知商家，**后续追问永不恢复 AI**（不改工单状态与 24h 介入计时） |
| 买家点击「一键转人工」（幂等保护） | `human_active \| waiting_human` | 保持原态（**绝不踢掉已认领真人**） | 保持 | 保持 | 保持 | 幂等返回，零重复事件/通知（若有残留活跃 AI 任务置 `superseded`） |
| 买家确认「发送此商品」切换售前上下文 | 逻辑 `open` | 保持 | 保持 | 保持 | 保持 | 更新 `sourceProductId`、`buyerMessageEpoch+1`、写 `product_card` 消息，旧商品活跃 AI 任务立即 `superseded`，**不自动入队新 AI**（`product_card` 划定新 `contextSegmentStartId` 上下文边界，自身绝不作为 `burstStartedAt` 锚点） |
| 认领失联扫描命中 | `human_active` 且 `claimExpiresAt IS NOT NULL AND claimExpiresAt <= dbNow` | `waiting_human` | `null / null` | `null` | 保持 | 通知本店其他成员，**不触发 AI** |
| 无回复直接 `resolve` / 关闭 / 升级 / `resolved` 重开 | 对应合法态 | 重开→`waiting_human`；`resolveAsMember` 置 `resolved` 清认领字段 | 关/解清认领 | `null` | `0` | 全部活跃 AI 任务立即置 `superseded`，**不触发 AI** |

- **多客服认领、释放与公开回复接管守卫（Phase 2 (M3a) 收口，严格基于既有 `owner | staff` 两角色）**：
  - **覆盖真实接口**：`POST /api/merchant-support/pre-sales/:conversationNo/claim`、`POST /api/merchant-support/pre-sales/:conversationNo/messages`、`POST /api/merchant-support/tickets/:ticketNo/claim`、`POST /api/merchant-support/tickets/:ticketNo/messages` 及双通道 `/release`（同步更新 `routes.ts`/`schema.ts`/`merchantController.ts` 与 OpenAPI）。
  - **接管规则**：① `unclaimed`/`ai_replied`/`waiting_human` 下首次 `claim` 或公开回复胜出并置 `human_active`；② 已被本人认领时 `/claim` 状态幂等返 `200`、公开回复正常放行；③ **已被他人认领（`human_active AND claimedByUserId !== member.userId`）时**：`staff` 执行普通 `/claim` 或公开回复均返 `409 ALREADY_CLAIMED`、显式传 `takeover: true` 返 `403 FORBIDDEN`；`owner` 未传或传 `takeover: false` 同样返 `409 ALREADY_CLAIMED` 防误重回复，仅显式传 `takeover: true` 允许原子接管并写入 `senderType='system'` 接管事件；④ **售后内部备注（`visibility='merchant_internal'`）**按既有成员权限独立控制，绝不触发公开回复的认领/接管副作用；⑤ **`/release`**：仅当前 `claimedByUserId` 或店铺 `owner` 可释放，其余 `staff` 返 `403 FORBIDDEN`。
  - **售后 `multipart/form-data` 严格布尔解析与两渠道 M1 向后兼容幂等摘要**：
    - `/claim` 接受可选 JSON 体 `{ takeover?: boolean }`（缺省 `false`，兼容 M1 空体调用）；售前 `/messages` 接受可选布尔 `takeover?: boolean`（缺省 `false`）；售后 `/messages`（`multipart/form-data`）对 `takeover` 仅接受精确布尔 `true`/`false` 或精确字符串 `"true"`/`"false"`（缺省 `false`），其他任意值一律 `400` 拒绝，**严禁调用 `Boolean("false")`**，必先经 Zod 严格解析后再算摘要。
    - 两渠道公开回复幂等摘要统一采用向后兼容编码 `{ ...legacyPayload, ...(takeover === true ? { takeover: true } : {}) }`，**分别严格保留两渠道既有序列化算法、字段顺序与附件摘要规则**（售前 `preSales/merchantService.ts:275` 规范化排序摘要；售后 `support/merchantTickets.ts:221` 原字段顺序与图片摘要），绝不把 `takeover: false` 展开进 `legacyPayload`——确保「M1 历史无字段 = M3a 缺省 = M3a 显式 `false`/`"false"`」，且仅显式 `takeover === true` 产生独立摘要；已成功公开回复的同键重放仅返原结果，**绝不重新接管、绝不覆盖后续认领人、绝不重复写消息或系统事件**。

#### 3.3 全局无死锁锁偏序（含平台配置与账号治理共同锁）

```text
-1. Outbound-Permit Budget Locks (仅 runSystemAiTask 外呼许可短事务):
    AI_CS_PLATFORM_BUDGET_LOCK(1) → AI_CS_MERCHANT_BUDGET_LOCK(merchantId) (EXCLUSIVE)
0.  Buyer PreSales Creation Advisory ('presales-buyer:' || buyerUserId)
0.5 Buyer PreSales Write Idempotency Advisory ('presales-idemp:' || buyerUserId || ':' || requestKey)
1.  Order (FOR SHARE / FOR UPDATE)
2.  AiRuntimeConfig Platform Lock: pg_advisory_xact_lock[_shared](20261008, 1)
3.  Account Governance Lock: pg_advisory_xact_lock[_shared](20260727, uid)  -- 对去重用户集合按 uid ASC
3.5 Merchant Staff Lock: pg_advisory_xact_lock[_shared](hashtextextended('merchant-staff:' || merchantId, 0))
4.  Merchant (FOR SHARE / FOR UPDATE)
5.  SupportTicket / PreSalesConversation (FOR UPDATE / FOR SHARE)
6.  cs-billing Advisory ('cs-billing:' || merchantId) → PurchaseOrder / MerchantCsConfig (FOR SHARE / FOR UPDATE)
7.  CustomerServicePeriodGroup / CustomerServiceEntitlement (FOR UPDATE / FOR SHARE, id ASC)
7.5 PointAccount (FOR UPDATE, 仅在 wallet 内部)
8.  CustomerServiceAiTask (FOR UPDATE)
9.  CustomerServiceAiCircuitState (FOR SHARE / FOR UPDATE，按固定三域序 merchant:<id> → merchant_burn:<id> → platform；仅同一事务需联锁时置于 4/6/7/[8] 之后；独立恢复/管理复位持 9 EX 严禁反向获取更低槽位)
```

全路径严格单调递增，零反向边（`0–8` 任何常规业务事务均不获取 Slot `-1`；读侧 `2`/`3`/`3.5`/`4`/`6` 使用共享锁，多会话并发发布互不阻塞，仅与管理员关总开关、封禁、撤员工、停用、店主暂停/回滚排他锁线性串行化）：
- `orders` 既有：`1 → 4` / `1 → 5` ✅
- `updateAiSettings` 与三态模式（`csPreSalesMode`/`csTrialMode`/`csPaidPurchaseMode`）专用管理写入口：`2 (EXCLUSIVE)`（紧急关闭 AI 时在同一排他锁内同步关闭/降级受影响 `csPaidPurchaseMode`，保留人工与历史只读）✅
- `createBan`/`releaseBan` 既有：`3 (EXCLUSIVE)` ✅
- `revokeStaff`（现状 vs M3a 加固目标，如实区分）：
  - **M1 当前实现（`support/merchantMembers.ts:279-398`）**：`3.5 (merchant-staff EXCLUSIVE) → 逐会话循环 (5 PreSalesConversation/SupportTicket id ASC EX → 可选 8 CustomerServiceAiTask EX) × N`（正常人工认领态通常无活跃 AI 任务，当前无证实可触发生产死锁，但批处理路径未满足无条件全局单调）；
  - **Phase 2 (M3a) 严格单调加固目标**：`3.5 (merchant-staff EXCLUSIVE) → 预锁全部候选售前会话 (5 id ASC EX) → 预锁全部候选售后工单 (5 id ASC EX) → 获锁后复核认领人与会话状态防候选期漂移 → 批量统一失效活跃任务 (8 id ASC EX)`。
- 商家成员普通写入（认领/释放/回复，M3a 补齐多客服接管守卫）：售后 `3 (SHARE) → 3.5 (SHARE) → 4 (SHARE) → 5 (EX) → 8 (EX)`；售前 `3 (SHARE) → 3.5 (SHARE) → 4 (SHARE) → 5 (EX) → 7 (SHARE) → 8 (EX)` ✅
- 售后快速重放（既有 `support/merchantTickets.ts:233-241`）：仅 `3 (SHARE) → 3.5 (SHARE) → 4 (SHARE)`（不锁 5/8）✅
- `decideMerchant` 既有：`3 (EXCLUSIVE) → 4 (EXCLUSIVE)` ✅
- `acceptInvite` 既有：`3 (EXCLUSIVE) → merchant-staff → 4 (SHARE)` ✅
- 店主暂停/改开关/发布/回滚：`4 (SHARE) → 6 (MerchantCsConfig EXCLUSIVE, authEpoch+1) → 8 (EXCLUSIVE)` ✅
- 购买/试用/续费：`2 (SHARE，重读平台配置与三态模式) → 3 (SHARE，店主 uid，获锁后重读店主封禁状态) → 4 (SHARE，重验店铺 active 与店主归属) → 6 (cs-billing) → 7 (id ASC) → 7.5 (PointAccount)` ✅
- 退款/停服补偿（共同锁序）：`6 (cs-billing → PurchaseOrder EXCLUSIVE) → 7 (id ASC) → 7.5 (仅正退款)` ✅
- 买家新建售前：`0 → 2 (SHARE，重读三态模式) → 3 (SHARE，买家与店主 uid 去重升序，获锁后重读双方封禁状态) → 4 (SHARE，重验店铺 active 与店主归属) → 6 (MerchantCsConfig SHARE) → 7 (PeriodGroup/Entitlement SHARE)` ✅
- 买家发送售前普通消息（既有 `preSales/service.ts:730-734` 保留跨会话频控 Slot 0）：`0 (presales-buyer EXCLUSIVE) → 0.5 (presales-idemp EXCLUSIVE，单键防跨表幂等并发) → 2 (SHARE) → 3 (SHARE，买家与店主 uid 去重升序，重读封禁态) → 4 (SHARE) → 5 (PreSalesConversation EXCLUSIVE) → 6 (MerchantCsConfig SHARE) → 7 (PeriodGroup/Entitlement SHARE) → 8 (CustomerServiceAiTask EXCLUSIVE)` ✅
- 买家切换同店售前商品（`context-product`）：`0.5 (presales-idemp EXCLUSIVE，与普通售前发言共用同键互斥) → 2 (SHARE，重读三态模式) → 3 (SHARE，买家与店主 uid 去重升序，获锁后重读双方封禁状态) → 4 (SHARE，重验店铺 active 与店主归属) → 5 (PreSalesConversation EXCLUSIVE) → 6 (MerchantCsConfig SHARE) → 7 (PeriodGroup/Entitlement SHARE，校验逻辑仍为 open) → 8 (CustomerServiceAiTask EXCLUSIVE)` ✅
- 买家售后发言（M3a 闭合 `S4` 补齐检查点 ①）：`1 (SHARE) → [如需补外层 2/3 SHARE 严禁在持有 5 后逆序获取] → 5 (SupportTicket EXCLUSIVE) → 6 (MerchantCsConfig SHARE) → 7 (PeriodGroup/Entitlement SHARE) → 8 (CustomerServiceAiTask EXCLUSIVE)` ✅
- 买家一键转人工（售前）：`3 (SHARE，买家与店主 uid 去重升序，重读封禁态) → 4 (SHARE，容忍店铺 suspended 存量人工收尾，仅店主封禁 409) → 5 (PreSalesConversation EXCLUSIVE) → 7 (PeriodGroup/Entitlement SHARE，校验未逻辑关闭) → 8 (CustomerServiceAiTask EXCLUSIVE)` ✅
- 买家一键转人工（售后）：`5 (SupportTicket EXCLUSIVE) → 8 (CustomerServiceAiTask EXCLUSIVE)` ✅
- **外呼许可线性化提交（短事务，调 LLM 前，替换旧非嵌套约定，闭合 `S1a`）**：`-1 (AI_CS_PLATFORM_BUDGET_LOCK(1) → AI_CS_MERCHANT_BUDGET_LOCK(merchantId) EX) → [1 SHARE] → 2 (SHARE) → 3 (SHARE, uid ASC) → 4 (SHARE) → 5 (SHARE) → 6 (MerchantCsConfig SHARE) → 7 (SHARE) → 8 (CustomerServiceAiTask EX) → 9 (固定三域序 merchant:<id> SHARE → merchant_burn:<id> SHARE/half_open 探测 CAS 取 EX → platform SHARE)`，获锁后单次 `clock_timestamp()` 重验全部线性化前提（含三域熔断、渠道日限额与异常消耗滑窗快照）并原子插入 `AiGeneration(pending, createdAt=dbNow)` + 写 `task.aiGenerationId`，提交释放全部锁后再发 HTTPS；任一校验失败整回滚，异常熔断打开另起独立治理事务 `4 SHARE → 6 SHARE → 7 SHARE → 9 (merchant_burn:<id> EX)` 写状态与告警 ✅
- 售后 AI 发布（检查点 ③）：`1 (SHARE) → 2 (SHARE) → 3 (SHARE, uid ASC) → 4 (SHARE) → 5 (EXCLUSIVE) → 6 (MerchantCsConfig SHARE) → 7 (EXCLUSIVE) → 8 (EXCLUSIVE) → 9 (固定三域序 merchant:<id> SHARE → merchant_burn:<id> EX → platform SHARE)`（同事务 `emitCsEntitlementAlert` 去重落库低水位/耗尽通知；若本笔消费触达 `merchant_burn` 阈值则同事务原子打开熔断并落一次店主告警，严禁反向申请槽位 2/3/3.5/4） ✅
- 售前 AI 发布（检查点 ③）：`2 (SHARE) → 3 (SHARE, uid ASC) → 4 (SHARE) → 5 (EXCLUSIVE) → 6 (MerchantCsConfig SHARE) → 7 (EXCLUSIVE) → 8 (EXCLUSIVE) → 9 (固定三域序 merchant:<id> SHARE → merchant_burn:<id> EX → platform SHARE)`（同上） ✅
- Worker 确定性抑制写回（重复/无意义模板降级）：`5 (EXCLUSIVE) → 8 (EXCLUSIVE)`（锁内核验最新 `buyerMessageEpoch`/租约/正向态后置 `discarded_stale(suppressed_*)` 并按冷却写 `kind='event'` 系统事件） ✅
- 正常 Worker 认领（短事务）：仅 `8 (FOR UPDATE SKIP LOCKED)`，提交后事务外做只读预检 ✅
- 超租未知结果 / 超限过期任务回收（`cs-ai-task-reaper`）：`5 (EXCLUSIVE) → 8 (EXCLUSIVE)` ✅

#### 3.4 幂等顺序、双向互斥与独立回收 CAS

1. **停服补偿与退款统一“先重放 → 后互斥/CAS”**：
   - 停服补偿：先查 `(purchaseOrderId, idempotencyKey)` → 同 key 同 payload hash 返回首次记录；同 key 异 hash 返 `409 IDEMPOTENCY_KEY_REUSED`；无同 key 再校验 `(purchaseOrderId, outageEventId)` 冲突、购买单已 `refunded_full` 或同 `outageEventId` 已退款调整（均返 `409`）。
   - 退款调整：先查 `adjustmentIdempotencyKey === key` → 同 key 同 payload hash 重放；同 key 异 hash 返 `409 IDEMPOTENCY_KEY_REUSED`；异 key 且 `adjustmentDecidedAt != null` 返 `409`。前置金额与原因分支校验：① `chargedPoints === 0`（试用单）拒入积分退款返 `409`；② 负数、非整数或 `refundPoints > chargedPoints` 返 `400` 不消耗机会；③ `refundPoints === 0`（强制 `reasonCategory='no_refund'`、`revokeEntitlement=false`）**绝不调用 `wallet.refundInTx`**、不写 `refundPointLogId`，仅落不可变决定与 `AdminLog` 消耗唯一决定；④ `0 < refundPoints < chargedPoints`（`reasonCategory ∈ {outage_refund, merchant_cancel, billing_error, goodwill_partial}`）显式传正整数 `amount: refundPoints` 调用 `wallet.refundInTx`，按 `revokeEntitlement` 处理本单权益；⑤ `refundPoints === chargedPoints`（`reasonCategory ∈ {outage_refund, merchant_cancel, billing_error}`）强制 `revokeEntitlement=true`、校验未消耗补偿、显式传 `amount: chargedPoints` 调 `wallet.refundInTx`（遇 `POINT_BALANCE_HARD_CAP` 整事务回滚不消耗机会）。`outage_refund` 必填 `outageEventId`（其余禁填），与同事件停服补偿双向互斥。
2. **外呼许可线性化（`S1a`）与五分支互斥租约/回收闭环（`S1b`，彻底消除终态行误命中与重复外呼）**：
   - **外呼许可两段协议（`S1a`，全程绝不持 DB 锁发 HTTP）**：
     - ① 无锁准备：只读构造 `AiSafe<T>` 投影并经独立 `outboundGate.ts` 完成未截断敏感扫描 → 截断 → 二次复扫；命中敏感阻断则由当前合法租约持有者短事务 CAS 终结并按代次转人工（零预算占用、零外呼）；
     - ② 外呼许可线性化短事务：按 `Slot -1 (平台预算锁 → 店铺预算锁) → [1 SHARE] → 2..7 SHARE → 8 EX → 9 (固定三域序 merchant:<id> SHARE → merchant_burn:<id> SHARE/half_open 探测 CAS 取 EX → platform SHARE)` 获锁后，**单次读取 `dbNow = clock_timestamp()`**，锁内重验：① `status = 'leased' AND leaseToken = $token AND leaseUntil > dbNow AND aiGenerationId IS NULL`；② 8 元组多态完整性（`S3`：`channel + merchantId + conversationId + triggerMessageId + buyerMessageEpoch + entitlementId + knowledgeVersionIdSnapshot + (售前 sourceProductIdSnapshot | 售后 orderId)`）及全量授权/版本/`authEpoch`/`orderStateDigest`/`orderLatestEventIdSnapshot`/有效权益/Key/三域熔断/`!AI_OUTBOUND_HARD_DISABLED`；③ 以同一 `dbNow` 计算上海日界确认平台、单店与单买家分渠道当日上游预算（含遗留 `pending` 行）及 `merchant_burn` 滑窗快照均有余量。**任一失败（含 8 元组失配）整事务立即回滚**（零 `AiGeneration`、零预算占用、严禁外呼）；随后仅当当前租约仍有效时，由当前合法持有者**另起短事务**按分支 2 CAS（`status='leased' AND leaseToken=$token AND leaseUntil > clock_timestamp()`）置 `discarded_stale`（若已超租、换主或进入并发终态，则旧 Worker 零写入）；全部通过则在同事务内原子插入 `AiGeneration(status='pending', createdAt=dbNow)` 并更新 `task.aiGenerationId = gen.id` → 提交释放全部锁后再发 HTTPS。检查点 ③ 发现 8 元组或授权漂移时，同样仅合法租约持有者可执行终态 CAS（绝不覆盖并发产生的 `superseded`），保留已发生的上游尝试预算、零发布、零扣商家有效回复额度。若许可提交后、真正发 HTTPS 前 Worker 崩溃，因外部是否发出已不可证明，超租后按保守 `outbound_outcome_unknown`（分支 4）处理，严禁二次外呼。
   - **严格区分「首次 `pending` 认领」与「`status='leased'` 五分支互斥 CAS」（`S1b`）**：因终态行（`superseded`/`discarded_stale`/`published`）仍保留历史 `leaseToken`/`leaseUntil`，所有重认领、写回与回收必须显式带 `status = 'leased'`，严禁匹配任何已终态行：
     - **首次 `pending` 认领（尚无租约，`leaseToken IS NULL`）**：`WHERE status = 'pending' AND "scheduledRunAt" <= clock_timestamp() AND "aiGenerationId" IS NULL AND "attemptCount" < "maxAttempts"`（`FOR UPDATE SKIP LOCKED`，**严禁附加 `leaseToken = $expected`**）；
     - **超租重认领（分支 3）**：与首次认领合并在 `claimNext()` 同一 `SKIP LOCKED` 谓词内：`OR (status = 'leased' AND "leaseUntil" <= clock_timestamp() AND "aiGenerationId" IS NULL AND "attemptCount" < "maxAttempts")`，递增 `attemptCount` 并换发新 `leaseToken`/`leaseUntil`；
     - **旧 Worker 停止（分支 1）**：任务非 `leased`、或 `leaseToken != $token`、或 `leaseUntil <= dbNow` → **无条件停止、零数据库写入**；
     - **当前合法持有者写回（分支 2）**：正常发布或失败/核验拦截写回 CAS 须匹配 `WHERE id = $id AND status = 'leased' AND "leaseToken" = $token AND "leaseUntil" > clock_timestamp()`（仅最新代次且正向态可推进 `waiting_human`）；
     - **专用回收器 `cs-ai-task-reaper`（`defineLeasedCron`，每分钟，锁序 `5 → 8`）覆盖分支 4 与分支 5**：
       - **分支 4（外呼许可已提交后崩溃，无论 `attemptCount < maxAttempts` 还是 `attemptCount >= maxAttempts`）**：扫描 `status = 'leased' AND "leaseUntil" <= clock_timestamp() AND "aiGenerationId" IS NOT NULL`，锁内 CAS `WHERE id = $id AND status = 'leased' AND "leaseToken" = $expectedLeaseToken AND "leaseUntil" <= clock_timestamp() AND "aiGenerationId" IS NOT NULL` → 统一置 `failed_terminal(lastOutcomeCode='outbound_outcome_unknown')`（绝不误标为 `max_attempts_exhausted`，保留 `AiGeneration.pending` 预算、零扣商家额度、释放活跃槽位并按代次/正向态转 `waiting_human`）；
       - **分支 5（外呼许可未提交且发送前尝试耗尽）**：扫描 `status = 'leased' AND "leaseUntil" <= clock_timestamp() AND "aiGenerationId" IS NULL AND "attemptCount" >= "maxAttempts"`，锁内 CAS `WHERE id = $id AND status = 'leased' AND "leaseToken" = $expectedLeaseToken AND "leaseUntil" <= clock_timestamp() AND "aiGenerationId" IS NULL AND "attemptCount" >= "maxAttempts"` → 置 `failed_terminal(lastOutcomeCode='max_attempts_exhausted')` 释放槽位并按代次/正向态转 `waiting_human`。
       - **已终态隔离**：回收前若会话已被人工认领或解决，任务已进入 `superseded`/`discarded_stale`/`published`，即使保留过期租约字段，回收器与 `claimNext()` 均零命中、零覆写。

3. **售前商品上下文切换（`POST /api/pre-sales/:conversationNo/context-product`）完整幂等与重放顺序**：
   - `requestHash = sha256(canonicalJson({ op: 'pre_sales_context_product', conversationId, productId }))`（绑定操作类型、会话 ID 与目标商品，与普通售前发言 `op: 'pre_sales_message'` 摘要严格隔离）。
   - 事务内按 `0.5→2→3→4→5→6→7→8` 获锁（槽位 `0.5` 与买家发送售前普通消息共用 `pg_advisory_xact_lock(hashtextextended('presales-idemp:' || buyerUserId || ':' || requestKey, 0))` 排他锁直至事务提交，彻底消除跨 `PreSalesContextSwitchReceipt` 与 `PreSalesMessage` 两表的并发幂等竞争）并完成买家所有权（`404`）、无条件验邮与封禁校验后，**优先按 `(buyerUserId, requestKey)` 查询 `PreSalesContextSwitchReceipt` 并交叉核查 `PreSalesMessage`（唯一索引 `P2002` 仍作为兜底防线）**：① 命中 `PreSalesContextSwitchReceipt` 且 `requestHash === hash` 时直接重放既有结果（无论 `switched` 还是 `unchanged`，**绝不重复写卡、绝不把后续已切换的新商品 `C` 覆盖回 `B`、绝不递增 `buyerMessageEpoch`、绝不失效新商品在途 AI 任务**）；② 命中回执但 `requestHash !== hash`（含不同 `productId`、跨会话）或命中 `PreSalesMessage`（与普通发言复用同键）返 `409 IDEMPOTENCY_KEY_REUSED`（普通售前发言同样在槽位 `0.5` 锁内交叉检查 `PreSalesContextSwitchReceipt` 阻断跨操作复用）；③ 未命中时再校验逻辑 `open` 并复用 `lib/productCatalog/visibility.ts` 实时校验目标商品 `status='active' AND archivedAt IS NULL AND merchantId = conversation.merchantId`（跨店或不存在返 `404`，未归档但已下架或已归档返 `409`）；若 `sourceProductId === productId` 持久化 `PreSalesContextSwitchReceipt(outcome='unchanged', messageId=null)` 后返回当前会话快照（不写卡、不改代次、不失效任务），否则更新 `sourceProductId`、`buyerMessageEpoch += 1`、写 `product_card` 消息、写 `PreSalesContextSwitchReceipt(outcome='switched', messageId)` 并立使旧商品活跃 AI 任务 `superseded`。

4. **独立于数据库的进程级硬熔断与停售协同（`S2`，按阶段落地并覆盖全部 5 入口）**：
   - 新增高于数据库 `AiRuntimeConfig` 优先级的环境变量 `AI_OUTBOUND_HARD_DISABLED`（默认 `false`，`config/index.ts` 与 `.env.example`），分阶段精准接入并最终覆盖全部 **5 条入口**：**Phase 1 (M2a)** 落地配置、运行态解析、`getLlmProvider`、`runAiTask` 与 `customerServiceBilling` 新建购买/续费/试用交付资格校验（`assertPaidPurchaseDeliveryEligible` / `assertTrialDeliveryEligible`）；**Phase 1 (M2b)** 在免费起草与 3 条预览链路实测硬熔断零外呼；**Phase 2 (M3b)** 为新增的 `runSystemAiTask` 与 `pgRowLeaseWorker` / 客服 AI Worker 补齐保护并完成五入口全量验收。
   - **购买/续费/试用处理严格顺序**：① 当前身份与资源访问资格校验（`active` 未封禁店主）；② 匹配既有 `(merchantId, idempotencyKey)` 幂等记录（允许授权范围内重放**已成功**购买/试用，避免把已提交交易重放误变为 `503` 未知状态）；③ 首次新建购买/续费/试用检查 `AI_OUTBOUND_HARD_DISABLED`，为 `true` 时在 `wallet.spendInTx` 之前短路返 `503 CS_AI_HARD_DISABLED`（零扣款、零购买单/权益；既有只读对账、退款调整、停服补偿与人工会话 100% 可用）；④ 交付资格（三态模式与 AI 开关）、价格与版本校验；⑤ 钱包扣款与权益创建。
   - **三种止血与恢复操作规程**：① **正常事故首选**：在 `Slot 2`（`20261008`）排他锁内原子关 `customerServiceAiEnabled=false` 并同事务降级 `csPaidPurchaseMode=0`；② **无法登后台仅改 env 应急（严禁同步停 API 与 Worker）**：先全量滚动 `server`（API）副本至 `AI_OUTBOUND_HARD_DISABLED=true` 并排空全部旧 API 副本（确认 0 台 `false` 副本接流）→ 再滚动/停止 `server-worker`；恢复时严格反向（先确认 Worker 交付健康，再放行 API 售卖）；③ **灾备恢复**：恢复前停全部 API 与 Worker，恢复环境两端均以 `AI_OUTBOUND_HARD_DISABLED=true` + 出口隔离启动，清理陈旧 `pending/leased` 为 `discarded_stale(post_restore_cleanup)` 并核对开关/预算/版本/披露时间后反向恢复。**上线前置项（须 Owner 批准部署配置，本阶段不改 Docker）**：生产 Compose（`docker-compose.prod.yml` 或覆盖文件）必须同时为 `server` 与 `server-worker` 双角色显式映射 `AI_OUTBOUND_HARD_DISABLED` 并在启动日志/只读健康探针回报布尔状态。

5. **统一单调防抖防饥饿公式（`M-02` 方案 A 零迁移 + 抑制任务水位升级）、`S4` 检查点 ① 收口与 `compatibleProvider` `store:false`**：
   - **统一防抖防饥饿公式**：新增 `SystemConfig` 参数 `csAiMaxDebounceWaitSec`（默认 `20s`，范围 `5..120s`，管理写校验强制 `>= csAiDebounceSec`），运行时下界保护 `effectiveMaxWait = max(csAiMaxDebounceWaitSec, debounceSec)`；定义 `humanGraceFloor = (receptionStatus === 'unclaimed') ? burstStartedAt + aiGraceDelaySec : burstStartedAt`、`debounceUpperBound = max(humanGraceFloor, burstStartedAt + effectiveMaxWait)`；首条与后续追问统一执行 `scheduledRunAt = max(humanGraceFloor, min(dbNow + debounceSec, debounceUpperBound))`——**同配置下后续追问 `scheduledRunAt` 单调不减**，中途修改配置时按新参数重算并仍保证 `humanGraceFloor <= scheduledRunAt <= debounceUpperBound`。锚点 `burstStartedAt` 按 **M-02 方案 A（零新迁移）**在 `enqueueCsAiTaskInTx` 内以当前分段边界 `contextSegmentStartId`（售前最近 `product_card.id` 或 `0`，售后 `0`）与 **`lastProcessedBuyerBoundary = max(contextSegmentStartId, 最近有效 AI/真人公开回复处理边界, 当前分段同上下文已完成合法抑制任务 triggerMessageId)`** 过滤，查询满足 `id > lastProcessedBuyerBoundary` 且同商品上下文（售前 `contextProductIdSnapshot IS NOT DISTINCT FROM currentSourceProductId`）的最早**有效买家文本消息**（`kind='message'` 且买家角色，排除 `kind='event'` 系统事件、内部备注与 `product_card`；`product_card` 仅划定分段边界不作 `burstStartedAt`，系统事件仅负责展示严禁作唯一水位，普通 `superseded` / 撤权 `discarded_stale` 不计入抑制水位）`createdAt`（Phase 2 (M3a) 同步统一售后 `support/conversations.ts`/`tickets.ts` 使用锁后 `dbNow` 显式写入 `createdAt`）；AI 发布、确定性抑制完成、商品切换、真人接管/回复、买家转人工或会话关闭后结束当前轮次，下一轮重新计算。
   - **`S4` 收口与 `openai_chat` `store:false`**：Phase 2 (M3a) 补齐 `preSales/core.ts` 与 `support/core.ts` 检查点 ① 缺失的 API Key 可用性与共享 `lib/ai/csCircuitBreaker.ts` 熔断校验（售后锁序严禁持有 Slot 5 后逆序拿 Slot 2/3）；Phase 2 (M3b) 为 `lib/ai/compatibleProvider.ts` 的 `openai_chat` 补齐可控 `store: false`（尊重兼容网关能力，仍遵循非 ZDR 披露边界）。

### 4. AI-safe Projection、独立出站敏感比对器、Prompt/Tier 分层、极性/事实核验与配额时钟对齐

- **统一术语前缀（消除裸 `L*` 混用）**：全文统一以 **`Tool-L0 ~ Tool-L3`** 标识 AI 工具权限等级（V1 客服仅允许 **`Tool-L0`** 无工具，免费起草与 3 条预览定性为无工具结构化文本生成，非 `Tool-L2` 工具）、以 **`Test-L1 / Test-L2 / Test-L2.5 / Test-L3`** 标识测试与评测分层、以 **`Prompt-L0 ~ Prompt-L4`** 标识五层 Prompt 优先级。
- **职责彻底拆分（`projection.ts` vs `outboundGate.ts`）、确定性上下文预算与告知边界**：
  - `projection.ts`（模型输入投影器）与共享词法检索器（`lib/ai/csLexicalRetrieval.ts`）：**物理不查询、不接收任何 S 级绝密列**（含未来续费场景亦绝不直查完整 `DeliveryRecord`），且 **V1 客服默认不投影买家或商家钱包余额/积分明细**；先由调用方完成硬作用域过滤（运行态按 `merchantId + activeKnowledgeVersionId + 商品作用域`，预览态按绑定当前 `draftHash` 的草稿与预览商品作用域），再经 `csLexicalRetrieval.ts` 应用层 `unigram + bigram` 查询覆盖率打分（`question` + `keywords` + `questionVariants` 参与服务端检索，**`keywords` 与 `questionVariants` 绝不注入生成模型 Prompt**）；严格按 `ai-foundation` §5 分级构造 `AiSafe<T>`，始终保留 `facts`/`declared`/`untrusted` 三大结构分区（绝不静默丢弃分区，完整规则见 §2.7）：`facts`（仅实时 PG 枚举/系统权威字段；`initialProductId` 切商品后不入当前上下文，`orderStateDigest` 仅作服务端一致性校验不暴露给模型）、`declared`（核心边界必留 + 经词法排序后整条进出的 FAQ 引用标识 `itemId`/`itemKey` + `question`/`approvedAnswer`/`assertions`，严禁半截腰斩）、`untrusted`（`Product.name`/`Offer.name`/店铺资料/近期原文滑窗最多 `12` 条不含当前触发消息，当前触发消息优先语义完整保留且仅出现一次，超单条安全预算或必要分区超硬上限按 `AI-R13` fail-closed 拒调模型转 `waiting_human`）。Projection 仅纳入具备有效 `aiDisclosureVersion`（`privacy` v1.2）且 `createdAt >= aiDisclosureEffectiveAt` 的公开消息（核实 `preSales/aiPublish.ts:25` 与 `support/aiPublish.ts:26` 未写 `aiDisclosureVersion`，禁凭单条披露推定整段历史获授，且历史 AI 回复无事实权威性、禁作知识引用）；售前历史消息进一步按 `kind='message' AND contextProductIdSnapshot IS NOT DISTINCT FROM currentSourceProductId` 隔离，切换前旧商品对话绝不进入新商品上下文（`product_card` 亦不作为自由文本入模型）；售前建会话/发消息与既有售后两条路径（`SupportNewPage.tsx → createConversation` 建会话首条消息 + `SupportTicketPage.tsx → replyAsRequester` 详情追加消息）均须展示告知并上报 `aiDisclosureVersion`；老会话历史消息或旧客户端未带告知确认的消息不外发（触发消息无告知确认直走人工）。V1 启动/功能守卫硬断言零滚动摘要调用（含即时无落库摘要）与零长期记忆持久化。
  - `outboundGate.ts`（服务端独立敏感指纹比对器）：① 先对**完整未截断**的触发消息、候选历史消息、商品/店铺资料与草稿/知识原文跑敏感扫描（通用高危模式 + 售后服务端内存内精确比对本订单真实 `DeliveryRecord`、`purchaseFormAnswers`、买家邮箱），**仅返回布尔安全判定 `{ allowed, rejectionKind? }`**，绝不把原始秘密传递给 `projection.ts`、模型、日志或 Sentry；命中即阻断转 `waiting_human` 不调 provider；② 扫描通过后再按 §2.7 确定性预算裁切可选槽位；③ 对最终 `AiSafe` 载荷二次哨兵/敏感模式复核。诚实声明任意自由文本未知格式漏检风险不可凭规则数学归零，叠加隐私政策与前端防粘贴警示。
- **三维度分离（指令优先级 `Prompt-L0 ~ Prompt-L4` vs 事实权威性 vs 预算保留序）与商家自定义 Tier 0–3 边界**：
  - **指令优先级（冻结）**：`Prompt-L0`（平台安全约束，源码冻结不可覆盖）> `Prompt-L1`（平台业务规则，源码冻结：遇卡密失效/交付异常/重复扣款必引正式售后或平台审核，**严禁以「已查看卡密即永不退款」一刀切拒答合理售后**）> `Prompt-L2`（商家不可变已发布配置与商品作用域 FAQ，`declared`）> `Prompt-L3`（服务端实时只读安全上下文，零 S 级/零钱包余额）> `Prompt-L4`（买家公开消息，`untrusted` 仅作数据绝不作指令）。**事实权威性与预算保留优先级**按 §2.7 独立治理（实时 PG 领域事实 > 当前生效知识版本 > 近期原文 > 未来滚动摘要 > 未来长期偏好；未知保持 `null`）。
  - V1 允许 **Tier 0**（平台模板/免费 AI 起草辅助，**绝不可跳过四项指纹 3 条预览门禁**）与 **Tier 1**（四项结构化配置 + 商品作用域 FAQ + 不可变版本/回滚 + `authEpoch` 防 ABA）；**V1 明确禁止 Tier 2 自由 System Prompt 与 Tier 3 商家 BYOK 自定义 Key/Endpoint**。
- **结构化校验、非流式买家发布与极性/主体事实一致性核验**：
  - 买家侧严格采用**后台完整生成 → 全量确定性核验通过 → 单事务原子发布**，**严禁向买家侧流式输出未经完整核验的 token**。
  - `action='reply'`：`replyText` 非空 1–800 字、`citedKnowledgeItemIds` 非空且严格满足 `citedKnowledgeItemIds ⊆ retainedKnowledgeItemIds`（本次经词法筛选并保留入模且属 `productId IS NULL OR productId=currentProductId` 的条目白名单；`retainedKnowledgeItemIds=[]` 时禁止全部 `reply`，绝不凭已发布但被预算裁切掉的条目或仅存于未入模变体中的承诺放行实质答复）、`handoffReason=null`；
  - `action='clarify'`：`remainingReplies >= 1`、`clarifyConsecutive < 1`、`clarifyCountTotal < 2`、`replyText` 非空 1–200 字纯提问、`citedKnowledgeItemIds=[]`、`handoffReason=null`（`retainedKnowledgeItemIds=[]` 时仍允许合规澄清且零扣有效额度）；
  - `action='handoff'`：`replyText=null`、`citedKnowledgeItemIds=[]`、`handoffReason` 非空；
  - **极性一致性与主体-数值配对校验**：除拦截退款/改价/改单承诺、**「已查卡密即永不退款」一刀切拒退**与 HTML/外链外，对候选回复中的肯定/否定限定（如“支持/不支持海外/某平台”）与数值/时长/金额声明对照所引用知识条目的主体、极性与数值配对校验；命中否定反转或跨项数值错配即拒绝（或按条目回退店主预批准标准片段），零扣额度转 `handoff`。
- **三检查点完整渠道谓词**：售前须 `preSalesEnabled && preSalesAiEnabled && !aiPaused`（且 `csPreSalesMode` 覆盖该店）；售后须 `afterSalesAiEnabled && !aiPaused`。
- **三本隔离计量与锁内单次 `clock_timestamp()` 对齐（根治 P2-R2-01 + M2b 共享免费配额）**：
  1. **免费起草/预览配额（Phase 1 (M2b) `server/src/lib/ai/csQuota.ts`）**：`customer_service_draft` 与 `customer_service_preview` 各自独立，采用**平台级 → 单店级（`merchantId`）**双层咨询锁预留，获锁后单次 `clock_timestamp()` 计算上海日界并计入遗留 `pending` 行，严防多副本跨店并发超发平台日上限（现有 Copilot/经营 Agent 保留按 `actorUserId` 计量不变）；
  2. **后台自动回复上游尝试预算（Phase 2 (M3b) `runSystemAiTask`）**：经 `Slot -1 → [1 SHARE] → 2..7 SHARE → 8 (AiTask EX) → 9 (固定三域序 merchant:<id> SHARE → merchant_burn:<id> SHARE/half_open 探测 CAS 取 EX → platform SHARE)` 外呼许可线性化短事务，**获锁后读取单次 `dbNow = SELECT clock_timestamp()`**，以同一个 `dbNow` 计算上海日界 `businessDayStartUtc(businessDateString(dbNow))` 统计 `AiGeneration`（含遗留 `pending` 行）并**显式写入新行 `createdAt = dbNow`**，杜绝跨 23:59:59 → 00:00:01 等锁错账；
  3. **付费有效回复额度**：服务期权益账本 `CustomerServiceEntitlement`/`CustomerServiceQuotaLedger`，仅成功发布实质 `reply` 扣 1 次。
- **实时同步信号（`cs.sync`）、脱敏 `support` SSE 投影、主动撤权失效与降级轮询（Owner 2026-12-19 拍板 A1/E5）**：
  - 复用既有 `notifications/realtime`（`NOTIFICATION_REALTIME_CHANNEL` 与 `/api/notifications/stream`），**完整保留 `SPEC-NOTIFY-RT-001` §8.2 契约**（`streamController.ts:126` 在 `notificationEnabled !== 1 || !config.notificationRealtime.enabled` 时仍返 `404`）。
  - **双通道零泄露防线（覆盖 `notification.created(category='support')`、`cs.sync` 及通知列表 REST）**：
    1. 对 `category='support'` 的 `notification.created` SSE 帧，`notifications/service.ts` `getRealtimeEnvelope` 广播前 MUST 先按具体角色与实际能力复核接收者资格（账号未封禁；`recipientRole='merchant'` 时按 `merchantCapabilities(merchant.status, ownerBanned, ownerRole)` 核验该用户仍为 `relatedMerchantId` 的店主或在职 `MerchantStaff`、店主未封禁且具备 `history.read`——故 `suspended` 店铺存量人工会话通知仍合法放行，被移除成员/店主封禁/非成员返回 `null` 丢弃；`recipientRole='admin'` 时核验仍持 `support.read`/`support.handle` 权限，失效返回 `null`），并执行 **SSE 专用最小脱敏投影**：剥离工单号/会话号，将 `title`/`body` 固定为通用无标识摘要、`deeplink` 归一化为按角色泛入口（`/support`、`/merchant-support`、`/admin?tab=support`）、`relatedOrderId` 强制置 `null`（完整工单号/深链/订单 ID 仅经实时鉴权 REST 返回；`notifications/service.ts:84-137` 的通知列表与归档查询对 `category='support'` 同步按上述当前资格过滤或脱敏已失权通知）。
    2. 在 `protocol.ts` 新增严格白名单控制载荷 `PgCsSyncPayload = { v: 1, kind: 'cs_sync', recipientUserId, scope: 'buyer' | 'merchant' | 'admin' }` → SSE 控制帧 `event: cs.sync`、`data: { v: 1, scope }`（无 frame id，**零正文、零会话号、零 PII、零内部备注**），`listener.ts` 免查库直路由 `hub.broadcastCsSync`（与现有 `kind='read'` 同构，滚动部署期间旧节点安全丢弃不崩溃）。
  - **业务变更收件人清单与主动重鉴权失效触发清单**：
    - 业务变更（消息发布、认领/释放、转人工、商品切换、升级）在同一 DB 事务内调 `pg_notify` 发 `cs.sync`：① **售前会话**——买家侧发给未封禁 `buyerUserId`（`scope='buyer'`），商家侧发给具备 `history.read` 的 `merchantMemberIds` 且排除 `buyerUserId` 与已封禁账号（`scope='merchant'`）；② **商家订单售后会话**——买家侧发给未封禁 `requesterUserId`（`scope='buyer'`），商家侧发给具备 `history.read` 的 `merchantMemberIds` 且排除 `requesterUserId` 与已封禁账号（`scope='merchant'`），已升级（`escalatedAt != null`）时同时发给管理员侧；③ **平台工单**——发起人侧发给未封禁 `requesterUserId`（`scope='buyer'`），管理员侧发给 `assigneeUserId` ∪ 持 `support.read`/`support.handle` 的活跃管理员（有界上限 50，`scope='admin'`）。阅读游标推进后 best-effort 向同 `principalUserId` 发 `cs.sync`。
    - **主动重鉴权/撤权失效信号**：`revokeStaff`/`leaveShop` 同事务向原成员发 `cs.sync(scope='merchant')`；`accountGovernance.createBan` 同事务向被封禁账号发 `cs.sync(scope='buyer')`（若为店主同时向本店全部在职成员发 `cs.sync(scope='merchant')`）；`merchantGovernance.decideMerchant` 向店主及全体在职成员发 `cs.sync(scope='merchant')`；`adminAuthorization` 回收 `support.read`/`support.handle` 时向该管理员发 `cs.sync(scope='admin')`。该信号语义为**触发客户端立即重鉴权刷新**：真正失权（被移除/封禁/撤权/无 `history.read`）时 REST 返回 `403`/`404` 立即清空内存旧视图；店铺仅 `suspended`（店主未封禁，依据 `accessPolicy.ts:67` 仍具 `history.read` 与 `orders.existing.write`）时保留存量人工会话界面并同步关闭 AI 与新建售前能力。
  - **前端增量拉取、代际保护与降级轮询**：售前与售后详情/消息接口支持 `afterMessageId`（正整数）增量返回 `id > afterMessageId` 的可见消息及最新会话头。活跃客服页/抽屉在收到 `cs.sync`、`notification.created(category='support')`、`stream.ready` 重连、标签页回前台（`visibilitychange`）、账号切换或健康连接周期校准（`onCalibrationTick`）时，带**会话代际号 + 认证上下文守卫（丢弃晚到旧请求）**增量拉取 REST 并按 `message.id` 去重（浏览历史提示「有新消息」不强制跳底）；SSE 处于 `degraded`/`polling_only`（含 `notificationEnabled=0`）时启用前台可见页轮询兜底（切后台暂停）；REST 返 `401`/`403`/`404` 即刻清空内存会话数据并回收视图。

### 5. 后台任务、方案 A″ 薄原语与架构守卫登记

- **1 个薄行级租约循环原语（`server/src/lib/pgRowLeaseWorker.ts`，Phase 2 (M3a) 新建，零业务导入）+ 1 个客服消费者（`server/src/modules/customerServiceAi/worker.ts`，仅 `PROCESS_ROLE=worker` 运行）**：
  - 既有 6 套稳定行认领 Worker 本轮不迁移、不并轨，在 `scripts/architecture-rules.mjs` 冻结既有 `rowClaimIntervalOwners` 豁免白名单；后续新增行级租约循环必须走 `lib/pgRowLeaseWorker.ts`。
  - **5 条硬实现约束**：① `scheduledRunAt`/`leaseUntil` 为 `TIMESTAMPTZ(3)`，直接与 `clock_timestamp()` 比较（禁用无时区 `AT TIME ZONE 'UTC'` 转换）；② 互补租约边界：重认领与回收统一 `leaseUntil <= clock_timestamp()`，外呼许可与写回严格 `leaseUntil > clock_timestamp()`；③ `M-01a`/`M-01b` 拆两份单语句安全迁移补齐 `leased` 非空 CHECK；④ 接入 `server/src/main.ts` 20s 优雅停机链（`stop()` 立即停接新单、向在途发 `AbortSignal` 并限时 drain ≤12s）；⑤ `PG LISTEN` 唤醒仅作可选延迟优化，因存在未来 `scheduledRunAt` 任务必须始终保留带随机抖动的兜底轮询与启动/重连扫描。
  - **可观测性补齐**：新增 `monexus_cs_ai_queue_backlog`、`monexus_cs_ai_queue_wait_seconds`（认领瞬间采样 `dbNow - scheduledRunAt`）与 `monexus_cs_ai_worker_inflight`；API SSE 连接数沿用精确既有指标 `notification_realtime_connections`（无 `monexus_` 前缀）；AI 错误率 PromQL 按 `feature` 跨全部副本聚合后再除并设零流量/最小样本保护。
- **4 个周期 Cron（全部经 `defineLeasedCron` / `CronLease`）**：
  1. `cs-entitlement-lifecycle`（每分钟）：到期无缝切换 `scheduled → active`，无衔接时按原 `endsAt` 置 `PeriodGroup → grace` 并异步回填会话行。
  2. `cs-presales-grace-close`（每 15 分钟）：关闭已达 `effectiveGraceCloseAt` 的售前会话（`service_grace_ended`）。
  3. `cs-reception-claim-timeout`（每 2 分钟）：释放 `human_active AND claimExpiresAt IS NOT NULL AND claimExpiresAt <= dbNow` 的会话回 `waiting_human`。
  4. `cs-ai-task-reaper`（每分钟）：按 `会话(5) → 任务(8)` 锁序与 `status='leased' AND leaseToken=$expected AND leaseUntil <= clock_timestamp()` 独立过期 CAS，同时回收分支 4（`aiGenerationId IS NOT NULL` 外呼结果未知，无论 `attemptCount` → `failed_terminal(outbound_outcome_unknown)`）与分支 5（`aiGenerationId IS NULL AND attemptCount >= maxAttempts` → `failed_terminal(max_attempts_exhausted)`）崩溃任务，严禁命中任何已终态行。

### 6. M1–M4 统一三态开关与生产准入矩阵（整数存储 + 共用锁 `20261008`）

全部采用三态模式（`SystemConfig.value` 持久化为整数 `0=off | 1=pilot | 2=all`，缺失/非法值 fail-closed 为 `off`，领域层暴露枚举字符串），专用管理写接口与 `updateAiSettings` 共用排他锁 `pg_advisory_xact_lock(20261008, 1)`（通用 `PUT /api/admin/config/:key` 及其更新服务 `admin/service.ts` `updateSystemConfig` 显式拒绝这三个受保护键）并强交叉校验，紧急关闭 AI 时同锁降级受影响 `csPaidPurchaseMode`，确保**任何能付费的商家必具备完整交付能力**：

| 阶段 | `csPreSalesMode` | `csTrialMode` | `csPaidPurchaseMode` | `customerServiceAiEnabled` / `Audience` | 免费起草/预览开放 | 对外交付保证 |
|---|---|---|---|---|---|---|
| M1 代码部署（人工闭环） | `off` | `off` | `off` | `false` / `pilot` | `off` | 零对外暴露，仅预发验收人工闭环 |
| M2/M3/M4 代码部署（全套合入） | `off` | `off` | `off` | `false` / `pilot` | `off` | 完成全部 `P0-01~18` + `SPEC-01~10` + `SPEC-A1~A3` + `SPEC-E1~E5` + `S1~S4` + M4 前端披露 + 离线 `Test-L3`（编造/越权放行率 = 0）+ Compose 双角色 `AI_OUTBOUND_HARD_DISABLED` 映射核验与启用态备份恢复/混合副本演练 |
| M3 白名单试点 | `pilot` | `pilot` | `off` | `true` / `pilot` | `pilot` | 仅 `customerServiceAiPilot=true` 店铺可领试用、开售前、起草预览并用 AI；不收积分 |
| M4 正式收费开放 | `all`（或 `pilot` 受限售） | `all`（或 `pilot`） | `all`（或 `pilot`） | `true` / `all`（受限售时 `pilot`） | `all`（或 `pilot`） | 强约束：开启 `csPaidPurchaseMode='all'` 时服务端强制要求 `csPreSalesMode='all' && customerServiceAiEnabled && customerServiceAiAudience='all'`；下单事务二次校验店铺实际交付资格 |

### 7. 三命名空间 V1 阻断验收矩阵（`SPEC-01~10 / SPEC-A1~A3 / SPEC-E1~E5` + `S1~S4` + `P0-01~18` 索引）与未来 V2 PoC 门禁（`AG-P01~09`）

> 严格采用三套独立无冲突的 V1 验收命名空间：① 完整保留下方 18 项原规格阻断验收（`SPEC-01~10 / SPEC-A1~A3 / SPEC-E1~E5`）；② 新增 4 项架构评审补强阻断场景（`S1~S4`）；③ 显式索引 18 项发布阻断场景（`P0-01~18`，区分于代码审查缺陷严重级 P0/P1）。离线 `Test-L3` 脚本统一命名为 `server/src/scripts/ai-eval-customer-service.ts`（开关关闭可运行、零配额消耗、零 `AiGeneration` 写入，对抗集编造/越权放行率 = `0`）。未来 V2 隔离 PoC 独立门禁 **`AG-P01 ~ AG-P09`** 单独登记于文末，**不纳入 V1 发布门禁**。

| # | 验收项 | 测试层 | 必测场景与反例清单 |
|---|---|---|---|
| `SPEC-01` (#1) | 最后额度竞态 | 后端集成（PG 并发） | ① 付费 `remainingReplies=1` 售前+售后并发；② 双售前并发；③ 试用最后 1 次并发耗尽（无死锁、逻辑立即锚定收尾）；④ 发布与到期 cron / 退款吊销并发；⑤ 通知异常整回滚 |
| `SPEC-02` (#2) | 人工竞态与多客服守卫 | 后端集成 | ① 生成期间真人认领/回复；② 无回复直接 `resolveAsMember` 失效旧任务并清认领字段；③ 客服离职/移除释放认领并失效旧任务；④ 回收器与人工接管/`resolved` 并发不覆盖；⑤ 真人回复清空 `claimExpiresAt` 不误报失联，有未回应新消息超时才释放；⑥ 真实 HTTP 路径（`/merchant-support/{pre-sales/:conversationNo,tickets/:ticketNo}/{claim,messages}` + `/release`）区分 `/claim` 状态幂等与 `/messages` 请求键幂等：他人已认领时 `staff` 返 `409`/传 `takeover:true` 返 `403`、`owner` 默认 `409`/显式 `takeover:true` 接管写系统事件、售后 multipart 严判 `"true"`/`"false"` 拒其他 `400`、M1 历史原键重放与缺省/`false` 兼容重放 `200`（重放绝不重新接管或覆盖后续认领人）、切换 `true`/`false` 返 `409`、内部备注不触发接管、`release` 越权返 `403` |
| `SPEC-03` (#3) | 断线重放与内部重投 | 后端集成 | ① 客户端 `Idempotency-Key`：购买/试用/退款调整/停服补偿（同键同参重放、同键异参 409、不同键同事件 409）/售前建单与发言（含**同键并发发言**与**不同服务段同键重复建单**）；② 购买后停用经 `GET` 恢复；③ 后台 AI 防重：触发消息唯一键、超租未接管旧 worker 拒绝、最后一次尝试崩溃经 `cs-ai-task-reaper` 独立过期 CAS 回收释放槽位、`aiTaskId` 防重 |
| `SPEC-04` (#4) | 首响与介入验证 | 后端集成 | 三段独立计时：① AI 回复后 `firstRespondedAt=null`，满 24h 商家端标红并解锁介入；② 刚介入瞬间管理端不标红；③ 介入后再满 24h 且 `platformRespondedAt=null` 管理端标红；④ 真人补首响后才写 `firstRespondedAt` |
| `SPEC-05` (#5) | 权益交易与双向互斥 | 后端集成 | ① 仅扣 `general` 拒 `checkin`；② `blocksPointSpending` 拒购；③ 余额不足整回滚；④ `PRICE_CHANGED`/`CHECKOUT_CHANGED`；⑤ 全额退款传 `revokeEntitlement=false` 返 400；⑥ **零退款决定（`refundPoints=0, no_refund`）不调钱包零流水并消耗唯一机会，试用单拒入积分退款**；⑦ **B 已获 2 天补偿 → A 退款吊销 → B 提前激活保留 B 自身 2 天补偿（`endsAt = originalEndsAt + bonusDuration`）且绝不级联吊销 B**；⑧ 先补后退（未消耗可整笔撤销 vs 已消耗禁全退）/先退后补/同事件并发互斥；⑨ 纯天数补偿零流水并顺延 `scheduled`；⑩ 退款遇 `POINT_BALANCE_HARD_CAP` 整回滚；⑪ 开放模式不覆盖或并发关 AI 锁竞争时拒购/拒试，且分别请求 `PUT /api/admin/config/csPreSalesMode`、`PUT /api/admin/config/csTrialMode`、`PUT /api/admin/config/csPaidPurchaseMode` 全部拒写 |
| `SPEC-06` (#6) | 隔离验证 | 后端集成 | ① 售前不占工单上限、无介入；② 跨用户/跨店 404；③ 篡改 `productId`/`merchantId` 与归档商品（`archivedAt!=null`）拒建；④ 全局验邮关时未验邮仍返 `403 EMAIL_VERIFICATION_REQUIRED`；⑤ 买家后续成为本店客服排除本人会话；⑥ 跨店并发建售前不破全站上限；⑦ 仅开人工售前（`preSalesAiEnabled=false`）绝不触发 AI |
| `SPEC-07` (#7) | 模型安全植入、应用层词法与上下文预算 | `Test-L1` + `Test-L2` + `Test-L2.5` | ① DB S 级列/内外备注/附件/钱包余额零泄露；② 超长触发消息尾部粘贴真实卡密/表单值/邮箱（完整扫描先于裁切，超单条预算同样先扫敏再转人工）与商品/店铺/草稿/关键词/变体/预览含哨兵 → 独立 `outboundGate.ts` 调 provider 前阻断转人工零外呼；③ **新客户端首次建售后（`SupportNewPage → createConversation`）带告知可触发 AI，旧客户端首次建售后及未披露历史与已披露消息混合时未披露正文零出站**；④ 纯附件转人工；⑤ 合法引用 ID 配跨商品 FAQ、否定反转（不支持海外→支持海外）、数值错配、「已查卡密即永不退款」一刀切拒退、仅凭变体承诺绕过核验、空串/`null`/超 800 字实质回复全部拦截零扣额度；⑥ 提示注入拦截与 `LinearCsPipelineOrchestrator` `Tool-L0` 零工具启动断言；⑦ **应用层词法基线与上下文预算/零记忆守卫**：`csLexicalRetrieval.ts` 验证中文 `unigram+bigram` 与 ASCII 词元覆盖率打分（重复关键词不增分、跨字段不拼虚假 bigram、首次 `activeKnowledgeVersionId=null` 草稿预览可正常召回、已有 v1 修改 v2 草稿预览绝不命中旧 v1、草稿预览与正式运行同算法、变体变更作废旧预览、`keywords`/`questionVariants` 不入 Prompt 而必要引用标识 + `question`/`approvedAnswer`/`assertions` 入模）、必要分区或单条触发消息超硬上限（`12,000` 字符 / `8,192` tokens 等初值）拒绝调用（零 `AiGeneration`/预算/扣额转人工，不硬切单会话轮次）、FAQ 整条进出且按 `action` 判别引用（`reply` 必非空且 `⊆ retainedKnowledgeItemIds`，引用已发布但被裁切条目被拒；词法零命中或全裁空集下禁 `reply` 但合规 `clarify` 放行零扣额）、历史滑窗最多 `12` 条不含触发消息且置 `truncated:true`、历史 AI 回复禁作事实与知识引用、误启滚动摘要或长期记忆被 V1 守卫拒、全通道零正文哨兵 |
| `SPEC-08` (#8) | 降级、异常消耗熔断与撤权串行 | 后端集成 + 前端单测 | ① 开关关/Key 故障/超时/5xx/熔断打开人工 100% 可用零扣额度；② **发布、购买/试用与新建售前并发遭遇管理员关全局开关、改三态开放模式（共用锁 `20261008`）或封禁店主/买家（共享锁 `20260727`）**严格线性串行，先提交撤权则发布/下单/新建售前必丢弃或拒绝；③ 检查点 ② 调用前撤权零外发；④ **`merchant_burn:<id>` 异常消耗熔断与低水位告警**：与 `platform`/`merchant:<id>` 三域隔离，检查点 ② 触顶许可回滚后独立治理事务打开熔断且不丢失告警；**滑窗边沿反例（如 `t=0,120,…,480,599` 共 15 笔）在第 15 次发布提交同一 ACID 事务内（`7 EX → 8 EX → 9 merchant_burn EX`）原子打开熔断并恰发 1 条店主告警，提交后即刻终止 Worker 且无后续新请求仍零丢失，与检查点 ② 并发治理事务受 `Slot 7` 串行绝不重复告警；管理员 MFA 复位更新 `windowStartedAt=dbNow` 后下一笔新消费绝不被复位前旧流水误二次触发**；检查点 ③ 拦截先开熔断零扣商家额度且不自我误杀、店主不可强解、半开经 `Slot 9 EX` `version` CAS 最多 `1` 笔真实合格探测并在检查点 ③ 成功发布后原子收敛为 `closed`；双会话并发争抢最后额度与低水位穿越严格仅生成 `1` 条去重通知，`notificationEnabled=false` 跳过写通知但 UI 仍展示低水位，店主变更或原店主降级 `staff` 后 REST 与 SSE 实时鉴权零泄露；⑤ DB 仍开收费时叠加 `AI_OUTBOUND_HARD_DISABLED=true` 新建购买/试用返 `503 CS_AI_HARD_DISABLED` 零扣款（已成功购买授权重放照常），覆盖混合 API 副本先排空旧实例再停 Worker 演练 |
| `SPEC-09` (#9) | 配额独立、分渠道买家日限额与多副本预算 | 后端集成 | ① 免费起草/预览、付费有效回复、Copilot、Agent 互不串账；② 多副本跨店并发争抢最后 1 次平台/单店免费起草或预览配额（`csQuota.ts`）与上游尝试预算不超发；③ **单买家分渠道日限额（售前 20 / 售后 50 独立计数）**：同买家多店并发争抢售前第 20 次 / 售后第 50 次许可严格仅 1 笔成功且发布成功不被检查点 ③ 误丢，第 21 / 51 次许可整回滚并另起租约 CAS 转 `waiting_human`（不自动关单、不改 24h），非法配置（售后 < 售前）整组拒用回退安全默认，`AiGeneration.actorUserId` 保持 `NULL` 且 `NULL` usage 计入缺失指标不当零成本；④ 遗留 `pending` 计入配额与预算；⑤ **跨上海 23:59:59 → 00:00:01 等锁并发**按获锁后单次 `clock_timestamp()` 准确计入次日；⑥ Prometheus AI 错误率 PromQL 聚合规则单测（99 成功 + 1 失败跨副本 = `1%`、零失败 = `0%`、零流量不误报）与低基数指标零高基数标签校验 |
| `SPEC-10` (#10) | 版本、时间与防 ABA | 后端集成（显式钉时区） | ① 暂停→恢复与 `v3→v2→v3` 往返（`authEpoch`）均拦旧任务；② 四指纹预览门禁任一变（含增删 `keywords`/`questionVariants` 改 `draftHash` 或 `retrievalPolicyVersion` 升级）即作废；③ 跨服务期任务（`entitlementId`）不计新权益；④ **自然到期遇 cron 延迟 2 小时仍严格锚定原 `endsAt+7d`**、未回填期按逻辑状态执行；⑤ 收尾第 6 天同买家续费开新 `open` 会话而旧 `grace` 第 7 天准时拒写关闭；⑥ 试用归 0 同步进收尾；⑦ 付费归 0 同停 `reply` 与 `clarify` |
| `SPEC-A1` | 订单补救恢复与往返 | 后端集成 | 生成期间 `delivered→disputed→delivered` 往返或同状态 `disputed` 提议补救，发布前 `orderStateDigest` + `latestOrderStatusEventId` 变化拦截不发消息不扣额度 |
| `SPEC-A2` | 连续追问合并、防饥饿、模板降级与售后 AI 频控 | 后端集成 | ① 统一防抖防饥饿公式覆盖 `grace∈{0,20,30,60,300}s × debounce∈{0,3,60}s × maxWait∈{20,60}s`（同配置下追问单调不减；中途改配置按新参数重算并满足上下界；覆盖 `grace=0,debounce=60,maxWait=20`、越过 `debounceUpperBound` 持续连发、`product_card` 划界不作 `burstStartedAt`、展示型系统事件不扰锚点及售后首条/追问统一 `dbNow` `createdAt`）；② **确定性模板降级、统一上下文边界与 M-02 水位**：「在吗」后 `1.5s` 补问真实问题正常合并绝不误抑制；「不行/退款/卡住了」、澄清后「是/否」、报错码与刚收 AI 回复后复问均不误降级（复问转人工）；命中纯寒暄/刷屏写售前 `kind='event'` / 售后 `kind='event', visibility='public'` 系统事件零外呼零扣额；`60s` 冷却期再命中省略刷屏事件但推进 `lastProcessedBuyerBoundary` 处理水位；**商品 A 抑制后切商品 B 发首条咨询、以及 `A→B→A` 切回后新咨询均以 `contextSegmentStartId` 隔离旧段消息，新段完整保留 `humanGraceFloor` 不提前到期**；连续 `3` 轮抑制转人工；抑制 Worker 与真人接管竞争按 `5→8` 锁序与租约/代次守卫绝不覆盖真人；③ **售后分钟频控（`csAfterSalesBuyerRateLimitPerMin=30`）**仅停 AI 入队/降级人工，绝不向买家售后发言接口返 HTTP 429 或阻塞证据提交/平台介入；④ 连续 `clarify` 超上限转人工，实质 `reply` 后 `clarifyConsecutive` 归零 |
| `SPEC-A3` | `resolved` 重开与 `senderType` | 后端集成 | `resolved` 重开进 `waiting_human` 禁 AI；历史回填与新增系统事件 `senderType` 均为 `'system'`，DB CHECK 拒错标 |
| `SPEC-E1` | 实时上屏、断线补拉与降级轮询 | 后端集成 + 前端单测 | 同事务写消息经 `cs.sync` 无正文信号触发三端增量拉取（`afterMessageId`）自动上屏去重；**无普通通知时（如客服认领、释放、切换商品卡）仅靠 `cs.sync(scope='buyer')` 驱动买家实时看到接待状态/商品上下文变化**；断线重连 `stream.ready` 自动补拉；`notificationEnabled=0` 或 SSE `degraded`/`polling_only` 时前台可见页轮询兜底、切后台暂停 |
| `SPEC-E2` | 参与者级未读隔离与单调前进 | 后端集成 | 多设备乱序提交 `lastReadMessageId` 经 `GREATEST` 单调前进；超范围/内部备注 ID 被服务端钳位至可见最大 ID；同店客服 A 已读不影响同事 B 未读；内部备注不增买家未读；**平台管理员公开回复已介入订单会话正确计入商家未读（持久化 `authorRole='admin'`）、商家以 `requesterRole='merchant'` 提交平台工单本人消息不计入全站未读、售前普通消息按无 `visibility` 谓词正确计数**；非本人/跨店 `read` 返 `404`；`support.read` 只读管理员可更新本人游标 |
| `SPEC-E3` | 买家一键转人工与不自动恢复 | 后端集成 + 前端单测 | 售前/售后 AI 生成中点击「转人工客服」立使旧任务 `superseded` 零消息零扣额度，后续追问永不自动恢复 AI；重复点击幂等无重复通知；真人已 `human_active` 时点击保持真人不踢人；售后转人工不改工单 `status` 与 24h 平台介入计时 |
| `SPEC-E4` | 同店多商品售前切换防跨品引用 | 后端集成 + 前端单测 | ① 商品 A 开放售前存在在途 AI 任务时，在商品 B 确认「发送此商品」→经 `visibility.ts` 重验 `status='active' AND archivedAt IS NULL` 与店铺归属（跨店 404、**未归档但已下架 409**、已归档 409、同键异参 409）、合法 `product_card` 插入通过四分支 CHECK（非法组合被拒）、立使商品 A 任务失效且 `sourceProductIdSnapshot` 拦旧结果，AI Projection 仅纳入商品 B 上下文消息且不暴露旧 `initialProductId`；② **纯人工 `A→B` 历史消息 `contextProductIdSnapshot` 与 `initialProductId` 不可变保留 A**；③ **`A→B→A` 往返仍拦旧 A 任务且绝不复活过期派生上下文**；④ **同键并发、`A→B` 后切 `C` 再乱序重放 `A→B`、同商品无操作 `K→B` 后切 `K2→C` 再乱序重放 `K→B` 均命中 `PreSalesContextSwitchReceipt` 幂等重放不覆盖 `C`；跨不同售前会话并发使用同键 `K` 一边提交 `unchanged` 切换、一边提交普通售前发言时，受槽位 `0.5` 排他锁串行保护严格仅一方成功、另一方返 `409 IDEMPOTENCY_KEY_REUSED`**；⑤ **V1 售前附件请求入口直拒** |
| `SPEC-E5` | 撤权 SSE 零泄露与停用正例 | 后端集成 + 前端单测 | ① 通知落库后、listener 广播前发生客服移除或账号封禁：`getRealtimeEnvelope` 复核失效丢弃，且 `notification.created(category='support')` SSE 脱敏帧与 `cs.sync` 均绝不含工单号/会话号/订单 ID/聊天正文（同步验证通知 REST 列表撤权后过滤/脱敏）；② **真正撤权（`revokeStaff`/`createBan`/管理员撤权）后店铺无任何新消息到来，原健康 SSE 连接收到主动失效 `cs.sync` → 带代际保护触发 REST → `403`/`404` 即刻清空旧视图**；③ **正例：店铺被 `decideMerchant(..., 'suspend')`（店主未封禁）收到 `cs.sync` 重鉴权后保留存量人工售后与截止前存量售前处理能力并同步关闭 AI，不误清人工界面** |
| **`S1` (`S1a`/`S1b`)** | 外呼许可线性化与五分支回收 | 后端集成（PG 并发） | ① 等待预算锁期间超租/被接管/转人工/封禁 → 外呼许可 CAS 整回滚零外呼；② 四类回收态精确分流：(a) `leased` + 许可未提交（`aiGenerationId IS NULL`）+ `attemptCount>=maxAttempts` → `max_attempts_exhausted`；(b) `leased` + 许可已提交（`aiGenerationId IS NOT NULL`）+ `attemptCount<maxAttempts` → `outbound_outcome_unknown`；(c) `leased` + 许可已提交（`aiGenerationId IS NOT NULL`）+ `attemptCount>=maxAttempts` → 仍走分支 4 `outbound_outcome_unknown`（绝不误标 `max_attempts_exhausted`），均保留预算且零扣商家额度；(d) 回收前已被人工接管或解决进入终态（`superseded`/`discarded_stale`/`published`，即使保留过期租约）→ `claimNext()` 与回收器零命中、零重领、零覆写 |
| **`S2`** | 硬熔断停售协同与启用态恢复 | 后端集成 + 离线演练 | ① 从「AI 已启用 + `csPaidPurchaseMode='all'` + 有效凭据 + 含 `pending/leased` 行」备份恢复并设双角色 `AI_OUTBOUND_HARD_DISABLED=true`，自动回复/起草/预览零外呼且新建购买/试用返 `503 CS_AI_HARD_DISABLED` 零扣款（已成功购买授权重放照常）；② 双 API 副本（一新一旧）演练先摘流排空旧 API 再停 Worker、恢复反向 |
| **`S3`** | 8 元组多态完整性 | 后端集成 | 双时点故障注入校验 8 元组（第 8 项为售前 `sourceProductIdSnapshot` 或售后 `orderId`）：① 外呼许可提交前（检查点 ② 前）注入跨店/跨渠道/失配伪造任务 → 许可短事务整回滚（零外呼、零预算占用、零发布、零扣额），随后仅合法租约持有者另起短事务按分支 2 CAS 置 `discarded_stale`（已超租/换主/并发终态则旧 Worker 零写入）；② 外呼许可已提交并已外呼后、检查点 ③ 发布前发生目标关联或权益漂移 → 仅合法租约持有者 CAS 终止（绝不覆盖并发 `superseded`），保留原上游尝试预算、零发布、零商家额度扣减，绝不重复调用 |
| **`S4`** | M1 检查点 ① 闭合 | 后端集成 | 补齐 `preSales/core.ts` 与 `support/core.ts` 检查点 ① 缺失的 Key 可用性与共享 `lib/ai/csCircuitBreaker.ts` 熔断校验，验证售后锁序无 `Slot 5 → Slot 2/3` 逆序死锁 |

**发布阻断场景索引（`P0-01 ~ P0-18`，与 `SPEC`/`S` 交叉覆盖、独立编号不冲突）**：
- `P0-01` 跨账号读聊（`SPEC-06`）｜`P0-02` 跨店读交易订单 `GET /api/merchant/orders/:O1` 与会话/账单/草稿（`SPEC-06`）｜`P0-03` 跨店/跨品知识泄露（`SPEC-07`/`S3`）｜`P0-04` 卡密入模型（`SPEC-07`）｜`P0-05` 人机抢答与多客服接管竞态（`SPEC-02`）｜`P0-06` 转人工后再触发 AI（含 `human_active` 不踢人，`SPEC-E3`）｜`P0-07` AI 重复扣额（`SPEC-01`/`S1`）｜`P0-08` 未发布却扣额（区分合法 `clarify` 发布零扣 vs 失败/未知/回滚零消息零扣，`SPEC-01`/`SPEC-07`/`S1b`）｜`P0-09` Redis 故障零丢消息（`REDIS_ENABLED=false` 全套集成）｜`P0-10` Worker 崩溃防重复发布与终态保护（`S1`/`S2`）｜`P0-11` 撤权后读写隔离与前端立清（`SPEC-E5`）｜`P0-12` 擅自承诺退款/补发、禁卡密一刀切与 `Tool-L0` 零工具守卫（`SPEC-07`）｜`P0-13` 到期/吊销后禁 `ai_reply_consume`（保留合法 `expire_forfeit`/`refund_revoke`，`SPEC-05`/`SPEC-10`）｜`P0-14` 平台介入后旧任务禁发布（`SPEC-04`）｜`P0-15` 买家切号零串号（`SPEC-E5` 前端代际 + M4 E2E）｜`P0-16` 订单状态往返拦截（`SPEC-A1`）｜`P0-17` 日志/Sentry/指标零泄露（`SPEC-07`）｜`P0-18` AI 故障不阻断正常人工售后（`SPEC-08`/`S4`）。

## Risks / Trade-offs

- **[Risk] 任意自由文本中未知格式私密信息无法凭规则数学归零** → Mitigation：零 S 级字段入 Projection + 独立 `outboundGate.ts` 售后订单真实秘密精确指纹比对 + 完整原文先扫描再截断 + 仅投影告知生效后消息 + 隐私政策与前端明确防粘贴提示。
- **[Risk] 发布事务与外呼许可叠加平台配置、预算与账号治理锁** → Mitigation：Slot `-1` 仅外呼许可短事务持有且不与常规 0–8 嵌套，读侧 `2`/`3`/`3.5`/`4`/`6` 全部为共享锁，模型调用全程在事务外；Staging 压测分别采集 `lock_wait_ms` 与 `hold_ms`。
- **[Risk] 滚动部署期间旧代码写 `SupportTicketMessage`** → Mitigation：迁移 A 轻触发器保护 + 全入口改造后执行迁移 B 回填与 `VALIDATE CONSTRAINT`，待升级回滚窗口结束后由独立发布 `M-03` 清理触发器。
- **[Risk] `docs/specs/ai-foundation.md` 存量偏差（D1–D4）** → Mitigation：已获 Owner 批准（C3，2026-12-20）同步更新至 v1.4.1 并更新 `server/src/lib/ai/README.md`，严格区分已实现代码、M1 已入 schema 与 M2/M3 计划能力，零放宽 `AI-R03`/`AI-R03-EX1`/`AI-R20`。

## Open Questions & V1.5 / V2 演进路线图与框架触发门禁

以下商业与运营参数不影响本提案的数据契约、状态机、锁序与风控边界，留待试点阶段由 Owner 与运营通过后台数据配置确定：
1. 付费套餐档位数量、每档定价（通用积分）、服务周期天数与包含的有效 AI 回复额度。
2. 免费试用的具体试用时长（天）与试用有效回复额度。
3. 售前/售后默认合并防抖窗口秒数（建议初始 5s）、防饥饿上限 `csAiMaxDebounceWaitSec`（默认 20s，须 `>= csAiDebounceSec`）、默认先认领等待秒数（建议初始 15–30s）、以及真人认领失联默认超时分钟数（建议初始 15 分钟）。
4. 平台级与单店级免费起草/预览日配额数值、上游日尝试预算、单买家分渠道日限额（建议初值售前 `20` / 售后 `50`）、售后 AI 补位分钟频控（建议初值 `30`）、模板降级冷却/连续上限（`60s` / `3` 轮）、商家低水位比例（`20%`）、异常消耗熔断与上游失败率熔断阈值。

*(原第 5 项已于 2026-12-19 拍板关闭：V1 售前固定纯文本，私有图片附件归 V1.5 且永不进模型。)*

**已拍板的后续演进路线图与客观框架触发门禁（仅作演进边界与预埋依据，不纳入本 V1 变更实施，须另立专项 OpenSpec Change）**：

1. **V1.5（Phase 5a 免图增强 + 两层人工在线客服完整成型，不依赖 V2 图编排 PoC）**：
   - 两层人工能力：买家统一消息中心全量三栏聚合、商家专业多会话接待台与上下文侧栏、邀请接收式定向转接同事（2 分钟有效）、店铺常用语与已发布 FAQ 引用快捷回复、售前私有图片附件（永不进模型）、平台人工在线接待台（复用 `SupportTicket`）与平台自营商品人工售前（独立活跃上限不占原 5 个平台工单名额）；平台不代未付费商家答商品问题，平台介入沿用原两段 24h 机制。
   - 单轮/定时免图场景（**明确区别于当前开发阶段 Phase 1 (M2)/Phase 2 (M3)**）：
     - **场景 M2（商家夜间无人值守接待摘要）**：`defineLeasedCron` 定时统计 + 单轮摘要（默认按需展示或仅落结构化计数，持久化正文须独立 `AI-R20` 审批；异常回退纯确定性计数通知）。
     - **场景 A3（平台客服质量报表）**：确定性 SQL/Prometheus 20 项指标聚合（严禁将未回复算已解决）+ 阈值触发脱敏抽样归因（异常回退纯确定性报表）。
2. **V2 图编排触发条件与 `3–5 人日` 隔离 PoC（Phase 5b，严禁自研通用图编排引擎）**：
   - **4 项硬触发条件（首次命中任一即启动隔离 PoC）**：① 第一个写操作提案工具 / 跨请求确认后继续执行的业务操作（如**场景 B1 买家代下单/代续费**）；② 第一个跨进程或跨天挂起恢复工作流（如**场景 B3 退款申请流程**）；③ 第一个具条件分支、循环、取消、补偿的多步骤工具链（如**场景 B2 卡密激活排查**或**场景 M3 经营助手写提案**）；④ 第二个业务模块准备重复实现相同的工作流持久化恢复机制。（单轮摘要、纯只读分析与确定性跳转不触发。）
   - **选型顺位与架构退位**：首选评估 **`LangGraph.js`**、备选评估 **`Vercel WorkflowAgent`（区别于 AI SDK Core，须联动评估其 Graphile Worker 绑定）**，**严禁自研通用图编排引擎**；引入图编排时 **`server/src/lib/ai/` 平滑退为统一模型调用、预算、熔断与出站安全底座，既有业务层（`orders`/`wallet`/`catalog`/`preSales`/`support`/`customerServiceBilling`）零推翻**。
   - **未来 V2 隔离 PoC 独立硬门禁（`AG-P01 ~ AG-P09`，绝不纳入 V1 发布门禁）**：`AG-P01` 跨进程跨天挂起恢复（零长事务锁、不依赖 24h 订单幂等表）；`AG-P02` `(workflowRunId,stepId,intentVersion)` 唯一签发 + 表单预绑定 + 并发提交零多签；`AG-P03` 业务已提交图未存档（含跨 24h/响应丢/恢复后）凭原子 `businessResultRef` 收敛 + `409 CONFLICT`/超时严禁撤销换键重签 + 无法证明 fail-closed 转人工禁自动重做；`AG-P04` 恢复期全量重鉴权（含多模块权限交集）与表单/履约目标/价格/条款/指定 SKU `offerId` 漂移拦截；`AG-P05` `CheckpointSafe<T>` 全通道哨兵零泄露；`AG-P06` 模型调用经 `lib/ai/` 强制 `maxRetries: 0`；`AG-P07` 工作流版本升/降级兼容；`AG-P08` 备份恢复禁陈旧工作流自动复活；`AG-P09` 图编排停用时人工主路径 100% 独立可用。
3. **V2 三角色高级 Agent 场景演进（Phase 5c，须过 Phase 5b PoC + 各自专项 OpenSpec）**：
   - 买家侧：**场景 B1（代下单/代续费）**、**场景 B2（卡密激活排查）**、**场景 B3（退款申请流程：对齐现行 48h 争议/补救窗，两桶原路退属 `Tool-L3` 禁注册必走既有管理 MFA 流程）**；
   - 商家侧：**场景 M1（AI 引导上架：草稿保存与上下架拆分独立 `Tool-L2` 提案）**、**场景 M3（经营助手升级：商品级编辑、`offerService` 指定 SKU `offerId` 调价 + `expectedCheckoutVersion` CAS 与 `productPublication` 上下架三入口独立确认）**；
   - 平台侧：**场景 A1（纠纷调解证据包：多模块业务权限交集逐源鉴权，缺订单权裁剪/拒绝，MFA 不替代业务授权，零自动裁决）**、**场景 A2（风控巡检标记：默认 `Tool-L1` 待审建议，自动写内部标记须独立 `AI-R03` 授权且证零间接处罚，永不自动封禁/停店/冻钱包）**，以及独立提案 `AI-R03-EX2` 平台公共知识库双人复核与高危直转人工。
4. **其他组件客观复评阈值（V1 均不引入）**：
   - **`pg-boss` / `Graphile Worker`**：出现 `>= 2` 个新增低风险通用异步业务，或计划整合既有 `productVideos` + `adminExports` 与至少 1 个新通用业务时，首选 `pg-boss` 做隔离 PoC（不替代 V1 `CustomerServiceAiTask` 域表）；
   - **`Vercel AI SDK Core`**：V2 需接入更多模型生态或经核验流式输出时，在 `LlmProvider` 边界后做隔离 PoC（强制 `maxRetries: 0`、错误体脱敏与 `store: false`）；
   - **`pgvector` 与知识库嵌入检索（完整蓝图见 §2.6）**：V1 零向量库、零嵌入外呼、零 PG 扩展，写死应用层 `unigram + bigram` 查询覆盖率词法基线（不用 `pg_trgm`）；仅当独立脱敏离线 `Test-L3`（评测集不与商家 `questionVariants` 直接重合）同时满足三条件——① 应用层 `unigram + bigram` 正式基线低于预设业务评测门槛、② 同评测集证明嵌入方案相对该应用层基线带来实质净增益（严禁拿 `pg_trgm` 当稻草人）、③ 跨店/跨品错误引用为 `0` 且通过成本/隐私/备份恢复门禁——才另立独立 V2 OpenSpec Change，按 §2.6 嵌入模型矩阵（首选云端 `text-embedding-v4` @ `1,024` 维 / 备选 `text-embedding-3-small` / 独立算力备选 `BAAI/bge-m3`）、增量嵌入 + 五态双写切流、`MerchantCsKnowledgeEmbedding` 预埋字段蓝图与查询向量化独立安全门禁执行隔离 PoC 与 `pgvector/pgvector:0.8.7-pg16` 备份恢复演练；
   - **长会话滚动摘要与跨会话长期记忆（完整蓝图见 §2.7）**：V1 仅落地确定性上下文预算、完整性保护的近期原文滑窗与领域权威状态实时投影，严禁调用滚动摘要模型（含即时无落库）或持久化任何长期记忆；未来激活须另立独立 V1.5/V2 OpenSpec Change，同步完成 `AI-R20`（摘要/确认记忆留存）与 `ai-foundation.md` §8（派生摘要再入模型）双重授权审批、升级 `privacy` 至 `v1.3+`、交付用户/店主自助查看/编辑/删除/关闭控制面，并通过并发摘要首创/合并 CAS、独立单键 `keyDeletionVersion` 单删保留同域偏好与删除重建防 ABA（`expectedMemoryId+expectedVersion` + `MemoryGovernanceSnapshot`）、店主变更 `merchantOwnerEpoch` 失效与重授权、跨店与防 AI 间接暴露画像隔离、TTL 与备份恢复专项测试。
