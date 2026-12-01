# Proposal

## Why

用户和商家目前没有联系平台的正式入口：账号、充值、积分、结算、类目审核、店铺停用等问题只能线下沟通，管理员无法分派、追踪时效，也没有留痕。订单争议、售后退款、支付争议、商家追收已有各自的状态机，但都不承载对话。

## What Changes

- 新增"工单"能力的第一期：通道 A（用户 → 平台）和通道 B（商家 → 平台），两者进入同一个管理员队列。
- 工单只负责**对话、分派、计时**：不改订单状态、不写积分或资金、不改封禁或商家状态。需要执行的动作由管理员跳转到既有入口完成（订单详情、售后、退款审核、商家治理）。
- 新增管理员权限 `support.read`、`support.handle`，客服可以只持有工单权限。
- 管理员可分派、公开回复、写内部备注（仅管理员可见）、标记解决、关闭、设置优先级；发起方可回复、确认解决、撤回。
- 图片附件存私有存储桶，鉴权后通过短时链接访问。
- 站内通知复用 `NotificationDispatcher` 的写入路径；新工单不广播给全体管理员，后台导航以角标提示未分派与超时数量。
- 默认时限：首次响应 24 小时（只用于排序和标红）；`resolved` 后 3 天无回复自动关闭。

## Out of Scope

- 订单内买家 ↔ 商家会话、商家客服、申请平台介入（见 `add-support-merchant-conversations`）。
- 被封禁账号的申诉入口（见 `add-support-ban-appeals`）。
- 邮件通知、Web Push、快捷回复模板、满意度评价、统计报表、AI 起草回复。
- 管理员自己发起工单、工单合并/拆分、按队列/技能组路由。
- 附件的保留期限与清理策略之外的文件治理改造。

## Capabilities

### New Capabilities

- `support-tickets`：用户与商家向平台提交工单，管理员队列处理、分派、计时与留痕。

### Modified Capabilities

## Impact

- 新增 Prisma 模型 `SupportTicket`、`SupportTicketMessage`、`SupportTicketAttachment` 及增量迁移（只建新表与索引）。
- 新增后端模块 `server/src/modules/support/`；用户端挂载 `/api/support`，管理端在 `/api/admin` 路由器内挂载 `support-tickets`（沿用 authenticate → requireActiveUser → requireAdmin → requireAdminMfa 链）。
- 修改 `adminAuthorization/service.ts`（新增两项权限）与 `routesPolicy.ts`（新增路由映射）。
- 修改 `notifications/dispatcher.ts`、`templates.ts`：支持非订单事件。
- 修改 `lib/fileCleanup.ts` 的未引用对象扫描：识别工单附件前缀；`lib/businessNumber.ts` 增加 `MNTK` 前缀。
- 前端新增 `/support` 系列页面、订单详情/充值页/商家后台的入口、`AdminNav` 的「客服工单」面板。

**AGENTS.md 硬约束对照**

- 资金与交易：不触及。工单任何操作都不写 Order、PointLog、钱包、库存、结算。
- 幂等：订单/结账的 `Idempotency-Key` 规则不适用；工单创建与发言使用 `requestKey` 防重放，管理员命令复用 `commandInTx`。
- 授权：触及。非本人工单一律 404；内部备注在查询层过滤。
- 锁序：只锁单个工单行，不锁 Order/Offer。
- 业务时间：工单号日期段沿用 `businessNumber`（Asia/Shanghai）；时限均为绝对时长，不做日历日计算。
- 后台任务：触及。自动关闭为周期批处理，必须经 `defineLeasedCron`（CronLease）。
- 数据库迁移：只新增表与索引，不改已应用迁移。
