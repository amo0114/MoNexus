# Handoff: feat-checkin-points-bucket

- Spec / 契约: `docs/handoffs/feat-checkin-points-bucket.contract.md`
- 方案评审线程: `mcp:launch:03a6d27e689f1c14814cf315e718daadcc9715950f223cc388e9fe30fc9caf27`（Astra 已认可修订后实施方案）
- 审查记录: 独立 Astra Review 线程 `thread:delegated-task:command%3Amcp%3Aebd2e228-854e-41da-962b-2c18d8dfc2af%3Adelegate-task%3Acheckin-points-bucket-review-r1-d118a69f`
  - Round 1 @ `d118a69f`：`REQUEST_CHANGES`（2 P0 / 7 P1 / 5 P2 / 1 P3）→ 修复于 `83c1b647`
  - Round 2 @ `83c1b647`：关闭 13/15，返回 `REQUEST_CHANGES`（2 P0 / 2 P1 / 4 P2）→ 修复于 `1697732c`
  - Round 3 @ `1697732c`：**`APPROVE`**（0 P0 / 0 P1 / 0 P2 / 0 P3；全部 Round 1/2 发现关闭，独立复核通过）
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
- **Stage 7 (`d118a69f`)**: 修正 2 处既有后端测试因新增返回字段（`checkinSubsidyPoints`、`adjustUserPoints` 分桶返回）导致的严格 `.toEqual` 断言，完成 25 组后端回归套件 + 全量前端单测 + 双端构建 + 架构与迁移安全检查。

- **Stage 8 Round 1 审查修复 (`83c1b647`)**: 完整关闭 Astra Round 1 全部 2 项 P0、7 项 P1、5 项 P2 及 P3 草案措辞修订：
  - **P0-01**: `auditCheckinPointsSplit.ts` 优先识别 `后台调整`/`管理员`/注册/邀请等通用前缀，签到仅接受严格系统模板 + `CheckinRecord`/`CheckinReward` 证据，增补反例单测。
  - **P0-02**: `20261214180000_checkin_points_bucket` 新增 `"PointAccount"` `BEFORE INSERT OR UPDATE` 投影保护触发器（单桶过渡期自动同步 `generalBalance/generalFrozen`，双桶生效后拒绝旧写入者绕过分桶列修改余额），并在契约 §4 补充停旧启新/迁移/回滚协议与 DB 触发器集成测试。
  - **P1-01**: `WalletOperation` 持久化 `generalBalanceAfter`/`checkinBalanceAfter`/`generalFrozenAfter`/`checkinFrozenAfter`，`findReplay` 排除宽限重发子批次消除首次宽限退款重放双倍计数，补并发重放与快照回归测试。
  - **P1-02**: 精确存量归类跳过所有冻结中（`frozenPoints > 0`）与已耗尽签到批次，拆出新无过期 `checkin` 子批次不原地改历史批次桶属性，使用按批次幂等键 `checkin-lot-bucket:${lotId}` 支持解冻后补迁。
  - **P1-03**: `creditInTx` 新增稳定 `expiryPolicy`（`'rolling' | 'none'`）参与幂等摘要，跨上海零点或改 TTL 重试后台签到调账不再误报 `409 IDEMPOTENCY_KEY_REUSED`。
  - **P1-04**: `captureHeldOrder` 遗留 `fundsHeld=false` 补扣显式限制 `buckets: ['general']`，杜绝无上限扣减签到分。
  - **P1-05**: `orders/service.ts` 将 `lockAndSettleAccountInTx` 的单一数据库时钟 `settledNow` 透传 `chargeOrderInTx` → `spendInTx`/`reserveInTx`，杜绝事务内二次取时钟跨零点绕过 T13 `409 CHECKOUT_CHANGED`。
  - **P1-06**: `reclassifyLegacyLotInTx` / `reclassifyCheckinLotInTx` 锁内校验 `expectedAvailablePoints` / `expectedFrozenPoints`，审计后余额变化时跳过并上报 `skippedLots`，不压缩通用分。
  - **P1-07**: `runCheckinExpiryBatch` 改为逐用户游标隔离 + 失败计数器 `monexus_checkin_expiry_failures_total` + `failedUsers` 上报；`governance/worker.ts` 隔离各维护步骤互不阻塞。
  - **P2-01**: `getEffectiveWalletSummary` 改为单条 MVCC 一致性 SQL 聚合查询（显式 `timestamptz AT TIME ZONE 'UTC'`）。
  - **P2-02**: `--limit` 作用于精确归类与估算拆分合并去重后的唯一用户集，新增 `parseMigrationCliArgs` 严格拒绝互斥/非法 CLI 参数。
  - **P2-03**: `SuccessModal` 异步退款轮询同步更新 `generalPoints`/`checkinPoints`/即将到期字段并补单测。
  - **P2-04**: 对齐 `GET /api/points/wallet` 前后端 `WalletBreakdown` DTO（含 `totalBalance`、`expiringSoonCheckinPoints`、`nextCheckinExpiresAt`、`checkinLots[].frozenPoints`）并补真实 HTTP 契约测试。
  - **P2-05**: `admin/service.ts` 看板 `checkinSubsidy` 关联 `Order.checkinPointsUsed > 0`，与规格报表口径 100% 一致，不受存量迁移影响。
  - **P3-01**: 修订《积分规则》v2.0 封禁措辞与当前封禁实现对齐（保留 v1.0 原文哈希不变），并在最终汇报中请 Owner 确认永久封禁政策。
- **Stage 8 Round 2 审查修复 (`1697732c`)**: 完整关闭 Astra Round 2 全部 2 项 P0、2 项 P1、4 项 P2：
  - **P0-R2-01**: `auditCheckinPointsSplit.ts` 将所有关联 `RechargeCredit.pointLogId` 的日志（含已冲正、沙箱充值）优先归类为 `recharge_linked` 去重并从 `KNOWN_GENERAL_PREFIXES` 移除 `'充值'`，杜绝真实充值双计与已退款充值被错误重计；补实库 `RechargeCredit` / `RechargeReversal` / `adminSandbox` 回归测试。
  - **P0-R2-02**: `20261214180000_checkin_points_bucket` 的 `"PointAccount"` 投影保护触发器在 `balance` 与 `frozenBalance` 两条回退分支均强制要求 `OLD."checkinBalance" = 0 AND OLD."checkinFrozen" = 0 AND NOT EXISTS (SELECT 1 FROM "PointLot" WHERE "userId" = NEW."userId" AND "bucket" = 'checkin')`，阻断冻结全额签到分或已花光签到分账户被旧写入者静默改写；同步更新契约 §4 并补全 4 场景触发器测试。
  - **P1-R2-01**: `reclassifyCheckinLotInTx` 新增 `expectedReclassifiedPoints` 校验并纳入摘要；`migrateCheckinPointsSplit.ts` 精确迁桶使用单调代际幂等键 `checkin-lot-bucket:${lotId}:r${priorReclassifiedPoints}`，历史退款回流至已迁移签到批次时不再被旧 key 吞成 replay 或阻塞 `--limit`；补全回流 + `--limit=1` 推进回归测试。
  - **P1-R2-02**: `auditCheckinPointsSplit.ts` 严格按 `<= walletInitializedAt` 过滤佐证记录：每日签到必须匹配初始化前同上海自然日非补签 `CheckinRecord`（单次消耗）；连签/月度奖励必须匹配初始化前已领取 `CheckinReward`（优先 `pointLogId`，无关联时按 `(kind, milestone/periodKey, amount)` 单次消耗），裸 `CheckinRecord` 与初始化后签到/补签均不可佐证。
  - **P2-R2-01**: `runCheckinExpiryBatch` 引入模块级可恢复跨 tick 游标与尾部回绕（同时支持显式 `startAfterUserId` 无回绕分页），修正页内提早达上限时不误重置游标，超过 `maxScanned` 的连续毒丸账户也不再饿死高 `userId` 正常用户。
  - **P2-R2-02**: `listActiveCheckinLots` 对已过期但部分冻结的批次将响应 `availablePoints` 归零仅保留 `frozenPoints`，`getWalletBreakdown` 在摘要与批次列表之间共享同一时钟 `now`。
  - **P2-R2-03**: `migrateCheckinPointsSplit.ts` 拆分逐笔守恒与账本零违例（`conservation.ok = perOpConserved && postInvariantViolations === 0`）与窗口静默指标（`windowTotalsQuiet`），CLI 始终先写出完整 JSON 报告（含 `applied`、`skippedLots`）再按失败设 `process.exitCode = 1`。
  - **P2-R2-04**: `runCheckinExpiryBatch` 的 `failedUsers` 仅透出 `{ userId, errorCode, incidentId }`，原始异常仅记入内部结构化日志。
  - 同步补齐 `T04` 真正首次并发宽限退款竞态测试（双并发事务竞争同一未提交退款 key，恰 1 次执行 + 1 次重放，仅生成 1 个宽限子批次）。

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
| `NODE_OPTIONS=--max-old-space-size=4096 npm --prefix server run build` | 0 | 后端 TypeScript 编译与 `check:build` | Round 1 fixes |
| `npm run check:migrations && npm run check:architecture && npm run test:architecture && npm run build` | 0 (2 + 22 tests) | 含新增 `PointAccount` 投影保护触发器与 `WalletOperation` 快照列迁移 | Round 1 fixes |
| 前端定向单测（7 文件，含 `SuccessModal.test.tsx` / `SuccessModal.session.test.tsx` / `PurchaseModal.test.tsx` / `AdminConfigPanel.test.tsx` / `AdminPointLogPanel.test.tsx` / `pointBuckets.test.ts` / `tailwindVarOpacity.test.ts`） | 0 (67/67) | 验证 P2-03 与全量前端双桶交互 | Round 1 fixes |
| 后端 Round 1 修复回归套件（7 文件：`wallet-dual-bucket` 11/11、`checkin-bucket-flows` 9/9、`checkin-points-migration` 3/3、`legal-pages` 24/24、`governance-v1` 15/15、`point-account-hard-cap` 17/17、`migration-safety` 1/1） | 0 (80/80) | 覆盖全部 P0-01..P0-02、P1-01..P1-07、P2-01..P2-05 回归用例 | `83c1b647` |
| `NODE_OPTIONS=--max-old-space-size=4096 npm --prefix server run build && npm run check:migrations && npm run check:architecture && npm run test:architecture` | 0 (2 + 22 tests) | 后端构建、迁移安全（含收紧触发器）、架构边界与唯一写者校验 | `1697732c` |
| 后端 Round 2 修复回归套件（7 文件：`wallet-dual-bucket` 12/12、`checkin-bucket-flows` 10/10、`checkin-points-migration` 6/6、`legal-pages` 24/24、`governance-v1` 15/15、`point-account-hard-cap` 17/17、`migration-safety` 1/1） | 0 (85/85) | 覆盖全部 Round 2 发现（P0-R2-01..02、P1-R2-01..02、P2-R2-01..04）及 T04 首次并发宽限退款竞态 | `1697732c` |
| 全量前端单测 (`npm test`) 与 25 组后端核心回归套件（见上一提交 `d118a69f` 记录） | 0 (2473 FE + 299 BE) | 全量前端与 25 组后端基线回归 | `76119ddb` / `d118a69f` |

## 未运行 / 无法验证
- 后端全量 160+ 测试文件（CI 6-shard 全跑）：本地已跑受影响及资金/账本/治理/契约核心 25 组（299 条），全量由 PR GitHub Actions CI 覆盖。
- Playwright E2E（含法律页、下单结账、移动端）：未在本地启动前后端服务运行，开 PR 时按 `AGENTS.md` §5 附加 `run-e2e` 标签由 CI 覆盖。
- 生产环境存量数据盘点与迁移：按任务要求不执行生产操作。

## 下一步
- 已完成独立审查 `APPROVE`（`1697732c`）并创建 PR #473（`feat/checkin-points-bucket` → `develop`，带 `run-e2e` 标签）。
- **追加变更（纽粒 NexuDot 展示层升级 + PR #473 CI 修复）**：
  - 展示层全面改名为独立币种「纽粒」（NexuDot），底层 `checkin` / `general` 账本字段与枚举保持不变以不破坏已审查通过的账本代码；个人中心、钱包、顶栏、移动抽屉、头像悬浮卡、签到弹窗、充值页与结算弹窗升级为通用积分与纽粒双独立资产展示，附动态抵扣上限锚点（如 `纽粒 · 签到获得，下单最高抵 20%`）；《积分规则》v2.0 草案同步更新（v1.0 原文哈希保持不变）；图标在用户选定前暂不写死任何候选素材，4 款 `gpt-image-2.6` 透明 PNG 候选已生成于 scratch 目录待用户挑选。
  - 修复 PR #473 两项 CI 失败：① `recharge-migration-replay.test.ts` 的 `NEW_MIGRATIONS` 补齐 3 个依赖 `WALLET_FINANCE_MIGRATION` 的 `20261214*` 迁移（本地 3/3 通过）；② `e2e/mobile-chrome.spec.ts:250` 同步签到岛通知文案为 `签到成功 +50 纽粒`。
- 审查残余非阻断建议（供后续运维/迭代参考）：
  1. 过期扫描游标当前为进程内状态，上线后建议关注过期积压指标，必要时持久化游标。
  2. 存量迁移报告仍建议在维护窗口/写隔离下执行，并可在后续迭代补充 `windowTotalsQuiet=false` 自动回归用例。
  3. 《积分规则》v2.0 永久封禁积分处置口径待 Owner 最终确认后定稿发布。
