# 05 — 并发一致性、精确锁序、外呼许可、故障恢复与虚拟商品安全

> **核心安全与一致性信条**：取消任务与 `AbortController` 仅作资源优化，**一切外呼许可、公开消息发布、额度扣减与租户访问边界 100% 由 PostgreSQL 服务端权威状态与确定性闸门裁决**。
> **关联架构图**：详见 [`12-mermaid-diagrams.md`](12-mermaid-diagrams.md) 中的图 5、图 6、图 7、图 11。

---

## 1. 全局单调无死锁锁序（严格还原已批准 OpenSpec，闭合 `P1-01`）

严格与已批准的 [`openspec/changes/add-paid-customer-service-v1/design.md:175-206`](../../../openspec/changes/add-paid-customer-service-v1/design.md) 及 [`server/src/lib/csLocks.ts`](../../../server/src/lib/csLocks.ts) 保持 **100% 一致**，并纳入本评审新增的 **Slot -1（外呼许可预算锁前置位，彻底闭合 `P1-02`）**：

| 槽位 | 锁对象与锁模式 | 同槽位内部顺序与保护不变量 |
|---|---|---|
| **-1** | `AI_CS_PLATFORM_BUDGET_LOCK(1) → AI_CS_MERCHANT_BUDGET_LOCK(merchantId)`（排他，仅外呼许可短事务持有） | **仅 `runSystemAiTask` 外呼许可短事务使用**，任何 `0–8` 常规业务事务均不获取 Slot -1，数学无环无死锁（见 §3.1） |
| **0** | `pg_advisory_xact_lock(hashtextextended('presales-buyer:' \|\| buyerUserId, 0))` | 单买家全站开放售前上限 + 跨会话每分钟频控 |
| **0.5** | `pg_advisory_xact_lock(hashtextextended('presales-idemp:' \|\| buyerUserId \|\| ':' \|\| requestKey, 0))` | 跨 `PreSalesMessage` 与 `PreSalesContextSwitchReceipt` 同键并发互斥 |
| **1** | `Order (FOR SHARE / FOR UPDATE)`（仅售后） | 订单状态与 `orderStateDigest` + `latestOrderStatusEventId` 一致 |
| **2** | `pg_advisory_xact_lock[_shared](20261008, 1)` | 平台 AI 总开关与三态开放模式撤权串行 |
| **3** | `pg_advisory_xact_lock[_shared](20260727, uid)`（去重按 `uid ASC`） | 账号封禁与交易/会话/AI 发布线性串行 |
| **3.5** | `pg_advisory_xact_lock[_shared](hashtextextended('merchant-staff:' \|\| merchantId, 0))` | 员工离职/撤权与商家侧写/快速重放线性串行（位于 3 与 4 之间） |
| **4** | `Merchant (FOR SHARE / FOR UPDATE)` | 店铺 `active`/`suspended` 生命周期串行 |
| **5** | `SupportTicket / PreSalesConversation (FOR UPDATE / FOR SHARE)` | 单会话消息、接待态、买家代次、防并发认领 |
| **6** | **`cs-billing` 顾问锁（`'cs-billing:' \|\| merchantId`）→ `CustomerServicePurchaseOrder` / `MerchantCsConfig` (`FOR SHARE / FOR UPDATE`)** | **同槽位严格顺序**：计费路径为 `cs-billing → PurchaseOrder`；配置与 AI 路径为 `MerchantCsConfig`（防 ABA `authEpoch`） |
| **7** | `CustomerServicePeriodGroup` → `CustomerServiceEntitlement` (`FOR UPDATE / FOR SHARE, id ASC`) | 连续服务段、唯一槽、最后 1 次额度并发扣减、试用归零 |
| **7.5** | **`PointAccount (FOR UPDATE，仅在 `wallet` 模块内部获取)`** | 严守 `wallet` 单写者与 `general` 桶原子扣/退（遇硬上限整回滚） |
| **8** | `CustomerServiceAiTask (FOR UPDATE)` | 单会话唯一活跃任务槽、防抖 `superseded`、外呼许可/发布/回收 CAS |

### 全部核心事务精确锁路径清单（零反向边证明）
- **购买 / 试用 / 续费**：`2 (SHARE) → 3 (SHARE, 店主 uid) → 4 (SHARE) → 6 (cs-billing EX) → 7 (PeriodGroup/Entitlement EX, id ASC) → 7.5 (PointAccount EX, 仅 paid 走 wallet)` ✅
- **退款调整 / 停服补偿（共同锁序）**：`6 (cs-billing EX → PurchaseOrder EX) → 7 (PeriodGroup/Entitlement EX, id ASC) → 7.5 (PointAccount EX, 仅正退款走 wallet)` ✅
- **权益到期生命周期 (`cs-entitlement-lifecycle`)**：`7 (PeriodGroup/Entitlement EX, id ASC)`（绝不反向锁会话行）✅
- **店主暂停 / 改开关 / 发布 / 回滚**：`4 (SHARE) → 6 (MerchantCsConfig EX, authEpoch+1) → 8 (EX)` ✅
- **正常 Worker 认领（短事务）**：仅 `8 (FOR UPDATE SKIP LOCKED)`，提交释放后进入只读预检 ✅
- **外呼许可线性化提交（短事务，闭合 `P1-02`）**：`-1 (平台预算锁 → 店铺预算锁) → [1 SHARE] → 2 (SHARE) → 3 (SHARE, uid ASC) → 4 (SHARE) → 5 (SHARE) → 6 (MerchantCsConfig SHARE) → 7 (SHARE) → 8 (EX)` ✅
- **AI 发布（检查点 ③ 短事务）**：`[1 SHARE] → 2 (SHARE) → 3 (SHARE, uid ASC) → 4 (SHARE) → 5 (EX) → 6 (MerchantCsConfig SHARE) → 7 (EX, id ASC) → 8 (EX)` ✅
- **超租未知结果 / 超限回收 (`cs-ai-task-reaper`)**：`5 (EX) → 8 (EX)` ✅

---

## 2. Transactional Outbox vs 同事务 PG 域任务表：10 大故障场景（§5.2）

若引入外部 Redis 队列（BullMQ），PG 与 Redis 无法共享 ACID 事务，必须另写 Outbox 表 + 补发轮询 + 消费去重表，造成三套重叠状态。采用**方案 A′（PG 同事务写 `CustomerServiceAiTask`）**对 10 大故障场景的处理如下：

| # | 极端故障场景 | 外部 Redis + Outbox 的固有难题 | 方案 A′（同事务 PG 域表）确定性解法 |
|---|---|---|---|
| 1 | PG 事务成功，Redis 投递失败 | 丢任务，靠 Outbox 定时补发 | **物理消除**：消息与任务在同一 PG 事务提交，零 Redis 投递 |
| 2 | Redis 投递成功，PG 事务回滚 | 产生幽灵任务 | **物理消除**：事务回滚则任务行同步回滚 |
| 3 | Outbox 投递成功，标记已投递前崩溃 | 重复投递需消费侧再次去重 | **物理消除**：无独立 Outbox 投递阶段 |
| 4 | Worker 执行期间崩溃（外呼许可前） | 依赖外部锁超时重投 | **`status = 'leased'`** 且 `leaseUntil <= clock_timestamp()` 且 `aiGenerationId IS NULL` 且 `attemptCount < maxAttempts` → 新 Worker 重新认领（终态行绝不命中） |
| 5 | **外呼许可已提交或模型已返回，发布前崩溃** | **外部队列盲目重试引发供应商二次计费** | 落实 §3.2 分支 4：仅对 **`status = 'leased'`** 且 `leaseUntil <= clock_timestamp()` 且 `aiGenerationId IS NOT NULL` 禁止重认领，由 `cs-ai-task-reaper` 按 `leaseToken=$expected` CAS 回收为 `failed_terminal(outbound_outcome_unknown)` 转人工，零二次外呼、零扣商家额度 |
| 6 | AI 回复已落库，队列尚未 ACK | 队列重派引发重复发布/重扣风险 | 发布短事务内**原子更新 `CustomerServiceAiTask.status='published'`**，加 `aiTaskId UNIQUE` 兜底 |
| 7 | 人工接管时任务已 `active` (`leased`) | 外部队列 `remove()` 拦不住在途任务 | 人工接管在 Slot 5→8 置 `human_active` + `superseded`；旧 Worker 在外呼许可或检查点 ③ 被拒，零写入零扣额 |
| 8 | Redis 重启或数据丢失 | 丢全部延迟任务与去重态 | **零影响**：消息、任务、锁与熔断均在 PG，Redis 宕机零丢数（`P0-09`） |
| 9 | 同一任务被多 Worker 重复消费 | 超租后双写竞争 | `SKIP LOCKED` + `leaseToken` + 许可与发布均验 `leaseUntil > dbNow` + 业务表 `aiTaskId UNIQUE` |
| 10 | 商家套餐到期，AI 正在生成 | 队列无感知到期 | 外呼许可与检查点 ③ 锁 Slot 7 按原 `endsAt` 实时判定逻辑到期，立即放弃零发布零扣额 |

---

## 3. 四项高危一致性闭环（彻底闭合 `P1-02` / `P1-03` / `P1-04` / `S3` / `S4`）

### 3.1 `S1a`：检查点 ② → 持久化外呼许可的原子线性化时点（闭合 `P1-02`）
绝不允许「只读检查通过 → 等预算锁（期间被撤权/超租接管）→ 仍盲目写 `AiGeneration.pending` 调外部 LLM」的竞态。完整两段协议如下（**全程绝不持 DB 锁发 HTTP**）：
1. **无锁准备阶段（纯只读）**：构造 `AiSafe<T>` 模型输入投影，调用**服务端独立敏感指纹比对器**扫描未截断完整原文 → 截断 → 二次复扫。若命中敏感阻断，进入短事务（仅在当前租约有效时 CAS 终结任务并按代次转人工，**零预算占用、零外呼**）。
2. **外呼许可线性化提交短事务（Atomic Outbound-Permit Commit Tx，纯内存/索引操作，持锁执行目标 `< 5ms`——此为待压测目标且不含高竞争下的等锁时间，Staging 压测须分别采集 `lock_wait_ms` 与 `hold_ms`，当前无实测证据；全程零网络 I/O）**：
   - 按严格无死锁顺序获锁：**`Slot -1 (平台预算锁 → 店铺预算锁) → [1 SHARE] → 2 (SHARE) → 3 (SHARE, uid ASC) → 4 (SHARE) → 5 (SHARE) → 6 (MerchantCsConfig SHARE) → 7 (SHARE) → 8 (AiTask EX)`**（Phase 0 同步替换原 [`design.md:206`](../../../openspec/changes/add-paid-customer-service-v1/design.md)「不与 0–8 嵌套」的旧约定，改为此单一前置线性化顺序）；
   - 获锁后单次读取 `dbNow = clock_timestamp()`，在锁内重新校验全部线性化前提：
     ① 任务仍为 `status='leased' AND leaseToken=$token AND leaseUntil > dbNow AND aiGenerationId IS NULL`（**首次外呼 CAS 抢占点**）；
     ② 8 元组关联完整（`S3`）、平台总开关/三态开关/Key 未出错/熔断未开、买卖店主未封禁、店铺 `active`、未升级未转人工未接管、`authEpoch`/配置版本/商品/订单摘要未漂移、逻辑未到期且 `remainingReplies >= 1`；
     ③ 按同一 `dbNow` 计算上海日界统计（含遗留 `pending` 行）确认平台与单店当日上游预算均有余量。
   - **任一校验失败**：**整事务立即回滚**（零 `AiGeneration`、零预算占用、**绝不发起外部 LLM 请求**）；若失败原因是 `leaseToken` 失效/超租/已终态，旧 Worker 无条件停止零写入；若当前租约仍有效但业务已撤权/耗尽，则由当前持有者另起短事务 CAS 终止。
   - **全部通过**：在同一短事务内原子插入 `AiGeneration(status='pending', createdAt=dbNow)` 并更新 `CustomerServiceAiTask.aiGenerationId = gen.id` → **`COMMIT` 释放全部 DB 锁** → 发起事务外 HTTPS 请求。
   - **许可提交后、HTTP 真正发出前崩溃**：由于 `aiGenerationId` 已持久化无法证明外部是否发出，按保守未知结果（`S1b`）统一由回收器终止转人工，绝不冒险二次外呼。

### 3.2 `S1b`：五分支互斥状态处理与严格 `status='leased'` 回收闭环（闭合 `P1-03` / `P1-R3-01`）
核查 [`customerServiceTasks/service.ts:87-94,120-126`](../../../server/src/modules/customerServiceTasks/service.ts) 可知，`superseded`、`discarded_stale` 与 `published` 等已终态行**均保留历史 `leaseToken`/`leaseUntil`**；因此所有重认领、回收扫描与终态 CAS 必须**显式带 `status = 'leased'`（正常首次认领另带 `status = 'pending' AND scheduledRunAt <= dbNow`）与精确 `leaseToken` 核对**，确保已终态行永远不会被重领或覆写：

- **正常 Worker `claimNext()`（`Slot 8 FOR UPDATE SKIP LOCKED` 完整谓词）**：
  `WHERE ((status = 'pending' AND "scheduledRunAt" <= clock_timestamp() AND "aiGenerationId" IS NULL AND "attemptCount" < "maxAttempts") OR (status = 'leased' AND "leaseUntil" <= clock_timestamp() AND "aiGenerationId" IS NULL AND "attemptCount" < "maxAttempts"))`
- **五分支互斥全空间矩阵（零交叉、零漏态、绝不命中任何已终态行）**：

| 分支条件（所有分支先判 `status`） | 执行主体 | 精确 SQL/CAS 守卫与行为 |
|---|---|---|
| **1. 任务非 `leased`（已 `superseded`/`discarded_stale`/`published`/`handoff`/`failed_terminal`），或 `leaseToken != $token`，或 `leaseUntil <= dbNow`** | 旧 Worker | **无条件立即停止，零数据库写入**（严禁把已终态或已被新 Worker 认领的任务覆写为 `discarded_stale`） |
| **2. `status = 'leased' AND leaseToken = $token AND leaseUntil > dbNow`，但检查点/敏感闸门/核验失败** | 当前合法 Worker | 短事务 `Slot 5 → Slot 8` 执行带状态守卫的 CAS：`WHERE id = $id AND status = 'leased' AND "leaseToken" = $token AND "leaseUntil" > clock_timestamp()` → 置 `discarded_stale` 或 `handoff`；仅在仍匹配最新 `buyerMessageEpoch` 且会话处于正向态（`unclaimed`/`ai_replied`）时转 `waiting_human`（绝不覆盖 `human_active`/`resolved`） |
| **3. `status = 'leased' AND leaseUntil <= dbNow AND aiGenerationId IS NULL AND attemptCount < maxAttempts`** | 新 Worker (`SKIP LOCKED`) | 明确未达外呼许可且未终态：递增 `attemptCount`、换发新 `leaseToken` 与 `leaseUntil` 重新认领（`superseded`/`discarded_stale`/`published` 即使留有过期租约也绝不命中） |
| **4. `status = 'leased' AND leaseUntil <= dbNow AND aiGenerationId IS NOT NULL`（无论 `attemptCount` 是否小于 `maxAttempts`！）** | `cs-ai-task-reaper` (`Slot 5 → 8`) | **禁止任何 Worker 重新认领！** 回收器先扫描 `status = 'leased' AND leaseUntil <= clock_timestamp() AND aiGenerationId IS NOT NULL`，锁内执行独立 CAS：`WHERE id = $id AND status = 'leased' AND "leaseToken" = $expectedLeaseToken AND "leaseUntil" <= clock_timestamp() AND "aiGenerationId" IS NOT NULL` → 置 `failed_terminal(lastOutcomeCode='outbound_outcome_unknown')`，保留 `AiGeneration.pending` 预算占用，零扣商家额度，释放唯一活跃槽位并按代次/正向态守卫转 `waiting_human` |
| **5. `status = 'leased' AND leaseUntil <= dbNow AND aiGenerationId IS NULL AND attemptCount >= maxAttempts`** | `cs-ai-task-reaper` (`Slot 5 → 8`) | 发送前尝试耗尽：扫描并执行独立 CAS：`WHERE id = $id AND status = 'leased' AND "leaseToken" = $expectedLeaseToken AND "leaseUntil" <= clock_timestamp() AND "aiGenerationId" IS NULL AND "attemptCount" >= "maxAttempts"` → 置 `failed_terminal(lastOutcomeCode='max_attempts_exhausted')`，释放唯一活跃槽位并按代次/正向态守卫转 `waiting_human` |

### 3.3 `S2`：独立于恢复数据库的进程级硬熔断与停售协同闭环（闭合 `P1-04` / `P1-R3-02`）
核查 [`server/src/lib/ai/runtimeConfig.ts:22`](../../../server/src/lib/ai/runtimeConfig.ts) 确认 `enabled: row?.enabled ?? config.ai.enabled`：一旦恢复库中存在 `AiRuntimeConfig(enabled=true)`，仅靠 `AI_ENABLED=false` **无法阻止外呼**；同时若仅阻断 AI 出站而不阻断付费购买，会出现「收取通用积分却无法交付」的账务违约（违背 [`customer-service-billing/spec.md:23`](../../../openspec/changes/add-paid-customer-service-v1/specs/customer-service-billing/spec.md)）。因此从 **Phase 1 (M2)** 起落地全链路一致的三重硬隔离：
1. **正常生产事故止血首步（ACID 原子停售+停 AI）**：当数据库可达时，**必须先通过管理后台在 `Slot 2` 排他锁（`pg_advisory_xact_lock(20261008, 1)`）内原子关闭 `customerServiceAiEnabled=false` 并同事务降级 `csPaidPurchaseMode=0`**，从根本上消除跨副本停售/停 AI 分裂窗口；随后可再叠加进程级硬熔断作为纵深防御。
2. **高于数据库优先级的进程级硬熔断环境变量 `AI_OUTBOUND_HARD_DISABLED`（默认 `false`；Phase 1 M2 即合入 `config/index.ts` 与 `.env.example`）**：
   - **覆盖全部 5 条入口**：① `getLlmProvider` / ② `runAiTask`（免费起草与免费预览）/ ③ `runSystemAiTask` / ④ `pgRowLeaseWorker`（自动回复）/ ⑤ **`customerServiceBilling` 的购买、续费与免费试用交付资格校验（`assertPaidPurchaseDeliveryEligible` / `assertTrialDeliveryEligible`）**——当 `AI_OUTBOUND_HARD_DISABLED=true` 时，即使数据库仍为 `customerServiceAiEnabled=true` 且 `csPaidPurchaseMode='all'`，所有新建购买与试用请求在扣减积分前直接短路拒绝（`503 CS_AI_HARD_DISABLED`，**零 `wallet.spendInTx` 调用、零新购买单/权益**），而既有已购权益的只读对账、管理员退款/补偿与纯人工售前售后 100% 保持可用。
   - **生产容器注入前置项（须 Owner 批准部署配置，本评审不直接改 Docker）**：核查 [`docker-compose.prod.yml:44,300-307`](../../../docker-compose.prod.yml) 确认 `server` 与 `server-worker` 均无 `env_file` 且当前未映射该变量；上线前必须经 Owner 批准在生产 Compose（或覆盖文件）为 **`server` 与 `server-worker` 两类进程角色同时显式注入 `AI_OUTBOUND_HARD_DISABLED: ${AI_OUTBOUND_HARD_DISABLED:-false}`**，并在启动日志/只读健康探针输出布尔状态 `aiOutboundHardDisabled`（零敏感值）以验证两端实际生效。
   - **混合副本/数据库不可用/应急滚动严格顺序（消除停售与停 AI 分裂窗口）**：
     - **数据库不可用**：购买/试用事务天然 fail-closed 无法扣款提交；
     - **无法操作后台而仅能改环境变量应急（严禁同步停止 API 与 Worker！）**：
       - **停服/熔断顺序**：① 先在入口阻断或将**全部 `server` (API) 副本**滚动至 `AI_OUTBOUND_HARD_DISABLED=true`，**排空全部在途购买/试用/起草/预览写请求，并核验 0 台旧 `AI_OUTBOUND_HARD_DISABLED=false` API 副本仍在接流**；② 仅在确认全部旧 API 已退出或 100% 拒购后，再停止或滚动 `server-worker` 副本至 `AI_OUTBOUND_HARD_DISABLED=true`（杜绝「Worker 已硬停但旧 API 仍在收费」的分裂窗口）；
       - **反向恢复顺序**：① 完成核对清理后，**先恢复并确认 `server-worker` 副本健康上线**（恢复交付能力）；② 确认 Worker 就绪后，再滚动 `server` (API) 副本撤除硬熔断或经 `Slot 2` 重开销售；
     - **灾备恢复**：恢复前先停止全部 API 与 Worker 副本，恢复环境两端均以 `AI_OUTBOUND_HARD_DISABLED=true` + 出口防火墙隔离启动。
3. **恢复后核对放行**：运维脚本将恢复库中的陈旧 `pending/leased` 任务批量置 `discarded_stale(post_restore_cleanup)`，核对授权、三态开关、预算、版本与披露时间后，方可人工撤除 `AI_OUTBOUND_HARD_DISABLED` 并恢复消费与售卖。**验收演练必从一份原始状态为「AI 已启用 + `csPaidPurchaseMode=all` + 含有效凭据与 `pending/leased` 行」的备份开始**，同时验证零外呼与并发购买零扣款。

### 3.4 `S3`（8 元组完整性）与 `S4`（M1 检查点 ① 差距闭合）
- **`S3` (`P0-06a`)**：外呼许可与检查点 ③ 均校验 `channel + merchantId + conversationId + triggerMessageId + buyerMessageEpoch + entitlementId + knowledgeVersionIdSnapshot + (sourceProductIdSnapshot | orderId)` 完整一致，伪造跨店/跨渠道任务零出站零发布零扣额。
- **`S4` (`P0-08a`)**：M3 启用消费前补齐 [`preSales/core.ts:100-162`](../../../server/src/modules/preSales/core.ts) 与 [`support/core.ts:149-223`](../../../server/src/modules/support/core.ts) 的 API Key 可用性与熔断态校验；补齐售后入队锁序时严禁在持有 Slot 5 后逆序拿 Slot 2/3，应由外层调用入口前置获锁。

---

## 4. 虚拟商品安全防御、L0–L3 工具分级与管理员审计（闭合 `P2-02`）

### 4.1 职责彻底拆分：模型输入投影器 vs 服务端独立敏感比对器
- **组件 A — 模型输入投影器 (`projection.ts`)**：**物理不查询、不接收任何 S 级绝密列**（`Product.fixedContent`、`Offer.fixedContent`/`fixedStructuredContent`、`InventoryItem`、`DeliveryRecord`、`Order.purchaseFormAnswers`、邮箱/手机/IP、API Key、内外备注、全部图片/文件附件，且 **V1 默认不投影用户钱包余额/积分**），只接收最小权限白名单字段构造 `AiSafe<T>`。
- **组件 B — 服务端独立敏感比对器 (`outboundGate.ts`)**：独立运行在调用模型之前，接收原始未截断待扫描文本并在服务端内存内查询本单真实交付文本、表单值与买家邮箱做精确指纹比对 + 通用密钥/卡密/邮箱模式扫描，**仅返回布尔安全判定 `{ allowed: boolean, rejectionKind?: Enum }`**，绝不把原始秘密传递给 `projection.ts`、模型、日志或 Sentry。通过未截断全量扫描后再截断并复扫。
- **虚拟商品合理售后红线**：严禁模型擅自承诺退款/补发，也**严禁以「查看过卡密就永远无法退款」一刀切拒答合理售后**——遇卡密失效、质量缺陷、交付异常、重复扣款须引导进入正式售后或平台审核；买家侧严格采用**后台完整生成 → 全量核验通过 → 原子发布**，绝不向买家直接流式输出未经完整核验的 token。

### 4.2 L0–L3 工具权限分级矩阵（V1 唯一允许 L0，零矛盾界定）

| 等级 | 定义与边界 | V1 客服策略 | 强约束 |
|---|---|---|---|
| **L0** | 无工具注册、无原生 tool calling，纯结构化文本决策 | **V1 客服唯一允许**（`AI-R03-EX1` 仅授权确定性服务发布核验后商家客服公开消息） | 商家后台「免费 AI 引导起草」与「3 条预览」明确定义为**无工具的独立结构化文本生成功能（走 `runAiTask`，零操作工具、不自动落库）**，绝不归类为 L2 工具 |
| **L1** | 服务端授权的只读聚合投影工具 | **V1 客服禁用** | 身份参数（`userId`/`merchantId`/`role`）必须由服务端认证上下文注入，绝不信任模型传参；每次独立验资源归属（Opaque Ref 不具授权效力）；严禁返回 S 级数据 |
| **L2** | 受控业务操作提案/待确认表单（需真人二次确认） | **V1 客服禁用**（V1.5/V2 评估） | 确认令牌强绑定 `actor + tenant + target + canonicalParamsHash + entityVersion + TTL`，提交重走完整 RBAC/MFA/CAS/幂等 |
| **L3** | 高风险写操作与凭据/交付访问（退款/补发卡密/改单/改钱包积分库存/结算/权限/封禁） | **V1 严格禁止（原则上长期禁 AI 自动执行）** | 既禁止执行，也禁止任何工具把真实卡密/凭据作为 tool output 返回模型上下文 |

### 4.3 管理员敏感会话最小权限与审计落点（补齐 §4.3）
- 管理员**不得无条件读取全部敏感会话**：仅持 `support.read` / `support.handle` 权限的活跃管理员可访问平台工单、已升级介入（`escalatedAt != null`）或投诉仲裁关联的商家售后会话；未升级的普通商家售前会话默认不向普通管理员开放。
- 管理员介入查看敏感详情、执行平台回复/仲裁、修改套餐/三态开关/熔断、执行退款调整或停服补偿时，写操作强制 `requireAdminMfa` + 同事务落库 `AdminLog`（记录操作人 `adminId`、动作码、访问/处理目的与 `reasonCategory`、目标编号与幂等键）；并在 M4/V1.5 为敏感会话详情查看补齐只读访问审计日志（`AdminAccessAudit` / 结构化零正文审计事件）。权限回收立即经 `cs.sync(scope='admin')` 清空前端视图。
