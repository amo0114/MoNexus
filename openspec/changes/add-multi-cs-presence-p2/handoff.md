# Handoff: add-multi-cs-presence-p2

- Spec / 契约: `openspec/changes/add-multi-cs-presence-p2/`（`proposal.md`、`design.md`、`specs/*`、`tasks.md` — R7 方案已获 Astra `APPROVE`）
- 方案评审线: `[多客服 P1+P2 方案线 (Astra)](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Af71e2e8a-bd9e-40a6-abe0-fdf9f994c376%3Adelegate-task%3A20a654ed-945d-43b5-8176-0c4dd832df3a)`（R7 `APPROVE`，0 P0 / 0 P1 / 0 P2）
- 代码审查线: `[多客服 P1+P2 审查线 (Astra)](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Af71e2e8a-bd9e-40a6-abe0-fdf9f994c376%3Adelegate-task%3Amulti-cs-p1-code-review-r1)`（待发起 P2 代码 R1 复审）
- 写入负责人: gemini-4-neon (xhigh)（更新时间 2026-12-26）
- 分支 / worktree: `feat/multi-cs-p2` / `/root/projects/worktrees/feat-multi-cs-p2`
- 当前基线: `origin/develop@c5d497eb`（P1 PR #524 已获 Owner 批准并 squash 合入 `develop`）

## 已完成（附验证证据）
- 按已批准 R7 OpenSpec 完成多客服 P2 全栈实施（零 DB Schema/迁移变更、零新 IM/WebSocket/MQ/微服务、零红线修改；`docker-compose.prod.yml` 仅按既有必过门禁 `scripts/check-compose-env.mjs` 透传 5 项新 `CS_PRESENCE_*` 环境变量）：
  1. **配置与单槽原子 Redis 引擎**：`server/src/config/index.ts`、`.env.example`、`docker-compose.prod.yml`、`server/src/lib/redis.ts`、`server/src/lib/cache.ts`、`server/src/lib/realtimeCsSync.ts`、`server/src/lib/metrics.ts`、`server/src/lib/csPresence.ts`（10 条单槽原子 Lua 脚本 + `buildCanonicalMerchantDigest`）。
  2. **无循环四步可恢复聚合同步层、路由、全链路事务后清理与 `CronLease` 扫描器**：`server/src/lib/csPresenceSync.ts`、`server/src/modules/support/csPresenceService.ts`、`csPresenceSweepCron.ts`、`csDutyState.ts`、`merchantMembers.ts`、`merchantController.ts`、`routes.ts`、`schema.ts`、`serializers.ts`、`tickets.ts`、`server/src/modules/preSales/*`、`server/src/modules/auth/*`、`server/src/modules/accountGovernance/service.ts`、`server/src/modules/merchantGovernance/lifecycle.ts`、`server/src/main.ts`。
  3. **前端每页实例隔离心跳、防乱序保护、严格 429 退避与全站双端公共组件**：`src/api/client.ts`、`src/api/merchantSupport.ts`、`src/types/support.ts`、`src/hooks/useMerchantCsPresence.ts`、`src/hooks/usePreSalesEntry.ts`、`src/components/support/ShopCsPresenceBadge.tsx`、`src/components/merchant/MerchantCsTeamPresenceStrip.tsx`、以及 7 处买家触点与 3 处商家工作台触点。
  4. **测试覆盖**：`server/src/__tests__/multi-cs-p2-presence-redis.test.ts`（CI 注入模式 + 本地真实 Redis 7）、`server/src/__tests__/config-realtime-guards.test.ts`、`src/hooks/useMerchantCsPresence.test.tsx`、`src/components/support/ShopCsPresenceBadge.test.tsx`、`src/components/merchant/MerchantCsP2Presence.test.tsx`。

### 本地全量门禁验证（提交前）
| 命令 | 退出码 | 结果摘要 |
|---|---:|---|
| `NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build` | 0 | 后端 TypeScript 编译与 `check:build` 通过 |
| `npm run lint` | 0 | 0 errors, 64 warnings（未超出 65 预算，0 新增警告） |
| `npm run build` | 0 | 前端类型检查与 Vite 构建通过 |
| `npm run test:architecture && npm run check:architecture && npm run check:migrations && npm run verify:compose-production-deploy && openspec validate add-multi-cs-presence-p2 --strict && git diff --check origin/develop` | 0 | 全部架构/Compose 环境变量/迁移/部署契约/OpenSpec/空白检查通过 |
| `npm test` | 0 | 全量前端测试 332/332 文件，3,024/3,024 用例全通过 |
| 17 套受影响后端 PG 16 集成套件（`REDIS_ENABLED=false`） | 0 | 17/17 文件，170/170 用例全通过（含 P1/P2/auth/governance/support/preSales/config/metrics） |
| `REDIS_ENABLED=true REQUIRE_REAL_REDIS_TESTS=true` 真实 Redis 7 + PG 16（`multi-cs-p2-presence-redis.test.ts` + `cacheRevocation.test.ts`） | 0 | 2/2 文件，13/13 用例全通过（实跑全部 10 条 Redis 7 Lua 脚本与真实 TTL/过期扫描） |

- **尚未执行**：Playwright E2E（待创建携带 `run-e2e` 标签的 PR 后由 GitHub Actions 全量执行）、Astra 代码独立复审。

## 待完成
- 提交 `feat/multi-cs-p2` 并向固定 Astra 审查线发起 P2 代码 R1 独立复审，循环修复直至 `APPROVE`
- 推送 `feat/multi-cs-p2` 并创建独立 PR（`base: develop`，创建即带 `run-e2e` 标签），逐项核对 CI 至 `CI OK`
- 停下等待 Owner 批准合入 `develop`（不自行合并/发版/部署）
- 另登记独立 P1（售后工单页 `aiDisclosureVersion` 2D 可视区门禁）保持独立后续项，未纳入 P2
