## Context

现状见 proposal 的 Why 一节。现有 Phase 1 设计在 [`order-notification-system/design.md`](../../../docs/specs/order-notification-system/design.md)：通知在业务事务内同步写入，dispatcher 统一负责开关、模板与去重，实时提示通过同事务的 `pg_notify` 发出（SPEC-NOTIFY-RT-001）。

`Notification` 表中的 `relatedOrderId` 本来就允许为空，`category` 也是自由字符串（充值通知用的是 `system`），所以 A 阶段不需要改表结构。

## Goals / Non-Goals

**目标：**
- 所有站内通知都经过同一个入口写入，开关、指标和实时提示的行为一致；
- 关键事件能触达离站用户；
- 管理员能及时收到待处理事项的提醒。

**非目标**：见 proposal 的"不在范围内"。

## Owner 决策（实施前必须确认）

| # | 问题 | 建议 |
|---|---|---|
| D1 | 是否在生产启用 `notificationEnabled`（后台系统配置或环境变量）？是否同时启用 `NOTIFICATION_REALTIME_ENABLED`？ | 先只启用站内通知，观察一周后再开实时推送，实时推送需满足 #133 记录的前置条件 |
| D2 | 充值通知迁入 dispatcher 后会受开关控制。开关关闭时，充值到账也将不再写站内通知，这是行为变化 | 接受这一变化，并要求 A 阶段在 D1 启用之后才发布 |
| D3 | 管理员分发模型：按权限分发给所有有权限的管理员，还是指定值班人？（NTF-15 延期的就是这个问题） | 按权限分发；同一事件只给每个管理员发一条，处理之后不撤回 |
| D4 | 账号安全事件（改密、MFA 变更、新设备登录）是否进入消息中心？原规格 §5.3 规定 `auth.*` 不进消息中心 | 维持原规格，安全事件只发邮件；"平台处置账户"属于治理事件，可以进消息中心 |
| D5 | 离站通道的默认白名单：哪些事件走 Web Push，哪些走邮件，用户能否关闭？ | Push：交付、退款、争议、补救待确认、开通降级。邮件：退款、争议升级。安全邮件和法务邮件不受偏好控制 |

## Decisions

### A. 统一写入入口

- `NotificationEvent` 中的 `order` 改为 `subject: { kind: 'order' | 'recharge' | 'merchant' | 'account'; id; snapshot }`。
- 模板按 `eventType` 分域渲染。订单模板的签名和文案保持不变，现有订单调用点只做机械迁移。
- 只有订单主体会写入 `relatedOrderId`，其他主体在 `payload` 中保存可公开的业务 ID。`deeplink` 继续通过 `assertRelativeDeeplink` 约束为站内相对路径。
- 充值的三个写入点改为调用 dispatcher，`dedupeKey` 保持原值不变（`recharge:{id}:{event}`），因此历史数据与新数据之间不会重复。

### B. 补齐非订单事件

- **积分即将过期**：由周期 cron 触发，必须经过 `cronLease`。按"批次过期日"去重，同一批次只提醒一次。
- **结算、入驻审核、账户处置**：在相应业务事务内调用 dispatcher。

### C. 管理员通知

- 收件人在业务事务内按权限查询得到，每个管理员各写一条通知，使用同一个 dedupeKey。
- 订单争议升级沿用当前的锁顺序（先锁 Order），不新增锁。

### D. Outbox 与离站投递

- **写入**：dispatcher 写入通知后，如果该事件在 D5 白名单内且用户偏好允许，就在同一事务内写入一行 `NotificationOutbox(notificationId, channel)`，唯一约束为 `(notificationId, channel)`。
- **认领与投递**：worker 用 `FOR UPDATE SKIP LOCKED` 认领 outbox 行并写入租约（`leaseToken`/`leaseUntil`），在事务外发送 Push 或邮件，再按 `leaseToken` 条件回写 `NotificationDelivery` 的状态。
- **失败重试**：可重试的失败按退避策略重试，达到上限后标记为 `failed`，并计入指标和告警。
- **语义**：投递是"至少一次"。Push 用 `tag` 去重，邮件靠收件端容忍重复，这与 `provisionCron.notifyDegradedTasks` 的语义一致。
- **订阅失效**：Web Push 返回 404 或 410 时删除该订阅。
- **用户偏好**：`NotificationPreference(userId, category, channel, enabled)`，没有对应行时按 D5 的默认值处理。

### 状态与失败恢复

- 通知写入和业务写入要么同时提交，要么同时回滚。
- 外部投递失败不影响业务，也不影响站内通知。
- 开关关闭时 dispatcher 不产生任何副作用，outbox 中已有的行仍会继续投递完。

## Risks / Trade-offs

- **事务变长**：管理员分发会让业务事务里多出几次 insert，按管理员人数估计不到 10 次，可以接受。
- **通知噪音**：自动确认完成的 cron 会批量产生 `order.closed_merchant`。这类通知不写入 Outbox，只保留在站内。
- **D2 行为变化**：如果 D1 没有启用，A 阶段发布后充值到账就不会再有站内通知了，所以 A 阶段必须排在 D1 之后发布。
