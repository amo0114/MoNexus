## ADDED Requirements

### Requirement: 私有跨端历史
系统 SHALL 只跟踪已登录买家实际成功显示的有效详情；每次真实访问最多记录一次。账户记录 SHALL 由服务器身份归属，展示最近 30 天最多 50 条，并返回当前可见商品卡片。

#### Scenario: 手机浏览后换设备
- **WHEN** 登录账号在手机显示有效商品详情且记录已消费
- **THEN** 同一账号电脑可在「我的 → 最近浏览」找到它，其他账号不能看到，游客不记录

#### Scenario: 不可见商品
- **WHEN** 商品下架、归档、商户失效或不能访问
- **THEN** 历史不得展示 ID、名称、价格或历史快照

### Requirement: 删除后防止旧写回
单删与清空 MUST 使用同账号状态行锁和版本完成原子删除，旧版本待消费消息 MUST 不会重新插入。

#### Scenario: 删除与 in-flight 消息竞争
- **WHEN** 删除完成后 Redis 恢复消费该账户旧版本消息
- **THEN** 不重现已删记录，真正的新版本浏览仍能记录

### Requirement: 有界且持久的异步接入
系统 SHALL 使用独立 Redis 做原子限流、去重与持久 Stream 队列。消费者 MUST 先完成 PostgreSQL 提交才确认工作；重复消息不得把浏览倒回。故障时不阻塞详情，不直写回退，不丢弃未处理记录来腾容量。

#### Scenario: 在提交后但确认前重启 worker
- **WHEN** 新 worker 接管已提交但未 ACK 的 pending 记录
- **THEN** PostgreSQL 幂等处理，不插入重复记录或回拨浏览顺序

#### Scenario: 依赖故障
- **WHEN** 队列不可用、不符合持久策略或过载
- **THEN** 新记录暂不可用，但详情、支付及已有历史的读取与删除不依赖 Redis
