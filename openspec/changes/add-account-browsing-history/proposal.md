## Why

买家手机浏览商品后，换电脑需能按同一账号找回。列表返回定位是当前设备的导航行为，不替代跨端历史。记录历史不能拖累商品或兑换路径；Redis 与消息队列的职责须独立于 PostgreSQL 持久真相。

## What Changes

- 我的 → 最近浏览，登录账号跨设备自动记录已展示的商品详情，最近 30 天按新到旧最多 50 件，可单删和确认清空。
- 使用独立 Redis 7+ 实例完成进队前原子限流与去重 + 持久 Redis Stream；消费者批量合并后提交 PostgreSQL，再 ACK，可恢复挂起消息。商品不可见时绝不返回其标识或旧快照。
- 可暂停接入并继续读取、删除、清空及排空；默认不启用；附隔离测试与运维说明。

## Capabilities

### New Capabilities
- `account-browsing-history`: 跨端私有最近浏览，含入口、权限、保留/删除、可降级的持久队列。

### Modified Capabilities
- 无。

## Impact

新增独立 API 与两张新小表，使用现有商品卡片/会员可见性、认证与 CronLease；授权纪律、行锁、后台安全与 migration 受 AGENTS.md 约束。无支付、积分、收藏、#481、全局限流修改；不改发布流程或生产服务；Compose 仅透传默认关闭的变量；实现分支仅向 develop 建草稿 PR，不合并不发版。
