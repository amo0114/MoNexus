# Spec Delta

## Purpose

买家与商家围绕具体订单沟通，商家由店主与客服共同处理，必要时任一方可请平台介入；订单事件自动同步到会话。会话不改变订单或资金状态。

## ADDED Requirements

### Requirement: 订单会话的创建

系统 SHALL 允许买家对本人且 `merchantId` 不为空的订单创建订单会话：`channel=merchant`、`requesterRole=user`、`merchantId` 取自订单、`category` 属于 `delivery | usage | after_sales | other`、`firstResponseDueAt = createdAt + 24h`。同一买家同一订单 MUST 最多一个未关闭的订单会话（部分唯一索引保证）；每个买家同时最多 10 个未关闭订单会话，不计入通道 A/B 的上限。订单进入 `closed` 或 `refunded` 超过 30 天（以最后一条进入该终态的 `OrderStatusEvent` 为准）后 MUST 拒绝新建。

#### Scenario: 联系商家
- **WHEN** 买家对自己处于 `processing` 的商家订单发起会话
- **THEN** 创建 `open` 会话，通知商家成员，返回工单号。

#### Scenario: 平台自营订单
- **WHEN** 买家对 `merchantId` 为空的订单发起订单会话
- **THEN** 返回 409，提示使用"联系平台"。

#### Scenario: 同一订单重复发起
- **WHEN** 买家对已有未关闭会话的订单再次发起，包括并发发起
- **THEN** 只保留一个会话，其余请求返回 409 并给出已有会话的工单号。

### Requirement: 商家成员与处理权限

订单会话的商家侧成员 SHALL 为该商家的店主（`Merchant.userId`）与状态为 `active` 的 `MerchantStaff`。成员身份 MUST 在每次请求时从数据库校验。店主的 `merchantCapabilities` 含 `history.read` 时成员可读，含 `orders.existing.write` 时成员可写；店主账号被封禁时全部成员不可读写。会话的买家本人 MUST NOT 以商家成员身份处理自己的会话。分派目标 MUST 是本店成员。

#### Scenario: 店铺被停用
- **WHEN** 商家处于 `suspended`，客服回复已有会话
- **THEN** 回复成功（停用商家仍有 `orders.existing.write`）。

#### Scenario: 店主被封禁
- **WHEN** 店主账号被封禁后客服读取会话列表
- **THEN** 返回 403，不返回任何会话。

#### Scenario: 非成员访问
- **WHEN** 非本店成员请求本店会话
- **THEN** 返回 404。

### Requirement: 商家侧可见性

商家成员看到的会话 SHALL 只包含 `public` 与 `merchant_internal` 消息、订单摘要（订单号、商品与规格名、状态、交付方式、下单时间、价格）以及经 `maskEmail` 脱敏的买家邮箱与昵称；MUST NOT 包含交付内容、交付文件或平台内部备注（`internal`）。买家只能看到 `public` 消息。买家看到的商家侧作者 SHALL 显示为"店铺名 · 客服"，不暴露成员的昵称、邮箱或用户 ID；店主在商家侧可以看到每条回复的实际作者。

#### Scenario: 客服查看会话
- **WHEN** 客服打开一个已交付订单的会话
- **THEN** 能看到订单摘要和买家脱敏邮箱，看不到交付内容。

#### Scenario: 买家查看商家回复
- **WHEN** 买家查看客服发出的回复
- **THEN** 作者显示为"店铺名 · 客服"。

### Requirement: 商家客服邀请与移除

店主 SHALL 能创建一次性邀请（24 小时有效，库内只存令牌哈希）。接受邀请的用户 MUST 已登录、邮箱已验证、未被封禁、不是管理员、没有自己的 `Merchant` 行，且不是任何商家的在职客服。每个商家在职客服 MUST NOT 超过 10 人，计数与接受邀请在按商家的 advisory lock 内完成。店主可以移除客服、客服可以主动退出；移除或退出 SHALL 立即生效，并在同一事务把该成员名下未关闭会话的分派清空。

#### Scenario: 名额已满
- **WHEN** 已有 10 名在职客服时有人接受邀请，包括并发接受
- **THEN** 超出部分返回 409，在职客服不超过 10 人。

#### Scenario: 邀请重复使用
- **WHEN** 已被使用或已过期的邀请再次被接受
- **THEN** 返回 409。

#### Scenario: 移除客服
- **WHEN** 店主移除一名客服
- **THEN** 该客服下一次请求即被拒绝，其分派的会话变为未分派。

### Requirement: 订单会话的处理动作

在申请平台介入前，商家成员 SHALL 能公开回复（结果 `waiting_requester`，首次写 `firstRespondedAt`）、写商家内部备注（`visibility=merchant_internal`，商家成员与管理员可见，买家不可见）、分派、标记解决、关闭（须填原因）。买家动作沿用 P1 发起方规则。申请平台介入后，管理员 SHALL 能公开回复（写 `platformRespondedAt`）与写平台内部备注（`visibility=internal`，仅管理员可见），商家成员仍可公开回复；标记解决与关闭 MUST 只允许管理员执行。会话 MUST NOT 提供改变订单状态、补救、退款或结算的接口。

#### Scenario: 介入后商家标记解决
- **WHEN** 已申请平台介入的会话，商家成员尝试标记解决
- **THEN** 返回 409。

#### Scenario: 商家内部备注
- **WHEN** 店主写了一条商家内部备注
- **THEN** 买家看不到，商家成员与管理员可以看到。

### Requirement: 申请平台介入

买家 SHALL 能在商家已首次回复，或 `firstResponseDueAt` 已过且商家未回复时申请平台介入；商家成员可随时申请。申请 MUST 写 `escalatedAt`、`escalatedByRole` 并追加系统事件，且不可撤销。管理员队列 SHALL 提供"已升级"筛选，已升级会话的超时判断为 `platformRespondedAt` 为空且 `escalatedAt + 24h` 已过。持有 `support.read` 的管理员 SHALL 能读取任何订单会话。

#### Scenario: 过早申请介入
- **WHEN** 会话创建 3 小时、商家尚未回复时买家申请介入
- **THEN** 返回 409，并告知可申请的时间。

#### Scenario: 商家超时未回复
- **WHEN** 会话创建超过 24 小时商家仍未回复，买家申请介入
- **THEN** 会话标记为已升级，进入管理员队列的"已升级"筛选。

### Requirement: 订单事件同步

订单进入 `disputed`、提交平台裁决（写入 `disputeEscalatedAt`）、进入 `refunded` 或 `closed` 时，系统 SHALL 在同一事务内向该订单所有未关闭的订单会话追加 `kind=event`、`visibility=public` 的系统消息。锁序 MUST 为 Order → SupportTicket。提交平台裁决时，未升级的会话 SHALL 同时被标记为已升级（`escalatedByRole=system`）。会话侧失败 MUST 使订单事务整体回滚，不得静默跳过。

#### Scenario: 争议提交平台裁决
- **WHEN** 买家拒绝补救方案，订单提交平台裁决
- **THEN** 订单的未关闭会话追加"订单已提交平台裁决"事件并升级，管理员裁决时可以看到完整沟通记录。

#### Scenario: 订单没有会话
- **WHEN** 订单状态变化而该订单没有未关闭会话
- **THEN** 订单流程不受影响，不创建会话。

### Requirement: 订单会话通知

订单会话通知 SHALL 复用 P1 的 `emitSupport` 写入路径与"通知不含正文"规则。新会话 → 店主与全部在职客服；买家回复 → 当前分派人，未分派时店主与全部在职客服；商家成员或管理员公开回复 → 买家；申请平台介入 → 买家、店主与当前分派人；管理员公开回复 → 另外还通知店主与当前分派人。新会话与介入 MUST NOT 广播给全体管理员。

#### Scenario: 未分派会话的买家回复
- **WHEN** 买家回复一个未分派的会话
- **THEN** 店主和全部在职客服各收到一条通知。
