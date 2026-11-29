## ADDED Requirements

### Requirement: 统一通知写入

系统 SHALL 让所有站内通知都经过 `NotificationDispatcher` 写入，并且与触发它的业务写入在同一事务内提交。站内通知开关关闭时，系统 MUST NOT 写入任何通知。

#### Scenario: 开关关闭时充值到账

- **WHEN** `notificationEnabled=0`，且一笔充值完成入账
- **THEN** 积分正常入账，不产生通知，也不发出实时提示

#### Scenario: 充值入账事务重放

- **WHEN** 同一笔充值的入账事务被重放
- **THEN** 只保留一条 `recharge.credited` 通知

### Requirement: 管理员待处理通知

对争议升级平台、自动开通降级、充值退款进入人工复核这三类事件，系统 SHALL 向拥有对应处理权限的管理员各写一条通知，并且 MUST NOT 发给没有该权限的管理员。

#### Scenario: 争议升级

- **WHEN** 商家逾期未回应，争议被系统提交平台裁决
- **THEN** 每个拥有订单仲裁权限的管理员各收到一条通知，没有该权限的管理员收不到

### Requirement: 离站投递

对白名单内的事件，系统 SHALL 在写入站内通知的同一事务内登记投递任务，并在事务外异步投递。投递失败 MUST NOT 影响业务写入或站内通知。

#### Scenario: 邮件服务暂时不可用

- **WHEN** 退款通知的邮件投递遇到 SMTP 超时
- **THEN** 退款与站内通知都保持已提交，邮件按退避策略重试，达到上限后标记失败并触发告警

#### Scenario: 两个 worker 同时认领

- **WHEN** 两个 worker 实例同时扫描同一条投递任务
- **THEN** 只有一个实例能认领成功；回写结果时按 `leaseToken` 校验

#### Scenario: 用户关闭了某类别的 Push

- **WHEN** 用户关闭了"订单"类别的 Web Push，随后订单被交付
- **THEN** 只写入站内通知，不登记 Push 投递任务
