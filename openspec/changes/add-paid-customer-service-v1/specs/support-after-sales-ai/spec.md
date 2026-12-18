# Spec Delta

## Purpose

定义既有买家 ↔ 商家售后订单会话（`SupportTicket` `channel='merchant'`）接入付费 AI 补位时的扩展行为契约，确保接待状态与工单状态/分派彻底分离、AI 回复绝不污染真人首响与平台介入计时、保留既有人工售后与 30 天建单规则，并补齐工单与客服通知的 SSE 实时通道。

## ADDED Requirements

### Requirement: 售后接待状态、认领与工单状态/分派解耦

系统 SHALL 在商家订单会话（`SupportTicket` `channel='merchant'`）扩展独立接待字段（`receptionStatus`: `unclaimed | ai_replied | waiting_human | human_active`、`claimedByUserId`、`claimedAt`、`claimExpiresAt`），与 `status` 及 `assigneeUserId` 严格分离。修改 `assigneeUserId`（分派）MUST NOT 自动置为 `human_active`；真人点击「认领接待」或发公开回复即切入 `human_active` 并立使旧 AI 任务失效。认领人超时失联或被移除/退出时 MUST 自动回退至 `waiting_human` 通知本店其他成员，且 MUST NOT 自动交回 AI。

#### Scenario: 分派与认领分离且真人认领立即阻止 AI
- **WHEN** 店主把未认领订单会话分派给客服 A，随后客服 A 点击「认领接待」
- **THEN** 仅分派时不自动变为 `human_active`；点击「认领接待」后切入 `human_active`，在途 AI 任务立即失效。

#### Scenario: 售后真人认领失联回待人工
- **WHEN** 客服 A 认领订单会话后超时未响应买家新消息，或客服 A 被店主移除
- **THEN** 会话自动释放为 `waiting_human`、`claimedByUserId` 清空，通知店主与其他在职客服，不触发 AI。

### Requirement: 售后 AI 公开消息隔离与不污染首响及介入计时

系统 SHALL 在 `SupportTicketMessage` 新增 `senderType`（`human | ai | system`；迁移精确回填历史系统事件为 `system`、其余为 `human`），并仅允许 AI 运行时通过独立窄接口写入公开回复（`authorRole='merchant'`、`authorUserId=null`、`senderType='ai'`、`visibility='public'`、`aiTaskId` UNIQUE、`knowledgeVersionId`）。售后 AI 回复 MUST NOT 写入 `firstRespondedAt` 或 `platformRespondedAt`，MUST NOT 改变 `firstResponseDueAt`、24 小时平台介入资格或工单 `status`，MUST NOT 写内部备注或改动订单/分派/升级；三端 MUST 明确标识 AI 身份。

#### Scenario: 仅 AI 回复时买家满 24 小时仍可申请平台介入
- **WHEN** 买家发起商家订单会话后 AI 发出 1 条有效回复，随后 24 小时内无任何真人回复
- **THEN** `firstRespondedAt` 保持 `null`；满 24 小时后买家成功申请平台介入，管理端超时队列正常标红。

#### Scenario: AI 补位后真人补发首次人工回复
- **WHEN** AI 已回复 1 条后，店主发出一条真人公开回复
- **THEN** 真人回复正常将 `status` 切为 `waiting_requester`、写入 `firstRespondedAt = now` 并切入 `human_active`。

### Requirement: 既有人工售后、resolved 重开禁 AI 与 30 天新建限制保持

无论店铺是否开通付费客服、额度是否耗尽、服务是否到期、店铺是否停用或 AI 是否降级，人工售后订单会话 MUST 完全照常。当 `resolved` 状态会话被买家追加回复时，沿用既有规则重开为 `open` 并清空 `resolvedAt`，同时将 `receptionStatus` 置为 `waiting_human`，MUST NOT 触发 AI。已申请平台介入（`escalatedAt != null`）的会话立使在途 AI 任务失效且禁用 AI。订单终态 30 天限制 MUST 继续仅作用于新建订单会话，不阻断 30 天内已建存量会话的人工沟通。

#### Scenario: 已解决的售后会话被买家追问重开
- **WHEN** 商家标记订单会话为 `resolved` 后买家追加一条新消息
- **THEN** 会话按原规则重开为 `open`、清空 `resolvedAt`、`receptionStatus` 进入 `waiting_human`，不创建 AI 任务。

#### Scenario: 未开通付费服务的店铺正常处理售后会话
- **WHEN** 未开通付费客服的店铺收到买家订单会话
- **THEN** 订单会话正常创建并由商家人工接待，无任何售前或 AI 报错阻塞。

### Requirement: 工单与客服通知 SSE 实时推送补齐

系统 SHALL 补齐通知链路对 `'support'` 类别的过滤缺口：后端 SSE 协议白名单（`notifications/realtime/protocol.ts`）、REST 查询校验（`notifications/schema.ts`）、前端通知类型（`src/types/notification.ts`）与通知中心筛选器（`src/pages/NotificationsPage.tsx`）MUST 全部纳入 `'support'`；并新增售前新建/回复、AI 补位回复、AI 转人工与认领失联等事件。所有通知 MUST 与业务写同事务落库并发 `pg_notify`，标题正文仅含安全摘要，严禁包含聊天正文原文。

#### Scenario: 售后与售前通知通过 SSE 实时送达在线客户端
- **WHEN** 买家在订单会话或售前会话发言，或 AI/真人发出公开回复（且通知开关开启）
- **THEN** 同事务写入 `Notification(category='support')` 并触发 `pg_notify`，在线客户端经 `/api/notifications/stream` 收到不含正文的实时事件。
