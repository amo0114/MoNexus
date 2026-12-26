# Tasks: add-multi-cs-presence-p2

## 1. 配置、指标与单槽原子 Redis 租约层
- [x] 1.1 在 `server/src/config/index.ts` 新增 5 项 Zod 严格校验环境变量（`CS_PRESENCE_LEASE_TTL_MS=120000`、`CS_PRESENCE_HEARTBEAT_INTERVAL_MS=45000`、`CS_PRESENCE_SWEEP_INTERVAL_MS=15000`、`CS_PRESENCE_MAX_LEASES_PER_MEMBER=8`、`CS_PRESENCE_MERCHANT_SYNC_COOLDOWN_MS=5000`，含 `2 * interval <= ttl` 联合校验与 `0` 冷却放行），同步 `.env.example`、`docker-compose.prod.yml`（仅 5 项透传满足 `check-compose-env.mjs`）与 `config-realtime-guards.test.ts`
- [x] 1.2 在 `server/src/lib/redis.ts` 修正 `isRedisConfigured()` 尊重 `redisForTests`（与 `getRedis()` 一致）；在 `server/src/lib/cache.ts` 测试重置同步清理 `{cs:presence:v1}:*`；在 `server/src/lib/realtimeCsSync.ts` 新增非破坏性 `publishCsSyncBestEffortWithOutcome` 区分 `sent | disabled | invalid | error`；在 `server/src/lib/metrics.ts` 新增 4 项 presence 指标
- [x] 1.3 新增 `server/src/lib/csPresence.ts`（零 `modules/*` 导入，100% 经 `RedisLike.eval` + `{cs:presence:v1}` 同槽 hash-tag）：实现统一辅助函数与全部 10 条原子 Lua 及 `buildCanonicalMerchantDigest`

## 2. 无循环四步聚合同步层、路由、全链路联动与 `CronLease` 扫描器
- [x] 2.1 新增 `server/src/lib/csPresenceSync.ts`（零 `modules/*` 导入，满足 `AG-05`）：实现 `merchantCanHandleManualCs`（穷举对齐 `orders.existing.write`）、零 Redis I/O 的 `computeShopPgStateSignature(tx, merchantId)`、安全被动读、严格四步可恢复收敛 `reconcileAndPublishShopPresence`、`originSeq` 绑定收件人差集、经 `publishCsSyncBestEffortWithOutcome` 精确上报指标、跨通道 200 上限批量封禁推送、以及先写墓碑再读反向索引的精确 `sid` / 任职期事务后清理入口
- [x] 2.2 新增 `server/src/modules/support/csPresenceService.ts` 并在 `schema.ts`、`merchantController.ts`、`routes.ts` 接入 `POST /presence/heartbeat`、`POST /presence/release`、`GET /presence` 与 `assignableMembers` 可选在线字段
- [x] 2.3 在 `server/src/modules/preSales/service.ts`、`serializers.ts`、`server/src/modules/support/tickets.ts`、`serializers.ts` 为买家 `/pre-sales/entry`、`/pre-sales/:conversationNo`（全量与增量）、商家售后 `/support/tickets/:ticketNo`（排除平台工单）补充粗粒度 `shopCsStatus`（安全被动读）
- [x] 2.4 接入全量外层事务提交后精确清理与同步（PG 事务内零 Redis I/O、零盲目 `all_user`、治理幂等重放零副作用、已通知收件人严格绑定 `originSeq`）：`csDutyState.ts`、`merchantMembers.ts`、`auth/service.ts`、`auth/sessionService.ts`、`auth/sessionIssuance.ts`、`auth/registrationService.ts`、`auth/passwordService.ts`、`auth/mfaService.ts`、`accountGovernance/service.ts`、`merchantGovernance/lifecycle.ts`
- [x] 2.5 新增 `server/src/modules/support/csPresenceSweepCron.ts`（`defineLeasedCron` / `CronLease`，批 100 最老优先 + `DEFER_FAILED_SHOP_LUA` 防饥饿 + 逾期延迟指标）并在 `server/src/main.ts` 仅当 `config.processRole !== 'api' && config.redisEnabled` 时注册启动并在 `shutdown()` 停止

## 3. 前端每页实例心跳 Hook、防乱序保护与全站双端公共组件
- [x] 3.1 在 `src/api/client.ts` 新增会话校验的 `sendAuthedKeepalivePost`，在 `src/types/support.ts` 与 `src/api/merchantSupport.ts` 补充 P2 类型与 API 封装（完全对齐后端 6 态 `CsPresenceState` 与 `summary` 契约）
- [x] 3.2 新增 `src/hooks/useMerchantCsPresence.ts`（每页内存独立 `leaseId`、BFCache 轮换、共享请求序号与完整作用域防乱序、安全 `keepalive` 释放、45s 可见 / `min(60000, floor(ttl/2))` 隐藏心跳、降级 SSE 零 10s `/presence` 轮询、严格遵守 `429 Retry-After`、`403`/`409`/`401` 处理）
- [x] 3.3 新增公共组件 `src/components/support/ShopCsPresenceBadge.tsx`（`pill` + `compact`）并在 `usePreSalesEntry.ts` 实现入口 3 分钟新鲜度保护与回前台静默刷新；一次性接入全站 7 处买家触点（`PreSalesEntryTrigger`、`DesktopPurchasePanel`、`ProductDetailTablet`、`MobilePurchaseBar` 含 `lockedSnapshot`、`ProductDetailPage`、`PreSalesPage`、`PreSalesChatPanel` 与 `SupportTicketPage`）
- [x] 3.4 新增公共组件 `src/components/merchant/MerchantCsTeamPresenceStrip.tsx`（含 `MerchantMemberPresenceBadge`）并接入 `MerchantSupportPage.tsx` 顶部、`StaffSheet` 在职列表及打开中的 `ConversationSheet` 分派选择器实时合并

## 4. 测试矩阵与全量门禁验证
- [x] 4.1 编写 `server/src/__tests__/multi-cs-p2-presence-redis.test.ts`（CI 注入模式 + 本地强制真实 Redis 7 `REDIS_ENABLED=true REQUIRE_REAL_REDIS_TESTS=true` + PG 16 双通过）与 `config-realtime-guards.test.ts` 增补
- [x] 4.2 编写前端单元与组件测试：`useMerchantCsPresence.test.tsx`、`ShopCsPresenceBadge.test.tsx`、`MerchantCsP2Presence.test.tsx` 并通过 `tailwindVarOpacity.test.ts` 与全量 `npm test`
- [ ] 4.3 送固定 Astra 审查线复审至 `APPROVE`，推分支并创建独立 P2 PR（`base: develop`，创建即带 `run-e2e` 标签），逐项核对 CI 至 `CI OK`，停下等待 Owner 批准合入 `develop`
