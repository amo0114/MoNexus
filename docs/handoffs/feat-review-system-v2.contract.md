# MoNexus 评价系统完善与补强方案（v2 冻结契约）

- **任务 ID**：`feat-review-system-v2`
- **基线**：`develop@113e4fd06f7d5276438afa346f33b6e0c2231ea2`
- **任务来源**：Owner 于 2026-11-30 在会话中指示与 `gpt-6.2-astra (high)` 讨论并敲定 MoNexus 评价系统完整完善与补强方案，随后由 `gpt-6.2-sol (high)` 实施后端、由 Gemini（Antigravity）负责前端设计与编码。
- **方案讨论定稿**：与 `gpt-6.2-astra (high, priority)` 两轮评审收敛定稿（2026-11-30）。
- **授权边界**：本地分支 `feat/review-system-v2` 开发与本地验证；push、创建/合并 PR、操作 `master`、部署等仍须 Owner 另行明确授权（遵循 `AGENTS.md` §4）。

---

## 一、范围与交付边界

### 纳入本期（一次完整交付）
1. **买家评价升级**：保留一订单一评（1–5 整数星 + ≤500 字纯文本 + 7×24h 原子单次编辑），新增**单向匿名**（`isAnonymous`，`false → true` 可在编辑窗口内切换，`true → false` 拒绝）、**轻量体验标签**（`tagCodes`，8 个固定枚举最多选 3 个）、**一次追评**（`ReviewFollowUp`，首评后 90×24h 内 1–500 字纯文本、不改星级、不耗初评编辑次数）、**退款联动口径**、**敏感内容高置信拦截**（覆盖首评/编辑/追评/商家回复/说明）。
2. **买家订单待评入口**：`GET /api/orders/page` 新增 `tab=pendingReview`、`counts.pendingReview`，订单列表行增 `canReview` / `reviewStatus` / `reviewSummary`；订单详情增完整 `BuyerReview`、`reviewStatus`；买家卡片与详情弹窗提供快捷评价/编辑/追评入口。
3. **商品公开评价区升级**：`GET /api/products/:id/reviews` 每页返回未筛选 `summary`（均分、总评数、1–5 星分布、好评率、有字评/追评/回复数），支持多维筛选（`rating` 或 `sentiment` 二选一 + `hasComment/hasFollowUp/hasReply/offerId`）与排序（`newest / rating_desc / rating_asc / helpful`），直读主库确保撤回即时生效；透出安全 `offerLabel`、`daysAfterDelivery`、`refunded`、`followUp`、`merchantReply`、`helpfulCount`、`helpfulByMe`。
4. **社区互动与账号级限流**：`PUT/DELETE /api/reviews/:id/helpful` 有用票；`POST /api/reviews/:id/reports` 举报；PostgreSQL 原子账号级固定窗口限流桶 `ReviewRateLimitBucket`（无 Redis、多实例、重启均保持同一份配额语义）。
5. **商家闭环与店铺口碑**：新增商家评价工作台（`/merchant/reviews`，支持 `?focus=<reviewId>`、`GET /api/merchant/reviews`、`GET /api/merchant/reviews/summary`）、商家公开回复与 7 天单次编辑（`POST/PUT /api/merchant/reviews/:id/reply`，严格校验 `active`/`suspended` 状态与归属）；店铺页 `GET /api/shops/:merchantId/products` 与商品详情 `GET /api/products/:id` 实时补入受众隔离的 `reputation`。
6. **平台治理与审核后台**：新增完整治理闭环（`GET /api/admin/reviews` 扩展筛选、`GET /api/admin/reviews/:id/reports`、`POST /api/admin/reviews/:id/moderation` 独立隐藏/恢复主评/追评/商家回复、`POST /api/admin/reviews/:id/reports/resolve` 单选与同目标同版本批量处置、兼容旧 `DELETE /api/admin/reviews/:id`），全量落 `ReviewModerationAction` + `AdminLog`；新增后台「评价治理」Tab（复用 `catalog.read` / `catalog.write`，同步 `docs/api/governance-v1/admin-navigation.json` 与 `src/auth/adminAccess.ts`）。
7. **商城好评排序**：`Product.ratingSum BigInt`（锁内随 `ratingAvg/ratingCount` 同事务维护与回填），`GET /api/products?sort=rating_desc` 使用整数贝叶斯评分排序，兼容现有整数游标；前端商城排序菜单新增「好评优先」。
8. **站内通知联动**：复用现有 `NotificationDispatcher` 与 `category='order'`，新增 9 个 `review.*` 站内通知事件，严格不泄露订单号与评价原文；买家通过 `GET /api/reviews/:id/own-order` + `/orders?focusReview=<reviewId>` 定位订单，商家通过 `/merchant/reviews?focus=<reviewId>` 定位评价。

### 明确排除
图片/附件评价、多维子评分、复购身份标记、评价积分激励（禁止评价模块写 `wallet`）、用户删评、商家删回复、按举报量自动下架、举报原文历史快照、部分退款设计、跨页冻结排名、离站 Push/邮件、生产通知开关调整。存量未匿名用户展示名延续现有 `resolveUserNickname` 规则（不改回 6 月旧规格的邮箱打码）。

### 实施分工（严格单写者接力）
- **后端（`gpt-6.2-sol`, `high`）**：`server/`（Prisma schema & 迁移、共享库 `server/src/lib/reviews/`、`modules/reviews/`、`modules/orders/`、`modules/merchant/`、`modules/products/`、`modules/shops/`、`modules/admin/`、`modules/notifications/`、`app.ts`）、`docs/superpowers/specs/monexus-api-openapi.json`、后端集成与契约测试。
- **前端（Antigravity / Gemini）**：`src/`（买家/商城/店铺/商家/后台全量 UI、API 客户端、类型、样式、前端单测）以及 `docs/api/governance-v1/admin-navigation.json` 与 `src/auth/adminAccess.ts` / `src/pages/AdminPage.access.test.tsx` 同步。

---

## 二、业务谓词与固定枚举

### 资格与时间口径
`now` 在单次读请求内取同一时刻；写操作在获取目标行锁后重新取时。截止时刻本身已过期（`now < until`）。`7d` = `7 × 24h`，`90d` = `90 × 24h`。

```text
refunded       = order.status == "refunded"
                 OR EXISTS order.afterSalesCases WHERE status == "executed"
selfPurchase   = order.merchantId != null AND order.merchant.userId == order.userId
eligibleStatus = order.status IN ("delivered", "completed", "closed")

canReview      = viewer owns order AND eligibleStatus AND NOT refunded
                 AND NOT selfPurchase AND no Review row (including removed)
canEdit        = viewer owns order AND NOT selfPurchase AND review.status == "visible"
                 AND review.editedAt == null AND now < review.editableUntil
followUpUntil  = review.createdAt + 90d
canFollowUp    = viewer owns order AND NOT selfPurchase AND review.status == "visible"
                 AND no ReviewFollowUp row (including removed) AND now < followUpUntil
```

- 首评无最晚期限；`open/rejected` 售后不视为退款。平台自营（`merchantId=null`）允许买家评价，无商家回复入口与商家通知。
- 已发布评价在退款后保留、继续计分，原编辑与追评窗口不变，公开/商家/买家视图标注 `refunded: true`。
- 隐藏、恢复、退款均不重置编辑/追评/回复次数或延长截止时刻。
- `daysAfterDelivery`：当订单存在 `DeliveryRecord.deliveredAt` 时，用 `server/src/lib/businessTime.ts` 计算交付日与对应评价/追评创建日的上海自然日差；无 `deliveredAt` 或差值为负返回 `null`；**匿名评价在公开与商家端一律返回 `null`**。

### 固定枚举
| 枚举 | 精确值 |
|---|---|
| `ReviewTagCode` | `fast_delivery`（交付及时）, `stable_use`（使用稳定）, `as_described`（描述相符）, `responsive_support`（响应及时）, `good_value`（性价比高）, `unstable_experience`（稳定性欠佳）, `not_as_described`（描述不符）, `slow_response`（响应偏慢） |
| `ReviewReportReason` | `secret_or_privacy`, `spam`, `abuse`, `false_or_irrelevant`, `other` |
| `ReviewModerationReason` | `secret_or_privacy`, `spam_or_ad`, `abusive_or_harassment`, `false_or_irrelevant`, `policy_violation`, `mistake_or_appeal`, `legacy_unspecified` |
| `ReviewTarget` | `review`, `follow_up`, `merchant_reply` |
| `Status` / `ReviewStatus` | `'visible' \| 'removed'` / `'none' \| 'visible' \| 'removed'` |
| `ReviewReportStatus` | `'pending' \| 'dismissed' \| 'actioned'` |
| `ReviewModerationActionKind` | `'hide' \| 'restore'` |
| `sentiment` / `replyStatus` | `'positive' \| 'neutral' \| 'negative'` / `'unreplied' \| 'replied' \| 'removed'` |

### 输入校验与安全边界
- `rating`：整数 `1..5`。`tagCodes`：先逐项校验枚举、按首次出现去重、去重后最多 3 项，无星级联动。`POST` 省略默认 `[]`；`PUT` 省略保留原值，传 `[]` 显式清空。
- `comment`：可选，trim 后 ≤500，沿用旧 `PUT` 替换语义（省略或空串均置 `null`）。追评与回复 `text`：trim 后 1–500。举报与处置 `note`：可选，trim 后 1–200。
- `isAnonymous`：`POST` 省略默认 `false`；`PUT` 省略保留原值；`false → true` 允许（消耗原有唯一一次编辑机会）；`true → false` 返回 `400 REVIEW_ANONYMITY_LOCKED` 且不消耗编辑机会。
- 控制字符与敏感内容检测：统一换行后 trim，拒绝除 `\n`/`\t` 外的控制字符；所有自由文本写入口（首评、编辑、追评、商家回复、举报/处置 note）执行高置信敏感内容检测（私钥块 `-----BEGIN ... PRIVATE KEY-----`、含凭据 URL `scheme://user:pass@host`、常见含 token 订阅链接、明显成对账号密码模式等），命中返回 `400 REVIEW_SENSITIVE_CONTENT`，错误仅含字段与固定提示，**禁止回显或记录命中原文**。
- `offerLabel`：仅在当前受众可见该商品、订单对应 `offerId` 仍在当前公开 active 规格列表、快照名称非空且与当前公开名称一致、且评价**未匿名**时返回；否则 `null`。`offerId` 筛选遵循同一可展示谓词，且匿名评价不命中任何 `offerId` 筛选。

---

## 三、数据模型、迁移与账号级限流

三个内容目标分别维护 `contentVersion`（作者写入/编辑递增，供举报锚定）与 `version`（编辑或治理状态变化递增，供管理员乐观并发控制）。

| 模型 | 关键字段与约束 |
|---|---|
| `Review`（增量） | 保留原字段、`orderId UNIQUE`、原 FK 与 `(productId,status,createdAt)` 索引。新增：`isAnonymous Boolean @default(false)`、`tagCodes ReviewTagCode[] @default([])`、`helpfulCount Int @default(0)`、`contentVersion Int @default(1)`、`version Int @default(1)`、`moderationReasonCode ReviewModerationReason?`、`moderatedAt DateTime?`。CHECK：`rating BETWEEN 1 AND 5`、`helpfulCount >= 0`、`version >= contentVersion AND contentVersion >= 1`、`status IN ('visible','removed')`、`status='removed'` 必有 `moderationReasonCode`、`status='visible'` 时 `moderationReasonCode IS NULL AND moderatedAt IS NULL`、`tagCodes` 无空元素/无重复/长度 ≤3。 |
| `Product`（增量） | 新增 `ratingSum BigInt @default(0)`（CHECK `>= 0`），随 `ratingAvg`/`ratingCount` 在同一商品行锁内重算维护，不进公开 JSON。 |
| `ReviewFollowUp` | `reviewId Int @id`（FK → `Review.id`, Restrict）、`text String`、`status String @default("visible")`、`contentVersion Int @default(1)`、`version Int @default(1)`、`createdAt DateTime @default(now())`、`moderationReasonCode ReviewModerationReason?`、`moderatedAt DateTime?`。CHECK 非纯空白且 `char_length <= 500`、版本与状态/原因一致性。 |
| `ReviewMerchantReply` | `reviewId Int @id`（FK → `Review.id`, Restrict）、`merchantId Int`（FK → `Merchant.id`, Restrict，固定为 `Order.merchantId`）、`text String`、`status String @default("visible")`、`editableUntil DateTime`、`editedAt DateTime?`、`contentVersion Int @default(1)`、`version Int @default(1)`、`createdAt DateTime @default(now())`、`moderationReasonCode ReviewModerationReason?`、`moderatedAt DateTime?`。同上 CHECK。 |
| `ReviewHelpfulVote` | `reviewId Int`、`userId Int`、`createdAt DateTime @default(now())`，`@@id([reviewId, userId])`，FK `Restrict`。 |
| `ReviewReport` | `id Int @id @default(autoincrement())`、`reviewId Int`、`reporterUserId Int`、`target ReviewTarget`、`targetContentVersion Int`、`reasonCode ReviewReportReason`、`note String?`、`status ReviewReportStatus @default(pending)`、`createdAt DateTime @default(now())`、`resolvedByUserId Int?`、`resolvedAt DateTime?`、`resolutionReasonCode ReviewModerationReason?`、`moderationActionId Int?`（FK → `ReviewModerationAction.id`, Restrict）。`@@unique([reviewId, target, targetContentVersion, reporterUserId])`；索引 `(reviewId, status, createdAt, id)` + 部分索引 `(createdAt, id) WHERE status = 'pending'`。CHECK：三态决议字段一致性。 |
| `ReviewModerationAction` | `id Int @id @default(autoincrement())`、`reviewId Int`、`target ReviewTarget`、`targetContentVersion Int`、`fromVersion Int`、`toVersion Int`、`action ReviewModerationActionKind`、`reasonCode ReviewModerationReason`、`note String?`、`actorUserId Int`、`createdAt DateTime @default(now())`。`@@unique([reviewId, target, toVersion])`；CHECK `toVersion = fromVersion + 1`。同事务写 `AdminLog`（仅记 ID、目标、版本、动作、原因码，不复制正文/note）。 |
| `ReviewRateLimitBucket` | `userId Int`（FK → `User.id`, Cascade）、`scope ReviewRateLimitScope`（`text \| report \| vote`）、`windowStart DateTime`、`used Int`，`@@id([userId, scope])`。 |

### 账号级固定窗口限流（PostgreSQL 原子计数）
- 配额：`text` = 20 / 10 分钟（首评、编辑、追评、商家首回、商家编辑共桶）；`report` = 10 / 小时；`vote` = 60 / 分钟（PUT/DELETE 共桶）。
- 对齐数据库时钟 UTC epoch 固定窗口；在鉴权、验邮、基础参数校验后，独立短事务执行原子 `INSERT ... ON CONFLICT (userId, scope) DO UPDATE`（同窗 `used < limit` 才递增，跨窗重置为 1）。
- 超额返回 `429 RATE_LIMITED` + 正整数 `Retry-After` 秒头；存储不可用返回 `503 ABUSE_PROTECTION_UNAVAILABLE` 且不执行业务写。与 Redis 开关无关。

### 回填与迁移纪律
- 增量迁移，不改已应用迁移；大表并发索引如需 `CREATE INDEX CONCURRENTLY` 必须独立单语句迁移文件。
- 旧 `Review` 行回填：`isAnonymous=false`、`tagCodes='{}'`、`helpfulCount=0`、`contentVersion=1`、`version=1`；旧 `status='removed'` 行填 `moderationReasonCode='legacy_unspecified'`、`moderatedAt=NULL`。
- `Product.ratingSum`/`ratingCount`/`ratingAvg` 从 `Review WHERE status='visible'` 精确回填（含零评价商品置 0）。

---

## 四、共享 DTO 契约

响应中可空字段显式返回 `null`；`Page<T> = { items: T[], total: number, page: number, pageSize: number }`；时间均为 UTC ISO 8601 字符串。

```ts
export type ReviewTagCode =
  | 'fast_delivery' | 'stable_use' | 'as_described' | 'responsive_support'
  | 'good_value' | 'unstable_experience' | 'not_as_described' | 'slow_response'
export type ReviewReportReason = 'secret_or_privacy' | 'spam' | 'abuse' | 'false_or_irrelevant' | 'other'
export type ReviewModerationReason =
  | 'secret_or_privacy' | 'spam_or_ad' | 'abusive_or_harassment'
  | 'false_or_irrelevant' | 'policy_violation' | 'mistake_or_appeal' | 'legacy_unspecified'
export type ReviewTarget = 'review' | 'follow_up' | 'merchant_reply'
export type ReviewContentStatus = 'visible' | 'removed'
export type OrderReviewStatus = 'none' | ReviewContentStatus
export type ReviewReportStatus = 'pending' | 'dismissed' | 'actioned'

export interface PublicFollowUp {
  text: string
  createdAt: string
  contentVersion: number
  daysAfterDelivery: number | null
}
export interface PublicReply {
  text: string
  createdAt: string
  editedAt: string | null
  contentVersion: number
}
export interface PublicReview {
  id: number
  rating: 1 | 2 | 3 | 4 | 5
  comment: string | null
  displayName: string
  createdAt: string
  editedAt: string | null
  contentVersion: number
  isAnonymous: boolean
  tagCodes: ReviewTagCode[]
  offerLabel: string | null
  daysAfterDelivery: number | null
  refunded: boolean
  helpfulCount: number
  helpfulByMe: boolean
  followUp: PublicFollowUp | null
  merchantReply: PublicReply | null
}
export interface Reputation {
  ratingCount: number
  ratingAvg: number
  positiveRate: number | null // 0..1, null when ratingCount === 0
}
export interface ProductReviewSummary extends Reputation {
  starCounts: { '1': number; '2': number; '3': number; '4': number; '5': number }
  withCommentCount: number
  withFollowUpCount: number
  withReplyCount: number
}
export interface OrderReviewSummary {
  rating: number
  hasFollowUp: boolean
  hasMerchantReply: boolean
  canEdit: boolean
  canFollowUp: boolean
}
export interface ManagedContent {
  text: string | null
  status: ReviewContentStatus
  createdAt: string
  contentVersion: number
  version: number
  moderationReasonCode: ReviewModerationReason | null
}
export interface ManagedReply extends ManagedContent {
  editedAt: string | null
  editableUntil: string
  canEdit: boolean
}
export interface BuyerReview {
  id: number
  orderId: number
  userId: number
  productId: number
  rating: number
  comment: string | null
  status: ReviewContentStatus
  createdAt: string
  updatedAt: string
  editableUntil: string
  editedAt: string | null
  followUpUntil: string
  isAnonymous: boolean
  tagCodes: ReviewTagCode[]
  contentVersion: number
  canEdit: boolean
  canFollowUp: boolean
  refunded: boolean
  followUp: ManagedContent | null
  merchantReply: PublicReply | null
  moderationReasonCode: ReviewModerationReason | null
}
export interface MerchantReview extends Omit<PublicReview, 'followUp' | 'merchantReply'> {
  productId: number
  productName: string
  followUp: PublicFollowUp | null
  merchantReply: ManagedReply | null
  canReply: boolean
}
export interface MerchantReviewSummary extends Reputation {
  pendingReplyCount: number
  lowRatingCount30d: number
}
export interface AdminReview {
  id: number
  orderId: number
  productId: number
  productName: string
  merchantId: number | null
  user: { id: number; email: string }
  rating: number
  comment: string | null
  status: ReviewContentStatus
  createdAt: string
  editedAt: string | null
  isAnonymous: boolean
  tagCodes: ReviewTagCode[]
  contentVersion: number
  version: number
  moderationReasonCode: ReviewModerationReason | null
  moderatedAt: string | null
  refunded: boolean
  helpfulCount: number
  followUp: ManagedContent | null
  merchantReply: ManagedReply | null
  pendingReportCount: number
}
export interface AdminReport {
  id: number
  reviewId: number
  target: ReviewTarget
  targetContentVersion: number
  currentContentVersion: number
  contentChanged: boolean
  reasonCode: ReviewReportReason
  note: string | null
  status: ReviewReportStatus
  createdAt: string
  resolvedByUserId: number | null
  resolvedAt: string | null
  resolutionReasonCode: ReviewModerationReason | null
  moderationActionId: number | null
}
export interface AdminReviewModerationAction {
  id: number
  target: ReviewTarget
  targetContentVersion: number
  action: 'hide' | 'restore'
  reasonCode: ReviewModerationReason
  actorUserId: number
  createdAt: string
}
```

关键脱敏与投影规则：
- 公开端与商家端均禁止出现 `orderId`、`orderNo`、`userId`、`email`；匿名评价固定 `displayName='匿名用户'`、`offerLabel=null`、`daysAfterDelivery=null`。
- 买家主评移除后：`comment=null`、`tagCodes=[]`、`followUp=null`、`merchantReply=null`，保留 `status='removed'`、`rating`、`moderationReasonCode`。追评单独移除后保留 `status='removed'` 与 `moderationReasonCode`，`text=null`，`canFollowUp=false`。隐藏的商家回复对买家返回 `null`。
- 商家端仅返回本店可见主评（按 `Order.merchantId`）；商家自己被隐藏的回复以 `status='removed', text=null, canEdit=false` 返回且 `canReply=false`。
- 管理员列表可读取软删正文供审计与复核；`ManagedReply.canEdit=false`。

---

## 五、HTTP API 契约（统一前缀 `/api`）

### 买家、公开与商城
| Method + Path | 权限与请求 | 响应 | 错误码 |
|---|---|---|---|
| `POST /orders/:id/review` | 本人 + 验邮策略 + `text` 限流；`{rating, comment?, isAnonymous?, tagCodes?}` | `201 BuyerReview` | 非本人/缺单 404；已有行(含 removed) `409 CONFLICT`；其余不合格 `400 BAD_REQUEST`；敏感词 `400 REVIEW_SENSITIVE_CONTENT` |
| `PUT /orders/:id/review` | 本人 + 验邮策略 + `text` 限流；同上（`rating` 必填） | `200 BuyerReview` | 非本人/无评价 404；移除/自购/二改/过期 `400 BAD_REQUEST`；反匿名 `400 REVIEW_ANONYMITY_LOCKED`；敏感词 `400 REVIEW_SENSITIVE_CONTENT` |
| `POST /orders/:id/review/follow-up` | 本人 + 验邮策略 + `text` 限流；`{text}` | `201 BuyerReview` | 非本人/无主评 404；主评隐藏/自购 `400 BAD_REQUEST`；已有追评 `409 REVIEW_FOLLOW_UP_EXISTS`；超 90 天 `400 REVIEW_FOLLOW_UP_EXPIRED`；敏感词 `400 REVIEW_SENSITIVE_CONTENT` |
| `GET /orders/page` | 本人；`tab=all\|active\|delivered\|done\|pendingReview`, `q`, `page=1`, `pageSize=20(<=100)` | `Page<OrderItem & {canReview, reviewStatus, reviewSummary}> & {counts: {all, active, delivered, done, pendingReview}}` | 通用校验/鉴权 |
| `GET /orders/:id` | 本人 | 原详情 + `review: BuyerReview\|null`, `canReview: boolean`, `reviewStatus: OrderReviewStatus` | 非本人/缺单 404 |
| `GET /reviews/:id/own-order` | 本人 | `200 { orderId: number }`（本人已移除评价亦允许定位） | 非本人/不存在 404 |
| `GET /products/:id/reviews` | 公开；`page=1, pageSize=10(<=50)`, `rating=1..5` 与 `sentiment` 互斥, `hasComment/hasFollowUp/hasReply` (`"true"\|"false"`), `offerId`, `sort=newest\|rating_desc\|rating_asc\|helpful` | `200 Page<PublicReview> & { summary: ProductReviewSummary }`（`Cache-Control: private, no-store`） | 商品不可见 404；互斥参数 `400 VALIDATION_ERROR` |
| `PUT /reviews/:id/helpful` | 活跃登录 + 验邮策略 + `vote` 限流；空 body 或 `{}` | `200 { helpfulByMe: true, helpfulCount: number }` | 不可见 404；作者或承接商家 `403 FORBIDDEN` |
| `DELETE /reviews/:id/helpful` | 同上 | `200 { helpfulByMe: false, helpfulCount: number }` | 同上（原本未投亦成功） |
| `POST /reviews/:id/reports` | 活跃登录 + 验邮策略 + `report` 限流；`{target, contentVersion, reasonCode, note?}` | 新建 `201`，同人同目标同版本重放 `200`：`{ id, status }` | 目标不可见 404；新提交版本过时 `409 STATE_CONFLICT`；敏感词 `400 REVIEW_SENSITIVE_CONTENT` |
| `GET /shops/:merchantId/products` | 公开；沿用 `q?`, `cursor?` | 原响应 + `shop.reputation: Reputation` | 店铺不可见 404 |
| `GET /products/:id` | 公开 | 原响应 + `merchant: null \| { id, name, reputation: Reputation }` | 商品不可见 404 |
| `GET /products` | 公开；`sort` 新增 `rating_desc` | 原 `{items, nextCursor, hasMore}` | 原游标错误码（`400 PRODUCT_CURSOR_INVALID` / `409 PRODUCT_CURSOR_EXPIRED`） |

商城 `rating_desc` 贝叶斯整数得分 SQL（零评价显式置 0）：
```sql
CASE WHEN p."ratingCount" = 0 THEN 0
     ELSE FLOOR(10000.0 * (p."ratingSum" + 40) / (p."ratingCount"::bigint + 10))::int
END
```
按 `(score DESC, p."id" DESC)` 排序；仅 `rating_desc` 在 filter hash 中加 `ratingSortVersion: 1`，其余排序旧游标保持兼容。

### 商家与管理端
| Method + Path | 权限与请求 | 响应 | 错误码 |
|---|---|---|---|
| `GET /merchant/reviews` | 商读（`active \| suspended`，严格拒绝 `pending/rejected`）；`page=1, pageSize=20(<=100)`, 可选 `reviewId, productId, rating, replyStatus, hasFollowUp, q(<=100)` | `200 Page<MerchantReview>`（按 `createdAt DESC, id DESC`） | 指定 `reviewId` 越权/不可见 404；商家状态不符 403 |
| `GET /merchant/reviews/summary` | 商读 | `200 MerchantReviewSummary` | 商家状态不符 403 |
| `POST /merchant/reviews/:id/reply` | 商写（`active` + 事务内复核 + 验邮 + `text` 限流）；`{text}` | `201 ManagedReply` | 外店/主评隐藏 404；已有回复含 removed `409 REVIEW_REPLY_EXISTS`；敏感词 `400 REVIEW_SENSITIVE_CONTENT` |
| `PUT /merchant/reviews/:id/reply` | 商写；`{text}` | `200 ManagedReply` | 外店/无回复/主评隐藏 404；回复隐藏/二改/过期 `400 REVIEW_REPLY_EDIT_UNAVAILABLE`；敏感词 `400 REVIEW_SENSITIVE_CONTENT` |
| `GET /admin/reviews` | 管理员 MFA + `catalog.read`；分页 + `status, rating, productId, merchantId, reportedOnly, replyStatus, q` | `200 Page<AdminReview>` | 通用校验/鉴权 |
| `GET /admin/reviews/:id/reports` | 管理员 MFA + `catalog.read`；分页 + `status, target` | `200 Page<AdminReport> & { moderationActions: AdminReviewModerationAction[] }`（pending 优先，内 `secret_or_privacy` 优先，再 `createdAt DESC, id DESC`；附同评可关联 `hide` 处置列表） | 缺主评 404 |
| `POST /admin/reviews/:id/moderation` | 管理员 MFA + `catalog.write`；`{target, action:'hide'\|'restore', reasonCode, note?, expectedVersion, reportIds?: number[]}` | `200 { actionId, target, status, contentVersion, version, resolvedIds }` | 缺目标 404；版本过时/重复状态/举报不匹配 `409 STATE_CONFLICT`；敏感词 `400 REVIEW_SENSITIVE_CONTENT` |
| `POST /admin/reviews/:id/reports/resolve` | 管理员 MFA + `catalog.write`；`{ids, target, targetContentVersion, decision:'dismissed'\|'actioned', reasonCode, moderationActionId?}` | `200 { resolvedIds }` | 缺主评 404；不全属同目标同版本/已决议/引用无效 `409 STATE_CONFLICT` |
| `DELETE /admin/reviews/:id` | 管理员 MFA + `catalog.write`（兼容旧无 body） | `200 { id, status: 'removed' }`（`reasonCode='legacy_unspecified'`，`AdminLog.action='移除评价'`） | 缺目标 404；重复删除 `400 BAD_REQUEST` |

---

## 六、站内通知契约

全部走现有 `NotificationDispatcher`、`category='order'`、`relatedOrderId=null`、`relatedMerchantId=null`、payload 固定为 `{ reviewId }`，绝不摘录评价/回复/举报原文、绝不泄露订单标识。

- 商家 deeplink：`/merchant/reviews?focus=<reviewId>`
- 买家 deeplink：`/orders?focusReview=<reviewId>`（前端调用 `GET /api/reviews/:id/own-order` 打开本人订单弹窗）

| `eventType` | `recipientRole` | `level` | 标题 | 正文 | `dedupeKey` |
|---|---|---|---|---|---|
| `review.created_merchant` | `merchant` | `info` | 收到新评价 | 买家发布了一条评价，可前往评价管理查看。 | `review:<reviewId>:review.created_merchant` |
| `review.followup_merchant` | `merchant` | `info` | 收到新追评 | 买家追加了使用体验，可前往评价管理查看。 | `review:<reviewId>:review.followup_merchant` |
| `review.replied_buyer` | `user` | `info` | 商家回复了你的评价 | 你可以在订单评价中查看商家回复。 | `review:<reviewId>:review.replied_buyer` |
| `review.hidden_buyer` | `user` | `warning` | 你的评价已被隐藏 | 平台已处理这条评价，可在订单中查看原因。 | `review:<reviewId>:review.hidden_buyer:<actionId>` |
| `review.restored_buyer` | `user` | `info` | 你的评价已恢复 | 这条评价已恢复展示。 | `review:<reviewId>:review.restored_buyer:<actionId>` |
| `review.followup_hidden_buyer` | `user` | `warning` | 你的追评已被隐藏 | 平台已处理这条追评，可在订单中查看原因。 | `review:<reviewId>:review.followup_hidden_buyer:<actionId>` |
| `review.followup_restored_buyer` | `user` | `info` | 你的追评已恢复 | 平台已恢复这条追评，可在订单中查看原因。 | `review:<reviewId>:review.followup_restored_buyer:<actionId>` |
| `review.reply_hidden_merchant` | `merchant` | `warning` | 你的回复已被隐藏 | 平台已处理这条回复，可前往评价管理查看。 | `review:<reviewId>:review.reply_hidden_merchant:<actionId>` |
| `review.reply_restored_merchant` | `merchant` | `info` | 你的回复已恢复 | 平台已恢复这条回复，可前往评价管理查看。 | `review:<reviewId>:review.reply_restored_merchant:<actionId>` |

---

## 七、并发锁序与架构守卫

- **首评**：`Order (id, userId) FOR UPDATE` → 锁内重读资格/售后/商家 → `Product FOR UPDATE` → `INSERT Review` → 重算 `ratingAvg/ratingCount/ratingSum` → 写通知。
- **初评编辑 / 主评隐藏与恢复**：`Product FOR UPDATE` → `Review FOR UPDATE`（→ 批量举报按 `id ASC` 锁）→ 条件更新 → 重算三项聚合 → 写审计/通知。
- **追评**：`Review FOR UPDATE` → `INSERT ReviewFollowUp` → 写通知。
- **商家回复 / 编辑回复**：`Order FOR SHARE/UPDATE` → `Merchant FOR SHARE`（核验 `active`）→ `Review FOR UPDATE` → `ReviewMerchantReply` → 写通知（仅首回）。
- **有用票**：`Review FOR UPDATE` → `ReviewHelpfulVote`（按实际增/删行数增减 `helpfulCount`）。
- **举报与子内容治理**：`Review FOR UPDATE` → 目标子行（如有）→ 举报行按 `id ASC` 锁。
- **架构约束**：`AG-01`（禁止 filtered relation `_count`）、`AG-02`（使用 `server/src/lib/businessTime.ts`）、`AG-03`（无裸 `setInterval`）、`AG-04`（async controller `await` 在 `try/catch` 内）、`AG-05`（共享资格与投影放 `server/src/lib/reviews/`，不引入模块环）、`FE-01..FE-03`（前端 API 统一走 `src/api/`，时间统一走 `src/utils/datetime.ts`）。
- **OpenAPI**：补齐主 OpenAPI（`docs/superpowers/specs/monexus-api-openapi.json`）全部评价新旧路径与封闭 DTO，并通过真实 HTTP 响应契约测试。
