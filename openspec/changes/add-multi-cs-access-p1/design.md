# Design: 多客服 P1 实施方案 R6（完全自包含版）

> 基线代码：`origin/develop@49e4f931bd2c2712ffbb4de9e3db89e60a32fdae`（含 #512–#522）。
> 权威约束：Owner 2026-12-26 定版指令、`AGENTS.md`、`docs/testing-policy.md`、`docs/agent-workflow.md`。
> R6 修订：在 R5 已通过全部权限矩阵、双代次、迁移回填与恢复流程的基础上，精准闭环 Astra R5 最后 3 项发现（`R5-P0-01` 售前/售后拆分为两枚独立触发器函数杜绝跨表字段解析报错、`R5-P0-02` 触发器分支 4 覆盖旧版释放 `resolved + human_active` 工单、`R5-P1-01` 值班释放强制校验 `expectedTenureKey` + `expectedVersion` 双重 CAS 并统一全路径 `nextVersion = (row?.version ?? 0) + 1`）。

---

## 1. 数据模型、分事务零停机迁移、滚动发布与备份兼容

### 1.1 Prisma Schema 变更

#### (1) `MerchantCsConfig` 新增 D1 同店共享全文开关字段
在既有 `MerchantCsConfig`（主键 `merchantId`）上增加 3 列；无配置行时默认按严格模式（`false`）解析；同时在 `User` 补齐反向 relation：

```prisma
model MerchantCsConfig {
  // ...既有字段保持不变...
  staffSharedReadEnabled         Boolean   @default(false)
  staffSharedReadUpdatedAt       DateTime? @db.Timestamptz(3)
  staffSharedReadUpdatedByUserId Int?

  staffSharedReadUpdatedBy User? @relation("CsSharedReadUpdater", fields: [staffSharedReadUpdatedByUserId], references: [id], onDelete: Restrict)
}
```
- 沿用 `ensureConfigRowLocked`（`configService.ts:70`）懒建行模式，显式写入必填 `updatedAt`，不依赖 `CustomerServiceEntitlement`。
- 开关变更 **绝不递增 `authEpoch`**，不丢弃在途 AI 任务。

#### (2) `MerchantCsPolicyAudit` 不可变策略与接管审计表（新增）
```prisma
model MerchantCsPolicyAudit {
  id                     Int      @id @default(autoincrement())
  merchantId             Int
  actorUserId            Int
  action                 String   // shared_read_toggled | owner_takeover_pre_sales | owner_takeover_after_sales
  previousMode           String?  // strict | shared_read
  nextMode               String?  // strict | shared_read
  targetRef              String?  // conversationNo / ticketNo（强制接管时记录）
  previousClaimantUserId Int?     // 强制接管前原认领人
  nextClaimantUserId     Int?     // 强制接管后新认领人
  reasonCode             String?  // 结构化枚举白名单，禁止自由文本
  createdAt              DateTime @default(now()) @db.Timestamptz(3)

  merchant         Merchant @relation(fields: [merchantId], references: [id], onDelete: Restrict)
  actor            User     @relation("MerchantCsPolicyAuditActor", fields: [actorUserId], references: [id], onDelete: Restrict)
  previousClaimant User?    @relation("MerchantCsPolicyAuditPrevClaimant", fields: [previousClaimantUserId], references: [id], onDelete: Restrict)
  nextClaimant     User?    @relation("MerchantCsPolicyAuditNextClaimant", fields: [nextClaimantUserId], references: [id], onDelete: Restrict)

  @@index([merchantId, createdAt(sort: Desc), id(sort: Desc)])
  @@index([actorUserId, createdAt(sort: Desc)])
}
```
- **结构化 `reasonCode` 白名单**：`owner_enable_collaboration` | `owner_disable_strict_default` | `owner_policy_update` | `owner_force_takeover`。
- **NULL 安全 PG CHECK 约束**：
  1. `"action" IN ('shared_read_toggled', 'owner_takeover_pre_sales', 'owner_takeover_after_sales')`
  2. `"action" <> 'shared_read_toggled' OR ("previousMode" IS NOT NULL AND "nextMode" IS NOT NULL AND "previousMode" IN ('strict', 'shared_read') AND "nextMode" IN ('strict', 'shared_read') AND "previousMode" <> "nextMode" AND "targetRef" IS NULL AND "previousClaimantUserId" IS NULL AND "nextClaimantUserId" IS NULL)`
  3. `"action" NOT IN ('owner_takeover_pre_sales', 'owner_takeover_after_sales') OR ("targetRef" IS NOT NULL AND length(btrim("targetRef")) > 0 AND "previousClaimantUserId" IS NOT NULL AND "nextClaimantUserId" IS NOT NULL AND "previousClaimantUserId" <> "nextClaimantUserId" AND "previousMode" IS NULL AND "nextMode" IS NULL)`
  4. `"reasonCode" IS NULL OR "reasonCode" IN ('owner_enable_collaboration', 'owner_disable_strict_default', 'owner_policy_update', 'owner_force_takeover')`
- **数据库级不可变保护**：函数名固定为 `public.cs_policy_audit_immutable()`，挂接 `BEFORE UPDATE OR DELETE FOR EACH ROW` 触发器 `"MerchantCsPolicyAudit_immutable_trg"` 抛出异常（`TRUNCATE` 与 `DROP TABLE` 不受行级触发器阻塞）。

#### (3) `MerchantCsDutyState` PG 层人工值班状态表（新增，绑定任职期锚点，修复 R4-P1-01）
```prisma
model MerchantCsDutyState {
  merchantId      Int
  userId          Int
  staffId         Int?     // 店主为 NULL；客服绑定写入时的在职 MerchantStaff.id 任职期锚点
  dutyStatus      String   @default("offline") // active | paused | offline
  statusUpdatedAt DateTime @default(now()) @db.Timestamptz(3)
  updatedByUserId Int?
  version         Int      @default(0)
  createdAt       DateTime @default(now()) @db.Timestamptz(3)
  updatedAt       DateTime @updatedAt @db.Timestamptz(3)

  merchant  Merchant       @relation(fields: [merchantId], references: [id], onDelete: Restrict)
  user      User           @relation("MerchantCsDutyUser", fields: [userId], references: [id], onDelete: Restrict)
  staff     MerchantStaff? @relation("MerchantCsDutyStaff", fields: [staffId], references: [id], onDelete: Restrict)
  updatedBy User?          @relation("MerchantCsDutyUpdater", fields: [updatedByUserId], references: [id], onDelete: Restrict)

  @@id([merchantId, userId])
  @@index([merchantId, dutyStatus])
  @@index([userId])
}
```
- PG CHECK 约束：`"dutyStatus" IN ('active', 'paused', 'offline') AND "version" >= 0`。
- **任职期绑定与 `dutyTenureKey` + `version` 双重 CAS 语义（修复 R5-P1-01，全路径唯一公式）**：
  - 定义不可混淆的当前任职期标识 **`dutyTenureKey`**：店主为 `"m:${merchantId}:owner"`，在职客服为 `"m:${merchantId}:staff:${staffId}"`（由 `GET /self` 与 `PUT /duty-status` 返回）。
  - 定义 `isCurrentTenure = row !== null && (isOwner ? row.staffId === null : (member.staffId !== null && row.staffId === member.staffId))`。
  - **统一读模型 `readEffectiveDutyState(row, member)`**：
    - `isCurrentTenure === true` → `{ dutyStatus: row.dutyStatus, version: row.version, statusUpdatedAt: row.statusUpdatedAt, dutyTenureKey }`；
    - 缺行或旧任职期残留行（`row === null || !isCurrentTenure`）→ `{ dutyStatus: 'offline', version: row ? row.version : 0, statusUpdatedAt: null, dutyTenureKey }`（**绝不继承上一任职期的 `'active'` 状态**）。
  - **统一写推进公式（`PUT /duty-status`、`revokeStaff`、`acceptInvite` 三处 100% 一致）**：每次成功写入均按唯一公式 `nextVersion = (row ? row.version : 0) + 1` 单调推进并绑定当前 `staffId`（店主为 `NULL`）。
  - **跨任职期与同任职期双重防线**：`PUT /duty-status` 在 `releaseActiveClaims === true` 时**同时强制必填 `expectedTenureKey` 与 `expectedVersion`**（任一缺失返 `400 VALIDATION_ERROR`），在 `Slot 4.5 EX` 内逐项核对实时 `dutyTenureKey` 与有效 `version`（任一不符返 `409 STATE_CONFLICT`）——从而无论「有旧行复聘」「缺行复聘（`v=0`）」「连续多次旧版复聘（`#10 → #25 → #38`）」还是「跨店再入职」，任何旧任职期滞留释放请求均因 `expectedTenureKey` 不匹配被 100% 拒收；同任职期滞留重试则由 `expectedVersion` 严格拒收！
  - 新版 `acceptInvite` 在复聘建行且存在旧 `MerchantCsDutyState` 行时，在 `Slot 3.5 EX -> 4 SH -> 4.5 EX` 内按同一公式更新为 `{ staffId: newStaff.id, dutyStatus: 'offline', version: existing.version + 1 }`。

#### (4) `PreSalesConversation` 与 `SupportTicket` 双任职期锚点与双代次字段（修复 R3 P0-02、P1-02）
```prisma
// PreSalesConversation 新增（并同步 User / MerchantStaff 反向 relation）：
lastHandledByUserId Int?
lastHandledStaffId  Int?           // 绑定终态接待时的 MerchantStaff.id（店主为 NULL）
claimEpoch          Int            @default(0)
lastHandledBy       User?          @relation("PreSalesLastHandledBy", fields: [lastHandledByUserId], references: [id], onDelete: Restrict)
lastHandledStaff    MerchantStaff? @relation("PreSalesLastHandledStaff", fields: [lastHandledStaffId], references: [id], onDelete: Restrict)

// SupportTicket 新增（并同步 User / MerchantStaff 反向 relation）：
lastHandledByUserId Int?
lastHandledStaffId  Int?           // 绑定终态接待时的 MerchantStaff.id（店主为 NULL）
claimEpoch          Int            @default(0)
assigneeStaffId     Int?           // 绑定分派时的 MerchantStaff.id（店主或未分派为 NULL）
assignmentEpoch     Int            @default(0) // 仅在 assigneeUserId/assigneeStaffId 变更时递增
lastHandledBy       User?          @relation("SupportTicketLastHandledBy", fields: [lastHandledByUserId], references: [id], onDelete: Restrict)
lastHandledStaff    MerchantStaff? @relation("SupportTicketLastHandledStaff", fields: [lastHandledStaffId], references: [id], onDelete: Restrict)
assigneeStaff       MerchantStaff? @relation("SupportTicketAssigneeStaff", fields: [assigneeStaffId], references: [id], onDelete: Restrict)
```
- **PG CHECK**：`PreSalesConversation`: `"claimEpoch" >= 0`；`SupportTicket`: `"claimEpoch" >= 0 AND "assignmentEpoch" >= 0`。
- **双代次解耦不变式（修复 R3 P1-02）**：
  - **`claimEpoch`**：仅在接待归属变化时递增（`+ 1`）：`claim` / `takeover` / 公开回复自动认领 / `release` / `claimTimeoutCron` / `revokeStaff` 释放活跃认领 / `duty-status` 批量释放 / `resolve` / `close` / 买家重开。普通买家追问、商家持续回复、店内备注及**售后改派 `assign`** 均**不递增 `claimEpoch`**，避免改派打断当前正在接待客服的 800ms dwell！
  - **`assignmentEpoch`**（仅 `SupportTicket`）：仅在 `assigneeUserId` 或 `assigneeStaffId` 实际发生变化时递增（`+ 1`）：`POST /assign`（含改派 `X -> Z -> X`、取消分派再分派、以及 `resolved` 态改派）与 `revokeStaff` 清空分派。用于依赖业务负责人身份生成的公开回执代次，彻底拦截 `X -> Z -> X` 滞留旧请求！
- **双任职期锚点不变式（彻底修复 R2-P0-01 与 R3 P0-02）**：
  - `assigneeStaffId` 锚定分派时的在职 `MerchantStaff.id`（店主或 `null` 写 `NULL`）；`assign` 持 `Slot 3.5 SH` 校验目标成员并同步维护 `assigneeStaffId` 与 `assignmentEpoch`。
  - `lastHandledStaffId` 锚定接待时的在职 `MerchantStaff.id`（店主写 `NULL`）：
    - `claim` / `takeover` / 公开回复自动认领：`lastHandledByUserId = actor`, `lastHandledStaffId = member.staffId`；
    - `release` / `claimTimeoutCron` / `duty-status(offline, releaseActiveClaims:true)` / `revokeStaff`（覆盖全状态含竞态刚关闭行） / 售后 `resolved` 买家重开：`lastHandledByUserId = null`, `lastHandledStaffId = null`；
    - `resolve` / `close`（双通道含买家、商家、平台、`autoCloseCron`、`graceCloseCron`）：若转换前存在活跃 `claimedByUserId`（`receptionStatus === 'human_active'`），保留 `(existing.claimedByUserId, existing.lastHandledStaffId)`；否则保留既有 `(existing.lastHandledByUserId, existing.lastHandledStaffId)`，若仍为空且本次为商家结案则写 `(member.userId, member.staffId)`。
  - **为何彻底免疫混合版本旧版 `revokeStaff`（修复 R3 P0-02）**：即使在滚动发布期间，P1 实例处理并关闭了员工 A（`MerchantStaff#10`）的会话留下 `lastHandledByUserId = A, lastHandledStaffId = 10`，随后旧版实例执行 `revokeStaff`（未清理已关闭行，但将 `MerchantStaff#10.status` 置为 `revoked`），排空后 A 复聘获得新记录 `MerchantStaff#25`：`isTerminalHandler` 对客服严格校验 `lastHandledStaffId === member.staffId`（`10 !== 25`），**无需在 `MerchantStaff` 上加跨表锁触发器即可在数学上 100% 阻断售前与售后双通道的旧任职期越权！**

### 1.2 迁移拆分、精准 DDL 锁评估与安全回填（修复 R3 P0-01、P2-01）

遵循 `AGENTS.md` §3 与 `scripts/check-migration-safety.mjs`，**严格将强锁元数据 DDL、存量回填+外键校验、以及 4 条并发索引拆分为 6 个独立迁移事务**，杜绝强锁 DDL 与存量 `UPDATE` 处于同一长事务：

1. **Migration 1a (`20261226150000_multi_cs_p1_schema`) — 纯元数据 DDL 短事务**：
   - **真实 PG 锁等级评估（已核实 `pg_locks`）**：
     - `ALTER TABLE ... ADD COLUMN`（可空或常量默认）：在目标表获取短暂 `AccessExclusiveLock`（PG11+ 无表重写，毫秒级元数据更新）；
     - `ALTER TABLE ... ADD CONSTRAINT ... FOREIGN KEY (...) NOT VALID`：在引用表（`MerchantCsConfig`/`PreSalesConversation`/`SupportTicket`）与被引用表（`"User"`/`"MerchantStaff"`）获取 `ShareRowExclusiveLock`（阻断并发写，不扫描全表）；
     - 新建表 `MerchantCsPolicyAudit`（含 NULL 安全 CHECK 及 `public.cs_policy_audit_immutable()` + `MerchantCsPolicyAudit_immutable_trg`）与 `MerchantCsDutyState`（含 `staffId` 任职期外键与 CHECK）及 **两枚独立表级兼容触发器函数（修复 R5-P0-01，彻底杜绝跨表字段解析错误）**：
       1. **`public.cs_sync_presales_last_handled()`**（仅挂载 `BEFORE UPDATE ON public."PreSalesConversation"`，只引用售前自有列）：
          - 守卫：仅当 `NEW."claimEpoch" = OLD."claimEpoch" AND NEW."lastHandledByUserId" IS NOT DISTINCT FROM OLD."lastHandledByUserId" AND NEW."lastHandledStaffId" IS NOT DISTINCT FROM OLD."lastHandledStaffId"` 时匹配：
            - 分支 1（活跃认领/接管/自动认领）：`NEW."receptionStatus" = 'human_active' AND NEW."claimedByUserId" IS NOT NULL` 且认领人或状态变化 → 同步 `lastHandledByUserId := NEW."claimedByUserId"`、`lastHandledStaffId := activeStaffId`、`claimEpoch := OLD."claimEpoch" + 1`；
            - 分支 2（进入终态 `closed`）：`OLD."status" <> 'closed' AND NEW."status" = 'closed'` → 若 `OLD."receptionStatus" = 'human_active' AND OLD."claimedByUserId" IS NOT NULL` 则保留 `(OLD."claimedByUserId", COALESCE(OLD."lastHandledStaffId", activeStaffId))`，否则保持原 `OLD."lastHandled*"`；一律 `claimEpoch := OLD."claimEpoch" + 1`；
            - 分支 3（其余释放/超时/旧版离任清空认领）：`OLD."claimedByUserId" IS NOT NULL AND NEW."claimedByUserId" IS NULL` → 清空 `lastHandledByUserId := NULL`、`lastHandledStaffId := NULL`、`claimEpoch := OLD."claimEpoch" + 1`。
       2. **`public.cs_sync_support_ticket_last_handled()`**（仅挂载 `BEFORE UPDATE ON public."SupportTicket"`，仅处理 `channel = 'merchant'`，独立访问售后专属列，**修复 R5-P0-02**）：
          - 守卫 1（旧写者接待/状态转换）：仅当 `NEW."channel" = 'merchant' AND NEW."claimEpoch" = OLD."claimEpoch" AND NEW."lastHandledByUserId" IS NOT DISTINCT FROM OLD."lastHandledByUserId" AND NEW."lastHandledStaffId" IS NOT DISTINCT FROM OLD."lastHandledStaffId"` 时按严格优先级匹配 4 条分支：
            - 分支 1（活跃认领/接管/自动认领）：`NEW."receptionStatus" = 'human_active' AND NEW."claimedByUserId" IS NOT NULL` 且认领人或状态变化 → 同步 `lastHandledByUserId := NEW."claimedByUserId"`、`lastHandledStaffId := activeStaffId`、`claimEpoch := OLD."claimEpoch" + 1`；
            - 分支 2（买家重开 `resolved -> open`，即使认领人与分派人均未变化）：`OLD."status" = 'resolved' AND NEW."status" = 'open'` → 清空 `lastHandledByUserId := NULL`、`lastHandledStaffId := NULL`、`claimEpoch := OLD."claimEpoch" + 1`；
            - 分支 3（生命周期进入终态，无论是否有认领人）：`(OLD."status" NOT IN ('resolved', 'closed') AND NEW."status" IN ('resolved', 'closed')) OR (OLD."status" = 'resolved' AND NEW."status" = 'closed')` → 若 `OLD."receptionStatus" = 'human_active' AND OLD."claimedByUserId" IS NOT NULL` 则保留 `(OLD."claimedByUserId", COALESCE(OLD."lastHandledStaffId", activeStaffId))`，否则保持 `OLD."lastHandled*"`；一律 `claimEpoch := OLD."claimEpoch" + 1`；
            - 分支 4（**统一释放分支，修复 R5-P0-02**）：凡经分支 1–3 后仍满足 `OLD."claimedByUserId" IS NOT NULL AND NEW."claimedByUserId" IS NULL`（**不再排除 `resolved`，完整覆盖旧版人工释放及超时释放 `resolved + human_active` 工单！**）→ 清空 `lastHandledByUserId := NULL`、`lastHandledStaffId := NULL`、`claimEpoch := OLD."claimEpoch" + 1`。
          - 守卫 2（独立售后业务分派变更）：仅当 `NEW."channel" = 'merchant' AND NEW."assignmentEpoch" = OLD."assignmentEpoch" AND NEW."assigneeStaffId" IS NOT DISTINCT FROM OLD."assigneeStaffId" AND NEW."assigneeUserId" IS DISTINCT FROM OLD."assigneeUserId"` 时，同步 `assigneeStaffId` 并推进 `assignmentEpoch := OLD."assignmentEpoch" + 1`。
   - **锁超时与 Prisma 6.19.3 精准故障恢复流程（修复 R4-P2-01）**：
     - 全部通过 `npm --prefix server run db:migrate:deploy`（`server/scripts/migrate-deploy.mjs` 内置 `lock_timeout=5000`）在低峰窗口执行；
     - **若事务内迁移（`1a` 或 `1b`）因锁超时失败**：PG 会原子回滚 SQL 事务，但 Prisma 6.19.3 会在 `_prisma_migrations` 留下未完成失败记录，直接重跑 `db:migrate:deploy` 会报 **`P3009`**。正确恢复顺序：(1) 先核查数据库确认对应 DDL/回填确实已回滚；(2) 执行 `npx prisma migrate resolve --rolled-back <migration_name>` 清理失败状态；(3) 待阻塞长事务结束后再重跑 `npm --prefix server run db:migrate:deploy`；
     - **若非事务并发索引迁移（`2`–`5`）因锁超时或中断失败**：PG 可能留下同名**无效索引**（`pg_index.indisvalid = false`）且 Prisma 留下 `P3009` 失败记录（现有 `migrate-deploy.mjs:84-96` 仅自动清理既有治理索引，直接重跑 `CREATE INDEX CONCURRENTLY IF NOT EXISTS` 会跳过无效同名索引！）。正确恢复顺序：(1) 查询 `SELECT c.relname, i.indisvalid, i.indisready FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = '<index_name>'`；(2) 若存在且 `indisvalid = false`，先执行 `DROP INDEX CONCURRENTLY IF EXISTS public."<index_name>";`；(3) 执行 `npx prisma migrate resolve --rolled-back <migration_name>`；(4) 重跑 `npm --prefix server run db:migrate:deploy` 并核验 `indisvalid = true AND indisready = true`。
2. **Migration 1b (`20261226150050_multi_cs_p1_backfill_and_validate`) — 独立回填与非阻塞外键校验事务（绝不持 `AccessExclusiveLock`！）**：
   - **安全回填（修复 R3 P0-01，零剥夺且绝不误绑迁移前复聘旧关闭工单）**：
     ```sql
     -- 1) 售前活跃 human_active：必然属于当前在职成员或店主
     UPDATE "PreSalesConversation" c
     SET "lastHandledByUserId" = c."claimedByUserId",
         "lastHandledStaffId" = (
           SELECT s."id" FROM "MerchantStaff" s
           WHERE s."merchantId" = c."merchantId"
             AND s."userId" = c."claimedByUserId"
             AND s."status" = 'active'
           LIMIT 1
         )
     WHERE c."receptionStatus" = 'human_active'
       AND c."claimedByUserId" IS NOT NULL
       AND c."lastHandledByUserId" IS NULL;

     -- 2) 售后活跃 human_active：必然属于当前在职成员或店主
     UPDATE "SupportTicket" t
     SET "lastHandledByUserId" = t."claimedByUserId",
         "lastHandledStaffId" = (
           SELECT s."id" FROM "MerchantStaff" s
           WHERE s."merchantId" = t."merchantId"
             AND s."userId" = t."claimedByUserId"
             AND s."status" = 'active'
           LIMIT 1
         )
     WHERE t."channel" = 'merchant'
       AND t."receptionStatus" = 'human_active'
       AND t."claimedByUserId" IS NOT NULL
       AND t."lastHandledByUserId" IS NULL;

     -- 3) 售后业务负责人锚点：
     --    (a) 非关闭工单（open/waiting_requester/resolved）：旧版 revokeStaff 离任已清空非关闭工单的 assigneeUserId，
     --        故当前存在且匹配 active MerchantStaff 的记录必然属于本任职期，完整保留既有分派与合法回复权；
     --    (b) 已关闭历史工单（closed）：仅当该员工在本店从未有过 revoked 历史且 closedAt >= s.createdAt（有明确本任职期证据）时回填；
     --        若曾离任复聘或无可靠归属证据，保留 assigneeUserId 供审计，assigneeStaffId 保持 NULL（零越权复活！）。
     UPDATE "SupportTicket" t
     SET "assigneeStaffId" = s."id"
     FROM "MerchantStaff" s
     WHERE t."channel" = 'merchant'
       AND t."assigneeUserId" IS NOT NULL
       AND t."assigneeStaffId" IS NULL
       AND s."merchantId" = t."merchantId"
       AND s."userId" = t."assigneeUserId"
       AND s."status" = 'active'
       AND (
         t."status" <> 'closed'
         OR (
           t."closedAt" IS NOT NULL
           AND t."closedAt" >= s."createdAt"
           AND NOT EXISTS (
             SELECT 1 FROM "MerchantStaff" prev
             WHERE prev."merchantId" = t."merchantId"
               AND prev."userId" = t."assigneeUserId"
               AND prev."status" = 'revoked'
           )
         )
       );
     ```
     **绝不**清空任何既有的 `claimedByUserId`、`claimedAt`、`claimExpiresAt`、`receptionStatus` 或 `assigneeUserId`。
   - **非阻塞外键校验**：对 6 条 `NOT VALID` 外键执行 `ALTER TABLE ... VALIDATE CONSTRAINT ...;`（引用表仅持 `ShareUpdateExclusiveLock`，不阻塞并发读写；被引用表仅持 `RowShareLock`）。
3. **Migration 2 (`20261226150100_presales_last_handled_idx`)**：单语句 `CREATE INDEX CONCURRENTLY IF NOT EXISTS "PreSalesConversation_merchant_lastHandled_idx" ON "PreSalesConversation" ("merchantId", "lastHandledByUserId", "status");`
4. **Migration 3 (`20261226150200_support_ticket_last_handled_idx`)**：单语句 `CREATE INDEX CONCURRENTLY IF NOT EXISTS "SupportTicket_merchant_lastHandled_idx" ON "SupportTicket" ("merchantId", "channel", "lastHandledByUserId", "status");`
5. **Migration 4 (`20261226150300_presales_merchant_claimed_idx`)**：单语句 `CREATE INDEX CONCURRENTLY IF NOT EXISTS "PreSalesConversation_merchant_claimed_status_idx" ON "PreSalesConversation" ("merchantId", "claimedByUserId", "status");`
6. **Migration 5 (`20261226150400_support_ticket_merchant_claimed_idx`)**：单语句 `CREATE INDEX CONCURRENTLY IF NOT EXISTS "SupportTicket_merchant_claimed_status_idx" ON "SupportTicket" ("merchantId", "channel", "claimedByUserId", "status");`

- **滚动发布切流与核验清单**：
  1. 执行 `db:migrate:deploy` 应用全部 6 个迁移；
  2. 滚动替换后端实例并排空全部旧版本进程（**全量 D1 严格隔离与通知过滤在旧实例排空后正式生效**；期间兼容触发器保证新列同步，双任职期锚点保证即便旧版执行离任也无法复聘复活）；
  3. 切流完成后执行只读 SQL 一致性核验（检查活跃 `human_active` 行无 `lastHandledByUserId`/`lastHandledStaffId` 漂移、非关闭在职分派行无 `assigneeStaffId` 漂移、无 `open/waiting_requester` 未认领行残留非空 `lastHandled*`、以及无跨任职期陈旧活跃 `MerchantCsDutyState` 行）。

### 1.3 便携备份独立清理前缀与 4 类归档恢复兼容

- 在 `server/src/modules/portable-backups/service.ts`：
  - 注册 `MULTI_CS_P1_TABLES = ['MerchantCsPolicyAudit', 'MerchantCsDutyState'] as const` 于 `TARGET_ONLY_LEGACY_TABLES` 最前端（位于 `MerchantCsConfig`、`MerchantStaff`、`User` 之前）。
  - 独立定义 `MULTI_CS_P1_TARGET_ONLY_PREAMBLE`（清理全部 P1 触发器、**三枚触发器函数**及 6 条反向外键）：
    ```sql
    DROP TRIGGER IF EXISTS "MerchantCsPolicyAudit_immutable_trg" ON public."MerchantCsPolicyAudit";
    DROP FUNCTION IF EXISTS public.cs_policy_audit_immutable();
    DROP TRIGGER IF EXISTS "PreSalesConversation_sync_last_handled_trg" ON public."PreSalesConversation";
    DROP FUNCTION IF EXISTS public.cs_sync_presales_last_handled();
    DROP TRIGGER IF EXISTS "SupportTicket_sync_last_handled_trg" ON public."SupportTicket";
    DROP FUNCTION IF EXISTS public.cs_sync_support_ticket_last_handled();
    ALTER TABLE IF EXISTS public."PreSalesConversation" DROP CONSTRAINT IF EXISTS "PreSalesConversation_lastHandledByUserId_fkey";
    ALTER TABLE IF EXISTS public."PreSalesConversation" DROP CONSTRAINT IF EXISTS "PreSalesConversation_lastHandledStaffId_fkey";
    ALTER TABLE IF EXISTS public."SupportTicket" DROP CONSTRAINT IF EXISTS "SupportTicket_lastHandledByUserId_fkey";
    ALTER TABLE IF EXISTS public."SupportTicket" DROP CONSTRAINT IF EXISTS "SupportTicket_lastHandledStaffId_fkey";
    ALTER TABLE IF EXISTS public."SupportTicket" DROP CONSTRAINT IF EXISTS "SupportTicket_assigneeStaffId_fkey";
    ALTER TABLE IF EXISTS public."MerchantCsConfig" DROP CONSTRAINT IF EXISTS "MerchantCsConfig_staffSharedReadUpdatedByUserId_fkey";
    ```
  - 触发条件：`needsP1Preamble = missingTables.some((t) => p1Names.has(t.name))`（任意缺少 P1 新表的归档均独立触发，不误触发全量 pre-M1 清理）；`needsCsPreamble` 保持原语义。
- `server/src/__tests__/setup.ts`：加入 `"MerchantCsPolicyAudit"`, `"MerchantCsDutyState"`。
- `server/src/__tests__/cs-m1-migrations-and-backup.test.ts`：构造真实 **pre-M1、M1、pre-P1（当前基线）、完整 P1** 四类归档——对前 3 类旧归档断言恢复后三枚函数（`cs_policy_audit_immutable()`、`cs_sync_presales_last_handled()`、`cs_sync_support_ticket_last_handled()`）均不存在且随后 `prisma migrate deploy` 完整重建，对完整 P1 归档断言三枚函数、表与触发器完整保留，并验证失败原子回滚。

---

## 2. 中心化权限策略、统一判定序与通知全链路过滤

### 2.1 无模块循环依赖纯策略层（`server/src/lib/csAccessPolicy.ts`）

零 `modules/*` 依赖，供 `support/*`、`preSales/*`、`notifications/service.ts` 共同复用（严格满足 `AG-05`）。

#### 正交状态事实与双任职期锚点
`MerchantMember` 与事务内鉴权均携带 `staffId: number | null`（店主为 `null`，在职客服为当前 `MerchantStaff.id`）：
- **生命周期划分**：
  - 售前活跃：`status IN ('open', 'grace')` 且逻辑宽限未到期；售前终态：`status === 'closed'` 或逻辑宽限已到期。
  - 售后活跃：`status IN ('open', 'waiting_requester')`；售后终态：`status IN ('resolved', 'closed')`。
- **归属事实**：
  - `isOwner = member.memberRole === 'owner'`
  - `isOwnBuyer = buyerUserId === member.userId || requesterUserId === member.userId` → **一律 404**
  - `isActiveClaimant = receptionStatus === 'human_active' && claimedByUserId === member.userId`
  - `isClaimedByOther = receptionStatus === 'human_active' && claimedByUserId !== null && claimedByUserId !== member.userId`
  - `isUnclaimedActiveQueue = isActiveLifecycle && !isActiveClaimant && !isClaimedByOther`（**严格排除 `resolved` 与 `closed`**）
  - **`isBusinessAssignee`（售后有效业务负责人，锚定 `MerchantStaff.id`）**：
    `ticket.assigneeUserId === member.userId && (isOwner || (member.staffId !== null && ticket.assigneeStaffId === member.staffId))`
  - **`isTerminalHandler`（终态接待人，锚定 `MerchantStaff.id`，修复 R3 P0-02）**：
    `isTerminalLifecycle && lastHandledByUserId === member.userId && (isOwner || (member.staffId !== null && lastHandledStaffId === member.staffId))`
  - **迁移前遗留 `resolved + human_active` 兼容**：迁移回填 `lastHandledByUserId` 与 `lastHandledStaffId`，原认领人可读取、释放与回执，普通同事无法再认领 `resolved`。
- **核心可见性**：
  - `canReadFullText = !isOwnBuyer && (isOwner || sharedReadEnabled || isActiveClaimant || isBusinessAssignee || isTerminalHandler)`
  - `canDiscover = !isOwnBuyer && (canReadFullText || isUnclaimedActiveQueue)`
  - `canForceTakeover(member) => member.memberRole === 'owner'`

### 2.2 统一 6 步授权与错误码判定序（双通道 100% 一致）

| 步骤 | 判定内容 | 失败返回契约 |
|---|---|---|
| **1** | 店铺成员资格、封禁状态（本人/店主）、店铺能力（`history.read` / `orders.existing.write`） | `403 FORBIDDEN`（店铺级） |
| **2** | 资源存在性、同店 `merchantId`、非本人买家、通道匹配 | `404 NOT_FOUND` |
| **3** | **严格可发现性 + 精确幂等重放保护**：先查 `Idempotency-Key`（若有）是否精确命中 `(authorUserId=me, requestKey, conversationId, requestHash===storedHash)`：<br>• 若精确命中：绝不重复写入；当前 `canReadFullText=true` 返回 `200`，否则返回 `404 NOT_FOUND`。<br>• 否则若 `!canDiscover`（含严格模式隐藏他人活跃/终态会话、队列抢单败北及不同摘要幂等键）：**一律优先返回 `404 NOT_FOUND`**（前端队列认领收到 `404` 提示状态已变更并刷新队列）。 | `404 NOT_FOUND`（或精确重放有全文权 `200`） |
| **4** | **严格模式可发现但无全文权的普通客服（`canDiscover && !canReadFullText`，即未认领活跃队列且非店主/非售后负责人）**：<br>• `GET` 详情 / `POST /read` / `POST /messages`（公开或备注）/ `close` / `resolve` / `assign` / `escalate` → `403 CONVERSATION_CLAIM_REQUIRED`<br>• `GET` 附件 → `404 NOT_FOUND`<br>• `POST /release` → `409 STATE_CONFLICT`<br>• `POST /claim`：先查 `takeover:true` → `403 CONVERSATION_TAKEOVER_FORBIDDEN`，再查 `dutyStatus==='active'` → `409 DUTY_STATUS_NOT_ACTIVE`，通过则成功认领 `200`。 | 见左列精确子码 |
| **5** | **具备全文读权（`canReadFullText === true`）的写操作**：按固定顺序检查：<br>5a. 同键不同摘要 → `409 IDEMPOTENCY_KEY_REUSED`<br>5b. 状态合法性（含 `assertNotEscalated`、`resolved`/`closed` 禁新认领、售前逻辑宽限到期禁认领/回复、非 `human_active` 释放返 `409 STATE_CONFLICT`） → `409 STATE_CONFLICT`<br>5c. `takeover === true` 且 `!canForceTakeover(member)` → `403 CONVERSATION_TAKEOVER_FORBIDDEN`<br>5d. 他人活跃接待冲突（普通 `claim`、公开 `reply`、或 **`resolve` 携带非空公开 `note`**）且未合法 `takeover` → `409 ALREADY_CLAIMED`<br>5e. 普通客服未认领新认领值班门槛 → `409 DUTY_STATUS_NOT_ACTIVE`<br>5f. 共享只读普通客服直发未认领会话 → `403 CONVERSATION_CLAIM_REQUIRED`<br>5g. 动作专属权限（`canNote`/`canAssign`/`canResolve`/`canClose`/`canEscalate`/`canRelease`） → `403 CONVERSATION_ACTION_FORBIDDEN` | 见左列精确子码 |
| **6** | **事务提交后安全回读协议**：仍具全文权返 `accessState: 'full'`；主动操作导致失权返 `accessState: 'redacted_after_action'`（**不含 `messages` 字段**）。 | `200`（判别联合） |

### 2.3 完整售前与售后动作权限矩阵（修复 R3 P2-02，完全自包含）

#### (1) 售前通道（`PreSalesConversation`）完整动作矩阵
| 动作 | 允许主体（均须满足在职 + 未封禁 + 对应店铺能力；写操作须处于未到期活跃态） |
|---|---|
| **列表 / 未读汇总** | `canDiscover`（严格模式：本人认领 ∪ 未认领活跃队列 ∪ 本人本任职期已关闭；共享模式/店主：全店） |
| **详情全文（含 `?afterMessageId`）** | `canReadFullText`（`Slot 3 SH -> 3.5 SH -> 4 SH -> 5 SH -> 6 SH` 锁内线性化读取） |
| **认领（`POST /claim`）** | 仅未到期活跃态（`open`/`grace` 且逻辑宽限未到期）：幂等自认领 200；未认领时 `owner` 或 `dutyStatus==='active'` 客服；他人已认领时 `takeover:true` 仅 `owner`（写结构化 `MerchantCsPolicyAudit`） |
| **释放（`POST /release`）** | **仅 `isActiveClaimant` 或 `owner`**（当前非 `human_active` 返回 `409 STATE_CONFLICT`；共享模式旁观者返回 `403 CONVERSATION_ACTION_FORBIDDEN`） |
| **公开回复（`POST /messages`）** | 查接待归属：`isActiveClaimant`（豁免 `paused`/`offline`）；未认领活跃仅 `owner`（自动认领）；他人已认领仅 `owner` 带 `takeover:true`（写审计）；普通客服未认领须先认领（`403 CONVERSATION_CLAIM_REQUIRED`） |
| **关闭（`POST /close`）** | **仅 `isActiveClaimant` 或 `owner`**（普通客服未认领返 `403 CONVERSATION_CLAIM_REQUIRED`，共享旁观返 `403 CONVERSATION_ACTION_FORBIDDEN`） |

#### (2) 售后通道（`SupportTicket channel='merchant'`，接待归属 vs 业务负责人解耦）完整动作矩阵
| 动作 | 允许主体（均须满足在职 + 未封禁 + 对应店铺能力） |
|---|---|
| **列表 / 未读汇总** | `canDiscover`（严格模式：本人认领 ∪ 本人有效分派 `isBusinessAssignee` ∪ 本人终态 `isTerminalHandler` ∪ 未认领活跃队列 `open/waiting_requester`；共享模式/店主：全店） |
| **详情全文 / 附件下载** | `canReadFullText`（锁内线性化鉴权；附件释 DB 锁后再读对象存储，无权 404；平台 `internal` 备注与订单卡密绝不暴露） |
| **认领（`POST /claim`）** | 仅活跃态（`open`/`waiting_requester`，**严禁认领 `resolved`/`closed`**）：幂等自认领 200；未认领时 `owner` ∪ `isBusinessAssignee`（豁免 `offline`）∪ `dutyStatus==='active'` 客服；他人已认领时 `takeover:true` 仅 `owner`（写审计） |
| **释放（`POST /release`）** | **仅 `isActiveClaimant` 或 `owner`**（允许释放历史遗留 `resolved + human_active`；非 `human_active` 返 `409 STATE_CONFLICT`；共享旁观返 `403 CONVERSATION_ACTION_FORBIDDEN`） |
| **公开回复（`POST /messages, internal=false`）** | **查接待归属**：`isActiveClaimant`（豁免 `paused`/`offline`）；未认领活跃时 `owner` ∪ `isBusinessAssignee`（自动认领并豁免初始 `offline`）；他人已认领时即便是 `isBusinessAssignee` 亦必返 `409 ALREADY_CLAIMED`；仅 `owner` 带 `takeover:true` 可接管并回复 |
| **店内备注（`POST /messages, internal=true`）** | `owner` ∪ `isActiveClaimant` ∪ `isBusinessAssignee`（不改 `claimedByUserId` 与 `claimEpoch`；旁观禁止） |
| **分派（`POST /assign`）** | **结合业务负责人**：`owner` ∪ `isBusinessAssignee` ∪ （仅当 `assigneeUserId === null` 时的 `isActiveClaimant`）；已有其他负责人 X 时，接待客服 Y 不可越权改派走 X；持 `Slot 3.5 SH` 校验目标成员并同步维护 `assigneeStaffId` 与 `assignmentEpoch` |
| **标记已解决（`POST /resolve`）** | 保留 `assertNotEscalated` 与活跃态检查；分离 `canResolve`（`owner` ∪ `assigneeUserId!==null ? isBusinessAssignee : isActiveClaimant`）与公开附言权：**若携带非空公开 `note` 且 `isClaimedByOther`，无论负责人 X 还是店主均必返 `409 ALREADY_CLAIMED`**，严禁借 `resolve` 隐式接管 |
| **关闭（`POST /close`）** | 保留 `assertNotEscalated`；权限同 `canResolve`（`reason` 写 `merchant_internal` 备注，无公开人工消息） |
| **申请平台介入（`POST /escalate`）** | `owner` ∪ `isBusinessAssignee` ∪ `isActiveClaimant` |

#### (3) 无重叠公开已读回执与强制服务端 `publicReceiptEpoch` 校验（修复 R3 P1-01、P1-02）
保留全部既有红线（`csReadReceiptsEnabled = 1` kill-switch、2026-12-23 生效截止不回填、AI 永不产生已读、800ms 真实可见、单向商家已读），按以下自上而下无重叠顺序计算 `canEmitPublicReceipt` 与 `publicReceiptEpoch`：
1. `!canReadFullText` → `false`, `null`
2. `isActiveClaimant` → `true`, `"claim:${member.userId}:${conv.claimEpoch}"`（**仅依赖 `claimEpoch`，无关售后改派绝不打断接待人 dwell**）
3. `isClaimedByOther` → `false`, `null`（拦截旁观客服、未接管店主监管及非接待售后负责人）
4. 未被他人活跃认领（`!isActiveClaimant && !isClaimedByOther`）：
   - **活跃态**：
     - `isOwner` → `true`, `"unclaimed:owner:${member.userId}:${conv.claimEpoch}"`
     - Else if 售后 `isBusinessAssignee` → `true`, `"unclaimed:assignee:${member.userId}:${conv.claimEpoch}:${ticket.assignmentEpoch}"`（**纳入 `assignmentEpoch`，拦截 `X -> Z -> X` 改派旧请求！**）
     - Else（共享模式看未认领普通客服）→ `false`, `null`
   - **终态（`resolved`/`closed`）**：
     - `isTerminalHandler` → `true`, `"terminal:handler:${member.userId}:${conv.claimEpoch}"`
     - Else if 售后 `isBusinessAssignee` → `true`, `"terminal:assignee:${member.userId}:${conv.claimEpoch}:${ticket.assignmentEpoch}"`
     - Else if `isOwner && (lastHandledByUserId === null || lastHandledByUserId === member.userId)` → `true`, `"terminal:owner:${member.userId}:${conv.claimEpoch}"`
     - Else → `false`, `null`

- **`POST .../read` 强制服务端代次校验（修复 R3 P1-01）**：
  - 个人未读游标（`lastReadMessageId`）允许省略 `publicReceiptEpoch`（100% 兼容个人游标推进）；
  - **推进买家侧公开回执（`ConversationReceiptState` + 买家 `cs.sync(read_receipt)`）MUST 同时满足全部三项**：
    1. `canEmitPublicReceipt === true && expectedEpoch !== null`；
    2. 请求体携带**非空** `publicReceiptEpoch`；
    3. `req.body.publicReceiptEpoch === expectedEpoch`（在 `Slot 5 SH` 锁内精确相等）。
  - 任何**缺失、空值或过期/不匹配**的 `publicReceiptEpoch`（含未刷新旧标签页与失权重认领/改派滞留请求）均仅推进个人未读游标，**绝不写 `ConversationReceiptState`，绝不向买家发 `cs.sync(read_receipt)`，显式返回 `publicReceiptMessageId: null`**！

### 2.4 通知中心按业务方向分类过滤与前端通知缓存清理

#### (1) 后端通知业务方向显式分类（`server/src/lib/csAccessPolicy.ts` + `notifications/service.ts`）
1. **`REQUESTER_SUPPORT_NOTIFICATION_EVENTS`**（`support.replied_requester`, `support.resolved_requester`, `support.merchant_replied_requester`, `support.escalated_requester`, `support.ai_replied_requester`, `presales.merchant_replied_buyer`, `presales.ai_replied_buyer`）：无论 `recipientRole` 为 `'user'` 还是 `'merchant'`（如店主发起 `channel='platform'` 工单），均走发起人授权（`recipientUserId === me && !banned`），绝不套入商家工作台 `canDiscover`。
2. **`CS_OWNER_ONLY_NOTIFICATION_EVENT_TYPES`**（付费客服额度/熔断告警）：仅实时店主可见。
3. **`MERCHANT_AFTER_SALES_NOTIFICATION_EVENTS`**（全部 8 类 `support.*_merchant`）与 **`MERCHANT_PRE_SALES_NOTIFICATION_EVENTS`**（全部 5 类 `presales.*_merchant`）：在 `listNotifications`（含 `status='archived'`）、`getUnreadCount`、`markAsRead`（无权 404）、`markAllAsRead`、`getRealtimeEnvelope`（无权 `null`）全面执行实时会话级 `canDiscover` 校验（核对 `SupportTicket.channel='merchant'`/`PreSalesConversation`、`staffSharedReadEnabled` 及双任职期锚点 `assigneeStaffId` / `lastHandledStaffId`）。
4. 未知 `recipientRole='merchant'` `category='support'` 通知 fail-closed 仅实时店主可见；`recipientRole='admin'` 与非 `support` 分类保持不变；派发不向旁观广播，关闭共享/离任同步推 `cs.sync(merchant)` + `publishReadInvalidation`。

#### (2) 前端通知缓存撤权清理（移动 + 桌面双端）
- `NotificationRealtimeBridge.tsx`：`onCsSync('merchant')` 同步发布 `'cs.merchant'` 与专用主题 **`'notifications.cs_access'`**（静默，不弹 Toast）。
- `src/utils/notificationMerge.ts` 保留普通新通知的 `mergeNotificationFirstPage` 分页合并能力，同时提供 `pruneSupportNotifications`：
  - **`NotificationsPage.tsx`**：订阅 `'notifications.cs_access'`（及 `'all.visible'` 且当前列表含 `category==='support'` 项时），同步递增 `loadRequestRef` 与 `backgroundRequestRef` 拦截迟到旧响应、立即剥离缓存中的 `category==='support'` 项、以权威首页快照替换列表与游标（**禁止调用 `mergeNotificationFirstPage` 保留失权行**）并刷新未读数；
  - **`AnnouncementCenter.tsx`**（铃铛预览，移动 + 桌面）：订阅 `'notifications'`、`'notifications.cs_access'`、`'all.visible'`，增加单调 `previewSeqRef` 拦截迟到旧响应，权限变更时立即剔除 `category==='support'` 并重新拉取；
  - **顶栏未读徽标**：订阅 `'notifications.cs_access'` 立即刷新全局未读数。

---

## 3. PG 值班状态机、CAS 版本消费、线性化锁序与清缓存协议

### 3.1 PG 值班状态机、能力边界与 CAS 版本推进规则

- `PUT /api/merchant-support/duty-status`：`{ dutyStatus: 'active' | 'paused' | 'offline', releaseActiveClaims?: boolean, expectedVersion?: number, expectedTenureKey?: string }`（Zod `.strict()`）。
- **能力边界**：
  - `dutyStatus === 'active'`：必须 `canWrite`（`orders.existing.write`，否则 `403 FORBIDDEN`）；
  - `releaseActiveClaims === true`：必须 `dutyStatus === 'offline'`、**必须 `canWrite`** 且 **`expectedVersion` 与 `expectedTenureKey` 均必填**（任一缺省 `400 VALIDATION_ERROR`）；
  - `dutyStatus === 'paused' | 'offline'` 且 `releaseActiveClaims === false`：仅需 `canRead`，绝不剥夺已有认领与已分派工单权限。
- **确定性 `dutyTenureKey` + `version` 双重 CAS（修复 R5-P1-01，全路径唯一公式）**：
  - 在 `Slot 4.5 EX` 内通过 `readEffectiveDutyState(row, member)` 读取实时 `dutyTenureKey`（`"m:${merchantId}:owner"` 或 `"m:${merchantId}:staff:${staffId}"`）与有效 `currentVersion`（`row ? row.version : 0`）；
  - 若传入 `expectedTenureKey` 且 `expectedTenureKey !== liveTenureKey`，立即抛 `409 STATE_CONFLICT`（彻底拦截缺行复聘、单次/连续多次旧版复聘及跨店再入职的全部旧释放请求！）；
  - 若传入 `expectedVersion` 且 `expectedVersion !== currentVersion`，立即抛 `409 STATE_CONFLICT`（彻底拦截同任职期迟到重试！）；
  - 凡 `dutyStatus` 真实变更、`releaseActiveClaims === true`（即使有效状态已为 `offline`、释放 0 条或之前无行）、`revokeStaff`（移除/退出）、或复聘 `acceptInvite`（存在旧行时）成功提交，均按唯一公式 **`nextVersion = (row ? row.version : 0) + 1`** 推进版本并绑定当前 `staffId`（店主为 `NULL`）。
  - `releaseActiveClaims === true` 采用 4 阶段单调批量释放（预查候选 → Phase 1 锁 `PreSales id ASC EX` → Phase 2 锁 `SupportTicket id ASC EX` → Phase 3 锁后重验跳过被接管行、清认领与 `lastHandled*`、递增 `claimEpoch`、发事件/通知/`cs.sync` → Phase 4 单一 `supersedeActiveTasksBatchInTx` `Slot 8 id ASC EX`）。

### 3.2 全局单调锁序与全路径覆盖

```
Slot 0 (buyer/requester) -> Slot 0.5 (idemp) -> Slot 1 (Order) -> Slot 2 (Platform Config)
  -> Slot 3 (AccountGovernance userId ASC) -> Slot 3.5 (merchant-staff:<merchantId>)
  -> Slot 4 (Merchant) -> Slot 4.5 (merchant-cs-duty:<merchantId>:<userId> advisory lock)
  -> Slot 5 (PreSales id ASC -> SupportTicket id ASC) -> Slot 6 (MerchantCsConfig)
  -> Slot 7 (PeriodGroup/Entitlement) -> Slot 8 (AiTask id ASC) -> Slot 9 (CircuitState)
```

- **Slot 4.5 全路径覆盖**：全部建立人工认领或自动认领路径（双通道 `/claim` 与公开 `/messages`，含店主及默认 `offline` 售后业务负责人自动认领与 `takeover:true`）均在 `Slot 4 SH` 后、`Slot 5 EX` 前持 `Slot 4.5 SH`；`PUT /duty-status` 与 `revokeStaff` 持 `Slot 4.5 EX`。
- **D1 开关切换**：`Slot 3 SH (owner) -> Slot 3.5 EX -> Slot 4 SH -> Slot 6 EX`。
- **线性化读与附件授权**：`GET` 详情、增量 `?afterMessageId` 与附件均持 `Slot 3 SH -> 3.5 SH -> 4 SH -> 5 SH -> 6 SH`；详情/增量在锁内读完返回；附件锁内取元数据并**先提交释放 DB 锁再读对象存储**。
- **双通道 `POST .../read`**：`Slot 2 SH -> Slot 3 SH -> 3.5 SH -> 4 SH -> 5 SH -> 6 SH`，在 `Slot 5 SH` 内强制校验 `canEmitPublicReceipt` 与精确非空 `publicReceiptEpoch`。

### 3.3 通用失权回读与前端强制清缓存协议

- 全部商家写命令（`release`/`assign`/`resolve`/`close`/`escalate` 及售前 `release`/`close`）提交后统一判定 `canReadFullText`：仍具全文权返回 `accessState: 'full'`；失权返回 `accessState: 'redacted_after_action'`（**无 `messages` 属性**）。
- 前端工作台 `purgeConversationSheetCache()`：同步递增 `accessEpochRef`、清空 `detailRef`/`detail`（卸载 `<TicketThread>`/`<AttachmentThumb>` 触发 `URL.revokeObjectURL`）、停 dwell 与待发送，绝不对失权响应执行 `mergeMessagesById`。

---

## 4. 旧 Handler 与通知入口权限全量清单（完整 21 项，修复 R3 P2-02）

| # | 接口 / 模块 | 现状文件与行号 | 发现的缺口 | P1 修复落地 |
|---|---|---|---|---|
| 1 | `GET /api/merchant-support/pre-sales` | `preSales/merchantService.ts:61-109` | 严格模式暴露全店售前列表 | 接入 `canDiscover`（含 `lastHandledStaffId` 任职期锚点）过滤 + 返回 `viewerAccess` |
| 2 | `GET /api/merchant-support/pre-sales/:conversationNo`（含 `?afterMessageId`） | `preSales/merchantService.ts:111-146` | 无隔离 + 多条 SQL 非线性化读取 | `Slot 3 SH -> 3.5 SH -> 4 SH -> 5 SH -> 6 SH` 事务内锁重验并读取全量数据 |
| 3 | `POST /api/merchant-support/pre-sales/:conversationNo/messages` | `preSales/merchantService.ts:310-449` | 普通客服未认领直发；409 预言机；重放顺序缺陷；缺 `Slot 4.5 SH` | 统一 6 步判定序；持 `Slot 4.5 SH`；精确重放不写且失权 404；写 `lastHandledByUserId`/`lastHandledStaffId`、递增 `claimEpoch` 与接管审计 |
| 4 | `POST /api/merchant-support/pre-sales/:conversationNo/close` | `preSales/merchantService.ts:451-499` | 零归属检查 | 仅 `isActiveClaimant` 或 `owner`；保留 `lastHandled*`、递增 `claimEpoch`；通用安全回读 |
| 5 | `POST /api/merchant-support/pre-sales/:conversationNo/claim` | `preSales/merchantService.ts:148-248` | 无 `dutyStatus` 检查；无 `Slot 4.5`；无审计 | 统一 6 步判定序；`Slot 4.5 SH` 验 `dutyStatus==='active'`；逻辑宽限到期禁认领；写 `lastHandled*`、`claimEpoch+1` 与结构化审计 |
| 6 | `POST /api/merchant-support/pre-sales/:conversationNo/release` | `preSales/merchantService.ts:250-308` | 非 `human_active` 可能泄全文；释放后缺安全摘要 | 仅 `isActiveClaimant` 或 `owner`；清 `lastHandled*`、`claimEpoch+1`；失权返回 `redacted_after_action`（无 `messages`） |
| 7 | `POST /api/merchant-support/pre-sales/:conversationNo/read` | `preSales/merchantService.ts:501-599` | 无严格隔离；旁观触发买家已读；缺代次校验 | `Slot 2->3->3.5 SH->4 SH->5 SH->6 SH`；仅 `canEmitPublicReceipt` 且非空精确匹配 `publicReceiptEpoch` 才推进公开回执 |
| 8 | `GET /api/merchant-support/tickets` | `support/merchantTickets.ts:94-121` | 严格模式暴露全店；缺 `claimed_by_me` | 接入 `canDiscover`（含 `assigneeStaffId` 与 `lastHandledStaffId`）过滤；增 `claimed_by_me`；返回 `viewerAccess` |
| 9 | `GET /api/merchant-support/tickets/:ticketNo`（含 `?afterMessageId`） | `support/merchantTickets.ts:129-175` | 无隔离 + 多条 SQL 非线性化读取 | `Slot 3 SH -> 3.5 SH -> 4 SH -> 5 SH -> 6 SH` 事务内线性化读取 |
| 10 | `GET /api/merchant-support/tickets/:ticketNo/attachments/:attachmentId` | `support/merchantTickets.ts:177-184` | 严格模式可下载他人附件 | 同锁序事务内鉴权取元数据并**先提交释放 DB 锁**再读对象存储；无权 404 |
| 11 | `POST /api/merchant-support/tickets/:ticketNo/messages` | `support/merchantTickets.ts:226-361` | 店内备注零权限检查；公开回复未认领直发；缺 `Slot 4.5 SH`；重放顺序缺陷 | 统一 6 步判定序；公开回复持 `Slot 4.5 SH` 查接待归属；备注限 `owner ∪ activeClaimant ∪ assignee`；写 `lastHandled*`、`claimEpoch+1` 与审计 |
| 12 | `POST /api/merchant-support/tickets/:ticketNo/assign` | `support/merchantTickets.ts:476-491` | 零权限检查；改派失权后回读抛 404；缺 `assigneeStaffId`/`assignmentEpoch` | 仅 `owner ∪ assignee ∪ (unassigned && activeClaimant)`；持 `Slot 3.5 SH` 写 `assigneeStaffId` 与 `assignmentEpoch+1`；通用 `redacted_after_action` 回读 |
| 13 | `POST /api/merchant-support/tickets/:ticketNo/resolve` | `support/merchantTickets.ts:493-523` | 零权限检查；非空公开 `note` 绕过接待归属 | 分离 `canResolve` 与 `canReplyPublic`；非空 `note` 且 `isClaimedByOther` 必返 `409 ALREADY_CLAIMED`；保留 `assertNotEscalated` 与 `lastHandled*`、`claimEpoch+1`；通用安全回读 |
| 14 | `POST /api/merchant-support/tickets/:ticketNo/close` | `support/merchantTickets.ts:525-551` | 零权限检查 | 同 `canResolve`；保留 `assertNotEscalated` 与 `lastHandled*`、`claimEpoch+1`；通用安全回读 |
| 15 | `POST /api/merchant-support/tickets/:ticketNo/escalate` | `support/merchantTickets.ts:553-555` | 零权限检查 | 仅 `owner ∪ assignee ∪ activeClaimant`；通用安全回读 |
| 16 | `POST /api/merchant-support/tickets/:ticketNo/claim` & `release` | `support/merchantTickets.ts:364-474` | `claim` 允许 `resolved`；无 `dutyStatus`/`Slot 4.5`；缺安全回读 | 禁认领 `resolved`/`closed`；`release` 仅 `isActiveClaimant` 或 `owner`；`Slot 4.5 SH` 验 `dutyStatus`（豁免 `assignee`）；写审计、`lastHandled*`、`claimEpoch+1` 与通用安全回读 |
| 17 | `POST /api/merchant-support/tickets/:ticketNo/read` | `support/readState.ts:61-165` | 无严格隔离；旁观触发买家已读；缺代次校验 | `Slot 2->3->3.5 SH->4 SH->5 SH->6 SH`；仅 `canEmitPublicReceipt` 且非空精确匹配 `publicReceiptEpoch`（含 `assignmentEpoch`）推进公开回执 |
| 18 | `GET /api/merchant-support/unread-summary` | `support/readState.ts:245-276` | 严格模式计入他人私有会话形成幽灵未读 | 按 `canDiscover` 精确聚合 |
| 19 | `notifications/service.ts` 全 5 入口、派发与前端通知缓存 | `notifications/service.ts`, `merchantMembers.ts:170`, `preSales/core.ts:234`, `NotificationsPage.tsx`, `AnnouncementCenter.tsx`, `NotificationRealtimeBridge.tsx` | 遗漏会话级过滤；可能误伤商家发起平台工单；前端 `mergeNotificationFirstPage` 残留失权通知 | 后端按 4 类显式方向事件集 + 双任职期锚点过滤（保护 `*_requester` 与额度告警）；前端订阅 `'notifications.cs_access'` 权威替换清缓存并保留普通分页合并 |
| 20 | `/self`、`/members`、`revokeStaff`、各 Cron 与买家/管理员终态与重开路径 | `merchantController.ts`, `merchantMembers.ts`, `claimTimeoutCron.ts`, `autoCloseCron.ts`, `graceCloseCron.ts`, `tickets.ts`, `adminTickets.ts`, `preSales/service.ts` | 缺 `dutyStatus`/`sharedReadEnabled`/`dutyStatusVersion`；离任未清终态 `lastHandled*` 与推进值班版本 | 补齐字段与 `staffId`；`revokeStaff` 持 `Slot 3.5 EX -> 4 SH -> 4.5 EX -> 5 EX` 推进 `duty.version+1`、清全状态 `lastHandled*` 并递增 `claimEpoch`/`assignmentEpoch`；统一全路径 `lastHandled*` 与 `claimEpoch` |
| 21 | 前端工作台、详情抽屉与 dwell hook | `MerchantSupportPage.tsx`, `MerchantPreSalesSheet.tsx`, `useMerchantReadReceiptDwell.ts` | `ALREADY_CLAIMED` 错码；单会话 403 清全页；`mergeMessagesById` 留旧正文；`self` 比较缺字段；只读店主进不去设置；dwell 忽略 `publicReceiptMessageId:null` 与旧代次 | 抽取共享组件与 `purgeConversationSheetCache()`；修 `setSelfState` 与 `canManageTeamPolicy`；dwell 必传 `publicReceiptEpoch`、校验响应并在 `'ignored'` 时停循环刷新详情 |

---

## 5. API 契约、隐私告知与双端收敛

- **新增 `ErrorCode`**：`CONVERSATION_CLAIM_REQUIRED` (`403`)、`CONVERSATION_ACTION_FORBIDDEN` (`403`)、`CONVERSATION_TAKEOVER_FORBIDDEN` (`403`)、`DUTY_STATUS_NOT_ACTIVE` (`409`)。
- **`GET /api/merchant-support/self`**：`merchantId`, `merchantName`, `memberRole`, `canWrite`, `canManageTeamPolicy` (`memberRole === 'owner' && canRead`), `sharedReadEnabled`, `dutyStatus`, `dutyStatusVersion`, `dutyTenureKey`, `dutyStatusUpdatedAt`。
- **`PUT /api/merchant-support/duty-status`**：`{ dutyStatus, releaseActiveClaims?, expectedVersion?, expectedTenureKey? }` → `{ dutyStatus, statusUpdatedAt, version, dutyTenureKey, releasedPreSalesCount, releasedAfterSalesCount }`。
- **`GET /api/merchant-support/settings`**（`owner && canRead`）与 **`PUT /api/merchant-support/settings/shared-read`**（关闭需 `owner && canRead`，开启需正常营业 `canInviteStaff`；结构化 `reasonCode`）。
- **`POST .../read`**：请求体扩展可选 `publicReceiptEpoch?: string`（个人游标可省略；推进公开回执**必传且精确匹配**）。
- **详情 `viewerAccess`**：新增 `publicReceiptEpoch: string | null`。
- **隐私告知与 `privacy` v1.3 边界**：店主开启共享提供完整平台隐私/审计责任告知与二次确认；不改 AI 告知 v1.2 文案/版本/门禁与 `privacy` v1.3（未来可选 `privacy` v1.4 记入 `handoff.md` 提示 Owner）。
- **前端多路径撤权收敛**：服务端强线性化拦截 + 客户端 `cs.sync` / `notifications.cs_access` / `all.visible` / 降级轮询 `loadSelf` + 刷详情失败清缓存；`setSelfState` 比较全部 P1 字段；`StaffSheet` 入口绑定 `self.canManageTeamPolicy`（解耦 `canWrite`）；严守 Tailwind `var()` 规则与移动 + 桌面双端布局。

---

## 6. 测试矩阵与既有 6 份测试完整对齐清单（修复 R3 P2-02）

### 6.1 新增与核心测试矩阵

| 测试层 | 测试文件 | 核心覆盖场景 |
|---|---|---|
| **后端 PG 集成测试（核心）** | `server/src/__tests__/multi-cs-p1-access-and-duty.test.ts`（新增） | 1. **D1 开关、审计与双向锁屏障**：默认严格；结构化 `reasonCode`、NULL 安全 CHECK 与 `cs_policy_audit_immutable()` 拒 `UPDATE`/`DELETE`；区分 `suspended` 店主（`canRead=true, canWrite=true, canInviteStaff=false`）与真正仅 `history.read` 店主（`status='active', user.role='user'`：`canRead=true, canWrite=false`），验证只读店主可关不可开且不可借 `duty-status(releaseActiveClaims:true)` 绕过写门禁；双向锁屏障覆盖 `GET` 详情/`?afterMessageId`/附件/`POST /read` 并验证附件释 DB 锁后再读对象存储。<br>2. **统一 6 步判定序**：跨店、自买、严格模式隐藏活跃/终态会话（含抢单败北与不同摘要幂等键）全 404；同键同摘要重放零重复写入。<br>3. **售前/售后全矩阵 & `resolve` 解耦**：三方（X/Y/店主）`resolve` 无 `note` 成功、带非空 `note` 且 `isClaimedByOther` 必 `409 ALREADY_CLAIMED`；禁认领 `resolved`；遗留 `resolved + human_active` 兼容；买家重开、平台解决、自动关闭、已升级、售前逻辑到期但 cron 未跑；`release`/`assign` 失权返回 `redacted_after_action`（无 `messages`）。<br>4. **双任职期锚点、迁移回填与混合版本全路径隔离**：(a) **迁移前已复聘**（#10 离任关闭 T1 + #25 复聘后执行回填 SQL）验证 `assigneeStaffId = NULL` 零越权，而当前在职 `open`/`resolved` 与无历史离任的当前任职 `closed` 正确保留；(b) **离任与买家/管理员/自动关闭双向并发**后复聘零越权；(c) **混合版本旧离任（新版关闭留 `lastHandledStaffId=10` → 模拟旧版离任 → 排空 → 复聘 #25）** 验证售前/售后全 404 且通知不可见；(d) **混合版本旧重开（新版解决 → 旧版买家重开 `resolved -> open` → 买家关闭）** 及 **旧版释放 `resolved + human_active`（人工释放与超时释放两组，R5-P0-02）** 验证独立触发器清空 `lastHandled*` 且推进 `claimEpoch`；(e) **真实售前表结构下的回填、普通 UPDATE、认领、释放与关闭回归测试（R5-P0-01）**；(f) 跨店再入职 `404`。<br>5. **通知中心全方向测试**：商家工作台通知随认领/关共享从列表/归档/未读/已读/全已读/SSE 立即消失；商家店主发起 `channel='platform'` 工单收到 `support.replied_requester` / `support.resolved_requester` 全生命周期保持可见；买家/管理员/店主专属额度告警不受影响。<br>6. **旁观已读抑制与强制 `publicReceiptEpoch`**：(a) 旁观者返 `null`；(b) **缺失/空 `publicReceiptEpoch`（旧标签页）**仅推个人游标、返 `null`、买家 0 条同步；(c) 旧 `claimEpoch` 跨释放+重认领滞留请求拒收；(d) 售后 `X -> Z -> X` 改派、取消再分派与 `resolved` 态改派递增 `assignmentEpoch` 拒收 X 旧代次且不打断接待人 Y；(e) 单人店主未认领正常推进。<br>7. **值班双重 CAS（`expectedTenureKey` + `expectedVersion`）、全路径 `Slot 4.5` 与滚动触发器**：缺行首次释放 `0 -> 1`；同状态 `offline -> offline` 释放后重试返 `409`；默认 `offline` 业务负责人自动认领与 `offline + releaseActiveClaims:true` 并发串行；**跨任职期全组合回归（R5-P1-01）：(a) 有旧行单次复聘（`active v=1` → 旧离任 → 复聘）、(b) 缺行复聘（`v=0` → 旧离任 → 复聘无行自动认领）、(c) 连续两次旧版复聘（`#10 → #25 → #38`）** 均验证有效状态为 `offline` 且旧 `expectedTenureKey` 释放请求必返 `409 STATE_CONFLICT` 不误释新会话；离任与复聘按统一公式推进版本；两枚独立兼容触发器零重复递增测试。 |
| **便携备份 4 版本恢复测试** | `server/src/__tests__/cs-m1-migrations-and-backup.test.ts` | 构造真实 **pre-M1、M1、pre-P1、完整 P1** 四类归档：前 3 类旧归档断言恢复后三枚函数（`cs_policy_audit_immutable()`、`cs_sync_presales_last_handled()`、`cs_sync_support_ticket_last_handled()`）均不存在且 `prisma migrate deploy` 完整重建；完整 P1 归档断言三枚函数、触发器与 6 条外键完整保留；验证直接恢复/v3 恢复与失败原子回滚。 |
| **前端单测与组件测试** | `src/components/merchant/MerchantCsP1.test.tsx`（新增）、`src/pages/MerchantSupportPage.test.tsx`、`src/hooks/useMerchantReadReceiptDwell.test.ts`、`src/pages/NotificationsPage.test.tsx`、`src/components/AnnouncementCenter.test.tsx`、`src/styles/tailwindVarOpacity.test.ts` | 1. 工作台 `purgeConversationSheetCache()`（迟到 GET/mutation 不可恢复旧消息、`<AttachmentThumb>` 调用 `URL.revokeObjectURL`）；<br>2. 通知中心撤权清理（收到 `notifications.cs_access` 清除失权客服通知且拦截迟到旧响应，保留普通新通知分页合并，覆盖 `NotificationsPage`、`AnnouncementCenter` 与顶栏徽标）；<br>3. Dwell 强制传 `publicReceiptEpoch`、校验响应与 `ignored` 止循环+重认领重跑 800ms；<br>4. 真正只读店主与 `suspended` 店主设置入口、`setSelfState` 比较、`ALREADY_CLAIMED` 接管、单会话 `403`、双端布局与零 `var()` 透明度违规。 |
| **静态、架构、迁移与 E2E** | `openspec validate --strict`, `test:architecture`, `check:architecture`, `check:migrations`, 两端 `build`, `npm test`, PR 带 `run-e2e` | 全量退出码 0，CI 全项至 `CI OK`。 |

### 6.2 既有 6 份后端测试完整冲突与对齐依据（完全自包含）

| 现有测试 | 已核实的冲突点 | P1 对齐策略 |
|---|---|---|
| `server/src/__tests__/support-merchant-conversations.test.ts:83-153` | 普通未分派客服在默认离线状态下直接回复未认领工单（含 `suspended` 店铺） | 未分派客服场景显式切换 `dutyStatus='active'` 并先认领；**保留**已分派客服默认 `offline` 仍能直接回复的回归用例 |
| `server/src/__tests__/pre-sales-conversations.test.ts:676-715` | 默认 `offline` 员工直接认领；客服 B 直接读取客服 A 正在接待的全文 | 员工认领前先切换 `dutyStatus='active'`；客服 B 读取客服 A 会话拆分为「严格模式 404」与「共享只读模式 200」两组断言 |
| `server/src/__tests__/cs-read-receipts.test.ts:434-459, 703-714` | (1) 直接调用 `/read` 未携带 `publicReceiptEpoch`；(2) 多成员并发 `/read` 要求每人返回同一非空公开回执 ID | (1) 合法推进用例从详情读取并携带 `viewerAccess.publicReceiptEpoch`（同时新增缺失/过期代次返 `null` 用例）；(2) 多成员并发改为合法处理人推进一次返回非空 ID、旁观者返回 `null`、买家恰好收到 1 条同步；保留 2026-12-23 截止、回滚与 kill-switch 并发测试 |
| `server/src/__tests__/customer-service-ai-runtime.test.ts:624-670` | 店主接管后原客服重放要求 `200`、同键改 `takeover` 要求 `409` | 拆分为「严格模式失权 404 且零重复写入」与「共享只读保留历史 200 重放 / 409 摘要冲突且零重复写入」两组验证 |
| `server/src/__tests__/cs-im-list-backend.test.ts:1472-1515` | 存在默认 `offline` 员工直接认领的夹具 | 员工认领前先切换 `dutyStatus='active'`，并核对严格模式列表过滤与未读聚合 |
| `server/src/__tests__/cs-m1-migrations-and-backup.test.ts:340-448` | 仅断言清理 `ConversationReceiptState` 与单一 M1 夹具 | 升级为真实 **pre-M1、M1、pre-P1、完整 P1** 四类归档独立验证（含三枚函数与 6 条外键清理/重建/保留断言及失败原子回滚） |

---

## 7. 独立 P1 评估：售后工单页 `aiDisclosureVersion` 缺 2D 可视区门禁

与 Astra R1–R3 达成一致：**不顺带纳入多客服 P1，维持独立登记、另立小 `fix/` PR**，抽取共用可见性函数同时修复 `SupportTicketPage.tsx` 与 `SupportNewPage.tsx`，覆盖新建、追加回复、移动端键盘遮挡、桌面滚动裁剪、未知结果重试与幂等键一致性，严守 AI 告知 v1.2 文案与门禁不变。
