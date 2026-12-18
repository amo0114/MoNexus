# Spec Delta

## Purpose

定义既有买家 ↔ 商家售后订单会话（`SupportTicket` `channel='merchant'`）接入付费 AI 补位时的扩展行为契约，确保接待状态与工单状态/分派彻底分离、全入口 `senderType` 一致性、AI 回复绝不污染商家首响与平台介入独立计时、保留既有人工售后与 30 天建单规则，并补齐工单与客服通知的 SSE 实时通道。

## ADDED Requirements

### Requirement: 售后接待状态、认领与工单状态/分派解耦

系统 SHALL 在商家订单会话（`SupportTicket` `channel='merchant'`）扩展独立接待字段（`receptionStatus`: `unclaimed | ai_replied | waiting_human | human_active`、`claimedByUserId`、`claimedAt`、`claimExpiresAt`），与 `status` 及 `assigneeUserId` 严格分离。修改 `assigneeUserId`（分派）MUST NOT 自动置为 `human_active`；仅 `status='open'`、`escalatedAt IS NULL` 且 `receptionStatus IN ('unclaimed', 'ai_replied')` 允许 AI 补位。真人认领、真人回复、**无公开回复直接标记解决**、关闭或申请介入 MUST 立即使旧 AI 任务失效。认领人失联超时或被移除/退出时 MUST 释放回 `waiting_human` 通知其他成员，绝不自动交回 AI。

#### Scenario: 分派与认领分离、无回复直接解决立即失效旧 AI 任务
- **WHEN** 店主把未认领订单会话分派给客服 A，随后在 AI 任务在途时店主不发公开回复直接调用 `resolveAsMember` 标记解决
- **THEN** 仅分派时不改变 `receptionStatus`；标记解决同事务立即将旧 AI 任务标为 `superseded`，在途任务返回后被丢弃不发消息不扣额度。

#### Scenario: 售后真人认领失联或客服离职回待人工
- **WHEN** 客服 A 认领订单会话后超时未响应买家新消息，或客服 A 被店主移除
- **THEN** 会话自动释放为 `waiting_human`、`claimedByUserId` 清空，通知店主与其他在职客服，且后续买家追问不自动重新触发 AI。

### Requirement: `SupportTicketMessage.senderType` 全入口一致性与售后 AI 窄接口

系统 SHALL 在 `SupportTicketMessage` 新增 `senderType`（`human | ai | system`），改造全仓全部系统事件写入口（含 `support/core.ts`、`orderConversations/events.ts` 及全部事件创建点）显式写入 `senderType='system'`，并经兼容迁移回填历史行与数据库一致性 CHECK 约束保证系统事件、人工消息与 AI 消息永不错标。AI 仅能经独立窄接口写入 `authorRole='merchant'`、`authorUserId=null`、`senderType='ai'`、`visibility='public'`、`aiTaskId` UNIQUE、`knowledgeVersionId`。

#### Scenario: 迁移后新增系统事件与历史事件分类一致
- **WHEN** 迁移完成且新订单进入争议同步追加 `order_disputed` 系统事件，同时历史工单包含既有 `resolved` 系统事件
- **THEN** 历史与新增系统事件的 `senderType` 均为 `'system'`，人工回复为 `'human'`，AI 回复为 `'ai'`，数据库约束拒绝将系统事件写入 `'human'`。

### Requirement: 售后 AI 绝不污染商家首响与平台介入独立计时

售后 AI 公开回复 MUST NOT 写入或修改 `SupportTicket.firstRespondedAt` 或 `platformRespondedAt`，MUST NOT 推迟 `firstResponseDueAt` 或改变买家满 24 小时申请平台介入资格，MUST NOT 修改工单 `status`（保持原态，不切 `waiting_requester`/`resolved`/`closed`），也 MUST NOT 写内部备注或修改订单/分派/升级。三端明确标识 AI 身份。须严格区分两段既有 24 小时计时：商家首响超时由商家工作台标红并解锁买家介入；买家介入后需再满 24 小时且 `platformRespondedAt IS NULL` 才在管理端超时队列标红。

#### Scenario: 仅 AI 回复下的三段独立计时验证
- **WHEN** 买家发起商家订单会话后 AI 发出 1 条有效回复，随后 24 小时内无真人回复，第 25 小时买家申请平台介入，第 50 小时平台仍未回复
- **THEN** 第 25 小时 `firstRespondedAt` 仍为 `null`、商家端显示首响超时、买家成功申请介入且此时管理端尚不标红；第 50 小时 `platformRespondedAt` 仍为 `null` 时管理端超时队列标红。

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
