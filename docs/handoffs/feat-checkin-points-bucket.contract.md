# Task Contract: feat-checkin-points-bucket

- **Task ID**: `feat-checkin-points-bucket`
- **Branch**: `feat/checkin-points-bucket` (Base: `origin/develop@84185493`)
- **Owner Approval**: 2026-12-14（用户拍板 8 项核心决策 + Astra 方案评审 `mcp:launch:03a6d27e689f1c14814cf315e718daadcc9715950f223cc388e9fe30fc9caf27` 修订达成一致）
- **Authorization Boundary**:
  - 允许：在 `feat/checkin-points-bucket` 分支实现、分阶段提交、本地测试验证、推送该 feature 分支并创建指向 `develop` 的 PR（附 `run-e2e` 标签）。
  - 禁止：直接修改 `develop`/`master`、合并 PR、执行生产数据迁移、部署生产、修改 CI/Docker/部署配置。

## 1. 目标与已拍板业务决策

实现「签到积分与充值/通用积分隔离（双余额，类京豆/淘金币）」，复用现有 `wallet` 单一写者架构扩展分桶与有效期能力：

1. **桶归属**：注册奖励 / 邀请奖励归 `general`（通用桶，与充值积分同等消费能力）；仅签到系（每日签到 + 连签/全勤里程碑领奖）归 `checkin`（签到抵扣桶）。
2. **抵扣上限与配置**：首发全站抵扣上限 `20%`（`SystemConfig.checkinDeductMaxBps = 2000`，范围 `0..5000` bps，0=暂停抵扣，5000=50% 上限）；架构预留商品/类目分档解析器扩展点 `resolveCheckinDeductCapBps`，首发只做全站配置。配置变更只影响新订单；订单表记录 `checkinCapBpsSnapshot`、`checkinPointsUsed`、`generalPointsUsed`。
3. **有效期**：新发放签到积分滚动 180 天过期（`SystemConfig.checkinPointsTtlDays = 180`，范围 `0..3650`，0=永不过期），发放时按上海自然日快照 `expiresAt = businessDayStartUtc(addCalendarDays(grantDay, ttlDays + 1))`（即自领取次日起满 N 个自然日、到期日 23:59:59+08:00 后失效）；修改配置不影响已发批次。存量拆分出的签到积分不设过期（`expiresAt = NULL`）。
4. **结算与补贴**：补贴由平台承担，商家维持按订单原价全额结算（`merchant_settlement`）；后台统计/报表增加平台签到补贴成本统计（区分已冻结、已消耗、已退款、净补贴与分桶存量）。
5. **非订单场景**：
   - 补签允许用签到积分（`checkin` 桶 FEFO 优先，最高可用 100% 补签价，不足再扣 `general`）；
   - 商家推广费禁止用签到积分（仅限 `general` 桶）；
   - 后台调账可选目标桶（`general` | `checkin`，默认 `general`）；
   - 支付争议追偿仅限 `general` 桶（先争议原充值 lot → 再其他 `general` lot → 不足转 `outstandingPoints` 并维持 `AccountRestriction`），禁止签到积分 1:1 抵偿现金拒付债务；
   - 历史充值现金退款兼容回落 `legacy_unknown` 时强制限制 `bucket = 'general'`（预检查与 `reserveInTx` 双侧同步）。
6. **扣款与退款规则**：兑换率 1:1；全商品可抵扣；扣款先扣签到分（上限内 FEFO：`expiresAt ASC NULLS LAST, id ASC`）再扣通用分（`general` 内默认消费序：`reward(general) → admin_adjustment → legacy_unknown(general) → merchant_settlement → recharge`，组内 `id ASC`；显式 `onlySourceOperationIds` / `preferSourceOperationIds` / `origins` 优先）；整数 floor 取整。退款/解冻原路退回原批次：
   - 未过期或无过期：原路恢复 `availablePoints`，有效期不变；
   - 已过期且 `graceApplied = false`：原 lot `consumed/frozen → expired`，同事务签发新宽限 lot（`bucket='checkin'`, `graceApplied=true`, `originLotId=原lotId`, `expiresAt=+7d` 上海日终），不污染原批次；
   - 已过期且 `graceApplied = true`：全额记录退款操作（`WalletOperation(refund).amount = R`），同事务创建子过期操作（`WalletOperation(expire).amount = E`, `parentOperationId = refund.id`），账户余额仅原子净入账 `N = R - E`（`N=0` 时跳过正数入账命令，防 `HARD_CAP` 误拒并彻底杜绝循环延期）。
7. **存量盘点与迁移**：只交付盘点脚本与幂等迁移脚本及测试验证，不执行生产数据迁移。`2026-11-10` 后按来源精确归类；`legacy_init` 的 `legacy_unknown` 按估算公式 `estimatedGeneral` + 上限约束 `checkinPart <= provableCheckinEarned` 进行 `reclassifiedPoints` 结转（`bucket='checkin'`, `expiresAt=NULL`），冻结中 lot 保持不变；写入经 `wallet` 内部命令以遵守架构守卫。
8. **法律文档**：《积分规则》（`points-rules`）升级 `v2.0` 草案（保留 `v1.0` 历史版本）。

## 2. 范围（允许修改的路径）

- 数据库与迁移：`server/prisma/schema.prisma`、`server/prisma/migrations/20261214180000_checkin_points_bucket/`、`20261214180100_point_lot_user_bucket_expiry_idx/`、`20261214180200_point_lot_checkin_expiry_scan_idx/`、`server/src/prisma/seed.ts`
- 后端：`server/src/lib/pointBuckets.*`、`server/src/lib/systemConfig.ts`、`server/src/lib/metrics.ts`、`server/src/modules/{wallet,points,checkout,orders,products,recharge,payment,merchandising,auth,admin,governance,chatbot,legal}/`、`server/src/scripts/{auditCheckinPointsSplit,migrateCheckinPointsSplit}.ts`、`server/src/__tests__/`
- 前端：`src/` 下积分展示、结算、商品筛选、订单详情、积分流水、签到、充值、管理后台配置/用户/流水/仪表盘组件及单测
- 文档与交接：`docs/handoffs/feat-checkin-points-bucket.*`、`docs/reviews/`（如审查需要）
- 禁止修改：`.github/workflows/`、`Dockerfile`、`docker-compose*.yml`、不相关的 `docs/reviews/2026-12-13-red-team-review-r1.md`。

## 3. 验收标准（对应 T01–T14 及核心不变量）

- Schema、索引安全检查（`npm run check:migrations`）、架构边界检查（`npm run check:architecture && npm run test:architecture`）、前后端构建（`npm run build`、`npm --prefix server run build`）全部通过。
- 回归测试覆盖 T01–T14：
  - T01 过期退款且账户已达硬上限 `N=0` 仍退款成功且净入账 0
  - T02 同批次多订单过期退款各自获得首次 7 天宽限
  - T03 宽限积分再次过期退款全额记账且净可用增加 0
  - T04 退款重复/并发提交唯一退款/宽限/子过期
  - T05 Cron 与下单并发消费临期批次无超扣/重复过期/死锁
  - T06 旧消费请求跨日重放零额外副作用
  - T07 人工履约冻结跨过期日捕获成功
  - T08 历史充值退款仅剩 `legacy_unknown/checkin` 进入 `manual_review`
  - T09 商家追偿/推广费/争议追偿来源与桶限制不被默认消费序覆盖
  - T10 历史冻结存在时存量拆分不破坏 `legacyOnly` 捕获/释放
  - T11 重分类重复执行与中断恢复保持余额守恒
  - T12 未初始化账户/存量非零账户首次接管时正确建立分桶投影
  - T13 结算预览后跨零点过期或配置下调触发 `409 CHECKOUT_CHANGED` 防静默多扣通用分
  - T14 旧请求在新版本重放 `requestHash` 保持兼容
- 独立 Astra 代码审查（固定 SHA）无未关闭 P0/P1。

## 4. 升级切换、存量迁移与回滚协议（P0-02 防护）

### 数据库级投影保护
- 迁移 `20261214180000_checkin_points_bucket` 在 `"PointAccount"` 上创建 `BEFORE INSERT OR UPDATE` 触发器 `PointAccount_bucket_projection_guard`（`sync_point_account_bucket_projections()`）：
  - **纯单桶过渡期（`OLD.checkinBalance = 0 AND OLD.checkinFrozen = 0` 且该用户无任何 `PointLot(bucket='checkin')` 记录）**：若旧版本写入者仅更新 `balance` / `frozenBalance` 而未写分桶列，触发器自动同步 `generalBalance = balance` / `generalFrozen = frozenBalance`，防止滚动发布窗口产生分桶投影漂移。
  - **进入双桶生命周期后（存在任一非零签到投影，或该用户已产生过任何 `PointLot(bucket='checkin')`——含已消耗但可能被历史退款恢复的批次）**：旧版本写入者绕过分桶列修改 `balance` 或 `frozenBalance`，或任何破坏 `balance = generalBalance + checkinBalance` / `frozenBalance = generalFrozen + checkinFrozen` 的写入，触发器**直接拒绝（fail-closed）**，阻断静默投影损坏、无上限消费签到分及旧版退款错入通用桶。

### 生产发布与存量迁移步骤
1. **代码发布（停旧启新）**：停止旧版后端实例（排空写入）→ 执行 `npm --prefix server run db:migrate:deploy`（5s `lock_timeout`，2 个 `CONCURRENTLY` 索引独立生效）→ 确认 `findWalletInvariantViolations` 为 0 → 启动新版前后端实例。
2. **只读盘点（可在线执行）**：运行 `npx tsx server/src/scripts/auditCheckinPointsSplit.ts --output=/tmp/checkin-audit.md`，人工核对精确归类、跳过冻结批次、估算拆分与 `unproven` 保守保留清单。
3. **分批/全量存量迁移（建议短维护窗口或写隔离）**：
   - 先演练：`npx tsx server/src/scripts/migrateCheckinPointsSplit.ts --dry-run`
   - 小批试迁：`npx tsx server/src/scripts/migrateCheckinPointsSplit.ts --apply --limit=10`（`--limit` 作用于合并去重后的唯一用户集）
   - 全量落库：`npx tsx server/src/scripts/migrateCheckinPointsSplit.ts --apply`
   - 若执行期间有并发消费导致部分批次出现在 `skippedLots`（`lot_changed_since_audit`）、冻结中签到批次在 `skippedFrozenCheckinLots`、或历史订单退款回流原签到批次，按批次代次幂等键（`checkin-lot-bucket:${lotId}:r${reclassifiedPoints}`）再次重跑 `--apply` 即可幂等收敛。
   - 核验 `conservation.ok === true` 且 `postInvariantViolations === 0`（若在非维护窗口执行，`windowTotalsQuiet` 会标示期间是否有外部正常业务读写，而 CLI 始终先完整输出报告含 `skippedLots`）。

### 回滚与应急止血
- **优先业务级止血（零停机）**：后台将 `checkinDeductMaxBps` 设为 `0`（暂停新单签到分抵扣）并将 `checkinPointsTtlDays` 设为 `0`（新发签到分不设过期），无需降级二进制即可立即收敛行为。
- **禁止直接回滚至旧版二进制**：一旦生产库存在任何 `PointLot(bucket='checkin')` 记录（包括当前余额已消耗完但可被退款恢复的历史签到批次），直接回滚旧版应用会触发数据库投影保护报错（刻意 fail-closed）；若必须回滚旧版代码，须先核实 `SELECT COUNT(*) FROM "PointLot" WHERE "bucket" = 'checkin'` 为 0 且已停止新发签到分，再按数据库备份/维护窗口流程回退。
