## 0. 前置条件

- [ ] 0.1 Owner 确认 design.md 中的 D1–D5。
- [ ] 0.2 D1 获批后，在生产后台启用站内通知（生产变更，需要单独授权）。

## 1. 统一写入入口（A）

- [ ] 1.1 dispatcher 改用通用的 `subject`，订单调用点做机械迁移。
- [ ] 1.2 充值的三个写入点改为调用 dispatcher，dedupeKey 保持不变。

## 2. 补齐非订单事件（B）

- [ ] 2.1 积分即将过期提醒：用 cronLease 保证多实例安全，按批次去重。
- [ ] 2.2 结算批次与结算完成、商家入驻审核结果、账户处置三类事件写站内通知。

## 3. 管理员通知（C）

- [ ] 3.1 按权限分发三类待处理事件：争议升级、开通降级、充值退款人工复核。

## 4. 离站投递（D）

- [ ] 4.1 迁移：新增 `NotificationOutbox`、`NotificationDelivery`、`NotificationPreference` 三张表，均为加表。
- [ ] 4.2 Outbox worker：行级认领、租约、退避重试、指标、告警与人工处理出口。
- [ ] 4.3 接入 Web Push 与邮件投递；用户偏好 API 和设置页。

## 5. 验证

- [ ] 5.1 后端集成测试：每个新事件覆盖写入、开关关闭、重复写入去重；充值事件覆盖重放和拒绝分支；Outbox 覆盖并发认领、租约过期、投递失败重试和订阅 410。命令：`npm --prefix server test -- <files>`，需提供 `TEST_DATABASE_URL`。
- [ ] 5.2 前端单元测试：覆盖事件失效矩阵和偏好设置页。命令：`npm test`。
- [ ] 5.3 构建与架构检查：`npm --prefix server run build`、`npm run build`、`npm run test:architecture && npm run check:architecture && npm run check:migrations`。
- [ ] 5.4 D 阶段涉及 SSE 与 Push 的关键旅程，PR 创建时即带 `run-e2e` 标签。
