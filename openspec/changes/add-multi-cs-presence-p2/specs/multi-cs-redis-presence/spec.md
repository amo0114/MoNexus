# Capability: multi-cs-redis-presence

## ADDED Requirements

### Requirement: Single-Slot Atomic Multi-Device Redis Leases with Index Recalculation and Pre-Insert Eviction
系统 MUST 通过既有 `RedisLike.eval`（并使 `isRedisConfigured()` 与测试注入一致）与统一 hash-tag 前缀 `${prefix}:{cs:presence:v1}` 执行原子 Lua（基于 Redis `TIME`），在同槽维护租约（宽限期 `>= 300s` 覆盖崩溃接管窗）、`users`、`active_shops`、用户反向索引（`nextCount > 0` 必先 `SADD` 再 `PEXPIRE`）与 `dirtyKey`。单成员上限预淘汰最早旧端；部分删除立即重算 `maxExpiry` 回退 `active_shops`；正常过期产 `away`/`offline` 且不改 PG 值班或认领；`disabled`/`degraded` 返 `null`/`unknown`。

#### Scenario: Partial release pulls back shop expiry while sustained online sessions keep digest alive
- **GIVEN** 客服 A 持有租约 L1（`t+600ms`）与 L2（`t+2500ms`），另某店唯一客服持续心跳超过摘要 TTL
- **WHEN** 主动释放 L2（或撤销 L2 的 `sid`）；以及持续在线的客服随后释放最后端或自然过期
- **THEN** 释放 L2 后 `shopUsersKey` 与 `active_shops` MUST 立即回退至 L1 到期时间并准时收敛；稳态心跳 MUST 仅续期已有 `digestKey`/`seqKey`（不改摘要也不消费 `dirtyKey`），确保持续在线超摘要 TTL 后主动释放与自然过期均能推送买家

### Requirement: Monotonic Tenure Floor and Minimal Authenticated Release Response
Redis 租约 MUST 绑定单调 `tenureFloor` 与会话家族 `sid`。`POST /presence/heartbeat` MUST 校验 `expectedTenureKey` 并在写 Redis 后无锁复核封禁、同 `sid` 活跃会话与成员归属；`POST /presence/release` 允许 `any` 必填 `leaseId` + `expectedTenureKey`，仅按 `(sidScope, expectedTenureKey, leaseId)` 清理本人租约且 MUST 仅返回最小 `{ ok, presenceMode, released }`（零团队字段）。离任清理推进 `tenureFloor` 至 `revokedStaffId + 1` 且仅删旧任职期租约。

#### Scenario: Owner-banned staff release returns minimal response and stale-tenure heartbeat cannot wipe newer leases
- **GIVEN** 店主被封禁但客服 C 未封禁；客服 B 离任（`staffId=19`）后复聘（`staffId=25`）并已建新租约
- **WHEN** 客服 C 调用 `/presence/release`；客服 B 旧任职期（`19`）的迟到心跳与延迟离任清理到达
- **THEN** 客服 C 响应 MUST 仅含 `{ ok, presenceMode, released }`（`/heartbeat` 与 `GET /presence` 返 `403`）；客服 B 的迟到旧心跳与延迟清理 MUST NOT 破坏 `staffId=25` 的新租约

### Requirement: Exact Session-Scoped Post-Commit Cleanup Without Idempotent Replay Side Effects
全部会话撤销入口（登出、撤销单端/其他端、改密、重置密码、令牌重放、同账号重登、超限驱逐、封禁/解封与店铺治理）MUST 在 PG 事务内精确采集本次实际撤销的 `revokedSessionIds`（幂等重放零清理），并在外层事务提交后先原子写 `revoked_sid` 墓碑再读用户反向索引（`REVOKE_SESSIONS_AND_LIST_SHOPS_LUA`），仅清理目标 `sid` 租约，绝不误删提交后新登录会话，事务内零 Redis I/O。

#### Scenario: Delayed revocation cleanup and governance idempotent replay never delete a newly logged-in session
- **GIVEN** 客服 A 改密撤销旧 `sid-old` 后立即重新登录获得新 `sid-new` 并建立在线租约；另治理接口收到同一幂等键的重放请求
- **WHEN** 旧改密事务的延迟清理与治理幂等重放到达
- **THEN** 延迟清理 MUST 仅清 `sid-old` 而保留 `sid-new` 在线；治理幂等重放 MUST 产生零 Redis 清理副作用

### Requirement: Strict Zod Configuration Validation for Presence Timings
系统 MUST 在 `server/src/config/index.ts` 使用严格整数 Zod 校验解析 `CS_PRESENCE_LEASE_TTL_MS`（默认 `120000`）、`CS_PRESENCE_HEARTBEAT_INTERVAL_MS`（默认 `45000`）、`CS_PRESENCE_SWEEP_INTERVAL_MS`（默认 `15000`）、`CS_PRESENCE_MAX_LEASES_PER_MEMBER`（默认 `8`）与 `CS_PRESENCE_MERCHANT_SYNC_COOLDOWN_MS`（非负整数默认 `5000`，`0` 合法跳过冷却键）并同步 `.env.example`，强制满足 `CS_PRESENCE_HEARTBEAT_INTERVAL_MS * 2 <= CS_PRESENCE_LEASE_TTL_MS`，配置非法时启动必须失败。

#### Scenario: Invalid heartbeat-to-TTL ratio fails startup while zero cooldown is accepted cleanly
- **GIVEN** 配置 A 设置 `CS_PRESENCE_HEARTBEAT_INTERVAL_MS=70000` 且 `CS_PRESENCE_LEASE_TTL_MS=120000`；配置 B 设置 `CS_PRESENCE_MERCHANT_SYNC_COOLDOWN_MS=0`
- **WHEN** 分别解析配置 A 与配置 B
- **THEN** 配置 A MUST 启动失败并抛明确校验错误；配置 B MUST 通过校验并在推送分支跳过冷却键 `SET`（零 `PX 0` 报错）
