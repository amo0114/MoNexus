# Capability: multi-cs-shop-status-sync

## ADDED Requirements

### Requirement: Shop-Level Presence Aggregation Aligned with Write Capability and Privacy Boundaries
系统 MUST 经零模块依赖的 `server/src/lib/csPresenceSync.ts` 聚合店铺 PG 值班与 Redis 租约。人工可用性 MUST 精确对齐 `merchantCapabilities(...).includes('orders.existing.write')`（停用店铺保留既有售后在线态，`/api/pre-sales/entry` 仍返不可用；店主封禁或无写能力聚合为 `human_offline`）。规范化摘要 MUST 按 `userId` 升序仅纳入边沿字段并排除租约数、`asOf` 与 `visibility`。非店主禁见邮箱，全员禁见他人 `leaseId`/`sid`；买家仅得粗粒度 4 态 `shopCsStatus`。

#### Scenario: Shop presence enforces owner-only email visibility, coarse buyer-only status, and suspended-shop semantics
- **GIVEN** 正常营业店铺的店主与客服 A 在线接待，且另一停用但店主未封禁的店铺仍有既有售后工单由在线客服处理
- **WHEN** 客服 A 调用 `GET /api/merchant-support/presence`；买家查看正常店铺 `/api/pre-sales/entry`、平台工单，以及停用店铺的 `/api/pre-sales/entry` 与既有售后工单
- **THEN** 客服 A 视图中同事 `email` MUST 为 `null` 且无 `leaseId`/`sid`；正常店铺买家仅得粗粒度 `shopCsStatus` 且平台工单不含该字段；停用店铺的 `/api/pre-sales/entry` MUST 仍返 `available: false` 而既有售后工单 MUST 如实反映人工在线态

### Requirement: Four-Step Recoverable Reconcile, Safe Passive Reads, Cold-Start Proof, and Origin-Seq Deduction
收敛 MUST 严守四步：`READ_SHOP_SEQ_LUA` → PG 快照 → `expectedSeq` 校验清理 → `COMMIT_SHOP_DIGEST_LUA`（重试 3 次，耗尽留 `dirtyKey`）。冷店无摘要时 `dirtyKey` MUST 原子存 `coldOriginHint` 与不可变 `originCreatedAtMs`（同成员 60s 内再写升 `'MULTI'`）；仅当无重叠、证据未超 30s（Redis `TIME`）、PG 签名匹配且 60s 无他方 PG 变更时反推前态，否则保守推买家。被动 `GET` 禁写摘要/删新成员，到期孤儿升 `dirtyKey`。收件人扣减绑定 `originSeq` 且 `dirtyForceFull == 0`。

#### Scenario: Consecutive self writes and delayed failover emit buyer sync while isolated no-ops stay silent
- **GIVEN** 冷店唯一无租约客服连续 `active -> paused -> offline` 且后事务先回调 Redis；另 A/B `offline -> active` 后崩溃至 90s 接管超 30s 证据窗；另存在孤立 `paused -> offline` 与常规 15s 扫描抢占 `offline` 首跳
- **WHEN** 各路径依次完成收敛
- **THEN** 连续写入逆序与 90s 崩溃接管 MUST 撤销单事件推导并向买家推送 1 次通知；孤立 `paused -> offline` 与 15s 内常规扫描抢占 `offline` 首跳 MUST 保持零误推

### Requirement: Bounded Cross-Channel Buyer Presence Fan-Out and Accurate Outcome Metrics
仅当粗粒度 `shopCsStatus.status` 变化时，系统 MUST 向近 24 小时活跃未关闭会话买家推送 `cs.sync(buyer)`：售后查询 `requesterUserId`、`status IN ['open','waiting_requester','resolved']` 与 `lastVisibleActivityAt`；售前查询 `buyerUserId`、`status IN ['open','grace']` 与 `lastActivityAt`；去重排序、批量过滤封禁、上限 `200` 人。所有推送 MUST 经非破坏性 `publishCsSyncBestEffortWithOutcome` 精确上报 `sent | disabled | error` 指标。

#### Scenario: Active waiting_requester buyers receive bounded sync and publish errors record outcome="error"
- **GIVEN** 买家 B 持有商家刚公开回复的 `waiting_requester` 售后工单，另存在仅新增内部备注的旧工单，且一次推送模拟 `pg_notify` 异常
- **WHEN** 店铺粗粒度状态由 `human_online` 切换为 `human_away`
- **THEN** 系统 MUST 批量查封禁并通知 `waiting_requester` 买家 B（内部备注不提升旧工单排序）；`pg_notify` 失败 MUST 记录 `outcome="error"` 而非 `sent`

### Requirement: Conditional CronLease Sweeper with Recoverable Failure Retry and Observability
系统 MUST 仅在 `REDIS_ENABLED=true` 且非 `api` 进程时注册 `defineLeasedCron` 托管的 `cs_presence_expiry_sweep`（禁用态零注册、零 PG 租约开销），按 `score ASC` 分批（单批 100 家）处理到期租约与 `dirtyKey` 待收敛/尾沿店铺；单店异常经 `DEFER_FAILED_SHOP_LUA` 续期已有摘要、保留 `dirtyKey` 并后移 5s 重试防饥饿（即便 `users` 已空），上报事件/同步/活跃店数/最老逾期延迟 Prometheus 指标，以 `/api/health/ready` 作为 Redis 健康出口。

#### Scenario: Last-lease expiry retains dirtyKey across transient failure and converges on subsequent sweep without starving other shops
- **GIVEN** 店铺 S1 与 S2 最后在线租约均已到期，且 S1 在懒清理清空 `users` 后提交摘要前发生瞬时异常
- **WHEN** `cs_presence_expiry_sweep` 执行当前批次与 5 秒后的下一批次
- **THEN** S1 MUST 凭 `dirtyKey` 留在 `active_shops` 并在后移 5s 后重试完成收敛，S2 MUST 在首轮即完成过期收敛不受 S1 阻塞

### Requirement: Per-Page Lease Isolation, Out-of-Order Guarding, Strict 429 Backoff, and Dual-Viewport Components
前端 MUST 每页内存生成独立 `leaseId`（含 BFCache 轮换与捕获令牌校验 `keepalive` 释放），对心跳与 `GET /presence` 共享请求序号并校验 `(sessionOwnerKey, authEpoch, merchantId, dutyTenureKey)` 丢弃旧响应与旧错误。挂载与 `all.visible` 复用心跳快照（降级 SSE 不增 10s `/presence` 轮询），`429` MUST 严格遵守 `Retry-After`（绝不夹短，窗内禁发）。`ShopCsPresenceBadge`（入口 3 分钟新鲜度 + 回前台刷新）与 `MerchantCsTeamPresenceStrip` 覆盖全站双端触点。

#### Scenario: Stale shop responses are dropped and 429 Retry-After is strictly honored across visibility triggers
- **GIVEN** 客服同会话切店（或复聘换任职期）时旧店铺响应迟到；另心跳收到 `429 Retry-After: 600` 后触发回前台与 `all.visible`
- **WHEN** 旧响应返回，且退避窗内收到可见性恢复与 `all.visible` 事件
- **THEN** 旧店铺响应与错误 MUST 被丢弃不污染新团队状态；退避窗内 MUST 零提前心跳直至 600s 期满恢复
