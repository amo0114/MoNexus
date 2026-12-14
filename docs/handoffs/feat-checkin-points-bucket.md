# Handoff: feat-checkin-points-bucket

- Spec / 契约: `docs/handoffs/feat-checkin-points-bucket.contract.md`
- 方案评审线程: `mcp:launch:03a6d27e689f1c14814cf315e718daadcc9715950f223cc388e9fe30fc9caf27`（Astra 已认可修订后实施方案）
- 审查记录: 待进入 Stage 8 新建并固定复用的独立 Astra Review 线程审查（`gpt-6.3-astra`, `reasoningEffort=high`, `serviceTier=priority`）
- 写入负责人: Antigravity (gemini-4-neon, qiuqiuren 接续)（更新时间 2026-12-14）
- 分支 / worktree: `feat/checkin-points-bucket` / `/root/projects/MoNexus-new`
- Base: `origin/develop@84185493`；待审查提交基线：本提交（Stage 1–7 全部已提交）
- 隔离资源: 测试库 `monexus_test_checkin_bucket`（Owner 已调整为 `monexus`，与 `monexus_test` 隔离）、未启动 dev server

## 接续盘点摘要
- 上一 neon 实例在 Stage 1 完成后因额度上限中断，遗留工作区未提交修改：Schema 扩展、3 个迁移（含 2 个单语句 `CONCURRENTLY` 索引）、`systemConfig`（`checkinDeductMaxBps` / `checkinPointsTtlDays`）、`server/src/lib/pointBuckets.ts` 及单测；无残留后台进程。
- 工作区另有一份与本任务无关的未跟踪文件 `docs/reviews/2026-12-13-red-team-review-r1.md`，严格保持原样未修改、未提交、未删除。

## 已完成（附阶段提交与证据）
- **Stage 1 (`22bf9795`)**: Schema 扩展（`PointAccount` 双桶投影、`PointLog.bucket`、`PointLot` 分桶/过期/重分类/宽限/溯源字段、`WalletAllocation` 过期/重分类增量、`Order` 抵扣快照）、3 个安全迁移（2 个独立单语句 `CONCURRENTLY` 索引）、`SystemConfig`（`checkinDeductMaxBps`、`checkinPointsTtlDays`）、`server/src/lib/pointBuckets.ts` 纯数学与上海时间工具、`seed.ts`/`helpers.ts` 兼容、契约与交接文档。
- **Stage 2 (`50e313ed`)**: `server/src/modules/wallet/` 双桶核心（FEFO 签到优先 + 通用非充值优先、锁内实时过期与读侧惰性过滤、已过期签到分一次性 7 天宽限防循环延期、`N=0` 跳过正入账不触发硬上限、历史未初始化账户自动投影、`governance/worker` 过期 Cron 与 backlog 指标、双桶守恒巡检）及 `wallet-dual-bucket.test.ts`（覆盖 T01–T07、T09、T12、T14）。
- **Stage 3 (`f92bb061`)**: 全业务链路接入：
  - `server/src/lib/checkinPolicy.ts`（预留按商品/类目分档 20%–50% 扩展点 `resolveCheckinDeductCapBps`）与 `server/src/lib/walletRead.ts`（只读双桶投影与活跃批次查询，保持 AG-05 无新增模块环）
  - `points`（每日签到/里程碑领奖入 `checkin` 桶并快照滚动过期时间；补签允许优先用 `checkin` 桶再 `general`；新增 `GET /api/points/wallet`）
  - `checkout` & `orders`（双桶抵扣预览拆分、`useCheckinPoints` 开关、`lockAndSettleAccountInTx`、409 `CHECKOUT_CHANGED` 防静默多扣通用分、`Order` 抵扣快照、商家全额按原价结算）
  - `products`（`affordable=true` 按双桶精确闭式上限计算）
  - `auth` & `chatbot`（`/api/auth/me`、登录与机器人资料透出双桶与即将到期字段）
  - `recharge`（历史充值现金退款回退只允许 `general` 桶，覆盖 T08）
  - `payment/disputes`（拒付追偿仅扣减/冻结 `general` 桶，不拿签到分冲抵法币债务）
  - `merchandising/promotions`（商家推广费严格 `general`-only）
  - `admin`（分桶调账与可选不设过期、流水 `expire` 与 `bucket` 筛选、用户积分来源分桶详情、看板全站双桶余额与平台补贴成本统计、商品规格报表 `checkinSubsidyPoints`、人工触发过期扫描入口）
  - `checkin-bucket-flows.test.ts`（覆盖 T08、T13 与全部非订单场景）
- **Stage 4 (`8f1c76a7`)**: 只读存量盘点脚本 `server/src/scripts/auditCheckinPointsSplit.ts`、幂等账本迁移脚本 `server/src/scripts/migrateCheckinPointsSplit.ts`（默认 `--dry-run`，需显式 `--apply`）与 `checkin-points-migration.test.ts`（覆盖 T10、T11、断点续跑与守恒校验）。**未对生产数据执行迁移。**
- **Stage 5 (`91b8dc01`)**: 《积分规则》`points-rules` v2.0 草案（保留 v1.0 原文哈希 `e2681ba1277a4df2a332c84ccb7ae4e756137b43fb47d1d1dcd03126d8ce8b0b` 不漂移）及 `legal-pages.test.ts` 校验。
- **Stage 6 (`76119ddb`)**: 前端双余额全链路 UI 与单测（`src/lib/pointBuckets.ts`、商品详情双桶 shortfall、结账弹窗拆分与切换开关、订单详情快照、顶栏/悬浮卡/抽屉/个人中心/签到弹窗/充值页双桶提示、积分流水 `expire` 与账户标签、后台配置百分比上限/用户分桶调账/流水账户筛选/看板与报表补贴统计）。
- **Stage 7（本提交）**: 修正 2 处既有后端测试因新增返回字段（`checkinSubsidyPoints`、`adjustUserPoints` 分桶返回）导致的严格 `.toEqual` 断言，完成 25 组后端回归套件 + 全量前端单测 + 双端构建 + 架构与迁移安全检查。

## 已批准的设计决策
- 完整记录见 `docs/handoffs/feat-checkin-points-bucket.contract.md` §1（对应 Owner 8 条决策与 Astra 方案线程全部 P0/P1 修订项）。

## 风险与注意事项
- `governance-v1` 契约冻结：`GVPointLog` 与 `GVUserWallet` 启用 `additionalProperties: false`，`GVIntegrityIssue.type` 仅允许 `balance_source_mismatch` / `frozen_source_mismatch`。实现严格保持 `governance-v1` 契约兼容（已由 `governance-v1.test.ts` 与 `openapi-contract.test.ts` 验证）。
- PostgreSQL `DateTime` 时区陷阱：本地 Postgres 为 `Asia/Shanghai`，Prisma `TIMESTAMP(3)` 存 UTC；所有过期时间筛选均走 Prisma ORM 条件查询，禁止 `$queryRaw` 直接比较无时区列与 `timestamptz`。
- 存量数据盘点与迁移脚本**仅交付代码与测试，尚未对生产数据执行**；需 Owner 审批合并并在发布窗口按 PR 上线步骤执行 `--dry-run` 盘点与 `--apply` 迁移。

## 验证记录
| 命令 | 结果（exit code） | 范围与说明 | revision |
|---|---|---|---|
| `npm run check:migrations` | 0 (2/2 tests) | 迁移锁超时与独立 `CONCURRENTLY` 索引安全检查、历史不可变校验 | `76119ddb` |
| `npm run check:architecture && npm run test:architecture` | 0 (22/22 tests) | 模块边界、wallet 唯一写者、AG-01~05、FE-01~03、OpenAPI 引用 | `76119ddb` |
| `npm run build` | 0 | 前端 TypeScript (`tsc -b`) + Vite 生产构建 | `76119ddb` |
| `npm test` | 0 (292 files / 2473 tests) | 全量前端单元/组件测试（含新增 `pointBuckets.test.ts`、`PurchaseModal` 双桶、`AdminConfigPanel` 50% 上限、`tailwindVarOpacity.test.ts`） | `76119ddb` |
| `NODE_OPTIONS=--max-old-space-size=4096 npm --prefix server run build` | 0 | 后端 TypeScript 编译与 `check:build` | working tree (Stage 7) |
| 后端核心回归套件（18 组初次通过 + 7 组修复与关联回归通过，共计 25 个测试文件 / 299 条集成测试，库：`monexus_test_checkin_bucket`） | 0 (299/299) | `pointBuckets`、`system-config`、`wallet-dual-bucket`、`checkin-bucket-flows`、`checkin-points-migration`、`checkin-streak`、`checkout-idempotency`、`orders`、`order-close-ledger-conservation`、`accounting-concurrency`、`commerce-accounting-closure`、`point-account-hard-cap`、`governance-v1`、`legal-pages`、`admin-point-logs`、`admin-offer-report`、`recharge-refund-admin`、`payment-dispute-integrity`、`openapi-contract`、`migration-safety`、`admin`、`auth`、`checkout-verification`、`growth-rewards`、`merchant-offer-report` | `76119ddb` + Stage 7 test fixes |

## 未运行 / 无法验证
- 后端全量 160+ 测试文件（CI 6-shard 全跑）：本地已跑受影响及资金/账本/治理/契约核心 25 组（299 条），全量由 PR GitHub Actions CI 覆盖。
- Playwright E2E（含法律页、下单结账、移动端）：未在本地启动前后端服务运行，开 PR 时按 `AGENTS.md` §5 附加 `run-e2e` 标签由 CI 覆盖。
- 生产环境存量数据盘点与迁移：按任务要求不执行生产操作。

## 下一步
- 提交 Stage 7 回归测试更新与本交接文档，启动独立 Astra Review 线程对固定 SHA 做全面代码审查，闭环任何 P0/P1/P2 发现后推送分支并开 PR 到 `develop`（带 `run-e2e` 标签）。
