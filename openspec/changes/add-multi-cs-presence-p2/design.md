# Design: 多客服 P2 实施方案 R7（Redis 在线状态、多端心跳租约与店铺客服状态聚合推送）

> 基线代码：`feat/multi-cs-p1@75cf09079d022e8dc83b09359117e4534a4f618d`（P1 PR #524 已获 Astra R8 `APPROVE` 与 21/21 `CI OK`；合入 `develop` 后 P2 分支将 rebase 至最新 `origin/develop` 并提独立 PR）。
> 权威约束：Owner 2026-12-26 定版指令、`AGENTS.md`、`docs/testing-policy.md`、`docs/agent-workflow.md`。
> R7 修订：严格保持 R1–R6 全部已关闭项不动，仅精准闭环 Astra R6 唯一剩余的 `R6-P1-01`（冷店前态证据两条边界时序）：① 值班事务覆盖旧行前以 PG `dbNow` 检查同成员 `prevVersion > 0 && dbNow - prevStatusUpdatedAt < 60_000ms`，命中即直接将冷态提示升级为 `'MULTI'`，彻底杜绝同客服连续写入且 Redis 回调逆序漏推；② 在 `dirtyKey` 增加不可变第 5 字段 `originCreatedAtMs`（绝不被重试或冷却覆盖），并在 `READ_AND_PRUNE` / `COMMIT_SHOP_DIGEST_LUA` 用纯 Redis `TIME` 强制校验单事件证据有效期 `nowMs - originCreatedAtMs <= COLD_SINGLE_EVENT_PROOF_MAX_AGE_MS (30_000ms)`（`<= 60s / 2` 且 `>= 15s` 常规扫描周期），超期即撤销单事件推导保守推送，彻底闭合 105s 崩溃接管窗口同时保留正常扫描抢占与孤立 `paused -> offline` 零误推。

---

## 1. 架构定位与核心边界

P2 在既有模块化单体内，以 **PG `MerchantCsDutyState`（人工值班意图，权威持久化） + Redis 活跃租约（实时连接存活，短期 TTL） + 既有零载荷 SSE `cs.sync`（边缘触发收敛）** 构建多客服实时在线层：

1. **关注点严格解耦（零剥夺原则延续）**：
   - PG `MerchantCsDutyState` 仍是人工值班意图（`active | paused | offline`）与 P1 认领门槛的唯一真相源。
   - Redis 仅记录「某成员在当前任职期（`dutyTenureKey`）与有效会话（`sid`）下有哪些活跃端租约」。客户端断网/关闭导致租约正常 TTL 到期时，**绝不修改 PG `dutyStatus`，也绝不剥夺或自动释放已有认领会话**（既有 `claimTimeoutCron` 继续独立管理认领超时）。
2. **绝不新建 IM / WebSocket / MQ / 微服务，零数据库迁移**：
   - 复用 `server/src/lib/redis.ts`（`runRedisCommandWithTimeout` + `RedisLike.eval` + 既有熔断与超时，**不扩宽 `RedisLike` 接口**；仅修正 `isRedisConfigured()` 在 `redisForTests !== undefined` 时返回 `redisForTests !== null`，与 `getRedis()` 保持一致）。
   - 复用 `server/src/lib/realtimeCsSync.ts` 与 `server/src/modules/notifications/realtime/*` 既有零载荷 `cs.sync` 帧（严格保留 `CS_SYNC_SCOPES = ['buyer', 'merchant', 'admin']` 四键协议，**零线协议破坏**，滚动发布安全）；在 `realtimeCsSync.ts` 新增非破坏性内部伴生函数 `publishCsSyncBestEffortWithOutcome` 返回 `'sent' | 'disabled' | 'invalid' | 'error'`，既有 `publishCsSyncBestEffort(): Promise<void>` 内部委托该函数，不破坏任何既有调用方（修复 `R3-P2-03`）。
   - 不改 `server/prisma/schema.prisma`，不新增 SQL 迁移，不影响便携备份恢复格式。
3. **无模块循环依赖（`AG-05`）且绝不持 PG 锁执行 Redis 网络 I/O**：
   - `server/src/lib/csPresence.ts`：纯 Redis Lua 脚本封装、规范化摘要构建与状态推导，零 `modules/*` 导入。
   - `server/src/lib/csPresenceSync.ts`：遵循既有 `server/src/lib/supportCsSync.ts` 模式，仅依赖 `lib/prisma.ts`、`lib/csPresence.ts`、`lib/csAccessPolicy.ts`、`lib/realtimeCsSync.ts`、`lib/metrics.ts`、`lib/logger.ts`（零 `modules/*` 导入），供 `support`、`preSales`、`auth`、`accountGovernance`、`merchantGovernance`、`admin` 单向下调。
   - 所有 Redis 读写均在 PG 事务之外执行。

---

## 2. 四态运行模式、成员状态、店铺聚合与规范化摘要契约

### 2.1 四类运行与过期语义清晰区分

1. **正常租约 TTL 到期（`presenceMode === 'redis'`）**：客户端停止心跳且租约 `expiresAtMs <= redisNowMs` → 属于正常在线判活，成员 `isConnected = false`、`activeLeaseCount = 0`，若 PG `dutyStatus === 'active'` 则呈现 `away`，否则 `offline`；**不是降级**。
2. **Redis 主动禁用（`REDIS_ENABLED=false` → `presenceMode === 'disabled'`）**：系统按配置未启用 Redis 在线检测；`isConnected = null`、`activeLeaseCount = null`、`presenceState = 'unknown'`、`shopStatus = 'unknown'`；`cs_presence_expiry_sweep` 不注册、零 DB/Redis 开销。
3. **Redis 故障或熔断（`REDIS_ENABLED=true` 但连接/命令超时或熔断打开 → `presenceMode === 'degraded'`）**：投影诚实返回 `null` / `'unknown'`，HTTP 入口不报 500，不阻塞任何 PG 写入。
4. **冷启动 / 摘要缺失（`presenceMode === 'redis'` 且 `digestKey` 不存在）**：被动 `GET` 绝不写 `digestKey` 或消费 `dirtyKey`；仅显式收敛流程在 `dirtyKey` 存在或状态变化时写入 `digestKey`（见 §3.3）。

### 2.2 成员有效在线状态（`CsPresenceState`）

| `presenceMode` | `dutyStatus` (PG) | `activeLeaseCount` | `isConnected` | `presenceState` | 商家端中文语义 | 计入 `onlineActiveCount` |
|---|---|---|---:|---|---|---|
| `redis` | `active` | `>= 1` | `true` | `online` | 在线接待 | **是** |
| `redis` | `active` | `0` | `false` | `away` | 值班中（离线） | 否（计入 `disconnectedActiveCount`） |
| `redis` | `paused` | `>= 1` | `true` | `paused` | 暂离挂起（在线） | 否（计入 `onlinePausedCount`） |
| `redis` | `paused` | `0` | `false` | `offline` | 离线 | 否 |
| `redis` | `offline` | `>= 1` | `true` | `standby` | 工作台在线（未开接待） | 否（计入 `connectedCount`） |
| `redis` | `offline` | `0` | `false` | `offline` | 离线 | 否 |
| `disabled` / `degraded` | 任意 | `null` | `null` | `unknown` | 实时检测不可用（展示值班状态） | `null`（不伪造 0） |

### 2.3 店铺聚合状态、停用店铺权限契约与规范化摘要定义（修复 `R3-P1-04`）

严格对齐既有 `server/src/modules/merchantGovernance/accessPolicy.ts:50-71` 与 `lifecycle.ts:301` 权限契约：
- `shopCanHandleManualCs(status, ownerBanned, ownerRole)` 精确等价于 `merchantCapabilities(status, ownerBanned, ownerRole).includes('orders.existing.write')`（单元测试穷举所有组合断言 100% 一致）：
  - `active`（`role === 'merchant'` 且未封禁）与 `suspended`（店主未封禁且非 `admin`）→ `true`（`suspended` 保留既有订单人工售后真实在线态，新售前入口 `/api/pre-sales/entry` 仍由 `isOperatingMerchant` 返回 `{ available: false, reason: 'merchant_unavailable' }`）。
  - 店主被封禁、`role === 'admin'`、`pending`/`rejected` 或无 `orders.existing.write` 的只读店铺 → `false`（强制聚合为 `shopStatus = 'human_offline'`、`onlineActiveCount = presenceMode === 'redis' ? 0 : null`）。
- 当 `shopCanHandleManualCs === true` 且 `presenceMode === 'redis'`：
  - `onlineActiveCount >= 1` → **`human_online`**
  - `onlineActiveCount === 0 && (onlinePausedCount >= 1 || disconnectedActiveCount >= 1)` → **`human_away`**
  - 其余 → **`human_offline`**
- **规范化商家摘要定义（`buildCanonicalMerchantDigest`，恢复并固化）**：
  - 组成字段：`${canHandleManualCs ? 1 : 0}:${shopStatus};` + 将全店有效成员严格按 **`userId ASC`** 排序后以 `,` 连接，每名成员序列化为 `${userId}:${dutyTenureKey}:${role}:${dutyStatus}:${presenceState}`（使用 `;` 分隔确保 `merchantDigest` 内部永不含 `|`，与外层 `digestKey = "${seq}|${merchantDigest}|${buyerShopStatus}"` 的 Lua 解析契约严格隔离）。
  - **显式排除非边沿字段**：`activeLeaseCount`（单人 `1 <-> 2` 端切换不改变 `presenceState`，不产生多余推送）、`asOf`、`leaseExpiresAt`、`visibility`（`visible <-> hidden`）、`email`、`nickname`、`username`。
  - 保证：成员增删、离任复聘（`dutyTenureKey` 变化）、角色变更、PG 值班变更、成员 `0 <-> >=1` 联网边沿、店铺可服务能力/粗粒度状态变化均精确体现，而无意义高频抖动 100% 过滤。
- 红线核对：买家端仅在 `presenceMode === 'redis' && status !== 'unknown'` 时渲染人工状态徽章；仅在 `status === 'human_away' || status === 'human_offline'`（明确排除 `unknown`）且 `aiEnabled === true` 时附加「AI 助手可先协助」，AI 永不假装真人。

---

## 3. 单槽原子 Redis 键空间、`seq + dirty + digest` 可恢复状态机与 Lua 规约

### 3.1 配置项、分层容量边界与严格 `429 Retry-After` 退避（修复 `R3-P1-03`）

| 环境变量 | 类型与范围 | 默认值 | 说明 |
|---|---|---|---|
| `CS_PRESENCE_LEASE_TTL_MS` | 严格正整数 `[15000, 300000]` | `120000` | 单端心跳租约 TTL（120s，2.67× 可见 / 2× 隐藏容错） |
| `CS_PRESENCE_HEARTBEAT_INTERVAL_MS` | 严格正整数 `[5000, 120000]` | `45000` | 前端可见标签页心跳间隔（45s；隐藏标签页降频至 `min(60000, floor(ttl / 2))`） |
| `CS_PRESENCE_SWEEP_INTERVAL_MS` | 严格正整数 `[5000, 120000]` | `15000` | `CronLease` 过期租约与 `dirtyKey` 重试/尾沿扫描周期（15s） |
| `CS_PRESENCE_MAX_LEASES_PER_MEMBER` | 严格正整数 `[1, 32]` | `8` | 单成员同店 Redis 并发租约防滥用上限（覆盖多设备、多标签页、F5 重叠等瞬态，不等同于同出口可见标签页并发保障） |
| `CS_PRESENCE_MERCHANT_SYNC_COOLDOWN_MS` | 严格非负整数 `[0, 60000]` | `5000` | 纯在线状态变更的商家 `cs.sync` 尾沿节流窗口（`0` 表示禁用冷却，不写冷却键） |

- Zod `superRefine` 硬校验：`CS_PRESENCE_HEARTBEAT_INTERVAL_MS * 2 <= CS_PRESENCE_LEASE_TTL_MS`，不合法启动即失败。
- **诚实分层容量与请求预算核算（明确区分四层，不提高全局限流、不削弱 P1 撤权即时性）**：
  1. **Redis 租约容量上限**：`CS_PRESENCE_MAX_LEASES_PER_MEMBER = 8` 仅约束单成员同店在 Redis 中最多保活 8 条租约（插入前预淘汰最早过期旧端，防多端/刷页/异常断线膨胀）。
  2. **既有 SSE 单用户并发上限**：`NOTIFICATION_REALTIME_MAX_CONNECTIONS_PER_USER = 5`（`server/src/config/index.ts:554`），同一用户超过 5 条并发连接时第 6+ 端 SSE 返 `429` 并回退至既有 `useCsDegradedPolling`（10s 轮询）。
  3. **既有应用请求基线（不含 P2）**：单个可见登录工作台标签页 15 分钟既有开销约 **`39–54` req/15m**——含 `NotificationRealtimeBridge.tsx:137-147` 可见期每 30s 调用 `loadRegistry()`（`15–30` req/15m，缓存按页隔离）+ 3 次 5 分钟 `all.visible` 校准（`useNavBadgeSync` 4 个接口 + `MerchantSupportPage` 4 个接口 = `24` req/15m）。隐藏标签页暂停 `registry` 30s 定时、暂停 `all.visible` 与降级轮询，基线趋近 `0`。
  4. **P2 增量预算与合并策略**：
     - 心跳响应直接承载 `shopPresence`：工作台初次挂载、`all.visible`、回前台与值班变更均直接发 `POST /presence/heartbeat` 并重置 45s 计时器（**零额外 `GET /presence`**）；
     - 仅收到 `cs.merchant` SSE 推送且距上次心跳响应 `>= 2s`（且无在途请求）时发 `GET /presence`（服务端默认 5s 尾沿冷却限频）；
     - SSE 降级期间**绝不新增 10s `/presence` 轮询**，保持仅 45s 心跳自带最新 `shopPresence`；
     - P2 单端稳态增量：**可见端 `+20–21` req/15m**（45s 一次，计入每 5 分钟 `all.visible` 校准重置计时器后上界达 21 次）、**隐藏端 `+15` req/15m**（60s 一次）。
  5. **可验证支持范围（按单出口合计估算，修复 `R4-P2-01`）**：
     - 单个健康可见工作台端上界约 **`75` req/15m**（`54` 既有基线上界 + `21` 心跳上界），单个隐藏工作台端约 **`15` req/15m**；令同出口可见端数为 `V`、隐藏端数为 `H`，稳态总请求上界近似 **`75 × V + 15 × H`**（单用户健康 SSE 并发受 `V + H <= 5` 约束）。
     - **默认配置（`API_RATE_LIMIT_MAX=300` / 15m、`MAX_CONNECTIONS_PER_USER=5`）**：按 `75 × V + 15 × H <= 300` 估算，例如可留足业务余量地支持 **至多 `3` 个同时可见端 + 至多 `2` 个隐藏端**（`3 × 75 + 2 × 15 = 255 <= 300`，留 45 次交互余量）；或 **`4` 个同时可见端 + `0` 个隐藏端**（`4 × 75 = 300`，已达限流上界、无并发交互余量）。不作「4 可见加隐藏端严格低于 300」或默认 8 端保证。
     - **生产推荐配置（`API_RATE_LIMIT_MAX=1500` / 15m、`MAX_CONNECTIONS_PER_USER=5`）**：按 `75 × V + 15 × H <= 1500` 估算，如同 NAT 下 5 名客服各开 `2` 个可见端（`10 × 75 = 750`，占 50%）或各开 `3` 个可见端（`15 × 75 = 1,125`，占 75%，每人仍 `<= 5` 条 SSE）。
     - **显式边界说明**：若业务要求在默认 `API_RATE_LIMIT_MAX=300` 下同时运行 8 个可见工作台端，受限于既有 30s `registry` 轮询、每用户 5 条 SSE 上限及降级 10s 轮询，需由 Owner 另立「既有前端轮询与限流治理」独立任务决策，不属于 P2 范畴。
  6. **严格 `429 Retry-After` 退避与恢复（修复 `R3-P1-03` 提前重试缺陷）**：
     - 收到 `429` 时解析响应头 `Retry-After`（支持秒数与 HTTP-date）：
       - 若存在有效 `Retry-After`（`retryAfterMs > 0`），设置 `backoffUntilMs = Date.now() + Math.max(heartbeatIntervalMs, retryAfterMs)`——**绝不向下夹短至 `2 * leaseTtlMs`**（例如服务端要求 600s 则严格等待 600s！）；
       - 仅当无有效 `Retry-After` 头时，采用指数退避 `Math.min(leaseTtlMs * 2, heartbeatIntervalMs * 2 ** attempt)` 设置 `backoffUntilMs`。
     - **退避窗内严格禁发**：只要 `Date.now() < backoffUntilMs`，**定时器、`visibilitychange -> visible`、`all.visible`、`cs.merchant` 触发的 `/presence` 刷新一律跳过，绝不提前发起请求**（仅当会话/店铺/任职期切换时清理旧作用域退避状态）。退避窗到期后发起单次恢复心跳，收到 `200` 自动清零退避计数并恢复 45s/60s 节拍。

### 3.2 单槽统一 hash-tag 键空间（`H = ${config.cacheKeyPrefix}:{cs:presence:v1}`）

全部操作 100% 经 `RedisLike.eval` 执行（零 `RedisLike` 扩宽），单机与 Redis Cluster 同槽原子：

| 逻辑键 | Redis Key | 数据结构与内容 | TTL 策略（均为 Lua ARGV 参数，便于短 TTL 真实 Redis 实测） |
|---|---|---|---|
| 成员租约集合 | `H:m:${merchantId}:u:${userId}:leases` | `ZSET`：`member = "${sidScope}:${leaseId}"`，`score = expiresAtMs` | `leaseKeyTtlMs = max(ttlMs + 300000, 420000)`（**到期后至少 300s 宽限期 >> 105s 崩溃接管窗，修复 `R4-P1-01`**） |
| 成员租约元数据 | `H:m:${merchantId}:u:${userId}:meta` | `HASH`：`field = "${sidScope}:${leaseId}"`，`value = "${tenureKey}\|${staffIdNum}\|${sidScope}\|${visibility}\|${writeToken}"`（5 段，含每次心跳唯一 `writeToken`，零 PII） | `leaseKeyTtlMs = max(ttlMs + 300000, 420000)` |
| 成员单调任职期地板 | `H:m:${merchantId}:u:${userId}:tenure_floor` | `STRING` 非负整数 `minStaffId`（店主 `0`；离任 `max(floor, revokedStaffId + 1)`；复聘 `max(floor, newStaffId)`） | `floorTtlMs = max(ttlMs * 20, 86400000)`（24h） |
| 店铺活跃用户索引 | `H:m:${merchantId}:users` | `ZSET`：`member = String(userId)`，`score = maxExpiresAtMs` | `leaseKeyTtlMs = max(ttlMs + 300000, 420000)`（同宽限期） |
| 店铺单调序列号 | `H:m:${merchantId}:seq` | `STRING` 正整数计数器（**始终通过 `INCR` 创建且立即 `PEXPIRE`，绝不对缺失键只调用 `PEXPIRE`**） | `seqTtlMs = max(digestTtlMs * 2, 86400000)`（默认 24h，严守 `>= 2 * digestTtlMs`） |
| **可恢复待聚合标记** | `H:m:${merchantId}:dirty` | `STRING`：`"${dirtySeq}\|${dueAtMs}\|${forceFullMerchantNotify}\|${coldOriginHint}\|${originCreatedAtMs}"`（`coldOriginHint` 原子保存无 PII 单事件提示；`originCreatedAtMs` 记录首次建脏的不可变 Redis `TIME` 毫秒戳，绝不被重试或冷却覆盖，修复 `R6-P1-01`） | `dirtyTtlMs = max(ttlMs * 5, 600000)`（**10 分钟 >> 105s 崩溃接管窗口**） |
| 店铺已发布聚合摘要 | `H:m:${merchantId}:digest` | `STRING`：`"${seq}\|${merchantDigest}\|${buyerShopStatus}"`（**仅收敛流程写入，被动 GET 绝不写；活跃租约续租/释放/过期清理/重试仅续期已有 TTL 而不改值**） | `digestTtlMs = max(ttlMs * 5, 600000)`（默认 10 分钟，活跃期间随心跳持续续期，严守 `< seqTtlMs`） |
| 商家在线推送冷却 | `H:m:${merchantId}:msync_cd` | `STRING`：`expiresAtMs`（**仅 `cooldownMs > 0` 时写入，杜绝 `PX 0` 错误**） | `cooldownMs` |
| 已撤销会话短墓碑 | `H:revoked_sid:${sidScope}` | `STRING`：`1`（按精确 `sid` 写入） | `max(ttlMs, 120000)` |
| 全局待扫描店铺索引 | `H:active_shops` | `ZSET`：`member = String(merchantId)`，`score = min(earliestUserExpiryMs, dirtyDueAtMs)` | 空店且无 `dirty` 且非过期孤儿时才 `ZREM` |
| 用户所在店铺反向索引 | `H:u:${userId}:shops` | `SET`：`member = String(merchantId)`（**`nextCount > 0` 必先 `SADD` 再 `PEXPIRE`，修复 `R4-P1-03`**） | `userShopsTtlMs = max(leaseKeyTtlMs + 120000, 540000)` |

### 3.3 统一可恢复状态机与原子 Lua 规约（修复 `R3-P1-01/02/04`、`R3-P2-01/02`）

所有脚本首行读取 Redis 服务端毫秒时钟：`local t = redis.call('TIME'); local nowMs = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)`。

#### 公共同槽 Lua 辅助函数
1. **`refreshExistingDigestAndSeqTtl(digestKey, seqKey, digestTtlMs, seqTtlMs)`（修复 `R3-P1-01`）**：
   - `if redis.call('EXISTS', digestKey) == 1 then redis.call('PEXPIRE', digestKey, digestTtlMs) end`
   - `if redis.call('EXISTS', seqKey) == 1 then redis.call('PEXPIRE', seqKey, seqTtlMs) end`
   - **严格约束**：只续期已经存在的键，**绝不创建 `digestKey`、绝不改写其值、绝不触碰或消费 `dirtyKey`**，确保 `seq` 生命周期始终长于 `digest`。
2. **`syncShopActiveIndex(shopUsersKey, dirtyKey, activeShopsKey, merchantId)`**：
   - 查 `shopUsersKey` 最早到期用户：`ZRANGE shopUsersKey 0 0 WITHSCORES` → `usersMin`（若非空）。
   - 查 `dirtyKey`：解析 `dirtyDueAtMs`（若存在）。
   - 若 `usersMin` 与 `dirtyDueAtMs` 均不存在：`ZREM activeShopsKey merchantId`；否则取二者最小值 `targetScore = min(usersMin, dirtyDueAtMs)` 执行 `ZADD activeShopsKey targetScore merchantId`。
3. **`recomputeMemberIndex(leasesKey, metaKey, shopUsersKey, userShopsKey, merchantId, userId, nowMs, leaseKeyTtlMs, userShopsTtlMs)`（修复 `R3-P2-02` & `R4-P1-03`）**：
   - 先按 `ZRANGEBYSCORE leasesKey -inf nowMs` 清理本成员已过期租约及对应 `metaKey` 字段。
   - 查剩余数量 `nextCount = ZCARD leasesKey`：
     - 若 `nextCount == 0`：`DEL leasesKey metaKey`、`ZREM shopUsersKey userId`、`SREM userShopsKey merchantId`。
     - 若 `nextCount > 0`：
       1. 执行 `ZREVRANGE leasesKey 0 0 WITHSCORES` 取**当前剩余租约的最大到期时间 `maxExpiry`**，执行 `ZADD shopUsersKey maxExpiry userId`（部分释放或单端撤销更晚到期租约后，立即回退 `shopUsersKey[userId]` 至剩余有效租约最大到期时间）；
       2. **原子创建并维护用户反向索引（`R4-P1-03`）**：先执行 **`SADD userShopsKey merchantId`**，再执行 **`PEXPIRE userShopsKey userShopsTtlMs`**（确保全新用户首次心跳必建反向索引集合）；
       3. 刷新 `leasesKey`/`metaKey`/`shopUsersKey` 的 TTL 为 `leaseKeyTtlMs`。
   - 外层单成员脚本（`HEARTBEAT`/`RELEASE`/`CLEAR`）随后调用 `syncShopActiveIndex(shopUsersKey, dirtyKey, activeShopsKey, merchantId)` 同步回退 `active_shops`；多成员脚本（`READ_AND_PRUNE`）在循环结束后、完成 `overdueOrphan` 判定之后再统一调用 `syncShopActiveIndex`（**绝不在循环内提前删除 `active_shops` 导致漏判过期孤儿**！）。
4. **`markDirty(seqKey, dirtyKey, digestKey, activeShopsKey, shopUsersKey, merchantId, nowMs, dueAtMs, newForceFull, newColdOriginHint, seqTtlMs, dirtyTtlMs, digestTtlMs)`（修复 `R3-P1-01/02`、`R4-P1-02`、`R5-P2-01` & `R6-P1-01`）**：
   - `local newSeq = redis.call('INCR', seqKey)`；`redis.call('PEXPIRE', seqKey, seqTtlMs)`。
   - `if redis.call('EXISTS', digestKey) == 1 then redis.call('PEXPIRE', digestKey, digestTtlMs) end`（防止 `digestKey` 在崩溃接管或重试窗口内过期）。
   - 读取 `oldDirtyRaw = redis.call('GET', dirtyKey)`（若存在则解析出原不可变 `oldOriginCreatedAtMs`）：
     - **防并发吞事件规则**：`local mergedForceFull = (oldDirtyRaw ~= false or newForceFull == 1) and 1 or 0`；
     - **冷店原子单事件提示 / 重叠多边沿升级**：`local mergedColdHint = (oldDirtyRaw ~= false or newColdOriginHint == '' or newColdOriginHint == 'MULTI') and 'MULTI' or newColdOriginHint`；
     - **不可变事件创建时间（`R6-P1-01`）**：`local originCreatedAtMs = (oldDirtyRaw ~= false and oldOriginCreatedAtMs > 0) and oldOriginCreatedAtMs or nowMs`（绝不被后续重叠、重试或冷却覆盖！）。
   - `redis.call('SET', dirtyKey, newSeq .. '|' .. dueAtMs .. '|' .. mergedForceFull .. '|' .. mergedColdHint .. '|' .. originCreatedAtMs, 'PX', dirtyTtlMs)`。
   - 调用 `syncShopActiveIndex(shopUsersKey, dirtyKey, activeShopsKey, merchantId)`。
   - 返回 `newSeq`。

#### 全部 10 条原子 Lua 脚本规约

1. **`READ_SHOP_SEQ_LUA`（修复 `R3-P2-01` & `R3-P1-04` Step 1）**：
   - 供 `reconcileAndPublishShopPresence` Step 1 调用：`local v = redis.call('GET', seqKey)`；若 `v == false` 则原子执行 `local s = redis.call('INCR', seqKey); redis.call('PEXPIRE', seqKey, seqTtlMs); return s`；否则返回 `tonumber(v)`。保证收敛起点 `seqBefore >= 1` 且 `seqKey` 必有 TTL，冷店首次提交零自造 `STALE`。

2. **`HEARTBEAT_LEASE_LUA`（修复 `R3-P1-01`）**：
   - 步骤 1：`sidScope ~= 'legacy' && EXISTS revokedSidKey == 1` → 返回 `['SESSION_REVOKED']`。
   - 步骤 2：`staffIdNum > 0 && staffIdNum < floor` → 返回 `['STALE_TENURE']`；`staffIdNum > floor` 推进 `tenureFloorKey`（TTL `floorTtlMs`）。
   - 步骤 3：清理本成员过期租约与严格更旧任职期租约（`embeddedStaffId < staffIdNum`），按时间清理 `shopUsersKey` 中已过期的其他用户（`score <= nowMs`，计 `prunedOther`）。
   - 步骤 4：**插入前预淘汰**：若 `ZSCORE leasesKey compositeId == false`，先 `while ZCARD leasesKey >= maxLeases` 弹出 `ZPOPMIN` + `HDEL metaKey`，再写入 `ZADD leasesKey (nowMs + ttlMs) compositeId` + `HSET metaKey compositeId "${tenureKey}|${staffIdNum}|${sidScope}|${visibility}|${writeToken}"`（每心跳独立 `writeToken` 供异常补偿精确 CAS 校验）。
   - 步骤 5：调用 `recomputeMemberIndex(...)` + `syncShopActiveIndex(...)`；调用 `refreshExistingDigestAndSeqTtl(digestKey, seqKey, digestTtlMs, seqTtlMs)`（**稳态续租持续刷新既有 `digestKey`/`seqKey` 有效期，绝不改写摘要或消费 `dirtyKey`**！）。
   - 步骤 6：若 `prevCount == 0 || prunedTenure > 0 || prunedOther > 0`，调用 `markDirty(..., nowMs, 1, (prevCount == 0 and prunedOther == 0) and ('LO:' .. userId) or 'MULTI')`（将 `LO:${userId}` 原子写入 `dirtyKey`，即使正常扫描器抢先收敛亦不丢失前态！）；否则仅读取现存 `seq`。返回 `['OK', nowMs, prevCount, nextCount, nowMs + ttlMs, seq, isEdge ? 1 : 0]`。

3. **`RELEASE_LEASE_LUA`（修复 `R3-P1-01` & `R3-P2-02` + 写入版本 CAS 补偿）**：
   - 必填 `expectedTenureKey`，可选 `expectedWriteToken`（普通 `POST /presence/release` 传空串不校验写入版本；心跳复核失败/异常的精准补偿回滚传入当次心跳的 `writeToken`）；复合键 `compositeId = sidScope .. ':' .. leaseId`。
   - 先捕获 `initialActiveScore` 与 `hadEntryBefore` 再清理 `expiredSelf`；若 `metaKey[compositeId]` 存在且 `tenureKey ~= expectedTenureKey` 返回 `['MISMATCH', ...]`，若 `expectedWriteToken ~= ''` 且第 5 段 `writeToken ~= expectedWriteToken` 返回 `['TOKEN_MISMATCH', ...]`（均不删除较新心跳已成功续期的租约；HTTP 层普通释放幂等返 `200 { ok: true, presenceMode: 'redis', released: false }`）。
   - 删除 `compositeId`（及对应 `metaKey`），按时间清理 `shopUsersKey` 已过期其他用户（计 `prunedOther`），统一调用 `recomputeMemberIndex(...)` + `syncShopActiveIndex(...)`（**部分释放后立即重算剩余租约的 `maxExpiry` 并同步回退 `active_shops`**）与 `refreshExistingDigestAndSeqTtl(...)`。
   - 若 `(prevCount > 0 && nextCount == 0) || prunedOther > 0`，调用 `markDirty(..., nowMs, 1, (prevCount > 0 and nextCount == 0 and prunedOther == 0) and ('LF:' .. userId) or 'MULTI')`（即使 `shopUsersKey` 已空，`dirtyKey` 仍将本店保留在 `active_shops` 直到摘要提交成功）。

4. **`REVOKE_SESSIONS_AND_LIST_SHOPS_LUA`（新增，修复 `R4-P1-03` 精确撤销零竞态顺序）**：
   - 供 `clearPresenceForRevokedSessions(userId, revokedSessionIds)` 第一步调用，在**同一条原子 Lua** 内顺序执行：
     1. 为每个 `sid ~= 'legacy'` 写入 `SET H:revoked_sid:${sid} 1 PX max(ttlMs, 120000)`（**先写墓碑**，确保任何并发在途 `HEARTBEAT_LEASE_LUA` 若晚于本脚本执行必命中 `SESSION_REVOKED`，若早于本脚本执行则必已 `SADD userShopsKey`！）；
     2. 执行 `SMEMBERS userShopsKey` 返回该用户当前存在租约的全部 `merchantId[]`（零漏店窗口！）。
   - 随后外层对 `union(shopsFromReverseIndex, knownAffectedMerchantIds)` 逐店调用 `CLEAR_TENURE_OR_SESSIONS_LUA(mode='sessions', ...)` 并对发生离线的店铺触发 `reconcileAndPublishShopPresence`。

5. **`CLEAR_TENURE_OR_SESSIONS_LUA`（零盲目 `all_user` + `R3-P1-02` + `R3-P2-02`）**：
   - 仅支持 3 种精确模式，全部通过 `recomputeMemberIndex` + `syncShopActiveIndex`（含 `SADD`/`PEXPIRE` 维护反向索引与重算 `maxExpiry`/`active_shops`），返回 `['OK', prevCount, nextCount, originSeq, anyTransitioned]`：
     - `mode = 'revoke_tenure'`（`revokedTenureKey`, `revokedStaffIdNum`, `prevDutyStatus`, `newForceFull`）：推进 `tenureFloor = max(floor, revokedStaffIdNum + 1)`，仅删 `tenureKey == revokedTenureKey || embeddedStaffId <= revokedStaffIdNum` 的租约，无条件调用 `markDirty(..., nowMs, newForceFull, prunedOther == 0 and ('MR:' .. revokedStaffIdNum .. ':' .. prevDutyStatus .. ':' .. (prevCount > 0 and 1 or 0)) or 'MULTI')` 并返回 `prevCount` 与 `originSeq`。
     - `mode = 'rehire_floor'`（`newStaffIdNum`）：推进 `tenureFloor = max(floor, newStaffIdNum)`，仅删 `< newStaffIdNum` 的旧租约，调用 `markDirty(..., nowMs, 1, prunedOther == 0 and ('MA:' .. userId) or 'MULTI')` 并返回 `originSeq`。
     - `mode = 'sessions'`（精确 `revokedSessionIds[]`，`createBan` 首次执行附 `'legacy'`）：幂等确保非 `'legacy'` `sid` 的 `revoked_sid` 墓碑存在；仅删 `sidScope` 命中列表的租约（绝不误删提交后新登录 `sid`！），调用 `recomputeMemberIndex` + `syncShopActiveIndex`（若同一用户另有未撤销会话的更早过期租约，立即回退 `shopUsersKey` 与 `active_shops`！）；若本成员转离线（`prevCount > 0 && nextCount == 0`）或清理他端过期则调用 `markDirty(..., nowMs, 1, (prevCount > 0 and nextCount == 0 and prunedOther == 0) and ('LF:' .. userId) or 'MULTI')`。

6. **`MARK_SHOP_DIRTY_LUA`（修复 `R3-P1-01/02` & `R5-P2-01`）**：
   - 接收 `newForceFull`（调用方若将传非空 `alreadyNotifiedMerchantUserIds` 则传 `0`，其余传 `1`）与 `newColdOriginHint`（`PUT /duty-status` 传 `DC:${userId}:${prevDutyStatus}`；封禁/解封/店铺生命周期治理传 `MULTI`；若已有未收敛 `dirtyKey`，`markDirty` 自动升级为 `forceFull = 1` 且 `coldOriginHint = 'MULTI'`），原子调用 `markDirty` 并返回 `originSeq`。

7. **`READ_AND_PRUNE_SHOP_LEASES_LUA`（修复 `R3-P1-04`、`R3-P2-02` & `R4-P1-01` 接管窗孤儿保护）**：
   - 接收 `mode`（`'reconcile'` 传 `expectedSeq >= 1`；`'passive_read'` 传 `expectedSeq = -1`）。
   - **入口首步捕获**：`local initialActiveScore = redis.call('ZSCORE', activeShopsKey, merchantId)`（在任何成员循环之前捕获，严禁在循环内提前 `ZREM activeShopsKey`）。
   - **`'reconcile'` 模式**：
     - 校验 `liveSeq = tonumber(GET seqKey or '0')`；若 `liveSeq ~= expectedSeq`，立即返回 `['SEQ_CONFLICT', liveSeq]`（零副作用）。
     - 逐成员校验 `expectedStaffId > 0 && expectedStaffId < floor` → 若落后则立即返回 `['SEQ_CONFLICT', liveSeq]`（零副作用）。
     - 清理所有过期租约、严格更旧任职期租约（`embeddedStaffId < expectedStaffId`）、以及 `shopUsersKey` 中**不在 PG 有效成员集合或已过期**的条目（因已强校验 `liveSeq == expectedSeq`，绝不会误删新加入成员！），并对每位成员调用 `recomputeMemberIndex`（不提前动 `active_shops`）；记录所有本次从 `> 0` 归零的 `prunedOfflineUserIds`。
   - **`'passive_read'` 模式（严格禁止依赖成员集的破坏性清理！）**：
     - 仅对传入 PG 成员列表中的成员：若 `expectedStaffId > 0 && expectedStaffId < floor`，**不删该成员新租约**且在返回数组中标记 `-1`（指示上层 PG 快照落后可重读或保守按 0）；否则仅清理 Redis 时间已过期租约（`score <= nowMs`）并调用 `recomputeMemberIndex`（**绝不删除不在当前 PG 快照中的未过期 `shopUsersKey` 新成员，也不提前动 `active_shops`**！）。
     - 对 `shopUsersKey` 全局：仅按 Redis 时间清理 `ZRANGEBYSCORE shopUsersKey -inf nowMs`（100% 由 Redis 时间决定，绝不误删新入职成员！）。
   - **两种模式共用收尾（含 `R4-P1-01` 过期孤儿保护！）**：
     - 基于入口捕获的 `initialActiveScore` 检查过期孤儿：
       `local overdueOrphan = (initialActiveScore ~= false and tonumber(initialActiveScore) <= nowMs and redis.call('ZCARD', shopUsersKey) == 0 and redis.call('EXISTS', dirtyKey) == 0)`
     - **若 `anyOfflinePruned > 0 or overdueOrphan`**（即便扫描器宕机超过宽限期导致底层 `leases`/`users` 已被 Redis 自动清除，`active_shops` 中已到期的待扫描记录也**绝不被被动读删除**，而是立即原子升级为 `dirtyKey`！）：
       - 调用 `markDirty(..., nowMs, 1, (not overdueOrphan and prunedOfflineCsv ~= '') and ('LP:' .. prunedOfflineCsv) or 'MULTI')`（刷新既有 `digestKey` TTL、递增 `seq`、置 `dirtyKey`、将本店以 `nowMs` 留在 `active_shops` 直到摘要收敛成功！），并返回更新后的 `liveSeq` 与 `needsReconcile = 1`（被动读据此异步触发 `reconcileAndPublishShopPresence`，崩溃接管扫描器亦必命中）。
     - 若 `anyOfflinePruned == 0 and not overdueOrphan`：此时才统一调用 `syncShopActiveIndex`，绝不对缺失 `seqKey` 调 `PEXPIRE`，绝不延长离线冷店 `digestKey` TTL。
   - 收尾额外读取当前 `hasDigest = redis.call('EXISTS', digestKey)` 与 `liveDirtyRaw = redis.call('GET', dirtyKey) or ''`，返回 `['OK', nowMs, liveSeq, needsReconcile, overdueOrphan ? 1 : 0, hasDigest, liveDirtyRaw, count_1, ..., count_N]`（使任何收敛执行者——含抢先运行的正常扫描器——均能直接读取原子保存的 `coldOriginHint`！）。

8. **`COMMIT_SHOP_DIGEST_LUA`（修复 `R3-P1-01/02`、`R3-P2-01`、`R4-P1-02`、`R5-P1-01/P2-01` & `R6-P1-01`）**：
   - 仅 `reconcileAndPublishShopPresence` Step 4 调用（被动 `GET` 绝不调用）。
   - 入参：`commitSeq (>= 1)`, `merchantDigest`, `buyerShopStatus`, `fallbackPrevBuyerStatus ('' | 'human_online' | 'human_away' | 'human_offline')`, `coldProofMaxAgeMs (默认 30000)`, `hasOriginSeq (0|1)`, `originSeq`, `hasMerchantDeduction (0|1)`, `remainingRecipientCount`, `totalMerchantRecipientCount`, `cooldownMs (>= 0)`, `digestTtlMs (> 0)`, `seqTtlMs (>= digestTtlMs)`, `dirtyTtlMs (> 0)`。
   - 首步校验：`liveSeq = tonumber(GET seqKey or '0')`；若 `liveSeq == 0 or liveSeq ~= commitSeq`，直接返回 `['STALE', liveSeq, 0, 0]`（零写入，绝不自造无 TTL `INCR`！）。
   - 解析 `dirtyRaw = GET dirtyKey` 得 `(dirtySeq, dirtyDueAtMs, dirtyForceFull, coldOriginHint, originCreatedAtMs)`；解析 `oldDigest = GET digestKey` 得 `(storedSeq, storedMerchantDigest, storedBuyerStatus)`。
   - **边沿判定（统一闭环冷店单事件、同成员连续写、扫描器抢占与 105s 接管窗口，修复 `R6-P1-01`）**：
     - 令 `singleOriginMatch = (hasOriginSeq == 1 and commitSeq == originSeq and liveSeq == originSeq)`（用于商家收件人扣减校验）。
     - 若 `oldDigest ~= false`（常规温态，含长期在线期间随心跳持续续期的摘要）：
       - `merchantChanged = (storedMerchantDigest ~= merchantDigest)`
       - `buyerChanged = (storedBuyerStatus ~= buyerShopStatus)`（忽略 `fallbackPrevBuyerStatus`）
     - 若 `oldDigest == false`（冷启动或长时间离线后摘要自然过期）：
       - 若 `dirtyRaw == false`（无任何待发布边沿）：`merchantChanged = false`、`buyerChanged = false`（仅落盘 `digestKey`，零多余推送）。
       - 若 `dirtyRaw ~= false`：
         - `merchantChanged = true`；
         - 校验不可变事件年龄：`local proofFresh = (originCreatedAtMs > 0 and (nowMs - originCreatedAtMs) >= 0 and (nowMs - originCreatedAtMs) <= coldProofMaxAgeMs)`（纯 Redis `TIME` 差值，杜绝任何跨机时钟漂移，且 `30s <= 60s / 2` 保证 60s PG 并发窗完整覆盖 `[originCreatedAtMs - 30s, nowMs]`，同时 `30s >= 15s` 常规扫描周期保证正常扫描抢占有效！）；
         - 若 `fallbackPrevBuyerStatus ~= '' and dirtySeq == liveSeq and coldOriginHint ~= 'MULTI' and proofFresh`：`buyerChanged = (fallbackPrevBuyerStatus ~= buyerShopStatus)`；
         - 否则（`coldOriginHint == 'MULTI'` 重叠/同成员连续写、事件年龄超 30s 如 90s/105s 崩溃接管、PG 签名变化或 60s 窗内存在并发 PG 变更导致 `fallbackPrevBuyerStatus == ''`）：保守置 `buyerChanged = true`。
   - **代次绑定收件人差集与尾沿节流决策（修复 `R3-P1-02`）**：
     - `local canDeduct = (hasMerchantDeduction == 1 and singleOriginMatch and dirtyForceFull == 0) and 1 or 0`
     - `local needsMerchantNotify = merchantChanged or (dirtyForceFull == 1)`
     - `local effectiveRemaining = (canDeduct == 1) and remainingRecipientCount or totalMerchantRecipientCount`
     - 若 `not needsMerchantNotify` 或 `effectiveRemaining == 0`：
       - `emitMerchant = 0, emitAllMerchant = 0`；
       - `PEXPIRE seqKey seqTtlMs`、`SET digestKey "${liveSeq}|${merchantDigest}|${buyerShopStatus}" PX digestTtlMs`、`DEL dirtyKey`、`syncShopActiveIndex`。
     - 否则（需发送商家 `cs.sync`）：
       - 检查 `cdRaw = (cooldownMs > 0) and GET msyncCdKey or false`：
       - 若 `cdRaw == false`：
         - `emitMerchant = 1`、`emitAllMerchant = (canDeduct == 1) and 0 or 1`；
         - 仅当 `cooldownMs > 0` 时执行 `SET msyncCdKey (nowMs + cooldownMs) PX cooldownMs`（`0` 冷却完全跳过）；
         - `PEXPIRE seqKey seqTtlMs`、`SET digestKey ... PX digestTtlMs`、`DEL dirtyKey`、`syncShopActiveIndex`。
       - 若 `cdRaw ~= false`（冷却中，延后到尾沿补发）：
         - `emitMerchant = 0, emitAllMerchant = 0`；
         - `PEXPIRE seqKey seqTtlMs`、`SET digestKey ... PX digestTtlMs`；
         - `local keptCreatedAt = (originCreatedAtMs > 0) and originCreatedAtMs or nowMs`（绝不覆盖原始事件时间！）；
         - `SET dirtyKey "${liveSeq}|${cdExpiresAtMs}|1|MULTI|${keptCreatedAt}" PX dirtyTtlMs`（`dirtyForceFull = 1`、10 分钟 TTL），调用 `syncShopActiveIndex`。
   - 返回 `['OK', emitMerchant, buyerChanged and 1 or 0, emitAllMerchant]`。

9. **`SWEEP_DUE_SHOPS_LUA`**：
   - 基于 Redis 服务端 `TIME` 查询 `ZRANGEBYSCORE activeShopsKey -inf nowMs LIMIT 0 batchLimit`（`score ASC` 最老优先），并同步返回 `ZCARD activeShopsKey` 与最早逾期毫秒数（供 `monexus_cs_presence_active_shops` 与 `monexus_cs_presence_sweep_oldest_overdue_seconds` 指标）。

10. **`DEFER_FAILED_SHOP_LUA`**：
    - 当扫描器或收敛重试耗尽发生异常时，刷新 `refreshExistingDigestAndSeqTtl`（防止重试前摘要过期）、解析现有 `dirtyKey` 保留原始 `originCreatedAtMs`（若无则取 `nowMs`，绝不被重试覆盖！）、写入 `dirtyKey = "${liveSeq}|${nowMs + 5000}|1|MULTI|${keptCreatedAt}"`（10 分钟 TTL，强制后续全员与保守买家收敛）并将 `activeShopsKey[merchantId]` 统一置为 `nowMs + 5000`（即使 `users` 已空或 `usersMin <= nowMs` 也防丢重试与防饥饿）。

### 3.4 四步可恢复收敛协议与冷店 PG 一致性证据（修复 `R5-P1-01/P2-01` & `R6-P1-01`）

`server/src/lib/csPresenceSync.ts` 提供零 Redis I/O 的 PG 基线辅助函数 `computeShopPgStateSignature(tx, merchantId)`（在变更事务内写入后、提交前采集：`canHandleManualCs`、`Merchant.lifecycleVersion` 及全店在职成员按 `userId ASC` 排 `${userId}:${dutyTenureKey}:${role}:${dutyStatus}:${dutyVersion}`）。

此外，在 `csDutyState.ts:updateMemberDutyStatus` 事务覆盖旧值班行**之前**，以 PG `dbNow`（`SELECT NOW()`）采集该成员旧行的 `prevVersion` 与 `prevStatusUpdatedAt`：若 `prevVersion > 0 && prevStatusUpdatedAt !== null && (dbNow.getTime() - prevStatusUpdatedAt.getTime()) < COLD_PG_CONCURRENCY_WINDOW_MS (60_000ms)`（同一成员刚发生过值班写入，如 `active -> paused -> offline` 连续切换），事务提交后向 `MARK_SHOP_DIRTY_LUA` 传入 `coldOriginHint = 'MULTI'`（而非 `DC:${uid}:${prevDuty}`），彻底杜绝同成员连续写入且 Redis 回调逆序时仅凭最新签名排除自身历史变更导致的漏推（而孤立 `paused -> offline` 因旧记录已超过 60s 仍精确传入 `DC:${uid}:paused`，保持零误推）。

`reconcileAndPublishShopPresence(merchantId, opts)` 严格按四步执行（最多重试 `MAX_RECONCILE_ATTEMPTS = 3` 次），支持可选 `opts.originSeq`、`opts.alreadyNotifiedMerchantUserIds` 与 `opts.expectedPgSignature`：
1. **Step 1（取起点代次）**：调用 `READ_SHOP_SEQ_LUA` 获取 `seqBefore >= 1`。
2. **Step 2（读 PG 快照与 `dbNow`）**：无锁单次查询数据库当前时间 `dbNow`（`SELECT NOW()`，禁用宿主机本地时钟）、店铺状态/`lifecycleVersion`、店主封禁/角色及全店在职成员 + `MerchantCsDutyState`（含 `dutyStatus`、`version`、`statusUpdatedAt`），计算 `livePgSignature`。
3. **Step 3（代次校验清理、计数与冷店完整证据核验）**：调用 `READ_AND_PRUNE_SHOP_LEASES_LUA(mode='reconcile', expectedSeq=seqBefore, members)`；若返 `SEQ_CONFLICT`，进入下一次循环（重试自 Step 1 起，自动放弃商家收件人扣减）；否则获得 `(redisNowMs, liveSeq, needsReconcile, overdueOrphan, hasDigest, liveDirtyRaw, counts[])`，计算 `canHandleManualCs`、各成员 `presenceState`、`shopStatus` 与 `buildCanonicalMerchantDigest(...)`。
   - **冷店 `fallbackPrevBuyerStatus` 精确推导与完整一致守卫（仅当 `hasDigest === 0 && liveDirtyRaw !== ''` 时执行，温态 0 额外查询！）**：
     - 解析 `liveDirtyRaw` 得 `(dirtySeq, _, _, coldOriginHint, originCreatedAtMs)`。仅当同时满足全部 **4 项证据** 时，才按 `coldOriginHint` 反推单步前态 `fallbackPrevBuyerStatus`：
       1. **Redis 单边沿证据**：`dirtySeq === liveSeq && coldOriginHint !== 'MULTI'`（包含同成员 60s 内连续写入已在写脏时原子升级为 `'MULTI'`）；
       2. **冷态单事件证据有效期（修复 `R6-P1-01` 时序 B）**：纯 Redis `TIME` 校验 `originCreatedAtMs > 0 && (redisNowMs - originCreatedAtMs) >= 0 && (redisNowMs - originCreatedAtMs) <= COLD_SINGLE_EVENT_PROOF_MAX_AGE_MS (30_000ms)`（正常请求与 15s 常规扫描抢占均在 30s 内有效；60s/90s/105s 崩溃接管必然超期而撤销单事件推导，且 `30s + 30s <= 60s` 严守不漏任何并发窗内 PG 变更！）；
       3. **后发 PG 变更证据（覆盖 A→B 顺序）**：若调用方传入 `opts.expectedPgSignature`（事务内采集），必须 `livePgSignature === opts.expectedPgSignature`；
       4. **先发/跨操作并发 PG 变更证据（覆盖 B→A 逆序及 PG+心跳交错）**：基于 PG `dbNow` 定义 `COLD_PG_CONCURRENCY_WINDOW_MS = 60_000`（远短于 `digestTtlMs = 600_000`，冷店自然过期后合法单事件天然满足；同时 `>= 2 * COLD_SINGLE_EVENT_PROOF_MAX_AGE_MS`），查询 `hasRecentOtherPgMutation` 必须为 **`false`**——即 60s 内不存在：
          - 任何其他成员的 `MerchantCsDutyState` 行满足 `version > 0 && statusUpdatedAt >= dbNow - 60s`（仅当 `coldOriginHint` 为 `DC:${actorUid}:*` 时排除 `actorUid` 本人，而同成员连续写已由 `prevStatusUpdatedAt < 60s` 升级为 `'MULTI'` 拦在第 1 项！）；
          - 任何 `MerchantStaff` 行满足 `status = 'revoked' && revokedAt >= dbNow - 60s`（仅当 `coldOriginHint` 为 `MR:${staffId}:*` 时排除 `staffId` 本身）；
          - 任何 `MerchantLifecycleEvent` 满足 `createdAt >= dbNow - 60s`；
          - 任何店主或店铺成员的 `AccountBan` 满足 `createdAt >= dbNow - 60s || releasedAt >= dbNow - 60s || (releasedAt IS NULL && expiresAt >= dbNow - 60s && expiresAt <= dbNow)`。
     - 4 项证据全部通过：无论执行者是原请求还是**抢先运行的正常扫描器**，均直接将 `coldOriginHint`（`LO:${uid}` / `LF:${uid}` / `DC:${uid}:${prevDuty}` / `MR:${staffId}:${prevDuty}:${prevConn}` / `MA:${uid}` / `LP:${uids}`）反向应用于 Step 3 快照并调用 `deriveShopBuyerStatus(...)` 得到精确 `fallbackPrevBuyerStatus`；
     - 任一证据不通过（同成员连续写入逆序、90s/105s 崩溃接管超 30s 证据窗、并发 PG 值班任意提交顺序、跨操作并发、重叠多边沿、`overdueOrphan` 接管）：置 `fallbackPrevBuyerStatus = ''`，交由 `COMMIT_SHOP_DIGEST_LUA` 保守设置 `buyerChanged = true`。
4. **Step 4（代次校验提交摘要）**：
   - 计算当前有效商家收件人全集 `allMerchantRecipientIds`；仅当 `opts.originSeq !== undefined && seqBefore === opts.originSeq && liveSeq === opts.originSeq` 且 `opts.alreadyNotifiedMerchantUserIds` 非空时传 `hasOriginSeq = 1, originSeq = opts.originSeq, hasMerchantDeduction = 1` 与差集 `remainingMerchantRecipientIds`，否则 `hasMerchantDeduction = 0`。
   - 调用 `COMMIT_SHOP_DIGEST_LUA(commitSeq = liveSeq, coldProofMaxAgeMs = 30000, ...)`（提交瞬间再次以 Redis `TIME` 原子复验 `nowMs - originCreatedAtMs <= coldProofMaxAgeMs`）；若返 `STALE`，进入下一次循环重试。
   - **重试耗尽兜底**：3 次均冲突时调用 `DEFER_FAILED_SHOP_LUA`（保留原始 `originCreatedAtMs` 与 `dirtyKey` + `active_shops` 5s 重试入口）并记指标，绝不丢失边沿。
5. **Step 5（分离的 best-effort 推送与精确指标，修复 `R3-P2-03`）**：
   - `COMMIT_SHOP_DIGEST_LUA` 成功返回后，若 `emitMerchant === 1`，目标集合为 `emitAllMerchant === 1 ? allMerchantRecipientIds : remainingMerchantRecipientIds`，经 `publishCsSyncBestEffortWithOutcome(uid, 'merchant', trigger)` 发送并按真实返回值记录 `monexus_cs_presence_sync_total{scope='merchant', trigger, outcome}`（`'sent' | 'disabled' | 'error'`）。
   - 若 `emitBuyer === 1`，按 §5.2 查活跃未关闭买家并经 `publishCsSyncBestEffortWithOutcome(uid, 'buyer', trigger)` 发送与记录精确 `outcome`。
   - best-effort 推送失败不回滚已提交摘要（避免 PG NOTIFY 异常引发死循环），由前端 45s 心跳自带快照与 5 分钟 SSE 校准 / 回前台 `all.visible` 最终兜底。

---

## 4. API 契约与权限矩阵

### 4.1 新增商家端在线接口（`server/src/modules/support/routes.ts` `memberRouter`）

全部受 `authenticate -> requireActiveUser -> requireVerifiedEmail` 保护：

1. **`POST /api/merchant-support/presence/heartbeat`**（`requireMerchantMember('read')`）
   - 请求体（`merchantPresenceHeartbeatSchema`）：`{ leaseId: /^[A-Za-z0-9_-]{16,64}$/, expectedTenureKey: string(3..64), visibility: 'visible' | 'hidden' (default 'visible') }`
   - 流程：
     1. 核验 `expectedTenureKey === buildDutyTenureKey(member)`（不符返 `409 STATE_CONFLICT`）。
     2. `!isRedisConfigured()` → 返 `200 { ok: false, presenceMode: 'disabled', ... }`。
     3. 执行 `HEARTBEAT_LEASE_LUA`（`SESSION_REVOKED` → `401`；`STALE_TENURE` → `409`；Redis 异常/熔断 → `200 { ok: false, presenceMode: 'degraded', ... }`）。
     4. **写后实时会话+封禁+成员复核**：无锁调用 `verifyLiveSessionAndMember(userId, sid, member.merchantId, dutyTenureKey)`（复核用户存在、未封禁、同 `sid` `RefreshToken` 活跃未撤销未过期、`resolveMerchantMember` 匹配 `merchantId + canRead + dutyTenureKey`）；失败则按 `(sidScope, leaseId, expectedTenureKey)` 精准撤销该租约并返 `401 SESSION_REVOKED` 或 `403 FORBIDDEN`。
     5. 若 `isEdge == 1` 调用 `reconcileAndPublishShopPresence(merchantId, { trigger: 'presence_online' })` 返回最新 `shopPresence`（`coldOriginHint = LO:${userId}` 已原子写入 `dirtyKey`）；否则执行轻量被动读 `readMerchantShopPresence(member)` 返回最新 `shopPresence`（零多余 `COMMIT_SHOP_DIGEST_LUA` 调用，且已在 Lua 内续期 `digestKey`/`seqKey`）。
     6. 返回 `200`：`{ ok, presenceMode, leaseId, dutyTenureKey, activeLeaseCount, leaseExpiresAt, leaseTtlMs, heartbeatIntervalMs, shopPresence }`。

2. **`POST /api/merchant-support/presence/release`**（`requireMerchantMember('any')`）
   - 请求体（`merchantPresenceReleaseSchema`）：`{ leaseId: /^[A-Za-z0-9_-]{16,64}$/, expectedTenureKey: string(3..64) }`（**双字段均必填**）。
   - 仅按调用方自身 `(member.merchantId, member.userId, sidScope, leaseId, expectedTenureKey)` 执行 `RELEASE_LEASE_LUA`；任职期不匹配时幂等返 `200 { ok: true, presenceMode: 'redis', released: false }`；若 `released === true && (prevCount > 0 && nextCount === 0)` 则异步执行 `reconcileAndPublishShopPresence(member.merchantId, { trigger: 'presence_offline' })`（`dirtyKey` 已原子写入 `LF:${userId}` 并入队 `active_shops` 兜底进程退出）。
   - **最小安全响应（严禁返回任何团队字段）**：`{ ok: boolean, presenceMode: 'redis' | 'degraded' | 'disabled', released: boolean }`。

3. **`GET /api/merchant-support/presence`**（`requireMerchantMember('read')`）
   - 执行纯被动读 `readMerchantShopPresence(member)`（绝不写 `digestKey` 或消费 `dirtyKey`；仅按时间惰性清理过期租约，若检出过期成员归零由 Lua 置 `dirtyKey` 并异步触发 `reconcileAndPublishShopPresence`）。
   - 返回 `{ presenceMode, asOf, leaseTtlMs, heartbeatIntervalMs, shopStatus, summary, self, members }`（`email` 仅店主可见，非店主一律 `null`；绝不返回他人 `leaseId`/`sid`）。

### 4.2 既有接口非破坏性扩展

1. **`GET /api/merchant-support/members`**：增加可选 `isConnected: boolean | null`、`presenceState: CsPresenceState`。
2. **买家端粗粒度 `shopCsStatus`**（`{ status: 'human_online' | 'human_away' | 'human_offline' | 'unknown', presenceMode: 'redis' | 'degraded' | 'disabled' }`，纯被动读不写 `digestKey`，零员工 PII/人数）：
   - `GET /api/pre-sales/entry`（仅 `available === true` 鉴权通过后追加）
   - `GET /api/pre-sales/:conversationNo`（全量与 `?afterMessageId` 增量均返回）
   - `GET /api/support/tickets/:ticketNo`（仅 `channel === 'merchant'` 返回；平台工单不返回）
   - `GET /api/merchant-support/self` 保持纯 PG（零 Redis 延迟依赖）。

---

## 5. 全链路事务提交边界、代次绑定收件人差集与 `CronLease` 扫描器

### 5.1 全量事务提交后清理与聚合清单

**两条硬规则**：
1. 绝不在 PG 事务内做 Redis I/O；可嵌套的 `revokeAllUserRefreshTokens` 提供内部伴生函数 `revokeAllUserRefreshTokensInTx` 返回精确 `revokedSessionIds: string[]`，所有外层调用方仅在事务**真实提交且非幂等重放**后，对精确 `revokedSessionIds` 调用 `clearPresenceForRevokedSessions(userId, revokedSessionIds)`（**零盲目 `all_user` 清理**）。
2. 所有改变店铺摘要的 PG 事务提交后均原子推进 `seq` + `dirtyKey` 并取得 `originSeq`；仅在传入非空 `alreadyNotifiedMerchantUserIds` 且同事务 `originSeq` 无并发边沿（`dirtyForceFull == 0 && commitSeq == originSeq == liveSeq`）时扣减已通知成员。

| 触发点（精确文件与函数） | PG 事务内采集信息 | 事务提交后动作（经 `server/src/lib/csPresenceSync.ts`） | `alreadyNotifiedMerchantUserIds` & `originSeq` 绑定 |
|---|---|---|---|
| `csDutyState.ts:updateMemberDutyStatus` | `mustWrite`、`prevDutyStatus`、`prevVersion`、`prevStatusUpdatedAt`（覆盖前采自 PG `dbNow`，60s 内再写则冷提示升级 `'MULTI'`）、`expectedPgSignature`（事务内零 Redis I/O 采集）、实际发送的 `notifiedMemberIds` | 若 `mustWrite`：`originSeq = markShopDirty(forceFull = notified.length > 0 ? 0 : 1, coldHint = recentSelfWrite ? 'MULTI' : 'DC:${uid}:${prevDutyStatus}')` + `reconcile({ originSeq, alreadyNotified, expectedPgSignature })` | 仅当 `originSeq` 未被并发边沿覆盖时扣减；冷店校验 4 项完整证据 |
| `merchantMembers.ts:revokeStaff`（含 `removeStaff`/`leaveShop`） | `revokedUserId`、`revokedStaffId`、`prevDutyStatus`、`expectedPgSignature`、实际已推 `cs.sync(merchant)` 的 `notifiedIds`（无认领释放时仅 `[revokedUserId]`） | `{ originSeq } = clearPresenceForRevokedTenure(...)`（原子写 `MR:${staffId}:${prevDuty}:${prevConn}`）+ `reconcile({ originSeq, alreadyNotified: notifiedIds, expectedPgSignature })` | 无认领离任时剩余成员必收推送；并发边沿自动全员推 |
| `merchantMembers.ts:acceptInvite` | `merchantId`、`userId`、`newStaffId`、`expectedPgSignature` | `originSeq = advancePresenceTenureFloor(merchantId, userId, newStaffId)`（原子写 `MA:${uid}`、`forceFull = 1`）+ `reconcile({ originSeq, expectedPgSignature })` | 无扣减（全员） |
| `auth/service.ts:login`（`:131-137` 同账号替换旧会话 + `enforceUserActiveSessionLimit` 超限驱逐） | 事务内采集 `[replacedSid, ...evictedSids]` | `clearPresenceForRevokedSessions(userId, revokedSids)` | 无扣减 |
| `auth/service.ts:refresh`（`:199-216, 393-402` 令牌重放触发全会话撤销） | 精确 `revokedSessionIds` | `clearPresenceForRevokedSessions(userId, revokedSessionIds)` | 无扣减 |
| `auth/service.ts:revokeRefreshToken`（`:432` 单端登出） | `[sessionId]` | `clearPresenceForRevokedSessions(userId, [sessionId])` | 无扣减 |
| `auth/sessionService.ts:revokeOwnedNonCurrentSession`（`:384`） | `[targetSessionId]` | `clearPresenceForRevokedSessions(userId, [targetSessionId])` | 无扣减 |
| `auth/sessionService.ts:revokeOtherSessions`（`:421`） | `revokedSessionIds`（不含 `currentSessionId`） | `clearPresenceForRevokedSessions(userId, revokedSessionIds)` | 无扣减 |
| `auth/sessionService.ts:revokeAllUserRefreshTokens`（`:495` 独立无 `tx` 调用） | `revokedSessionIds` | `clearPresenceForRevokedSessions(userId, revokedSessionIds)` | 无扣减 |
| `auth/sessionService.ts:createStoredRefreshToken`（`:221` 登录/注册/MFA 超限驱逐） | `evictedSessionIds` | 外层事务提交后 `clearPresenceForRevokedSessions(userId, evictedSessionIds)` | 无扣减 |
| `auth/passwordService.ts:resetPassword`（`:234`） & `changePassword`（`:322`） | `revokedSessionIds` | 外层 tx 提交后 `clearPresenceForRevokedSessions(userId, revokedSessionIds)` | 无扣减 |
| `auth/mfaService.ts`（`:283, 504`） | `revokedSessionIds` | 外层 tx 提交后 `clearPresenceForRevokedSessions(userId, revokedSessionIds)` | 无扣减 |
| `accountGovernance/service.ts:createBan`（`:22-84`） | 仅首次真实执行（**非 `commandInTx` 幂等重放**）：`[...revokedSessionIds, 'legacy']`、受影响 `merchantIds`、每店实际 `notifiedMerchantUserIds` | `clearPresenceForRevokedSessions(userId, revokedWithLegacy)` + 对受影响店铺 `originSeq = markShopDirty(forceFull = notified.length > 0 ? 0 : 1)` + `reconcile({ originSeq, alreadyNotified })` | 店主封禁为全店；普通客服封禁仅 `[userId]`（剩余同事必收推送）；并发边沿自动全员推 |
| `accountGovernance/service.ts:releaseBan`（`:85-128`） | 仅首次真实执行（**非幂等重放**）：`revokedSessionIds`、受影响 `merchantIds` | `clearPresenceForRevokedSessions(userId, revokedSessionIds)` + 受影响店铺 `markShopDirty(forceFull = 1)` + `reconcile` | 无扣减（全员） |
| `accountGovernance/service.ts:releaseExpiredBans`（`:130`） | 本批真实解封的 `userIds` 及受影响 `merchantIds` | 受影响店铺 `markShopDirty(forceFull = 1)` + `reconcile` | 无扣减（全员） |
| `merchantGovernance/lifecycle.ts:decideMerchant`（`:188-314`） | 仅首次真实执行（**非 `:210` 幂等重放**）：`action !== 'reject'` 时收集店主 `revokedSessionIds` + 全店 `notifiedMemberIds` | `clearPresenceForRevokedSessions(ownerUserId, revokedSessionIds)` + `originSeq = markShopDirty(merchantId, forceFull = notified.length > 0 ? 0 : 1)` + `reconcile({ originSeq, alreadyNotified })` | 仅同 `originSeq` 且无并发边沿时扣减 |
| `admin/userAdmin.ts` & `admin/merchantAdmin.ts` 凡撤销会话处 | 精确 `revokedSessionIds` | 外层 tx 提交后 `clearPresenceForRevokedSessions(userId, revokedSessionIds)` + 涉及店铺 `markShopDirty` + `reconcile` | 按实际发送绑定 `originSeq` |

### 5.2 买家侧 `cs.sync(buyer)` 精确查询与有界并发

仅当 `COMMIT_SHOP_DIGEST_LUA` 返回 `emitBuyer === 1` 时执行：
1. 两个有界只读查询（`cutoff24h = dbNow - 24h`，每通道 `take: 200`）：
   - **售后工单（`SupportTicket`）**：`where: { merchantId, channel: 'merchant', status: { in: ['open', 'waiting_requester', 'resolved'] }, lastVisibleActivityAt: { gte: cutoff24h } }`，`select: { requesterUserId: true, lastVisibleActivityAt: true }`，`orderBy: { lastVisibleActivityAt: 'desc' }`，`take: 200`。
   - **售前咨询（`PreSalesConversation`）**：`where: { merchantId, status: { in: ['open', 'grace'] }, lastActivityAt: { gte: cutoff24h } }`，`select: { buyerUserId: true, lastActivityAt: true }`，`orderBy: { lastActivityAt: 'desc' }`，`take: 200`。
2. 跨通道按 `userId` 去重取最大可见活跃时间，降序截断总上限 **`200`** 人；单次批量查询封禁状态（零 N+1），经有界并发（分块 `<= 10`）调用 `publishCsSyncBestEffortWithOutcome(uid, 'buyer', trigger)` 并记录精确 `outcome`。

### 5.3 `cs_presence_expiry_sweep` 扫描器、SLO 与观测出口

- 实现于 `server/src/modules/support/csPresenceSweepCron.ts`，经 `defineLeasedCron({ name: 'cs_presence_expiry_sweep', intervalMs: config.csPresence.sweepIntervalMs, ... })` 注册（严守 `AG-03`）。
- 仅在 `config.processRole !== 'api' && config.redisEnabled` 时注册（禁用 Redis 时零 PG 租约开销）。
- 单批 `SWEEP_BATCH_LIMIT = 100`（按 `score ASC` 最老优先），同时覆盖到期租约清理、未收敛 `dirtyKey` 重试与冷却到期尾沿补发；单店异常调用 `DEFER_FAILED_SHOP_LUA` 刷新 `digestKey` TTL、保留 `dirtyKey` 并后移 5s 重试防饥饿。
- 常规负载（单周期 `<= 100` 家）15s 内收敛；崩溃恢复上界为 `CronLease` 90s 互斥 TTL + 1 周期（`<= 105s`，远小于 `dirtyKey`/`digestKey` 10 分钟 TTL），读路径自带惰性时间清理零过期滞留。
- Prometheus 指标：`monexus_cs_presence_events_total{event, outcome}`、`monexus_cs_presence_sync_total{scope, trigger, outcome}`（经 `publishCsSyncBestEffortWithOutcome` 精确上报 `sent | disabled | error`）、`monexus_cs_presence_active_shops`、`monexus_cs_presence_sweep_oldest_overdue_seconds`；健康观测出口 `/api/health/ready`。

---

## 6. 前端每页实例租约隔离、防乱序响应保护与全站双端公共组件

### 6.1 每页实例独立租约、防乱序上下文保护、严格 429 退避与受控 `keepalive` 释放（修复 `R3-P1-03/04`）

1. **`src/api/client.ts` 新增 `sendAuthedKeepalivePost(path, body, expectedSessionKey, capturedToken)`**：
   - 仅当当前 `useAuthStore` 会话仍匹配 `expectedSessionKey` 时，携带 `capturedToken` 发起 `fetch('/api' + path, { method: 'POST', credentials: 'include', keepalive: true, ... })`（绝不借用新账号令牌）。
2. **`src/hooks/useMerchantCsPresence.ts`**：
   - **每页独立租约**：每页实例内存生成独立 `leaseId`（不存共享 `sessionStorage`，彻底隔离复制标签页与 F5 刷新），在 `sessionOwnerKey`、`authEpoch`、`merchantId`、`dutyTenureKey` 变更及 `pageshow(persisted)` BFCache 恢复时立即轮换新 `leaseId`。
   - **共享请求序号与完整上下文防乱序保护（修复 `R3-P1-04`）**：
     - 对 `POST /presence/heartbeat` 与 `GET /presence` 共享单调递增 `requestSeqRef` 与 `lastCommittedSeqRef`，并在请求发出时捕获完整作用域四元组 `scopeKey = "${sessionOwnerKey}|${authEpoch}|${merchantId}|${dutyTenureKey}"`、`scopeEpochRef.current` 与 `getAuthSessionContext(authState)`（对齐 `MerchantSupportPage.tsx:331-346, 463-497`）。
     - 一旦 `scopeKey` 变化（含同登录会话内切店、离任复聘换 `dutyTenureKey`、登出/换号）或组件卸载：立即递增 `scopeEpochRef`、清空旧 `shopPresence` 为 `null`、重置旧作用域的 429 `backoffUntilMs`；
     - 任何 `POST /heartbeat` 或 `GET /presence` 返回（含正常响应与错误响应 `401`/`403`/`409`/`429`/网络错）在提交前均强制校验：`isCurrentAuthSessionContext(capturedAuthContext) && scopeEpochRef.current === capturedScopeEpoch && liveScopeKeyRef.current === capturedScopeKey && capturedReqSeq >= lastCommittedSeqRef.current`。旧店铺、旧任职期或迟到乱序的响应与错误 100% 静默丢弃，绝不污染新团队状态。
   - **安全 `keepalive` 释放**：`pagehide` 携带 `{ leaseId, expectedTenureKey }` 与捕获的 `(sessionOwnerKey, accessToken)` 发送 `keepalive` 释放；旧页面延迟 `pagehide` 绝不误删新页面租约。
   - **合并请求与严格 429 退避**：挂载、可见性恢复、`all.visible`、`dutyStatus`/`dutyTenureKey` 变更均直接发送 `POST /presence/heartbeat` 并直接消费响应中的 `shopPresence`（重置 45s 定时，零额外 `GET /presence`）；仅收到 `cs.merchant` 且距离上次心跳响应 `>= 2s` 且无在途请求时调用 `GET /presence`；SSE 降级不增 10s `/presence` 轮询；收到 `429` 时严格遵循 `Retry-After`（绝不向下夹短，`backoffUntilMs` 期间定时/`visibilitychange`/`all.visible`/`cs.merchant` 全部暂停），到期恢复 `200` 后回归正常节拍；`403` 停跳并回调 `onAccessDenied`；`409` 刷新 `/self`；`401` 停跳。

### 6.2 全站双端公共组件一次改齐

1. **`src/components/support/ShopCsPresenceBadge.tsx`**（`variant="pill" | "compact"`）：
   - 仅 `presenceMode === 'redis' && status !== 'unknown'` 展示徽章；`human_away`/`human_offline` 与 `aiEnabled` 清晰分离 AI 与真人；`unknown` 隐藏不误导。
   - **商品入口新鲜度约束**：在共享 `usePreSalesEntry` 中记录 `entryFetchedAtMs`，定义 `PRESALES_ENTRY_PRESENCE_FRESH_MS = 180_000`（3 分钟）：页面切回前台（`visibilitychange -> visible` 且距上次探测 `>= 60s`）静默复用单次共享 `getPreSalesEntry` 刷新（零逐按钮轮询）；超 3 分钟未刷新时入口态将过期 `shopCsStatus` 视为 `unknown` 隐藏。
   - 全站 7 处买家触点统一接入：`PreSalesEntryTrigger`、`DesktopPurchasePanel:243`、`ProductDetailTablet:309`、`MobilePurchaseBar:203`（纳入 `lockedSnapshot`）、`ProductDetailPage:808`、`PreSalesPage:488`（`/pre-sales/new` 透传 `initialShopCsStatus`）、`PreSalesChatPanel` 与 `SupportTicketPage`（随 `cs.buyer` 增量头合并刷新）。
2. **`src/components/merchant/MerchantCsTeamPresenceStrip.tsx`**（含 `MerchantMemberPresenceBadge`）：
   - 接入 `MerchantSupportPage.tsx` 顶部、`StaffSheet` 在职列表、及打开中的 `ConversationSheet` 分派选择器（实时按 `userId` 合并最新 `shopPresence.members` 状态，无需重复请求 `/members`）；零 Tailwind `var()` 透明度后缀。

---

## 7. 测试与验证矩阵

| 测试套件 | 运行环境 | 必覆盖核心场景 |
|---|---|---|
| `server/src/__tests__/multi-cs-p2-presence-redis.test.ts` | **CI 常规后端分片**（`__setRedisForTests(fakeRedis)` 触发修正后的 `isRedisConfigured() === true`，断言 `eval` 实际执行并在 `afterEach` 调 `__resetRedisForTests()`）<br>**本地强制真实 Redis 7 + PG 16.15**（`REDIS_ENABLED=true REQUIRE_REAL_REDIS_TESTS=true`，实测全部真实 Redis 7 Lua、短 TTL 过期扫描与边界，登记命令与退出码；不改 `.github/workflows/ci.yml`） | 1) **R6-P1-01（同成员连续写入回调逆序 & 超 30s 接管窗口冷店证据失效）**：真实 Redis 7 + PG 16.15 验证冷店唯一无租约客服连续 `active -> paused -> offline` 与 `active -> offline -> paused` 且后事务先入 Redis 时，`prevStatusUpdatedAt < 60s` 自动将冷提示升级 `'MULTI'` 必发 1 次买家通知（同时孤立 `paused -> offline` 仍 0 误推）；验证 A/B `offline -> active` 后崩溃、`dirtyKey` 不可变 `originCreatedAtMs` 超过 `30s`（如 `90s`/`105s` 接管且经重试/冷却不被覆盖）撤销单事件推导并保守发 `emitBuyer = 1`（同时 15s 常规扫描抢占 `offline` 首跳仍 0 误推）。<br>2) **R5-P1-01 & R5-P2-01（冷店双成员并发 PG 值班交错 & 扫描器抢占首跳）**：覆盖 A/B 并发 `offline -> active` 双顺序与 A 改值班 + C `offline` 心跳交错均恰好 1 次通知；正常扫描器抢占 `offline` 首跳 `emitBuyer = 0`、抢占 `paused` 首跳 `emitBuyer = 1`。<br>3) **R4-P1-01（自然过期 → 崩溃 → Redis 键自动过期 → 被动读 → 接管）**：验证 `leaseKeyTtlMs >= ttlMs + 300s` 宽限期，并显式注入极短 `leaseKeyTtlMs` 使 `leases`/`users` 先于接管自动清除，买家被动读触发 `overdueOrphan` 升级 `dirtyKey` 保留 `active_shops` 且接管成功 `emitBuyer = 1`。<br>4) **R4-P1-02 & R4-P1-03**：冷店单事件 `offline ↔ away` 均 `emitBuyer = 1`、无变化 `emitBuyer = 0`、重叠升级 `MULTI`；全新 Redis 首次心跳建反向索引（`SISMEMBER == 1`、`PTTL > 0`）至 `REVOKE_SESSIONS_AND_LIST_SHOPS_LUA` 精确撤销全链路。<br>5) **R3-P1-01/02/04 & R3-P2-01/02/03**：持续在线超摘要 TTL 后主动释放与自然过期均 `emitBuyer = 1`；并发未节流边沿不被扣减吞掉；冷店首次 `reconcile` 一次 `OK` 且 `PTTL seqKey > 0`；部分释放/单 `sid` 撤销立即回退 `shopUsersKey` 与 `active_shops`；被动读零误删新成员；规范化摘要排除租约数与 `visibility`；`pg_notify` 抛错精准计 `outcome="error"`。<br>6) **既有 R1–R2 必保项**：P0-01 `/release` 最小响应与必填 `expectedTenureKey`；`dirtyKey` 崩溃/故障重试与 `DEFER_FAILED_SHOP_LUA` 防饥饿；冷启动被动 GET 不吞上线边沿；精确 `revokedSessionIds`（12 处入口）与治理幂等重放零清理；`cooldownMs = 0` 零 `PX 0` 报错；`tenureFloor`；`orders.existing.write` 穷举对齐；售后 `requesterUserId`/`waiting_requester`/`lastVisibleActivityAt` 200 上限批量封禁；同毫秒预淘汰；禁用态不注册 cron 与 `disabled`/`degraded` 诚实降级。 |
| `server/src/__tests__/config-realtime-guards.test.ts` | CI + 本地 | 5 项新配置 Zod 严格校验、`2 * interval <= ttl` 拒绝非法配置、`cooldownMs = 0` 合法放行。 |
| `src/hooks/useMerchantCsPresence.test.tsx`、`src/components/support/ShopCsPresenceBadge.test.tsx`、`src/components/merchant/MerchantCsP2Presence.test.tsx` | CI + 本地 | 1) **R3-P1-03 严格 429 退避**：`Retry-After: 600`（大于 `2 * leaseTtlMs`）期间，定时器、`visibilitychange`、`all.visible`、`cs.merchant` 全部不提前重试，满 600s 后恢复 `200`；无头走指数退避。<br>2) **R3-P1-04 前端防乱序**：同登录会话切店（Shop A → Shop B）与离任复聘（`staff:19` → `staff:25`）时，迟到的旧心跳/旧 GET 响应与错误均被丢弃不污染新团队状态；并发 `GET` 晚于新 `heartbeat` 返回不回滚新状态。<br>3) 复制标签页/F5 刷新旧 `pagehide` 不伤新页/BFCache `pageshow(persisted)` 轮换/`keepalive` 令牌校验；挂载与 `all.visible` 零额外 `/presence`；商品入口 3 分钟新鲜度与回前台刷新；全部 7 处买家 + 3 处商家触点（含打开中分派选择器实时合并）；`tailwindVarOpacity.test.ts` 与 `npm run lint` 通过。 |

---

## 8. P3 预留设计说明（仅记录，P2 不实施）

依据 Owner 2026-12-26 定版边界，P3（自动分流、接待容量上限、定向邀请转接、智能改派）本期**暂缓且绝不实施**：
- P2 已提供的 Redis 在线判活（`presenceState === 'online'`、`activeLeaseCount >= 1`）与 PG `MerchantCsDutyState`（`dutyStatus === 'active'`）将作为未来 P3 候选坐席集合的直接输入。
- **未来 P3 定向邀请转接 TTL 定为 30 秒**（规划值 `30s`）：发起定向邀请转接后，受邀坐席需在 30 秒内接受，超时自动失效并回退原接待人或待人工队列。该常量与状态机不在 P2 中落库、建路由、写配置或暴露 UI。
