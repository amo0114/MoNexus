# Spec Delta

## Purpose

定义独立于售后订单工单的买家 ↔ 商家售前咨询渠道，涵盖登录与无条件强制验证邮箱准入、服务端定店铺、所有权 404 隔离、先认领再补位接待状态、服务期到期 7 天人工收尾与防绕过、以及店铺停用与店主封禁治理。

## ADDED Requirements

### Requirement: 售前入口可见性与买家准入（登录 + 无条件强制验邮）

系统 SHALL 仅在店铺 `status='active'`、店主未封禁、存在未到期 `active` 服务期且 `preSalesEnabled=true` 时，于 `/shops/:merchantId` 与 `/product/:id` 展示「售前咨询」入口（平台自营商品不展示）。买家建售前会话与发消息 MUST 免费且满足：① 已登录并过 `requireActiveUser`；② **无条件已完成邮箱验证**（`user.emailVerified != null`，不受全局 `emailVerificationRequiredForValue=0` 放宽，未验证返 `403 EMAIL_VERIFICATION_REQUIRED`，封禁优先）；③ 非管理员、非本店店主且非本店在职客服。

#### Scenario: 全局验邮开关关闭时拦截未验邮买家
- **WHEN** 全局 `emailVerificationRequiredForValue = 0`，已登录但 `emailVerified = null` 的买家调用创建售前或发送售前消息接口
- **THEN** 系统返回 `403 EMAIL_VERIFICATION_REQUIRED`，不创建会话或消息，不触发 AI。

#### Scenario: 未开通或已到期店铺禁止新建售前
- **WHEN** 买家向未开通付费客服或已进入 7 天收尾期的店铺发起创建售前会话请求
- **THEN** 系统返回 `409`，不创建会话。

#### Scenario: 本店成员不可向本店发起售前
- **WHEN** 本店店主或在职客服尝试作为买家向本店发起售前咨询
- **THEN** 系统拒绝请求，防止自刷或身份混淆。

### Requirement: 服务端定店铺与独立资源隔离

售前会话 MUST 使用独立模型（`PreSalesConversation`、`PreSalesMessage`），与 `SupportTicket` 彻底隔离：不占平台工单或售后会话上限、不关联订单、无平台介入入口。从商品页发起时，服务端 MUST 实时校验 `productId` 存在、`status='active'`、`merchantId != null` 并强制由服务端派生 `merchantId`；若客户端同时传了不匹配的 `merchantId` MUST 拒绝。从店铺页发起时实时校验店铺 `active` 未封禁。

#### Scenario: 篡改 productId 与 merchantId 跨店发起售前
- **WHEN** 买家提交店铺 A 的 `merchantId` 与店铺 B 的 `productId`
- **THEN** 服务端拒绝创建售前会话，防止跨店路由或信息错配。

#### Scenario: 售前不占用售后或平台工单名额
- **WHEN** 买家已持有 10 个未关闭售后订单会话与 5 个未关闭平台工单
- **THEN** 买家仍可向已开通售前服务的店铺发起售前会话，不受工单上限阻塞。

### Requirement: 所有权 404 隔离与角色可见性

买家仅可访问 `buyerUserId = req.user.userId` 的售前会话，访问他人会话 MUST 返回 `404`；商家侧通过 `resolveMerchantMember` 校验身份，非本店成员访问本店售前会话 MUST 返回 `404`。买家端人工回复显示为「店铺名 · 客服」，AI 回复明确显示为「店铺名 · AI 客服」（绝不假装真人），不暴露成员昵称/邮箱/ID；商家侧可见买家脱敏邮箱与昵称以及实际回复成员身份。

#### Scenario: 跨用户或跨店访问售前会话
- **WHEN** 非会话买家本人或非目标店铺成员请求某售前会话详情、消息或发言接口
- **THEN** 系统统一返回 `404`，响应与会话不存在一致。

### Requirement: 售前会话创建、幂等、并发唯一与频控

同一买家对同一店铺同时 MUST 最多保留 1 个未关闭售前会话（部分唯一索引保证），并发重复创建仅留 1 个、其余返 `409` 并附已有 `conversationNo`；单买家全站未关闭售前数受独立上限约束。创建与发言 MUST 强制 `Idempotency-Key` + payload hash 校验（同 key 同参重放不重复落消息或触发 AI；同 key 异参返 `409 IDEMPOTENCY_KEY_REUSED`）。正文为纯文本（1–2000 字），按纯文本渲染；买家发言受独立防刷频控；若开放图片附件，须走私有存储且绝不进模型。

#### Scenario: 买家并发对同一店铺发起售前咨询
- **WHEN** 同一买家使用不同幂等键向同一已开通店铺并发发起 2 次创建售前请求
- **THEN** 仅保留 1 个未关闭会话，另 1 次返回 `409` 并给出已有 `conversationNo`。

#### Scenario: 断线重放售前发言请求
- **WHEN** 买家发送售前消息超时后携带相同 `Idempotency-Key` 与相同正文重放
- **THEN** 系统返回首次结果，不产生重复消息，不触发第二次 AI 任务。

### Requirement: 售前先认领再补位与失联释放

售前会话状态（`open | closed`）与接待状态（`receptionStatus`: `unclaimed | ai_replied | waiting_human | human_active`）MUST 严格分离。允许 AI 补位时先经优先认领等待窗；真人成员点击「认领接待」或发出真人公开回复立即进入 `human_active` 并使全部旧 AI 任务失效。当 `human_active` 认领人超过失联阈值未回应买家新消息，或该客服被移除/主动退出时，系统 MUST 自动将接待状态释放回 `waiting_human` 并通知本店其他成员，且 MUST NOT 自动回切给 AI。

#### Scenario: 真人抢先认领阻止 AI 补位
- **WHEN** 售前消息进入 AI 补位等待或生成阶段，客服点击「认领接待」或发送一条真人回复
- **THEN** 会话切入 `human_active`，旧 AI 任务立即失效并在返回时丢弃，零 AI 消息、零额度扣减。

#### Scenario: 真人接管后失联自动回待人工
- **WHEN** 客服认领售前会话后超过失联时限未回应买家新消息，或该客服被移除
- **THEN** 会话自动转为 `waiting_human` 并清空认领人，通知店主与其他在职客服，不自动触发 AI。

### Requirement: 到期 7 天人工收尾与防绕过

无衔接 `scheduled` 的服务期结束时（记 `serviceEndedAt`），系统 MUST 立即禁开新售前、立停售前 AI，并将该店所有未关闭存量售前锚定不可延长的 `graceCloseAt = serviceEndedAt + 7 days`。7 天内允许纯人工收尾；任何买家追问、商家回复或店铺续费均 MUST NOT 延长或清除既有收尾会话的 `graceCloseAt`。到达 `graceCloseAt` 后写接口 MUST 实时拦截返回 `409`，并由 `defineLeasedCron` 批量关闭（`closeReason='service_grace_ended'`）；已关闭会话不可重开，续费后仅可开新会话。

#### Scenario: 超过 7 天收尾期且 cron 尚未执行时的实时防绕过
- **WHEN** 存量售前已过 `graceCloseAt` 而定时关闭任务尚未运行，买家或商家尝试继续发言
- **THEN** 写接口实时检测超期并返回 `409`，拒绝写入消息。

#### Scenario: 收尾期内追问与续费均不能顺延截止时间
- **WHEN** 店铺到期进入 7 天收尾后，买家在第 6 天追问且店主同日续费
- **THEN** 旧售前会话仍按原第 7 天截止时间关闭不可重开；买家须基于新服务期另开新售前会话。

### Requirement: 店铺停用与店主封禁对售前会话的影响

每次售前请求及 AI 发布前 MUST 实时核验店铺状态与店主封禁态。店铺 `suspended` 时禁开新售前、立停售前 AI，允许在职成员在收尾期内人工回复存量售前；店主 `banned` 时所有商家成员读写返 `403`、立停 AI、买家禁止向被封禁店铺售前会话继续发言（返 `409`，历史只读）。

#### Scenario: 店铺停用后的售前降级
- **WHEN** 店铺被置为 `suspended`
- **THEN** 禁开新售前并立停 AI，但在职客服仍可在收尾期内人工回复存量售前会话。

#### Scenario: 店主封禁后的售前阻断
- **WHEN** 店主账号被封禁
- **THEN** 全部商家成员访问售前返 `403`，在途 AI 任务丢弃不扣额度，买家无法继续发新消息。
