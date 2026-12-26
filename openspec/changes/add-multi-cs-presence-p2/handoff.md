# Handoff: add-multi-cs-presence-p2

- Spec / 契约: `openspec/changes/add-multi-cs-presence-p2/`（`proposal.md`、`design.md`、`specs/*`、`tasks.md` — R7 方案已获 Astra `APPROVE`）
- 方案评审线: `[多客服 P1+P2 方案线 (Astra)](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Af71e2e8a-bd9e-40a6-abe0-fdf9f994c376%3Adelegate-task%3A20a654ed-945d-43b5-8176-0c4dd832df3a)`（R7 `APPROVE`，0 P0 / 0 P1 / 0 P2）
- 代码审查线: `[多客服 P1+P2 审查线 (Astra)](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Af71e2e8a-bd9e-40a6-abe0-fdf9f994c376%3Adelegate-task%3Amulti-cs-p1-code-review-r1)`（R1 `REQUEST_CHANGES`：0 P0 / 7 P1 / 6 P2 / 1 P3，全部 14 项已修复并回归通过，待送 R2 复审）
- 写入负责人: gemini-4-neon (xhigh)（更新时间 2026-12-26）
- 分支 / worktree: `feat/multi-cs-p2` / `/root/projects/worktrees/feat-multi-cs-p2`
- 当前基线: `origin/develop@c5d497eb`（P1 PR #524 已获 Owner 批准并 squash 合入 `develop`）

## 已完成（附验证证据）
- 按已批准 R7 OpenSpec 完成多客服 P2 全栈实施（commit `3695c0f9`），并完成 Astra R1 代码审查全部 14 项发现（`P1-01`..`P1-07`、`P2-01`..`P2-06`、`P3-01`）的修复与回归（本轮 commit）：
  1. **R1 Lua 与同步边界修复**：
     - `P1-01`（`server/src/lib/csPresence.ts`）：`RELEASE_LEASE_LUA` 与 `CLEAR_TENURE_OR_SESSIONS_LUA` 在裁剪 `expiredSelf` 前先捕获 `initialActiveScore` 与 `hadEntryBefore`，并结合 `overdueOrphan` 保证自然过期后的迟到释放/会话清理不丢失 `active_shops` 扫描项，且 `LP:<uid>` / `LF:<uid>` 正确区分。
     - `P1-02`（`server/src/lib/csPresence.ts`）：`CLEAR_TENURE_OR_SESSIONS_LUA`（`sessions` 与 `revoke_tenure` 两条路径对称）当 `prunedOther > 0` 或 `overdueOrphan` 时强制 `effectiveForceFull = 1`，避免已通知收件人差集吞掉同店同事并发过期的刷新通知。
     - `P1-05`（`server/src/lib/csPresence.ts`）：`READ_AND_PRUNE_SHOP_LEASES_LUA`（`passive_read`）按 `mTenure == expectedTenureKey && embStaff == expectedStaffId` 只投影当前任职期活跃租约且不破坏旧任职期键。
     - `P1-06`（`server/src/modules/support/csPresenceService.ts`）：`verifyLiveSessionAndMember` 任意 PG 异常均 `try/catch` 回滚本次租约（记录 `heartbeat_rollback` 错误指标）后再抛出。
     - `P2-03`（`server/src/lib/csPresenceSync.ts`、`csPresenceService.ts`）：新增纯 PG 降级读 `readDegradedMerchantShopPresence`，写入失败与写后同步失败两类抖动均保持外层 `ok`/`presenceMode`/`activeLeaseCount`/`leaseExpiresAt` 与内层 `shopPresence.presenceMode` 严格一致。
     - `P2-06`（`server/src/modules/auth/sessionService.ts`）：`revokeRefreshSessionByTokenHash` 仅在 `revokedRows > 0` 时返回 `sessionId`，重复注销零多余 Redis 写入。
     - `P3-01`（`openspec/changes/add-multi-cs-presence-p2/design.md`）：§2.3 与实际 `;` 分隔符及 `digestKey` 外层 `|` 解析契约对齐并补 round-trip 断言。
  2. **R1 前端防乱序与实时名册修复**：
     - `P1-03` / `P1-04`（`src/hooks/useMerchantCsPresence.ts`）：`handleRequestFailure` 在所有错误分支前统一校验 `captured.reqSeq < lastCommittedSeqRef.current` 并推进提交序号；成功回包路径先判乱序再清除 429 退避或重排定时器。
     - `P2-01` / `P2-02` / `P2-04`（`src/hooks/useMerchantCsPresence.ts`）：隐藏页心跳周期修正为 `min(60000, floor(ttl / 2))`；`shopPresence === null` 时触发任职期冲突回调且保持定时器续跑；提交前校验回包 `dutyTenureKey`/`leaseId` 与 `self.userId`。
     - `P2-05`（`src/pages/MerchantSupportPage.tsx`）：打开中的 `ConversationSheet` 售后分派下拉实时合并匹配的 `shopPresence.members`，撤销客服立即消失、新入职客服实时出现。
  3. **R1 测试补齐（`P1-07` + 全项回归）**：
     - `server/src/__tests__/multi-cs-p2-presence-redis.test.ts`：补齐全部 5 处 `P1-07` 缺口（纯 30s 真实年龄验证不提前 `DEFER`、双成员冷店并发 PG 值班写双向顺序 A→B / B→A + 跨操作交错、键级 `sid` 清理断言 + 重复注销零 `eval` + 真实 `resetPasswordWithToken` / `refreshAccessToken` 重放、治理幂等重放零 `eval` 与 `seq` 不变、`COMMIT_SHOP_DIGEST_LUA` 写前故障注入 + 真实第二批 `runCsPresenceExpirySweepBatch` 接手），以及覆盖 `P1-01/02/05/06`、`P2-03`、`P3-01` 的对抗回归用例。
     - `src/hooks/useMerchantCsPresence.test.tsx` 与 `src/components/merchant/MerchantCsP2Presence.test.tsx` 补齐 `P1-03/04`、`P2-01/02/04/05` 单测与组件回归。

### R1 修复后全量门禁验证
| 命令 | 退出码 | 结果摘要 |
|---|---:|---|
| `NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build` | 0 | 后端 TypeScript 编译与 `check:build` 通过 |
| `npm run lint` | 0 | 0 errors, 64 warnings（未超出 65 预算，0 新增警告） |
| `npm run build` | 0 | 前端类型检查与 Vite 构建通过 |
| `npm run test:architecture && npm run check:architecture && npm run check:migrations && npm run verify:compose-production-deploy && openspec validate add-multi-cs-presence-p2 --strict && git diff --check origin/develop` | 0 | 全部架构/Compose 环境变量/迁移/部署契约/OpenSpec/空白检查通过 |
| `npm test` | 0 | 全量前端测试 332/332 文件，3,027/3,027 用例全通过 |
| `REDIS_ENABLED=true REQUIRE_REAL_REDIS_TESTS=true` 真实 Redis 7 + PG 16（`multi-cs-p2-presence-redis.test.ts` + `cacheRevocation.test.ts`） | 0 | 2/2 文件（8/8 + 6/6 = 14/14 用例）全通过 |
| `REDIS_ENABLED=false` 受影响后端 PG 16 集成套件（10 套：`multi-cs-p2-presence-redis`、`config-realtime-guards`、`auth-sessions`、`auth`、`multi-cs-p1-access-and-duty`、`support-merchant-conversations`、`cs-read-receipts`、`cs-realtime-and-auth`、`pre-sales-conversations`、`support-tickets`） | 0 | 10/10 文件，110/110 用例全通过 |

- **尚未执行**：Playwright E2E（待获 Astra `APPROVE` 后推送分支并创建携带 `run-e2e` 标签的 PR 由 GitHub Actions 全量执行）。

## 待完成
- 提交 R1 修复 commit 并向固定 Astra 审查线发起 P2 代码 R2 复审，直至 `APPROVE`
- 推送 `feat/multi-cs-p2` 并创建独立 PR（`base: develop`，创建即带 `run-e2e` 标签），逐项核对 CI 至 `CI OK`
- 停下等待 Owner 批准合入 `develop`（不自行合并/发版/部署）
- 另登记独立 P1（售后工单页 `aiDisclosureVersion` 2D 可视区门禁）保持独立后续项，未纳入 P2
