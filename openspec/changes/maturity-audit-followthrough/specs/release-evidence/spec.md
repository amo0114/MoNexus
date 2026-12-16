## ADDED Requirements

### Requirement: 隔离验证可恢复性与真实队列

变更 SHALL 分离公开就绪、业务冒烟和可恢复性判断。队列集成 SHALL 使用自己临时启动的 Redis 与 PostgreSQL。

#### Scenario: 恢复目标不是新建隔离库
- **WHEN** 校验无法证明目标边界或要求破坏性清空
- **THEN** 立即拒绝，不回显连接串

#### Scenario: 公共依赖出现异常
- **WHEN** 数据库或进程就绪检查产生异常
- **THEN** 仅返回已定义的安全状态与状态码，不能暴露原始错误

#### Scenario: 队列重放与清空交错
- **WHEN** 真实队列测试发生重投、消费暂停或新的清空代际
- **THEN** 复验确认后 ACK、积压不误删和旧代际不会恢复已删历史
