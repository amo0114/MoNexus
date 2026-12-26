# Handoff: add-multi-cs-access-p1

- Spec / 契约: `openspec/changes/add-multi-cs-access-p1/`（`proposal.md`、`design.md`、`specs/*`、`tasks.md` — R6 获批版）
- 方案评审线: `[多客服 P1+P2 方案线 (Astra)](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Af71e2e8a-bd9e-40a6-abe0-fdf9f994c376%3Adelegate-task%3A20a654ed-945d-43b5-8176-0c4dd832df3a)`（R6 `APPROVE`）
- 代码审查线: 即将创建固定单条 Astra 审查线（`多客服 P1+P2 审查线 (Astra)`）
- 写入负责人: gemini-4-neon (xhigh)（更新时间 2026-12-26）
- 分支 / worktree: `feat/multi-cs-p1` / `/root/projects/worktrees/feat-multi-cs-p1`
- Base: `origin/develop@49e4f931bd2c2712ffbb4de9e3db89e60a32fdae`
- 隔离资源: 独立临时 PostgreSQL 16.15 测试库 `monexus_test_multi_cs_p1`（仅用于本 worktree 串行验证）

## 已完成（附证据）
- **OpenSpec R6 终审通过**：Astra 方案线 R6 给出 `APPROVE`，独立 P1 售后 2D 可视区门禁确认另立独立 `fix/` PR。
- **数据库 Schema、6 个迁移与 4 类归档备份兼容**：
  - `server/prisma/schema.prisma` + 6 个迁移（`20261226150000_multi_cs_p1_schema`、`20261226150050_multi_cs_p1_backfill_and_validate` 及 4 条独立单语句 `CREATE INDEX CONCURRENTLY`）。
  - `server/src/modules/portable-backups/service.ts` 注册 `MULTI_CS_P1_TABLES` 与独立 `MULTI_CS_P1_TARGET_ONLY_PREAMBLE`（清理全部 P1 触发器、3 枚函数 `cs_policy_audit_immutable()` / `cs_sync_presales_last_handled()` / `cs_sync_support_ticket_last_handled()` 与 6 条反向 FK），在 PG 16.15 完成 `pre-M1` / `M1` / `pre-P1` / `full P1` 四版本真实归档恢复验证。
- **后端纯策略层、锁序、值班状态、共享开关与通知过滤**：
  - 新增 `server/src/lib/csAccessPolicy.ts`、`server/src/modules/support/csDutyState.ts`、`server/src/modules/support/csTeamPolicy.ts`；扩展 `httpError.ts`、`csLocks.ts`、`merchantCustomerService/*`、`support/*`、`preSales/*`、`notifications/service.ts`。
  - 全面落地 6 步判定序、`Slot 4.5` 与 `Slot 5 SH`、双任职期锚点（`assigneeStaffId` + `lastHandledStaffId`）、双代次 `publicReceiptEpoch`（含独立 `assignmentEpoch`）、`expectedTenureKey` + `expectedVersion` 双重 CAS、通用 `redacted_after_action` 安全回读及显式业务方向通知过滤。
- **前端公共组件、撤权清缓存与移动/桌面双端改造**：
  - 新增 `src/components/merchant/{merchantCsAccess.ts,MerchantCsDutyBar.tsx,MerchantCsReceptionBar.tsx,MerchantCsSharedReadControl.tsx}`；改造 `MerchantSupportPage.tsx`、`MerchantPreSalesSheet.tsx`、`useMerchantReadReceiptDwell.ts`、`NotificationRealtimeBridge.tsx`、`NotificationsPage.tsx`、`AnnouncementCenter.tsx`、`useNavBadgeSync.ts`、`notificationMerge.ts`。
  - 零 Tailwind `var()` 透明度后缀；对齐 `e2e/paid-customer-service.spec.ts` 中 2 处模拟 `/api/merchant-support/*` 响应夹具。

## 待完成
- 提交 `feat/multi-cs-p1` 本地代码并向固定 Astra 审查线发起独立代码审查，按发现循环修复至 `APPROVE`
- 推送 `feat/multi-cs-p1`、创建 PR（base `develop`，创建时即带 `run-e2e` 标签）、逐项核对 CI 至 `CI OK`
- 停下等待 Owner 批准合入 `develop`（不自行合并/发版/部署）

## 待 Owner 后续知悉（非阻塞）
1. **独立 P1（售后工单页 `aiDisclosureVersion` 缺 2D 可视区门禁）**：与 Astra 一致确认不纳入本 PR，另立小 `fix/` PR 同步修复 `SupportTicketPage.tsx` 与 `SupportNewPage.tsx`。
2. **隐私政策法律文本（`privacy` v1.3）**：未改 `privacy` 版本与 AI 告知 v1.2 文案，已在店主开关处提供平台隐私/审计责任告知与二次确认；若后续需补充条款，另起 `privacy` v1.4 变更。

## 验证记录
| 命令 | 结果（exit code） | 说明 |
|---|---|---|
| `DATABASE_URL="$TEST_DATABASE_URL" npm --prefix server run db:migrate:deploy` | 0 | PG 16.15 全量 173 个迁移部署通过 |
| `NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build` | 0 | 后端 `tsc` + `check:build` 通过 |
| `npm run build` | 0 | 前端 `tsc -b && vite build` 通过 |
| `npm run test:architecture && npm run check:architecture && npm run check:migrations` | 0 | 23/23 架构测试、架构与 OpenAPI 检查、迁移安全检查全通过 |
| `openspec validate add-multi-cs-access-p1 --strict` | 0 | OpenSpec 严格校验通过 |
| `npm test` | 0 | 328/328 测试文件、2,982/2,982 用例全通过 |
| 后端核心 8 套集成测试（含新增 `multi-cs-p1-access-and-duty.test.ts` 与 4 版本 `cs-m1-migrations-and-backup.test.ts`） | 0 | PG 16.15 全部通过（51/51 用例） |
| 后端相邻 17 套集成测试（`support-*`、`notification-*`、`auth-session-retention-and-backup`、`cs-m1-review-fixes`、`cs-unified-inbox`、`customer-service-*`、`merchant-*`、`portable-restore-bootstrap-password`、`app-mount-order`、`openapi-contract`、`migration-safety`） | 0 | PG 16.15 全部通过 |

## 未运行 / 无法验证
- 完整 Playwright E2E 套件（`paid-customer-service.spec.ts`、`support-merchant-conversations.spec.ts`、`notification-realtime.spec.ts` 等）与全量后端非客服域套件未在本地全部重跑，将随 PR 带 `run-e2e` 标签在 GitHub Actions CI 全量执行并逐项核对至 `CI OK`。

## 下一步
- 提交 `feat/multi-cs-p1` 后启动固定 Astra 代码审查线进入 R1 独立代码审查。
