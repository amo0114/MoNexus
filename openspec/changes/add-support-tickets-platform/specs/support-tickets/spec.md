# Spec Delta

## Purpose

用户与商家向平台提交工单，管理员在统一队列中分派、回复、计时并留痕。工单只承载对话与处理进度，不改变订单、资金、封禁或商家状态。

## ADDED Requirements

### Requirement: 工单提交

系统 SHALL 允许邮箱已验证、未被封禁的非管理员登录用户在 `/api/support/tickets` 提交工单，`channel` 固定为 `platform`。`requesterRole` 只能是 `user` 或 `merchant`；选择 `merchant` 时调用者 MUST 拥有 `Merchant` 行（任意状态），工单固化该 `merchantId`。可选的 `orderId` MUST 属于发起方（`user` 为本人订单，`merchant` 为本店订单），否则按不存在处理。工单号由 `businessNumber('MNTK')` 生成，`firstResponseDueAt = createdAt + 24h`。

#### Scenario: 买家就订单联系平台
- **WHEN** 买家以 `requesterRole=user`、`category=order`、自己订单的 `orderId` 提交工单
- **THEN** 创建状态为 `open` 的工单和一条 `public` 首条消息，返回工单号。

#### Scenario: 关联他人订单
- **WHEN** 发起方提交的 `orderId` 不属于自己（或以商家身份提交非本店订单）
- **THEN** 返回 404，不创建任何记录。

#### Scenario: 非商家以商家身份提交
- **WHEN** 没有 `Merchant` 行的用户以 `requesterRole=merchant` 提交
- **THEN** 返回 403，不创建任何记录。

### Requirement: 工单内容与数量限制

`category` MUST 属于按身份区分的封闭词表：`user` 为 `account | recharge | points | order | other`，`merchant` 为 `settlement | catalog | fulfillment | merchant_account | order | other`。`subject` 1–80 字，每条正文 1–2000 字，均为纯文本。每个发起用户同时最多 5 个未关闭工单。创建与发言 MUST 在 `Idempotency-Key` 请求头携带客户端生成的 `requestKey` 以支持安全重放。

#### Scenario: 类别与身份不匹配
- **WHEN** 以 `requesterRole=user` 提交 `category=settlement`
- **THEN** 返回 400。

#### Scenario: 未关闭工单达到上限
- **WHEN** 发起方已有 5 个未关闭工单时再次提交，包括并发提交
- **THEN** 超出部分返回 409 并提示先关闭已解决的工单，未关闭工单数不超过 5。

#### Scenario: 重放创建请求
- **WHEN** 同一发起方用相同 `requestKey` 重复提交
- **THEN** 返回首次创建的工单，不产生第二个工单或消息；相同 `requestKey` 携带不同内容返回 409。

### Requirement: 工单状态与锁

工单状态 SHALL 只有 `open`（等待平台）、`waiting_requester`（等待发起方）、`resolved`、`closed`。每个写操作 MUST 在锁定该工单行后校验起始状态，并递增 `version`、更新 `lastActivityAt`。解决、重新打开、关闭与分派 SHALL 追加一条 `kind=event` 的系统消息（分派为内部可见）；由回复引起的 `open` ↔ `waiting_requester` 切换以回复本身为记录。`closed` 为终态，任何写操作 MUST 返回 409。

#### Scenario: 对已关闭工单发言
- **WHEN** 任一方对 `closed` 工单回复或改状态
- **THEN** 返回 409，提示新建工单。

### Requirement: 平台侧动作

管理员公开回复 SHALL 只允许在 `open`、`waiting_requester`，结果为 `waiting_requester`，首次回复写 `firstRespondedAt`。内部备注、分派、改优先级 SHALL 不改变状态。标记解决 SHALL 只允许在 `open`、`waiting_requester`，结果为 `resolved` 并写 `resolvedAt`。管理员关闭 MUST 填写原因，任何未关闭状态可用，`closeReason=admin_closed`。

#### Scenario: 管理员首次回复
- **WHEN** 管理员对 `open` 工单发出第一条公开回复
- **THEN** 工单变为 `waiting_requester`，写入 `firstRespondedAt`，不再计入超时。

#### Scenario: 内部备注
- **WHEN** 管理员在 `waiting_requester` 工单写内部备注
- **THEN** 状态不变，发起方看不到该消息。

### Requirement: 发起方动作

发起方回复 SHALL 允许在 `open`、`waiting_requester`、`resolved`，结果为 `open`；从 `resolved` 回来时清空 `resolvedAt`。确认解决 SHALL 只允许在 `resolved`，结果为 `closed`、`closeReason=requester_confirmed`。撤回 SHALL 允许在任何未关闭状态，结果为 `closed`、`closeReason=requester_withdrawn`。

#### Scenario: 解决后发起方追问
- **WHEN** 工单处于 `resolved`，发起方追加回复
- **THEN** 工单回到 `open`，`resolvedAt` 清空，自动关闭不再命中该工单。

#### Scenario: 并发的回复与自动关闭
- **WHEN** 发起方回复与自动关闭任务同时作用于一个即将到期的 `resolved` 工单
- **THEN** 两者按行锁串行，结果只能是"回复成功且工单为 open"或"已关闭且回复返回 409"之一。

### Requirement: 可见性与授权

发起方 SHALL 只能访问 `requesterUserId` 等于自己的工单，访问他人工单 MUST 返回 404。`visibility=internal` 的消息 MUST 在数据库查询条件中排除，不得依赖序列化阶段删除。发起方看到的管理员身份 SHALL 统一显示为"平台客服"，不暴露管理员昵称、邮箱或用户 ID。正文与标题 SHALL 按纯文本渲染，不解析 HTML/Markdown。被封禁账号经既有 `requireActiveUser` 拒绝，本变更不为其开放入口。

#### Scenario: 枚举他人工单
- **WHEN** 用户请求不属于自己的工单号或附件
- **THEN** 返回 404，响应与工单不存在时一致。

#### Scenario: 发起方读取工单详情
- **WHEN** 发起方读取自己的工单
- **THEN** 响应只包含 `public` 消息，管理员作者显示为"平台客服"。

### Requirement: 管理员权限与队列

系统 SHALL 在 `PERMISSIONS` 中新增 `support.read`、`support.handle`。`routesPolicy.ts` MUST 把 `/api/admin/support-tickets` 下的读请求映射到 `support.read`、写请求映射到 `support.handle`。管理员列表 SHALL 支持按状态、分派人（我 / 未分派 / 全部）、类别、发起身份、是否超时（`firstRespondedAt` 为空且 `firstResponseDueAt` 已过）筛选，并按工单号或发起方邮箱查询；默认对未关闭工单按 `firstResponseDueAt` 升序排列。分派目标 MUST 是持有 `support.handle` 的管理员。管理员详情 SHALL 包含内部备注、发起方摘要、关联订单的摘要（订单号、状态、商品名，不含交付内容）及跳转链接。每个管理员写操作 MUST 经 `commandInTx` 幂等执行，并在同一事务写 `AdminLog`。工单不提供任何改变订单、积分、封禁或商家状态的接口。

#### Scenario: 只有工单权限的客服
- **WHEN** 只持有 `support.read`、`support.handle` 的 operator 处理一个退款诉求
- **THEN** 可以回复、分派、标记解决；访问订单详情（需 `orders.delivery.read`）或执行售后（需 `orders.after_sales.execute`）仍被拒绝。

#### Scenario: 分派给无权限的管理员
- **WHEN** 把工单分派给未持有 `support.handle` 的管理员
- **THEN** 返回 409，分派不生效。

#### Scenario: 导航角标
- **WHEN** 持有 `support.read` 的管理员打开后台
- **THEN** 「客服工单」入口显示未分派与超时的未关闭工单数量。

### Requirement: 私有附件

每条消息 SHALL 最多携带 3 张图片（PNG/JPEG/WebP，单张 ≤ 5 MB），MUST 通过与 `/api/uploads/image` 相同的魔数与结构校验，存入私有存储桶，键前缀为 `support-attachments/`，并以 `StoredObject(source='support_attachment')` 登记。附件 MUST NOT 写入公开桶或复用 `/api/uploads/image`。读取附件 SHALL 先校验调用者可见该消息（发起方仅限 `public` 消息，管理员需 `support.read`），再由服务端以原始图片类型流式返回（`nosniff`、`private, no-store`），不签发可转发的公开链接。消息事务失败时 SHALL 尽力删除已上传对象；遗漏的对象由既有未引用对象扫描按前缀识别并删除。

#### Scenario: 伪装成图片的文件
- **WHEN** 上传文件的魔数或结构与声明类型不符，或尾部附加了其他数据
- **THEN** 返回 400，不写对象，不创建消息。

#### Scenario: 内部备注附件
- **WHEN** 发起方请求一条 `internal` 消息的附件
- **THEN** 返回 404。

### Requirement: 工单通知

工单通知 SHALL 复用 `NotificationDispatcher` 的写入路径（总开关、去重、过期、同事务实时提示），`category=support`，`dedupeKey` 为 `ticket:{ticketId}:{eventType}:{messageId}`，存在关联订单时写入 `relatedOrderId`。通知标题与正文 MUST 只包含工单号和类别文案，不包含消息正文或标题原文。事件为：管理员公开回复 → 发起方（`support.replied_requester`）；标记解决 → 发起方（`support.resolved_requester`）；发起方回复 → 当前分派人（`support.requester_replied_admin`，未分派时不发）；被他人分派 → 被分派人（`support.assigned_admin`）。新工单 MUST NOT 向全体管理员广播。

#### Scenario: 通知总开关关闭
- **WHEN** `notificationEnabled` 关闭时管理员回复工单
- **THEN** 回复成功，不写通知行，不发实时提示。

#### Scenario: 新工单不广播
- **WHEN** 用户提交新工单
- **THEN** 不为任何管理员创建通知，只更新队列角标计数。

### Requirement: 自动关闭任务

系统 SHALL 在非 `api` 进程角色（`worker`/`all`）以 `defineLeasedCron` 运行自动关闭任务，每 15 分钟一次，每批最多 200 条。`resolved` 且 `resolvedAt` 早于当前时间 3 天的工单 SHALL 被关闭，`closeReason=auto_after_resolved`。每条工单 MUST 用带条件的更新（`status='resolved' AND resolvedAt <= 截止时间`）完成关闭并追加系统消息，条件不满足即跳过。

#### Scenario: 多实例
- **WHEN** 两个 worker 实例同时到达执行周期
- **THEN** 只有取得租约的实例执行，每个工单最多被关闭一次。
