# Design

## Context

- 商家身份：`Merchant.userId` 唯一，一个店对应一个用户；`requireMerchant` 要求 `role='merchant'`；`/api/merchant` 路由器整体挂 `requireMerchantRoute`。约 29 处代码按 `role === 'merchant'` 判断，各模块用 `userId` 查店。
- 商家能力：`merchantGovernance/lifecycle.ts` 的 `merchantCapabilities(status, banned)`；`active` 含 `orders.existing.write`，`suspended` 保留 `history.read`、`orders.existing.write`，店主被封禁时为空。
- 买家邮箱脱敏：`orders/serializers.ts` 的 `serializeMerchantOrder` 使用 `maskEmail`。
- 争议：`orders/disputes.ts`（`fileOverdueComplaint`、`proposeRemedyInTx`、`answerRemedy`、`applyDueDisputeTimer`）与 `orders/fulfillment.ts` 的 `transitionOrderStatus`，均在锁定 Order 行的事务内执行；`disputeEscalatedAt` 由直接更新写入，不一定伴随状态变化。
- 模块环：`npm run check:architecture` 的 AG-05 禁止扩大模块依赖环。

## Goals / Non-Goals

**Goals:** 通道 C、商家客服、申请平台介入、订单事件同步，且不改造现有商家路由与权限判断。

**Non-Goals:** 完整的商家子账号体系、定向可见的平台消息、客服绩效与自动分配。

## Decisions

### 1. 客服身份与现有商家权限隔离

客服保持 `role='user'`，不进入 `/api/merchant` 路由器，也不改动任何 `role === 'merchant'` 判断。商家侧会话接口挂载在新的 `/api/merchant-support`，链为 `authenticate → requireActiveUser → requireVerifiedEmail → resolveMerchantMember`：

```ts
// 返回 { merchantId, memberRole: 'owner' | 'staff', capabilities } 或抛 403
async function resolveMerchantMember(userId) {
  // 1. 自己是店主：Merchant.userId = userId
  // 2. 否则查 MerchantStaff(userId, status='active')
  // 3. capabilities = merchantCapabilities(merchant.status, isAccountBanned(merchant.userId))
}
```

读需要 `history.read`，写需要 `orders.existing.write`，每次请求重新计算，不缓存在 JWT 中。`/api/auth/me` 增加 `merchantStaff: { merchantId, merchantName } | null`，前端据此显示 `/merchant-support` 入口。

### 2. 数据模型

```prisma
// SupportTicket 新增
escalatedAt         DateTime?
escalatedByRole     String?    // user | merchant | system
platformRespondedAt DateTime?
// channel: platform | merchant

model MerchantStaff {
  id              Int       @id @default(autoincrement())
  merchantId      Int
  userId          Int
  status          String    @default("active") // active | revoked
  invitedByUserId Int
  createdAt       DateTime  @default(now())
  revokedAt       DateTime?
  revokedByUserId Int?

  @@index([merchantId, status])
  @@index([userId, status])
}

model MerchantStaffInvite {
  id              Int       @id @default(autoincrement())
  merchantId      Int
  tokenHash       String    @unique
  createdByUserId Int
  expiresAt       DateTime
  usedAt          DateTime?
  usedByUserId    Int?
  revokedAt       DateTime?
  createdAt       DateTime  @default(now())

  @@index([merchantId, createdAt])
}
```

迁移内原始 SQL 建两个部分唯一索引（schema 注释登记漂移豁免，惯例同 `MerchantWebhookConfig`）：

```sql
CREATE UNIQUE INDEX "SupportTicket_one_open_conversation_per_order"
  ON "SupportTicket" ("orderId", "requesterUserId")
  WHERE channel = 'merchant' AND status <> 'closed';
CREATE UNIQUE INDEX "MerchantStaff_one_active_per_user"
  ON "MerchantStaff" ("userId") WHERE status = 'active';
```

消息 `visibility` 增加 `merchant_internal`。

### 3. 客服成员变更的并发

邀请接受、移除、退出都在事务内先取 `pg_advisory_xact_lock(hashtextextended('merchant-staff:' || merchantId, 0))`，再计数与写入。不使用 `Merchant` 行锁，避免与订单流程中 `assertMerchantOperation` 的 `FOR SHARE`（其前置条件是先锁 Order）交错。邀请令牌以 `UPDATE … SET usedAt = now() WHERE tokenHash = $1 AND usedAt IS NULL AND revokedAt IS NULL AND expiresAt > now() RETURNING …` 原子领用。"一个用户只能做一家店的客服"由部分唯一索引兜底。移除时同一事务执行 `UPDATE "SupportTicket" SET "assigneeUserId" = NULL WHERE "merchantId" = $1 AND "assigneeUserId" = $2 AND status <> 'closed'`。

### 4. 订单事件同步与锁序

`support` 模块导出唯一入口：

```ts
export async function appendOrderEventToConversations(
  tx: Prisma.TransactionClient,
  orderId: number,
  event: 'disputed' | 'dispute_escalated' | 'refunded' | 'closed',
): Promise<void>
```

由 `orders` 在已持有 Order 行锁的事务内调用：`transitionOrderStatus`（`toStatus` 为 `disputed`/`refunded`/`closed` 时），以及写入 `disputeEscalatedAt` 的各处（`fileOverdueComplaint` 已交付分支、`answerRemedy` 拒绝分支、`applyDueDisputeTimer` 的 `escalated` 结果）。函数内按 `id` 升序 `SELECT … FOR UPDATE` 该订单的未关闭会话，追加系统消息；`dispute_escalated` 时对未升级会话写 `escalatedAt`、`escalatedByRole='system'`。锁序固定为 Order → SupportTicket；会话自身的操作只锁工单行、只读订单摘要，不锁 Order，因此不存在反向加锁。`support` 不 import `orders`，订单摘要直接查询所需字段。

### 5. 状态与动作

沿用 P1 状态集合。"处理方"在升级前是商家成员，升级后是商家成员 + 管理员；任一处理方公开回复都使状态变为 `waiting_requester`。升级后 `resolve`/`close` 只接受管理员（管理员接口校验 `support.handle`），商家侧接口返回 409。申请介入在工单行锁内检查：买家需 `firstRespondedAt != null || firstResponseDueAt <= now`。不新增周期任务：超时只决定按钮是否可用及队列排序。

管理员队列的超时定义按通道区分：`platform` 为 `firstRespondedAt IS NULL AND firstResponseDueAt < now`；已升级的 `merchant` 会话为 `platformRespondedAt IS NULL AND escalatedAt + interval '24 hours' < now`。增加索引 `@@index([channel, escalatedAt])`。

### 6. 前端

- 买家：订单详情对商家订单显示「联系商家」（已有未关闭会话时直接打开），平台自营订单仍是「联系平台」；会话复用 `/support/:ticketNo` 页面，展示订单卡片与「申请平台介入」按钮及其可用时间。
- 店主：`MerchantDashboardPage` 新增「工单」页签（待处理 / 我的 / 全部 / 已升级）和「客服管理」（邀请链接、成员列表、移除）。
- 客服：`/merchant-support` 独立工作台，与店主「工单」页签共用组件；邀请接受页 `/merchant-support/join?token=…`。
- 管理员：队列增加通道与"已升级"筛选；会话详情展示三方消息，商家内部备注与平台内部备注分色显示。

### 7. 实施偏差（2026-12-01）

- 订单事件同步放在叶子模块 `server/src/modules/orderConversations/events.ts`，不在 `support` 内：`support` 依赖 auth/governance 等模块，`orders → support` 会让 `support` 进入既有模块环（AG-05 实测拒绝）。该模块只依赖 Prisma 类型，系统消息直接写表。
- 店主与客服共用 `/merchant-support` 工作台（含店主的「客服管理」）；商家后台导航新增「订单会话」入口跳转过去，不在 `MerchantDashboardPage` 内嵌页签。
- `/api/auth/me` 的 `merchantStaff` 直接查询 `MerchantStaff`，不经 `support` 模块（`support` 已依赖 `auth`）。
- `SupportTicket` 上的两个索引（`[channel, escalatedAt]` 与部分唯一索引）各自是单独的 `CREATE INDEX CONCURRENTLY` 迁移（`check:migrations` 要求）。
- 管理员队列参数 `channel`：`queue`（默认，平台工单 + 已升级会话）、`platform`、`escalated`、`merchant`（全部会话，只读）。未升级会话上管理员只能写平台内部备注；订单会话的分派人只能是商家成员，管理员接口拒绝分派。
- 新建会话在事务内先以 `FOR SHARE` 锁订单行（仍是 Order → SupportTicket），再检查订单是否已提交平台裁决，已提交则会话直接以 `system` 升级（安全审查 2026-12-01）：外键插入只取 KEY SHARE，不与订单行更新互斥，否则订单事件可能看不到尚未提交的新会话。其余会话操作仍不锁 Order。管理员的优先级操作同样只在升级后可用。
- 会话侧失败使订单事务回滚由"同一事务"结构保证，未单独编写故障注入测试。E2E 由店主回复（客服路径由集成测试覆盖）。

## Risks / Trade-offs

- **客服离职带走信息**：客服只看到脱敏买家邮箱和订单摘要，看不到交付内容；移除即时生效。
- **两套"升级"概念**：订单争议的平台裁决与会话的平台介入并存。会话介入不改变订单状态；订单提交裁决会自动升级会话，反之不成立。界面文案需区分"申请平台介入（沟通）"与订单上的"投诉/异议（争议流程）"。
- **订单事务变重**：每次相关状态变化多一次按订单查询未关闭会话（走 `orderId` 索引），大多数订单没有会话。
- **回滚**：撤下 `/api/merchant-support`、买家入口与订单侧调用即可；订单流程恢复原状，会话数据保留。
