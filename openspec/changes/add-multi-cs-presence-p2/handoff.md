# Handoff: add-multi-cs-presence-p2

- Spec / 契约: `openspec/changes/add-multi-cs-presence-p2/`（`proposal.md`、`design.md`、`specs/*`、`tasks.md` — R7 方案已获 Astra `APPROVE`）
- 方案评审线: `[多客服 P1+P2 方案线 (Astra)](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Af71e2e8a-bd9e-40a6-abe0-fdf9f994c376%3Adelegate-task%3A20a654ed-945d-43b5-8176-0c4dd832df3a)`（R7 `APPROVE`，0 P0 / 0 P1 / 0 P2）
- 代码审查线: `[多客服 P1+P2 审查线 (Astra)](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Af71e2e8a-bd9e-40a6-abe0-fdf9f994c376%3Adelegate-task%3Amulti-cs-p1-code-review-r1)`（R1 14 项已闭环于 `28185817`；R2 6 项已闭环于 `7c6f7dd5`；R3 1 项 P1 + 1 项 P3 已修复，待送 R4 复审至 `APPROVE`）
- 写入负责人: gemini-4-neon (xhigh)（更新时间 2026-12-27）
- 分支 / worktree: `feat/multi-cs-p2` / `/root/projects/worktrees/feat-multi-cs-p2`
- 当前基线: `origin/develop@c5d497eb`（P1 PR #524 已获 Owner 批准并 squash 合入 `develop`）

## 已完成（附验证证据）
- 初始全栈实施 commit `3695c0f9` + R1 修复 `28185817` + R2 修复 `7c6f7dd5` + R3 修复（本轮 commit，零后端代码变更）：
  1. **`R3-P1-01`（过期在途旧心跳不得吞掉续期或短 429 恢复定时器）**：`src/hooks/useMerchantCsPresence.ts` 新增 `hasActiveEligibleHeartbeat()` / `hasActiveEligibleRequest()`（仅把 `seq > lastCommittedSeqRef.current` 视为仍在途有效请求，已被更新结果淘汰的慢请求不再阻塞后续定时器、`visibilitychange`、`all.visible` 或 `cs.merchant`），并在 `sendHeartbeat` / `fetchPresenceSnapshot` 两个 `finally` 中通过 `ensureTimerAfterRequestSettled(captured)` 强制不变量：只要当前 `scopeEpoch` + `leaseEpoch` 仍有效、未 `stoppedForScopeRef`、无在途有效心跳且 `timerRef.current === null`，必调用 `scheduleNextTimer()`（严格遵守既有 429 退避窗）。
  2. **`R3-P3-01`（设计文档元数据契约同步）**：`openspec/changes/add-multi-cs-presence-p2/design.md` §3.2 与 §3.3 同步 5 段元数据格式（末尾 `writeToken`）及 `RELEASE_LEASE_LUA` 可选 `expectedWriteToken` CAS 补偿与普通释放契约。

### R3 修复后全量门禁验证
| 命令 | 退出码 | 结果摘要 |
|---|---:|---|
| `npx vitest run src/hooks/useMerchantCsPresence.test.tsx` | 0 | 14/14 通过（含 `R3-P1-01` 5 组对抗回归：慢 A + 快 B 200/网络错/短 429 + `GET /presence` 抢占慢心跳与慢挂载心跳） |
| `npm run lint` | 0 | 0 errors, 64 warnings（未超出 65 预算，0 新增警告） |
| `npm run build` | 0 | 前端类型检查与 Vite 构建通过 |
| `npm run test:architecture && npm run check:architecture && npm run check:migrations && npm run verify:compose-production-deploy && openspec validate add-multi-cs-presence-p2 --strict && git diff --check origin/develop` | 0 | 全部架构/Compose 环境变量/迁移/部署契约/OpenSpec/空白检查通过 |
| `npm test` | 0 | 全量前端测试 332/332 文件，3,030/3,030 用例全通过 |
| 后端构建 + 真实 Redis 7 + PG 16 双模式（已于 `7c6f7dd5` 全绿，本轮零 `server/` 变更） | 0 | `server build` + Real Redis 7 (14/14) + `REDIS_ENABLED=false` (37/37) 全通过 |

- **尚未执行**：Playwright E2E（待获 Astra `APPROVE` 后推送分支并创建携带 `run-e2e` 标签的 PR 由 GitHub Actions 全量执行）。

## 待完成
- 提交 R3 修复 commit 并向固定 Astra 审查线发起 P2 代码 R4 复审（Owner 已预授权修复-复审循环直至 `APPROVE`）
- 推送 `feat/multi-cs-p2` 并创建独立 PR（`base: develop`，创建即带 `run-e2e` 标签），逐项核对 CI 至 `CI OK`
- 停下等待 Owner 批准合入 `develop`（不自行合并/发版/部署）
- 另登记独立 P1（售后工单页 `aiDisclosureVersion` 2D 可视区门禁）保持独立后续项，未纳入 P2
