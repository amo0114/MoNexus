# Spec Delta

## Purpose

定义独立于售后订单工单的买家 ↔ 商家售前咨询渠道，涵盖登录与无条件强制验证邮箱准入、服务端定店铺与归档商品校验、按连续服务段隔离与所有权 404、先认领再补位接待状态、服务期到期 7 天人工收尾与防绕过、以及店铺停用与店主封禁治理。

## ADDED Requirements

### Requirement: 售前入口可见性与买家准入（登录 + 无条件强制验邮）

系统 SHALL 仅在店铺 `status='active'`、店主未封禁、存在未到期 `active` 服务期且 `preSalesEnabled=true`（及对应环境开放开关启用）时，于 `/shops/:merchantId` 与可见非归档商家商品 `/product/:id` 展示「售前咨询」入口（平台自营与归档商品不展示）。买家建售前会话与发消息 MUST 免费且满足：① 已登录并过 `requireActiveUser`；② **无条件已完成邮箱验证**（`user.emailVerified != null`，不受全局 `emailVerificationRequiredForValue=0` 放宽，未验证返 `403 EMAIL_VERIFICATION_REQUIRED`，封禁优先）；③ 非管理员、非本店店主且非本店在职客服。

#### Scenario: 全局验邮开关关闭时拦截未验邮买家
- **WHEN** 全局 `emailVerificationRequiredForValue = 0`，已登录但 `emailVerified = null` 的买家调用创建售前或发送售前消息接口
- **THEN** 系统返回 `403 EMAIL_VERIFICATION_REQUIRED`，不创建会话或消息，不触发 AI。

#### Scenario: 未开通或已到期店铺禁止新建售前
- **WHEN** 买家向未开通付费客服或已进入 7 天收尾期的店铺发起创建售前会话请求
- **THEN** 系统返回 `409`，不创建会话。

### Requirement: 服务端定店铺、归档商品校验与独立资源隔离

售前会话 MUST 使用独立模型（`PreSalesConversation`、`PreSalesMessage`），与 `SupportTicket` 彻底隔离：不占平台工单或售后会话上限、不关联订单、无平台介入入口。从商品页发起时，服务端 MUST 复用登录用户商品可见性规则实时校验 `productId` 存在、`status='active'`、`archivedAt=null`、`merchantId != null` 并由服务端派生 `merchantId`；若客户端传了不匹配的 `merchantId` MUST 拒绝。从店铺页发起时实时校验店铺 `active` 未封禁。

#### Scenario: 篡改 productId/merchantId 或对已归档商品发起售前
- **WHEN** 买家提交不匹配的 `merchantId` 与 `productId`，或对 `status='active'` 但 `archivedAt != null` 的已归档商品发起售前
- **THEN** 服务端拒绝创建售前会话（返回 `400` / `404`），防止跨店或对不可售归档商品路由。

#### Scenario: 售前不占用售后或平台工单名额
- **WHEN** 买家已持有 10 个未关闭售后订单会话与 5 个未关闭平台工单
- **THEN** 买家仍可向已开通售前服务的店铺发起售前会话，不受工单上限阻塞。

### Requirement: 所有权 404 隔离、身份变化排除与角色可见性

买家仅可访问 `buyerUserId = req.user.userId` 的售前会话，访问他人会话 MUST 返回 `404`。商家侧经 `resolveMerchantMember` 鉴权，非本店成员返回 `404`；且商家成员列表/详情/写查询 MUST 统一排除 `buyerUserId = member.userId`（即买家咨询后成为本店客服，仍不得以客服身份处理自己发起的售前会话）。买家端人工回复显示「店铺名 · 客服」，AI 回复明确显示「店铺名 · AI 客服」（绝不假装真人）；商家侧可见买家脱敏邮箱与昵称以及实际成员身份。

#### Scenario: 跨用户访问或买家后续成为本店客服
- **WHEN** 非本人/非本店成员访问售前会话，或曾向本店发起售前咨询的用户后来成为本店客服并打开工作台
- **THEN** 非本人/非本店一律返回 `404`；新客服在工作台看不到且无法以商家成员身份操作自己发起的售前会话。

### Requirement: 按连续服务段唯一会话、并发上限串行与幂等频控

售前会话状态显式区分 `open`（正常服务期）、`grace`（7 天人工收尾，永久禁 AI）与 `closed`（终态），并绑定所属连续服务段 `servicePeriodGroupId`。同一买家对同一店铺在同一连续服务段内 MUST 最多保留 1 个 `open` 会话（部分唯一索引 `UNIQUE(buyerUserId, merchantId, servicePeriodGroupId) WHERE status='open'`），并发重复创建仅留 1 个、其余返 `409` 并附已有 `conversationNo`。新建售前 MUST 先按买家 advisory lock 串行化校验全站未关闭正常 `open` 售前上限（如最多 10 个，避免跨店并发突破上限）。创建与发言强制 `Idempotency-Key` + payload hash 校验，纯文本渲染与防刷频控；若开放图片附件须走私有存储且绝不进模型。

#### Scenario: 同一买家跨店并发建会话不突破全站上限
- **WHEN** 买家已有 9 个 `open` 售前会话，同时向两家不同已开通店铺并发发起新建售前请求
- **THEN** 按买家 advisory lock 串行校验，最多成功 1 个、另 1 个返回 `409`，全站 `open` 售前数不超过上限。

#### Scenario: 断线重放售前发言请求
- **WHEN** 买家发送售前消息超时后携带相同 `Idempotency-Key` 与相同正文重放
- **THEN** 系统返回首次结果，不产生重复消息，不触发第二次 AI 任务。

### Requirement: 售前先认领再补位与失联释放

售前会话状态（`open | grace | closed`）与接待状态（`receptionStatus`: `unclaimed | ai_replied | waiting_human | human_active`）MUST 严格分离。仅 `status='open'` 且 `receptionStatus IN ('unclaimed', 'ai_replied')` 允许 AI 补位；真人点击「认领接待」或发出真人公开回复即切入 `human_active` 并立使旧 AI 任务失效。`human_active` 认领人超失联阈值未回应买家新消息，或该客服被移除/主动退出时，系统 MUST 释放回 `waiting_human` 并通知本店其他成员，且 MUST NOT 自动回切给 AI。

#### Scenario: 真人抢先认领阻止 AI 补位
- **WHEN** 售前消息进入 AI 补位等待或生成阶段，客服点击「认领接待」或发送真人回复
- **THEN** 会话切入 `human_active`，旧 AI 任务立即失效并在返回时丢弃，零 AI 消息、零额度扣减。

#### Scenario: 真人接管后失联或离职回待人工
- **WHEN** 客服认领售前会话后超时失联未回应，或该客服被店主移除/主动退出
- **THEN** 会话自动转为 `waiting_human` 并清空认领人，通知店主与其他在职客服，不自动触发 AI。

### Requirement: 到期 7 天人工收尾、防绕过与续费开新会话

无衔接 `scheduled` 的服务期结束时，所属连续服务段 `CustomerServicePeriodGroup` 立即置 `grace` 并锚定不可延长的 `graceCloseAt = serviceEndedAt + 7 days`。该段存量售前瞬间逻辑进收尾并**永久禁 AI**，后台 `defineLeasedCron` 异步回填 `status='grace'` 并在期满后批量关闭（`service_grace_ended`）。任何买家追问、商家回复或店铺续费均 MUST NOT 延长或解除旧服务段 `graceCloseAt`；到达截止时间写接口 MUST 实时拒写返 `409`。续费在全新服务段生效，同买家可立即另开新 `open` 会话不与旧 `grace` 冲突；已关闭会话不可重开。

#### Scenario: 收尾第 6 天续费后同买家开启新会话，旧会话第 7 天准时关闭
- **WHEN** 店铺到期进入 7 天收尾第 6 天时店主续费，已有旧 `grace` 会话的买家再次发起售前咨询；且第 7 天到期后定时任务尚未跑完时有人向旧会话发言
- **THEN** 买家成功在新服务段创建全新 `open` 售前会话（与旧 `grace` 会话不冲突）；旧会话满 7 天后写接口实时返 `409` 拦截并由 cron 关闭。

### Requirement: 店铺停用、解停与店主封禁对售前会话的影响

每次售前请求及 AI 三检查点 MUST 实时核验店铺与店主治理态，且停用/封禁期间服务期 `endsAt` **不自动顺延**：
1. **店铺停用（`suspended`）**：立即禁开新售前、立停 AI；存量未关闭售前在适用截止时间（当前服务期 `endsAt` 或已进入收尾时的 `effectiveGraceCloseAt`；若停用期间服务期自然到期，照常进入 7 天收尾）之前允许商家成员人工回复收尾。店铺解停（`restore`）且服务期仍有效时，店主可手动重新开启售前与 AI 开关。
2. **店主封禁（`isAccountBanned`）**：全部商家成员读写返 `403`、立停 AI、买家禁止向被封禁店铺售前会话继续发言（返 `409`，历史只读）。误封解封后按管理裁量决定是否走退款或补偿。

#### Scenario: 店铺停用与解停期间的售前边界
- **WHEN** 付费期中的店铺被管理员置为 `suspended`（未到期），随后又被 `restore`
- **THEN** 停用期间禁开新售前且 AI 暂停，成员可人工回复存量售前至适用截止时间；解停后服务期未顺延但未到期时店主可恢复开启服务。

#### Scenario: 店主被封禁后的售前全面阻断
- **WHEN** 店主账号被封禁
- **THEN** 全部商家成员访问售前返 `403`，在途 AI 任务丢弃不扣额度，买家无法继续发新消息。
