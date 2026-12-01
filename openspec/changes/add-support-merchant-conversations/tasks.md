# Tasks

前置：`add-support-tickets-platform` 已合并。

## 1. 数据

- [x] 1.1 `SupportTicket` 新增 `escalatedAt`、`escalatedByRole`、`platformRespondedAt` 与 `[channel, escalatedAt]` 索引；新增 `MerchantStaff`、`MerchantStaffInvite`；迁移内建两个部分唯一索引并在 schema 注释登记；`npm --prefix server run db:generate`。

## 2. 后端

- [x] 2.1 买家订单会话：创建（归属、平台自营拒绝、终态 30 天、每单一个、上限 10）、回复、确认、撤回、申请平台介入。
- [x] 2.2 `/api/merchant-support`：`resolveMerchantMember`、列表筛选、详情（脱敏与可见性）、回复、商家内部备注、分派、标记解决、关闭、申请介入；升级后拒绝商家解决/关闭。
- [x] 2.3 客服管理：邀请创建/撤销、接受（资格、名额、advisory lock、原子领用）、移除、退出（清空分派）；`/api/auth/me` 返回 `merchantStaff`。
- [x] 2.4 管理员队列：通道与"已升级"筛选、按通道的超时定义、介入后的回复与解决；`platformRespondedAt`。
- [x] 2.5 `appendOrderEventToConversations` 及其在 `transitionOrderStatus` 与三处写 `disputeEscalatedAt` 位置的调用。
- [x] 2.6 订单会话通知事件与收件人规则。

## 3. 前端

- [x] 3.1 订单详情「联系商家」；`/support/:ticketNo` 的订单卡片与「申请平台介入」。
- [x] 3.2 商家后台「工单」与「客服管理」页签；`/merchant-support` 工作台与邀请接受页；管理员队列筛选与三方消息展示。

## 4. 验证

- [x] 4.1 后端集成测试：会话创建各拒绝分支与并发唯一；成员读写随商家状态与店主封禁变化；非成员 404；客服看不到交付内容与平台内部备注、买家看不到商家内部备注；邀请过期/复用/名额并发/一人一店；移除即时生效并清空分派；介入时间门槛；升级后商家解决返回 409；订单进入争议、提交裁决、退款、完成时的事件同步与自动升级，以及会话侧失败导致订单事务回滚；锁序 Order → SupportTicket 与并发订单流转无死锁（参照 `p6` 并发测试的 `pg_stat_activity` barrier）。执行：
  `DATABASE_URL="$TEST_DATABASE_URL" npm --prefix server run db:migrate:deploy`
  `REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000 npm --prefix server test -- src/__tests__/support-merchant-conversations.test.ts src/__tests__/merchant.test.ts`
  并回归受影响的订单争议测试（按 `grep -l "disputeEscalatedAt\|transitionOrderStatus" server/src/__tests__` 选出的文件）。
- [x] 4.2 前端单元/组件测试：联系商家入口分支、介入按钮可用时间、商家工单页签与客服管理、客服工作台的入口显示。执行 `npm test -- src/components/support src/pages/MerchantDashboardPage.test.tsx`。
- [x] 4.3 E2E：触及争议关键旅程，只加 1 条 happy path（买家联系商家 → 客服回复 → 买家申请介入 → 管理员回复并解决），执行 `DATABASE_URL="$TEST_DATABASE_URL" npm run e2e -- e2e/support-merchant-conversations.spec.ts`；PR 创建时带 `run-e2e`。
- [x] 4.4 `npm --prefix server run build`、`npm run build`、`npm run test:architecture`、`npm run check:architecture`（含 AG-05 模块环）、`npm run check:migrations`、`git diff --check`；在交接记录命令、SHA 与退出码。
