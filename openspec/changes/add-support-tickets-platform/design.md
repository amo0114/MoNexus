# Design

## Context

现有"案件型"状态机都与资金或治理强耦合：订单争议（`Order.status=disputed`、补救方案、`orders/disputeTimerCron.ts`）、售后退款 `OrderAfterSalesCase`、支付争议 `PaymentDispute`、商家追收 `MerchantRecoveryCase`、封禁 `AccountBan`、商家生命周期 `merchantGovernance`。它们都没有对话通道，用户与商家也没有联系平台的入口。

可复用的设施：
- 管理员分级授权：`adminAuthorization/service.ts` 的 `PERMISSIONS` + `routesPolicy.ts`（未配置路由默认拒绝）。
- 管理员命令幂等与审计：`governance/common.ts` 的 `commandInTx`、`writeGovernanceAudit`。
- 站内通知与实时提示：`notifications/dispatcher.ts`（目前只接受订单事件）；通知规格 D-10 已确立"不向全体管理员广播"。
- 私有存储：`lib/storage/delivery.ts`（`putObjectAt`、`presignDownload`、`delete`）与 `storedObjectRegistry`；未引用对象扫描在 `lib/fileCleanup.ts`，按键名正则只处理交付文件与 `admin-exports/`。
- 图片校验：`uploads/routes.ts` 的 `detectImageMime` + `validateImageStructure`。
- 周期任务：`lib/leasedCron.ts` 的 `defineLeasedCron`；业务编号：`lib/businessNumber.ts`。

## Goals / Non-Goals

**Goals:** 通道 A/B 的提交、管理员队列、分派、内部备注、私有图片附件、站内通知、自动关闭；为后续两期留好扩展位（`channel`、`category`、`assigneeUserId` 不写死为平台）。

**Non-Goals:** 订单内会话与商家客服（`add-support-merchant-conversations`）、封禁申诉（`add-support-ban-appeals`）、邮件通知、模板、满意度、报表。

## Decisions

### 1. 边界：工单只做对话、分派、计时

工单模块不调用任何会改变订单、钱包、库存、结算、封禁或商家状态的服务，也不提供这类接口。管理员详情中的关联订单只给摘要与跳转链接，执行动作仍在既有入口完成，并受既有权限约束。这样工单权限可以单独授予客服，而退款等高危动作仍需要原有权限。模块依赖方向：`support` 只读取 `Order`、`Merchant`、`User` 表（直接查询所需字段），不 import `orders`、`wallet` 等业务模块，避免新增模块环。

### 2. 数据模型

```prisma
model SupportTicket {
  id                 Int       @id @default(autoincrement())
  ticketNo           String    @unique            // businessNumber('MNTK')
  channel            String    @default("platform") // P1 仅 platform
  requesterUserId    Int
  requesterRole      String                       // user | merchant
  merchantId         Int?                         // requesterRole=merchant 时的发起商家
  orderId            Int?
  category           String
  subject            String
  status             String    @default("open")   // open | waiting_requester | resolved | closed
  priority           String    @default("normal") // normal | high
  assigneeUserId     Int?
  firstResponseDueAt DateTime
  firstRespondedAt   DateTime?
  lastActivityAt     DateTime  @default(now())
  resolvedAt         DateTime?
  closedAt           DateTime?
  closeReason        String?
  requestKey         String
  version            Int       @default(0)
  createdAt          DateTime  @default(now())
  updatedAt          DateTime  @updatedAt

  @@unique([requesterUserId, requestKey])
  @@index([status, firstResponseDueAt])
  @@index([assigneeUserId, status])
  @@index([requesterUserId, status, createdAt])
  @@index([status, resolvedAt])
}

model SupportTicketMessage {
  id           Int      @id @default(autoincrement())
  ticketId     Int
  authorUserId Int?                 // system 事件为空
  authorRole   String               // user | merchant | admin | system
  kind         String               // message | event
  visibility   String               // public | internal
  body         String
  eventCode    String?              // kind=event 时的封闭词表
  requestKey   String?
  createdAt    DateTime @default(now())

  @@unique([authorUserId, requestKey])
  @@index([ticketId, createdAt, id])
}

model SupportTicketAttachment {
  id             Int      @id @default(autoincrement())
  ticketId       Int
  messageId      Int
  storedObjectId Int      @unique
  objectKey      String   @unique   // support-attachments/<uuid>.<ext>
  mimeType       String
  size           Int
  createdAt      DateTime @default(now())

  @@index([messageId])
}
```

外键均为 `onDelete: Restrict`；工单与消息不提供删除接口。`requesterRole`、`merchantId` 在创建时固化，之后不随用户角色变化。

### 3. 状态转换与并发

所有写操作在一个事务内：`SELECT … FROM "SupportTicket" WHERE id = $1 FOR UPDATE` → 校验状态表 → 插入消息/附件行 → 更新工单（`version + 1`、`lastActivityAt`）→ 写通知（同事务）→ 管理员操作写 `AdminLog`。只锁工单行，不锁 Order/Offer，因此不引入新的锁序。

自动关闭任务逐条执行 `UPDATE "SupportTicket" SET status='closed', … WHERE id=$1 AND status='resolved' AND "resolvedAt" <= $cutoff RETURNING id`，命中后在同一事务追加系统消息。该更新与发起方回复争用同一行锁，结果只能是二者之一先生效。

幂等：发起方的创建与发言在 `Idempotency-Key` 请求头携带客户端生成的 `requestKey`，`(requesterUserId, requestKey)` 与 `(authorUserId, requestKey)` 唯一；冲突时比较内容哈希，相同则返回已有结果，不同返回 409。管理员写操作走 `commandInTx`（advisory lock + 收据）。未关闭工单上限在创建事务内以 `pg_advisory_xact_lock(hashtextextended('support-requester:' || userId, 0))` 串行后计数，避免并发突破 5 个。

### 4. 权限映射

`routesPolicy.ts` 加入：

```ts
if (/^support-tickets(\/|$)/.test(p)) return read ? 'support.read' : 'support.handle'
```

附件读取 `GET /api/admin/support-tickets/:id/attachments/:attachmentId` 属于读请求，映射到 `support.read`。分派时用 `authorization(assigneeId)` 校验目标持有 `support.handle`（`super` 自动满足）。

### 5. 附件

请求为 multipart（正文 + 至多 3 个文件，挂在 `/api/support/...`，不经过 `/api/uploads`，因此不受贪婪的 `uploads/:key` 挂载顺序影响）。流程：内存中校验 → `putObjectAt('support-attachments/<uuid>.<ext>')` → 事务内登记 `StoredObject` 与附件行。读取时鉴权后由服务端 `getObjectStream` 按图片类型内联返回：既有 `presignDownload` 强制 `attachment` + `octet-stream`，不适合在对话里预览截图，而图片已通过结构校验，内联是安全的。事务失败时在 `catch` 中逐个 `delete`（失败只记日志）。`fileCleanup.ts` 的未引用扫描增加 `^support-attachments\/[0-9a-f-]{36}\.(png|jpe?g|webp)$` 分支：超过既有宽限期且无附件行的对象删除并把 `StoredObject` 标为 `deleted`。

### 6. 通知

`NotificationDispatcher` 增加 `emitSupport(event, tx)`，与 `emit` 共用写入、去重、实时提示与指标代码；事件载荷为 `{ ticketId, ticketNo, category, orderId? }`，不含正文。deeplink：发起方 `/support/{ticketNo}`，管理员 `/admin?tab=support&ticket={ticketNo}`（`AdminPage` 目前只在内存中保存当前 tab，需新增读取这两个查询参数；无权限时沿用 `access.canEnter` 的回退）。模板只用工单号与类别文案，例如"工单 MNTK… 有新的回复"。

### 7. 前端

- 用户与商家共用 `/support`（列表）、`/support/new`、`/support/:ticketNo`；商家身份工单在列表中标注"以商家身份"。
- 入口：个人中心「我的工单」；订单详情「联系平台」（预填 `orderId`、`category=order`）；充值页「充值遇到问题」（`category=recharge`）；商家后台「联系平台」（`requesterRole=merchant`）。
- 管理后台：`AdminNav` 在「概览」组新增 `support`「客服工单」，按 `support.read` 显示，带未分派 + 超时计数角标；面板为列表 + 详情抽屉，内部备注以独立样式展示并默认折叠。
- API 只经 `src/api/client.ts`；所有颜色透明度使用 `color-mix` 或 tint 变量。

## Risks / Trade-offs

- **工单被当作聊天工具滥用**：未关闭上限 5 个、正文 2000 字、每条 3 张图，外加既有 `apiLimiter`。若仍被刷，再按 `AbuseEvent` 体系加限流（本期不做）。
- **管理员看不到新工单**：不广播通知，依赖后台角标；队列默认按首次响应截止时间排序并标红超时。
- **私有附件残留**：上传与事务之间的失败可能留下对象，由删除重试与未引用扫描兜底；扫描只匹配本前缀，不会误删交付文件或导出文件。
- **回滚**：功能完全增量。回滚时撤下前端入口与路由即可，数据表保留；不涉及资金数据。
