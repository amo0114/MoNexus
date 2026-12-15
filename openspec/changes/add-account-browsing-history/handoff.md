# Handoff: add-account-browsing-history

- Spec: 本目录 proposal / design / specs；Owner 2026-12-15 先批准实施并补明确本轮包含 Redis 与消息队列。
- 单写者：实施 Agent。分支 `feat/account-browsing-history`，来自 `origin/develop@98da111de35233d62b5417a067f0564570925e57`。本地工作树独立。
- 边界：只开草稿 PR → develop，未合并/发版/连接生产。Compose 文件只透传默认关闭的新配置，无服务创建、无现有 Redis / 网络 / CI 工作流变更；不混 #481、收藏、付款。
- 测试隔离：两套仅环回可丢弃 PostgreSQL 16.16 数据库（`monexus_test_history`、`monexus_test_history_browser`），Redis 7.2.12 专用 AOF 测试实例，不使用生产凭据、用户或订单。
- 独立审查：待 Owner 指定非实施者按 PR 固定 SHA 审查。完成提交、CI 和审查均以 PR 为准。

## 已有本地证据

- OpenSpec strict、迁移/index 检查、Compose 变量覆盖、架构/契约检查。在两套独立 PG 库完整运行项目 migration deployment，已建历史表及索引。
- 后端加入 `browsing-history.test.ts`；真库测试覆盖同账号不同会话、不可见性/账户隔离、游标、30 天和物理上限、删除和真实锁竞态、Redis 断开、满队列不裁剪、PEL 接管及同一事件重试。Redis 集成仅在显式环回地址时跑，默认 CI 没提供专用 AOF 实例时跳过相关场景。
- 浏览器真实链路：Chromium / Linux WebKit 分别用 390×844 模拟手机和 1440×900 桌面，实际登录、显示商品、202 入队、同账户桌面展示并清空，无真实付款。默认 CI 同一场景由独立历史接口夹具覆盖 UI（不等价真队列）。
- 实际杀掉本地 Redis 后用同一 AOF 卷重启，准确恢复 2 条 pending；旧 consumer ACK 0；已提交未 ACK 的保持一行/原时间；另一账号已清空的旧事件重投不回填；队列清空。也验证 `everysec` 模式拒绝入队。此项不是跨节点故障转移或真实掉盘测试。
- 小负载样本，不代表生产：480 个请求中 360 被去重、120 入队且落库；另 400 个唯一键均消费，空闲前总耗时约 3 秒。测量边界是隔离 Redis/PG 阶段，不含 HTTP、登录或真实交易。设备是真实浏览器引擎，不是 iPhone Safari/安卓真机。
- 早期发现兼容问题：测试夹具只改 Offer 不更新产品投影不符合现有价改流程，修正夹具；在现有注册表中加入默认关闭开关，避免关闭时探测干扰积分流水；本地内存限制下并跑编译会被杀，独立复跑可过。最终命令/退出码与 CI 链接随草稿 PR/验收报告。

## 下一步

1. 对草稿 PR 复核版本签发、队列重投/清空、浏览器账号切换和权限边界，再由非实施者给固定 SHA 审查结论。
2. 若将来单独授权上线，先配置独立持久 Redis 并验证演练，指标/告警见 `docs/operations/browsing-history.md`；默认 `off` 不连接或新建 Redis。
