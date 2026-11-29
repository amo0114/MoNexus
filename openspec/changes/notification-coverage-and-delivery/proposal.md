# Proposal

## Why

2026-11-29 对通知体系做了只读核查，发现以下问题：

- **生产环境站内通知处于关闭状态。** `NOTIFICATION_ENABLED=false`，`SystemConfig` 中没有 `notificationEnabled` 行。订单通知从 2026-08-09 起一条都没有写入，但期间仍有订单产生。`NOTIFICATION_REALTIME_ENABLED` 与 `WEB_PUSH_ENABLED` 也都是关闭的。
- **同一个开关在不同写入路径上表现不一致。** `recharge.credited`、`recharge.refunded` 和 `recharge.refund_failed` 由 `recharge/credit.ts` 与 `recharge/refund.ts` 直接写表，绕过了 `NotificationDispatcher`。结果是开关关闭时这三类通知照样写入（生产已有 31 条），同时也拿不到实时提示和 `notification_created` 指标。
- **只有订单能接入 dispatcher。** `renderNotification` 要求必须传正整数 `orderId`，且模板写死 `category='order'`。钱包、商家经营、账号等领域的事件都无法接入。
- **没有离站触达手段。** 订单通知不会进入 Web Push，也不会发邮件。用户离开站点后，交付、退款、争议这类关键事件都无法送达。
- **管理员收不到任何通知。** `recipientRole='admin'` 从未被使用。争议升级平台、自动开通降级、充值退款进入人工复核，这些事件只能靠管理员自己巡检发现。

订单链路上可以直接补齐的缺口已在同一分支实现：商家侧的确认完成、补救方案被拒、争议升级通知，以及买家侧的开通降级通知。这部分不属于本提案的范围。

## What Changes

- **A. 统一写入入口**：dispatcher 改为接受通用的业务主体（订单、充值等），`orderId` 变为可选。充值通知迁移到 dispatcher，从此受同一开关、去重键、实时提示和指标约束。
- **B. 补齐非订单事件**（只写站内）：
  - 积分即将过期；
  - 商家结算批次生成与结算完成；
  - 商家入驻审核结果；
  - 平台对账户采取处置（冻结、解封）。
- **C. 管理员通知**：按 `adminAuthorization` 的权限向有权处理的管理员分发。首批覆盖三类待处理事件：争议升级平台、自动开通降级、充值退款进入人工复核。
- **D. 离站触达**：
  - 新增 `NotificationOutbox`，配合行级认领 worker，按事件白名单投递 Web Push 与邮件；
  - 新增 `NotificationPreference`，用户可以按类别关闭非关键通道；
  - 以上与 [`order-notification-system/design.md`](../../../docs/specs/order-notification-system/design.md) §2.2、§2.3、§6.3 中规划的 Phase 2 保持一致。

各项按 A→B→C→D 顺序分批合并，每一批都独立可发布。

## 不在范围内

- 营销、上新、积分活动推送，以及短信、QQ、IM 等第三方通道。
- 分类申请审核结果通知。D-CAT-24 已明确该流程不发通知，如需调整由 Owner 另行决定。
- 生产开关的启用。这属于生产变更，需要 Owner 单独授权，见 design.md 的 D1。

## Capabilities

### New Capabilities

- `notification-delivery`：负责通用通知事件的写入、管理员分发、离站投递以及用户偏好。

### Modified Capabilities

无。现有订单通知的规格为 [`docs/specs/order-notification-system/spec.md`](../../../docs/specs/order-notification-system/spec.md)，状态为 NEEDS_REVIEW，本提案引用它而不复制其内容。

## Impact

- **触及的 AGENTS.md 硬约束**：
  - **事务**：站内通知与业务写入仍在同一事务内完成；外部投递只经 Outbox 异步执行，SMTP 和 Push 请求绝不放进事务。
  - **幂等**：沿用 `(recipientUserId, eventType, dedupeKey)` 唯一约束；Outbox 投递按 `(notificationId, channel)` 去重。
  - **后台任务**：Outbox worker 使用 `FOR UPDATE SKIP LOCKED` 行级认领，结果按 `leaseToken` 回写，并按 PR 模板提供指标、告警与人工处理出口。
  - **授权**：通知读写沿用"非本人返回 404"。
  - **不触及**：资金与库存。
  - **业务时间**：积分过期提醒的"距今 N 天"按 `businessTime.ts` 计算。
- **涉及的数据库迁移**：新增 `NotificationOutbox`、`NotificationDelivery` 和 `NotificationPreference` 三张表，均为加表，不改已有列。
- **运维前提**：Web Push 需要配置 VAPID 密钥，邮件需要配置 SMTP（已有）。
