# Change: 多客服 P2 — Redis 在线状态、多端心跳租约与店铺客服状态聚合推送

## Why

P1（`add-multi-cs-access-p1`，PR #524）已落地 D1 同店共享只读开关、严格权限收紧、人工认领/释放、售后业务负责人解耦以及 PostgreSQL 层的手动值班意图（`MerchantCsDutyState`: `active | paused | offline`）。但仅靠 PG 值班状态仍存在四类在线协作与体验缺口：

1. **无法区分「手动开了接待」与「浏览器/设备真实在线」**：客服点击「开始接待」后若关闭浏览器、断网或设备休眠，PG `dutyStatus` 仍保持 `active`，同店成员与买家无法识别该客服已失去连接，但直接用自动下线修改 PG 状态又会违反 P1 既有认领零剥夺与多端容错原则。
2. **多端/多标签页并发登录互相踩踏**：同一客服同时打开桌面工作台多标签页、复制标签页或桌面+移动端时，若采用单键或共享 `sessionStorage` 心跳，关闭/刷新任一标签页或单端退出登录都会误将仍在其他端在线的客服标记为离线。
3. **缺少基于既有 Redis + SSE `cs.sync` 的店铺客服状态聚合与实时推送**：商家工作台缺少同店团队实时在线视图（在线接待 / 暂离在线 / 值班中离线 / 工作台待命 / 离线），买家端全站触点（商品详情桌/平/移购买栏、售前入口卡片、新建与既有售前聊天页、订单商家售后页）也缺少真实的店铺人工客服在线状态提示，同时需在 `REDIS_ENABLED=false` 或 Redis 故障熔断时诚实呈现降级态而不伪造假数据或阻塞业务写入。
4. **崩溃/静默断线后的过期收敛缺口**：客户端异常断电/强杀时无法发出主动释放请求，仅靠 Redis key 过期无法主动通知其他端刷新聚合状态，需要多实例安全的 `CronLease` 扫描器在租约过期后按状态变化触发 `cs.sync` 收敛，并保证中途故障可重试不丢失扫描入口。

## What Changes

本变更严格限定于多客服 **P2** 范围（Owner 2026-12-26 定版批准），遵循模块化单体原则，**不新建 IM、不引入 WebSocket/MQ/微服务、不改数据库 Schema（零迁移）**：

1. **单槽原子 Redis 心跳 TTL 判活与多端租约（`server/src/lib/csPresence.ts`）**：
   - 复用既有 `server/src/lib/redis.ts`（全部命令经 `RedisLike.eval` 执行原子 Lua + Redis 服务端 `TIME` 时钟，不扩宽 `RedisLike` 接口；同步修正 `isRedisConfigured()` 与 `getRedis()` 测试注入一致性）。
   - 所有键共享统一 hash-tag 前缀 `${prefix}:{cs:presence:v1}`，在同一槽内由统一索引辅助函数原子维护成员租约、`users`（含宽限 TTL `>= 300s` 覆盖 105s 崩溃接管窗、以及部分释放/单端撤销后立即重算 `maxExpiry` 与店铺最早到期时间）、全局 `active_shops`、用户反向索引（正租约分支必先 `SADD` 再续期）、单调 `seq` 与可恢复待聚合标记 `dirtyKey`。
   - 租约以 `${sidScope}:${leaseId}` 复合键隔离跨会话所有权，绑定单调不可倒退的任职期地板 `tenureFloor`；单成员上限（默认 `8`，系 Redis 容量/多端重叠上限）采用插入前预淘汰策略；稳态续租仅刷新既有 `digestKey`/`seqKey` 有效期（绝不改写摘要内容或消费 `dirtyKey`），确保持续在线任意时长后离线必触发买家同步。
   - 所有会话撤销路径在 PG 事务内精确采集本次实际撤销的 `revokedSessionIds`（绝不使用盲目 `all_user` 误删新登录会话，治理幂等重放零副作用）。
   - 新增 Zod 环境变量配置（`server/src/config/index.ts` + `.env.example`）：`CS_PRESENCE_LEASE_TTL_MS`（默认 `120000`）、`CS_PRESENCE_HEARTBEAT_INTERVAL_MS`（默认 `45000`，强制校验 `2 * interval <= ttl`）、`CS_PRESENCE_SWEEP_INTERVAL_MS`（默认 `15000`）、`CS_PRESENCE_MAX_LEASES_PER_MEMBER`（默认 `8`）、`CS_PRESENCE_MERCHANT_SYNC_COOLDOWN_MS`（默认 `5000`，`0` 冷却时跳过冷却键写入）。
   - 明确区分正常 TTL 到期（`presenceMode = 'redis'` → `away`/`offline`）、Redis 禁用（`disabled` → `unknown`）与 Redis 故障/熔断（`degraded` → `unknown`），不阻塞任何 PG 写入。
2. **无循环四步可恢复聚合同步层、代次绑定收件人差集与 `CronLease` 扫描器（`server/src/lib/csPresenceSync.ts` + `realtimeCsSync.ts` + `csPresenceService.ts` + `csPresenceSweepCron.ts`）**：
   - 共享聚合、清理与推送下沉至零 `modules/*` 导入的 `server/src/lib/csPresenceSync.ts`（严守 `AG-05`）；`server/src/lib/realtimeCsSync.ts` 新增非破坏性伴生接口 `publishCsSyncBestEffortWithOutcome` 精确区分 `sent | disabled | error` 上报指标。
   - 新增商家端接口：`POST /api/merchant-support/presence/heartbeat`（`read`，必填 `leaseId` + `expectedTenureKey` + 写后实时会话/封禁/成员复核）、`POST /api/merchant-support/presence/release`（`any`，必填 `leaseId` + `expectedTenureKey`，仅按 `(sidScope, expectedTenureKey, leaseId)` 清理本人租约并仅返回最小 `{ ok, presenceMode, released }`，零团队泄露）、`GET /api/merchant-support/presence`（`read`）。
   - 对齐既有 `accessPolicy.ts:67` + `lifecycle.ts:301` 的 `orders.existing.write` 契约，扩展 `GET /members` 与买家端 `/pre-sales/entry`、`/pre-sales/:conversationNo`、商家售后 `/support/tickets/:ticketNo` 的粗粒度 `shopCsStatus`（零 PII/人数）。
   - **严格四步收敛顺序与被动读边界**：收敛固定执行「1. `READ_SHOP_SEQ_LUA` 原子读/初始化 `seqBefore >= 1` → 2. 读 PG 成员与值班快照 → 3. `READ_AND_PRUNE_SHOP_LEASES_LUA(mode='reconcile', expectedSeq)` 校验代次后清理 → 4. `COMMIT_SHOP_DIGEST_LUA(commitSeq)` 规范化摘要提交（在 `dirtyKey` 原子持久化 `coldOriginHint`，配合 PG 快照签名与 60s `dbNow` 并发写窗口校验，既彻底覆盖冷店并发 PG 值班交错不漏推，又消除正常扫描器抢占冷店首跳的误推）」；被动 `GET` 绝不写 `digestKey`/消费 `dirtyKey` 或凭旧 PG 成员集删除未过期新成员，并在检出已到期待扫描孤儿记录时自动升级 `dirtyKey` 保留收敛入口。
   - **代次绑定收件人差集 + 尾沿节流**：`alreadyNotifiedMerchantUserIds` 严格绑定本次事务产生的 `originSeq` 且要求无并发 `dirtyForceFull` 边沿（任何并发事件或冲突重试自动撤销扣减、全员补推，杜绝吞掉同事未节流在线边沿）；买家推送精确查询售后 `requesterUserId` / `waiting_requester` / `lastVisibleActivityAt` 与售前 `buyerUserId` / `lastActivityAt`，跨通道去重排序、批量查封禁、上限 200 人。
   - `cs_presence_expiry_sweep`（`CronLease`）仅在 `REDIS_ENABLED=true && processRole !== 'api'` 时注册，失败店铺基于 `dirtyKey` 保底重试防饥饿。
3. **前端每页实例隔离、防乱序响应保护、严格 `429 Retry-After` 退避与全站双端公共状态组件（桌面 + 平板 + 移动）**：
   - `useMerchantCsPresence` 每页内存生成独立 `leaseId`（含会话/店铺/任职期与 BFCache `pageshow(persisted)` 轮换、共享请求序号与 `(sessionOwnerKey, authEpoch, merchantId, dutyTenureKey)` 范围保护、捕获令牌安全 `keepalive` 释放），复用心跳响应更新 `shopPresence`（零额外挂载/`all.visible` `GET /presence`、降级 SSE 零 10s `/presence` 轮询），严格遵守 `429 Retry-After`（绝不提前夹短退避窗）。
   - 公共组件 `ShopCsPresenceBadge`（含商品入口 3 分钟新鲜度保护与回前台静默刷新）与 `MerchantCsTeamPresenceStrip` 一次性覆盖全站 7 处买家触点与 3 处商家触点（含打开中 `ConversationSheet` 分派列表实时合并）。

## Out of Scope

- **P3（暂缓，不做）**：自动分流、接待容量上限、定向邀请转接、智能改派（仅在 `design.md` §8 记录未来邀请 TTL 定为 **30 秒**，本轮不实施任何代码/配置/路由）。
- **数据库迁移（不新增）**：零 Prisma Schema 变更、零 SQL 迁移。
- **已读规则与 AI 告知 v1.2 红线（不改）**：不改单向商家已读、AI 永不产生已读、800ms 真实 2D 可见门禁、历史不回填、AI 告知 v1.2 文案与门禁、以及 `privacy` v1.3。
- **既有应用轮询/SSE 上限/全局限流治理**：既有 30s `GET /config/registry`、每用户默认 5 条 SSE 连接上限、降级 10s `useCsDegradedPolling` 及默认 `API_RATE_LIMIT_MAX=300` 属存量全局机制，P2 不擅自提高全局限流、不改既有轮询策略；若需在默认限流下支持 8 端同时可见工作台，单列后续项由 Owner 决策。
- **独立 P1（售后工单页 `aiDisclosureVersion` 2D 可视区门禁）与通知基线未缓存分页竞态**：保持独立后续项，不纳入 P2。
- **基础设施与工作流（不改）**：不修改 `.github/workflows/*`、`Dockerfile*` 或依赖版本；不新增 WebSocket / MQ / 微服务（`docker-compose.prod.yml` 仅按既有必过门禁 `scripts/check-compose-env.mjs` 透传 5 项新 `CS_PRESENCE_*` 环境变量，零拓扑/服务/资源变更）。

## AGENTS.md Hard Constraints Touched

| 约束域 | 本变更触及点与合规方案 |
|---|---|
| 模块边界（`AG-05` / 前端 `FE-02`） | `server/src/lib/csPresence.ts` 与 `server/src/lib/csPresenceSync.ts` 位于 `lib/` 且零 `modules/*` 导入，供所有业务模块单向下调，无新增循环依赖；前端所有请求（含 `pagehide` `keepalive` 释放）统一经 `src/api/client.ts` + `src/api/merchantSupport.ts`。 |
| 授权与防枚举（404 vs 403） | `/heartbeat` 与 `GET /presence` 强校验 `read`；`/release` 允许 `any` 必填 `expectedTenureKey` 仅清本人同 `sid` 租约且仅返 `{ ok, presenceMode, released }`；非店主不可见同事邮箱，任何成员不可见他人 `leaseId`/`sid`；买家仅得粗粒度 4 态 `shopCsStatus`。 |
| 并发与后台任务（`AG-03`） | 绝不持 PG 锁执行 Redis 网络 I/O；单槽原子 Lua 维护 `leases`/`users`/`active_shops`/`seq`/`dirty`/`tenureFloor`/`revoked_sid`；扫描任务严格走 `defineLeasedCron`（`CronLease`）且仅在 `REDIS_ENABLED=true` 时注册。 |
| 配置与时间（`AG-02`） | 新增 5 项环境变量在 `server/src/config/index.ts` 用 Zod 严格校验并同步 `.env.example`；租约 TTL 使用 Redis `TIME`，禁用宿主机本地日期 API。 |
| 前端样式红线 | 严禁 Tailwind `var()` 透明度后缀，全部经 `tailwindVarOpacity.test.ts` 守卫。 |
| 资金与数据库迁移 | **未触及**。 |

## Capabilities

### New Capabilities
- `multi-cs-redis-presence`: 单槽原子 Redis 心跳 TTL 判活、每页实例独立多端租约（含部分删除重算索引与稳态摘要续期）、`tenureFloor` 单调任职期地板与精确 `sid` 事务后清理、插入前预淘汰上限及诚实降级。
- `multi-cs-shop-status-sync`: 对齐 `orders.existing.write` 的四步可恢复店铺在线聚合、`seq + dirty + digest` 状态机与代次绑定收件人差集尾沿节流推送、条件注册 `CronLease` 扫描器及全站双端防乱序公共状态组件。

### Impact
- **Config / Docs**: `server/src/config/index.ts`、`.env.example`、`docker-compose.prod.yml`（仅 5 项 `CS_PRESENCE_*` 透传）。
- **Backend**: `server/src/lib/redis.ts`、`server/src/lib/realtimeCsSync.ts`、`server/src/lib/csPresence.ts`、`server/src/lib/csPresenceSync.ts`、`server/src/lib/metrics.ts`、`server/src/modules/support/*`、`server/src/modules/preSales/*`、`server/src/modules/auth/*`、`server/src/modules/accountGovernance/service.ts`、`server/src/modules/merchantGovernance/lifecycle.ts`、`server/src/modules/admin/userAdmin.ts` & `merchantAdmin.ts`、`server/src/main.ts`。
- **Frontend**: `src/api/client.ts`、`src/api/merchantSupport.ts`、`src/types/support.ts`、`src/hooks/useMerchantCsPresence.ts`、`src/hooks/usePreSalesEntry.ts`、`src/components/support/ShopCsPresenceBadge.tsx`、`src/components/merchant/MerchantCsTeamPresenceStrip.tsx`、`src/pages/MerchantSupportPage.tsx`、`src/components/preSales/PreSalesEntryTrigger.tsx`、`PreSalesChatPanel.tsx`、`src/pages/PreSalesPage.tsx`、`SupportTicketPage.tsx`、`ProductDetailPage.tsx`、`src/components/catalog/productDetail/*`。
