# Handoff: add-multi-cs-presence-p2

- Spec / 契约: `openspec/changes/add-multi-cs-presence-p2/`（`proposal.md`、`design.md`、`specs/*`、`tasks.md` — R7 方案已获 Astra `APPROVE`）
- 方案评审线: `[多客服 P1+P2 方案线 (Astra)](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Af71e2e8a-bd9e-40a6-abe0-fdf9f994c376%3Adelegate-task%3A20a654ed-945d-43b5-8176-0c4dd832df3a)`（R7 `APPROVE`，0 P0 / 0 P1 / 0 P2）
- 代码审查线: `[多客服 P1+P2 审查线 (Astra)](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Af71e2e8a-bd9e-40a6-abe0-fdf9f994c376%3Adelegate-task%3Amulti-cs-p1-code-review-r1)`（R1 14 项已闭环于 `28185817`；R2 `REQUEST_CHANGES`：0 P0 / 5 P1 / 1 P2，全部 6 项已修复并双模式全绿，待送 R3 复审）
- 写入负责人: gemini-4-neon (xhigh)（更新时间 2026-12-27）
- 分支 / worktree: `feat/multi-cs-p2` / `/root/projects/worktrees/feat-multi-cs-p2`
- 当前基线: `origin/develop@c5d497eb`（P1 PR #524 已获 Owner 批准并 squash 合入 `develop`）

## 已完成（附验证证据）
- 初始全栈实施 commit `3695c0f9` + R1 全部 14 项修复 commit `28185817` + R2 全部 6 项发现修复（本轮 commit）：
  1. **`R2-P1-01`（每心跳唯一 `writeToken` CAS 回滚）**：`server/src/lib/csPresence.ts` 在 `HEARTBEAT_LEASE_LUA` `metaKey` 写入第 5 段 `writeToken`，`RELEASE_LEASE_LUA` 支持可选 `expectedWriteToken` 并在不匹配时原子返回 `TOKEN_MISMATCH` 不删除较新续期；`server/src/modules/support/csPresenceService.ts` 为每次心跳生成 `randomBytes(12).toString('hex')` 并仅在异常/失权补偿回滚时传入 `expectedWriteToken`，普通 `POST /presence/release` 保持原语义。
  2. **`R2-P1-02`（自身自然过期强制全员通知）**：`server/src/lib/csPresence.ts` `CLEAR_TENURE_OR_SESSIONS_LUA`（`sessions` 与 `revoke_tenure` 对称）计算 `selfNaturalExpiry = (hadEntryBefore and prevCount == 0 and nextCount == 0)`，为真时强制 `effectiveForceFull = 1` 且 `coldHint = 'LP:' .. userId`（无同事过期与孤儿时），即使同店仍有其他成员在线且治理撤销另一无租约会话，也不再吞掉店主自然过期商家通知。
  3. **`R2-P1-03`（在途较新 200 不得提前清除 429 退避且并发 429 不缩短窗口）**：`src/hooks/useMerchantCsPresence.ts` 新增 `backoffMinReqSeqRef` 在收到 429 时锁定当前最大已发 `requestSeqRef.current`，并使用 `Math.max(backoffUntilMsRef.current, now + delayMs)`；仅当退避到期后新发出的请求（`captured.reqSeq > backoffMinReqSeqRef.current && Date.now() >= backoffUntilMsRef.current`）返回 200 才清除退避与 `rateLimited`。
  4. **`R2-P1-04`（BFCache 轮换失效旧请求代次且保留 429 退避）**：`src/hooks/useMerchantCsPresence.ts` 新增 `leaseEpochRef`、`captured.leaseEpoch`/`captured.leaseId` 及按 `reqSeq` 隔离的 `inFlightHeartbeatSeqsRef`/`inFlightSnapshotSeqsRef`；`pageshow(persisted=true)` 递增 `leaseEpochRef` 并清空旧在途集合（同时保留有效 `backoffUntilMsRef`/`backoffMinReqSeqRef` 并续排退避定时器），确保轮换前 200 不写旧快照、401 不停止新租约续期、`finally` 不干扰新请求。
  5. **`R2-P1-05`（冷店初态独立复位 + 跨操作双回调恰好一次断言）**：`server/src/__tests__/multi-cs-p2-presence-redis.test.ts` 新增 `resetCleanColdShop` 显式清空全店 Redis 键并复位 3 成员为 `offline`，覆盖 A→B、B→A、以及双向跨操作交错（A 值班提交 → 店主离线心跳抢占 → 迟到 A 回调；以及反向店主离线心跳边沿 → A 值班回调抢占 → 迟到心跳收敛）并断言累计买家推送恰好 1 次。
  6. **`R2-P2-01`（显式降级且 `shopPresence: null` 时外层保持降级）**：`server/src/lib/csPresenceSync.ts` 新增 `readMerchantShopPresenceWithMode`；`server/src/modules/support/csPresenceService.ts` 边沿与稳态路径均透传显式 `presenceMode`，只要 `effectivePresenceMode !== 'redis'` 一律返回 `ok: false, activeLeaseCount: null, leaseExpiresAt: null`。

### R2 修复后全量门禁验证
| 命令 | 退出码 | 结果摘要 |
|---|---:|---|
| `NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build` | 0 | 后端 TypeScript 编译与 `check:build` 通过 |
| `npm run lint` | 0 | 0 errors, 64 warnings（未超出 65 预算，0 新增警告） |
| `npm run build` | 0 | 前端类型检查与 Vite 构建通过 |
| `npm run test:architecture && npm run check:architecture && npm run check:migrations && npm run verify:compose-production-deploy && openspec validate add-multi-cs-presence-p2 --strict && git diff --check origin/develop` | 0 | 全部架构/Compose 环境变量/迁移/部署契约/OpenSpec/空白检查通过 |
| `npm test` | 0 | 全量前端测试 332/332 文件，3,029/3,029 用例全通过（含 `R2-P1-03`/`R2-P1-04` 专项回归） |
| `REDIS_ENABLED=true REQUIRE_REAL_REDIS_TESTS=true` 真实 Redis 7 + PG 16（`multi-cs-p2-presence-redis.test.ts` + `cacheRevocation.test.ts`） | 0 | 2/2 文件（8/8 + 6/6 = 14/14 用例）全通过（含 `R2-P1-01/02/05`、`R2-P2-01` 真实 Redis 7 回归） |
| `REDIS_ENABLED=false` PG 16（`multi-cs-p2-presence-redis`、`multi-cs-p1-access-and-duty`、`auth-sessions`） | 0 | 3/3 文件（8/8 + 7/7 + 22/22 = 37/37 用例）全通过 |

- **尚未执行**：Playwright E2E（待获 Astra `APPROVE` 后推送分支并创建携带 `run-e2e` 标签的 PR 由 GitHub Actions 全量执行）。

## 待完成
- 提交 R2 修复 commit 并向固定 Astra 审查线发起 P2 代码 R3 复审，直至 `APPROVE`
- 推送 `feat/multi-cs-p2` 并创建独立 PR（`base: develop`，创建即带 `run-e2e` 标签），逐项核对 CI 至 `CI OK`
- 停下等待 Owner 批准合入 `develop`（不自行合并/发版/部署）
- 另登记独立 P1（售后工单页 `aiDisclosureVersion` 2D 可视区门禁）保持独立后续项，未纳入 P2
