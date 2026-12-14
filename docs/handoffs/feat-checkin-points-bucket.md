# Handoff: feat-checkin-points-bucket

- Spec / 契约: `docs/handoffs/feat-checkin-points-bucket.contract.md`
- 方案评审线程: `mcp:launch:03a6d27e689f1c14814cf315e718daadcc9715950f223cc388e9fe30fc9caf27`（Astra 已认可修订后实施方案）
- 审查记录: 无（待实现完成后新建独立 Astra review 线程审查）
- 写入负责人: Antigravity (neon xhigh, qiuqiuren 接续)（更新时间 2026-12-14）
- 分支 / worktree: `feat/checkin-points-bucket` / `/root/projects/MoNexus-new`
- Base: `origin/develop@84185493`；已验证 revision: 实施中（Stage 1 即将提交）
- 隔离资源: 测试库 `monexus_test_checkin_bucket`（Owner 已调整为 `monexus`，与 `monexus_test` 隔离）、未启动 dev server

## 接续盘点摘要
- 上一 neon 实例在 Stage 1 完成后因额度上限中断，遗留工作区未提交修改：Schema 扩展、3 个迁移（含 2 个单语句 `CONCURRENTLY` 索引）、`systemConfig`（`checkinDeductMaxBps` / `checkinPointsTtlDays`）、`server/src/lib/pointBuckets.ts` 及单测；无残留后台进程。
- 工作区另有一份不相关的未跟踪文件 `docs/reviews/2026-12-13-red-team-review-r1.md`，按规则保持原样不提交、不删除。

## 已完成（附证据）
- Stage 1（Schema + 3 个迁移 + `systemConfig` + `pointBuckets` 纯数学与上海时间工具 + `seed.ts`/`helpers.ts` 兼容）：
  - `npm run check:migrations` — exit 0
  - `npm run check:architecture && npm run test:architecture` — exit 0
  - `npm --prefix server test -- src/lib/pointBuckets.test.ts src/__tests__/system-config.test.ts` — exit 0 (30/30 passed)

## 待完成
- Stage 2: `wallet` 双桶核心、FEFO、锁后惰性/实时过期与 7 天一次宽限 + `governance/worker` 过期 Cron 与指标 + 集成测试
- Stage 3: `points` / `checkout` / `orders` / `products` / `recharge` / `payment` / `merchandising` / `auth` / `admin` / `chatbot` 接入与集成测试
- Stage 4: 存量只读盘点与幂等迁移脚本及测试
- Stage 5: 《积分规则》v2.0 草案与契约校验
- Stage 6: 前端双余额全链路 UI 与单测
- Stage 7: 全量本地验证与交接更新
- Stage 8: 独立 Astra Review、修复复核、推送并开 PR 到 `develop`

## 已批准的设计决策
- 见 `docs/handoffs/feat-checkin-points-bucket.contract.md` §1。

## 风险与阻断
- 无阻断。注意保留 `GVIntegrityIssue.type` 既有契约枚举（`balance_source_mismatch` / `frozen_source_mismatch`），分桶偏差汇总归入该两类巡检项而不破坏 `governance-v1` 契约。

## 验证记录
| 命令 | 结果（exit code） | revision |
|---|---|---|
| `npm run check:migrations` | 0 | working tree (pre-commit Stage 1) |
| `npm run check:architecture && npm run test:architecture` | 0 | working tree (pre-commit Stage 1) |
| `REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000 npm --prefix server test -- src/lib/pointBuckets.test.ts src/__tests__/system-config.test.ts` | 0 (30/30) | working tree (pre-commit Stage 1) |

## 未运行 / 无法验证
- 后端全量测试、前端单测/构建、E2E、独立审查 — 待后续阶段完成。

## 下一步
- 提交 Stage 1，进入 Stage 2 实施 `wallet` 双桶核心与过期/宽限逻辑。
