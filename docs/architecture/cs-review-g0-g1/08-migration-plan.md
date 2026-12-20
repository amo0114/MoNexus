# 08 — 已有代码迁移、切换、回滚方案与 OpenSpec 修订草案（G1-B）

> **严格边界声明**：本文件属于 G1 架构评审交付物，**未直接改写** [`openspec/changes/add-paid-customer-service-v1/`](../../../openspec/changes/add-paid-customer-service-v1/)、[`docs/specs/ai-foundation.md`](../../../docs/specs/ai-foundation.md) 或任何生产代码/迁移。所有变更须经 Owner 批准后在 Phase 0（文档同步）与对应实施阶段按序执行。

---

## 1. OpenSpec 修订策略判定：直接增量修订既有 Change

- **结论**：**直接增量修订既有 `openspec/changes/add-paid-customer-service-v1/`**，不另起架构重构 Change；**未来 V2 三角色高级 Agent 写入能力、内容留存例外（`AI-R20`）与独立数据表须另立专项 OpenSpec Change 批准**，绝不夹带在 V1 变更中。
- **核心理由**：方案 A″ + S-0 100% 兼容 M1（PR #493）已合入的 15 张表、12 份迁移、`preSales/`、`support/` 扩展、`customerServiceTasks/`、`cs.sync` SSE 与 `portable-backups` 兼容逻辑；不删任何已完成能力，保留 `tasks.md §§1–3` 历史完成记录不篡改，仅将本评审新增的架构约束、补强与 V1 四件套 TS 契约预埋作为增量任务写入现有 8 项修订草案。

---

## 2. 已有代码兼容、数据库迁移与旧实现退出计划（闭合 `P2-07`）

### 2.1 数据库迁移清单（Phase 0 拍板 M-02 方案，统一 `08` 与 `10` 口径）

| 迁移项 | 执行时机 | 迁移 SQL 与锁安全说明 | 失败与异常行前置处置 |
|---|---|---|---|
| **M-01（拆两份单语句安全迁移 `M-01a` + `M-01b`）：`CustomerServiceAiTask` 租约非空约束补强** | M3（PR-M3a） | **必须拆分为两份顺序迁移以隔离事务边界**（Prisma Migrate 默认单文件单事务，若把 `ADD ... NOT VALID` 与 `VALIDATE` 放进同一事务，`ACCESS EXCLUSIVE` 会持续到事务提交而失效）：<br>① `M-01a`：`ALTER TABLE "CustomerServiceAiTask" ADD CONSTRAINT "CustomerServiceAiTask_leased_fields_check" CHECK ("status" <> 'leased' OR ("leaseToken" IS NOT NULL AND "leaseUntil" IS NOT NULL)) NOT VALID;`（仅短暂元数据 `ACCESS EXCLUSIVE`）；<br>② `M-01b`：`ALTER TABLE "CustomerServiceAiTask" VALIDATE CONSTRAINT "CustomerServiceAiTask_leased_fields_check";`（仅 `SHARE UPDATE EXCLUSIVE`，不阻塞读写）。 | 1. **上线前巡检**：查 `SELECT count(*) FROM "CustomerServiceAiTask" WHERE status='leased' AND ("leaseToken" IS NULL OR "leaseUntil" IS NULL)`（M1/M2 无消费器预期为 0；遇异常行先置 `discarded_stale`）；经 `npm --prefix server run db:migrate:deploy`（带锁超时，[`migrate-deploy.mjs:59-71`](../../../server/scripts/migrate-deploy.mjs) 透传失败码）执行。<br>2. **失败后分类恢复**（遵循 [`docs/operations/runbook.md`](../../../docs/operations/runbook.md) 备份前置条件与 [Prisma Patching & Hotfixing 官方指南](https://www.prisma.io/docs/orm/prisma-migrate/workflows/patching-and-hotfixing)）：<br>- 若失败发生在 Prisma 登记 `_prisma_migrations` 之前（如连库超时）→ 查无失败记录后直接重跑 `db:migrate:deploy`；<br>- 若已留下失败记录（`finished_at IS NULL AND rolled_back_at IS NULL`，后续 `deploy` 报 `P3009`）→ **先备份**，再查 `_prisma_migrations` 与 `pg_constraint`（`conname`、`pg_get_constraintdef(oid)`、`convalidated`）：① `M-01a` 超时且约束不存在 → 执行 `prisma migrate resolve --rolled-back <M-01a>` 后重跑 `db:migrate:deploy`；② **`M-01a` 同名约束已存在且 `pg_get_constraintdef(oid)` 与目标定义一致（SQL 已提交但客户端在登记前断连）→ 严禁误用 `--rolled-back`（防重跑报重复约束），改执行 `prisma migrate resolve --applied <M-01a>` 后继续 `db:migrate:deploy` 执行 `M-01b`**；③ `M-01b` 已校验完成（`convalidated=true` 仅客户端断连）→ 执行 `--applied <M-01b>`；④ `M-01b` 校验失败（`convalidated=false`）→ 清理违规行并执行 `--rolled-back <M-01b>` 后重跑 `db:migrate:deploy`。**严禁手工删除已登记迁移文件**。 |
| **M-02：防饥饿锚点方案（Phase 0 冻结二选一，建议默认方案 A 零迁移）** | Phase 0 定案，M3 实现 | **推荐方案 A（零新迁移）**：在 `enqueueCsAiTaskInTx` 中复用单会话本轮最早未回应买家消息的 `createdAt`（通过 `id > lastAiOrHumanMessageId` 索引查询）作为 `burstStartedAt`，**保持 M3 仅 `M-01a`/`M-01b` 两份小迁移（对应 1 个约束变更）**。<br>*备选方案 B（如评估查询热路径偏慢）*：在 M3 增加 1 份加可空列迁移（`PreSalesConversation.aiBurstStartedAt` / `SupportTicket.aiBurstStartedAt TIMESTAMPTZ(3)`，同样走锁超时部署）。 | Phase 0 明确锁定方案 A 或 B 后，确保 `tasks.md` 与迁移清单完全一致 |
| **M-03：M1 滚动过渡触发器清理（既定待办 `P1-01`）** | 全部 API/Worker 升级 M1 且回滚窗口关闭后的独立发布 | 独立迁移 `DROP TRIGGER IF EXISTS "SupportTicketMessage_sync_sender_type_trg"` 与 `DROP FUNCTION` | 不可与业务发版混做 |

### 2.2 旧实现退出与「零双写 / 零双重消费」切换机制
- **既有 6 套稳定行认领 Worker**：本轮不迁移、不并轨，避免波及支付与履约；仅在 [`scripts/architecture-rules.mjs`](../../../scripts/architecture-rules.mjs) 冻结既有 `rowClaimIntervalOwners` 豁免白名单，新增行认领循环必须走 `lib/pgRowLeaseWorker.ts`。
- **客服 AI 零双写 / 零双重消费**：唯一任务真源表 `CustomerServiceAiTask` + 仅 `PROCESS_ROLE=worker` 启消费器 + 部分唯一活跃索引 + `SKIP LOCKED` + 外呼许可线性化 CAS（`aiGenerationId IS NULL`）+ 发布前 `leaseToken & leaseUntil > dbNow` + 业务表 `aiTaskId UNIQUE`。
- **灾备恢复与紧急止血独立于数据库的硬禁外呼/停售保护（闭合 `P1-04` / `P1-R3-02` / `P1-R4-02`）**：
  - **正常事故首选（ACID 零分裂窗口）**：先在 **`Slot 2` 排他锁（`pg_advisory_xact_lock(20261008, 1)`）** 内原子关闭 `customerServiceAiEnabled=false` 并同步降级 `csPaidPurchaseMode=0`；
  - **生产容器注入前置项（须 Owner 批准部署配置，本评审不改 Docker）**：在 `docker-compose.prod.yml`（或生产覆盖配置）中为 **`server` 与 `server-worker` 同时显式映射 `AI_OUTBOUND_HARD_DISABLED: ${AI_OUTBOUND_HARD_DISABLED:-false}`**，启动日志/只读健康检查核验两端实际生效；
  - **应急仅改 env 严格顺序（严禁同步停止 API 与 Worker）**：① **先**阻断购买/试用入口并将**全部 API 副本**滚至 `AI_OUTBOUND_HARD_DISABLED=true`，**排空在途写请求并确认 0 台旧 API 仍在接流**；② **后**停止或滚动 Worker 副本至 `AI_OUTBOUND_HARD_DISABLED=true`；恢复时严格**反向执行**（先确认 Worker 恢复交付健康，再放行 API 售卖）；
  - **灾备恢复**：恢复前停止全部 API 与 `server-worker` 副本，两端均以 `AI_OUTBOUND_HARD_DISABLED=true` + 出口隔离启动；恢复后将历史 `pending/leased` 批量置 `discarded_stale(post_restore_cleanup)`，核对授权/三态开关/预算/版本/披露生效时间后按反向顺序恢复。

### 2.3 预埋四件套对 M2/M3 数据模型与工期影响评估（S-0 零额外迁移 vs S-1 提前建表，2026-12-20 C1 修订）

1. **为什么绝不复用 `CustomerServiceAiTask`（也不推荐加无用 `workflowRunId` 列）**：
   - 核查 [`server/prisma/schema.prisma:4316-4355`](../../../server/prisma/schema.prisma)：`CustomerServiceAiTask` 强绑定非空 `entitlementId`、`knowledgeVersionIdSnapshot`、`triggerMessageId`、`channel` 以及与 `QuotaLedger`/`PreSalesMessage`/`SupportTicketMessage` 的 1:1 关系。买家代下单、商家上架、平台风控巡检等跨角色工作流**不存在客服权益或知识版本**，强塞进客服任务表会破坏外键与部分唯一索引；未来若需关联客服任务，通过独立关联记录或 workflow 的来源引用即可，无需污染 V1 客服任务生命周期。
2. **四件套定位：Phase 0 冻结「四项逻辑能力契约 + 参考 Prisma 蓝图」，不提前冻结物理 DDL**：
   - LangGraph.js 的 [`BaseCheckpointSaver`](https://reference.langchain.com/javascript/langchain-langgraph-checkpoint/index/BaseCheckpointSaver) 包含 **`put()`/`getTuple()`/`list()`/`putWrites()`**（`pendingWrites`、命名空间、父检查点、版本与 CAS）；提前把存储写死为固定四张物理表可能迫使未来适配器重造框架内部持久化层。因此 Phase 0 冻结以下 **4 项逻辑能力与参考 Prisma 蓝图**，最终物理表数量与索引在 V2 PoC 后由专项 OpenSpec 拍板：
     - **`AgentWorkflowRun`**：`workflowType`、`workflowVersion`、发起者、执行主体、租户作用域、状态、运行版本、截止时间、取消原因、恢复代次；
     - **`AgentWorkflowCheckpoint`**：`runId`、namespace、checkpoint ID、parent ID、`schemaVersion`、并发 CAS、严格受 **`CheckpointSafe<T>`** 守卫的状态与 `pendingWrites` 兼容能力；
     - **`AgentConfirmation`**：由确定性服务端独立签发节点按 `(workflowRunId, stepId, intentVersion)` 唯一稳定签发（与挂起节点分离），绑定业务域唯一权威摘要（如订单域 `IdempotencyFingerprint` + `computeRequestDigest`）、操作类型、工具与策略版本、分离建模的 `initiatorUserId`/`approverUserId`/`effectiveRole`、目标与业务乐观锁版本、二次认证强度、`confirmationNonce`（V2 计划扩展字段）、`expiresAt`/`revokedAt`、`businessOperationKey`、`businessResultRef`、`status`/`consumedAt`（消费与结果引用须与业务提交原子一致，且保留期覆盖工作流最大恢复期限，不依赖 24h 清理的订单幂等表）；
     - **`AgentToolCallAudit`**：工具名与版本、步骤序号、逻辑调用 ID、尝试次数、确认引用、脱敏结果码、耗时、受控 HMAC 摘要与业务结果引用（与 `Test-L2/Test-L2.5` 夹具回放分离）。
3. **两种落盘策略对比（强烈推荐 `S-0`：V1 零额外迁移达成）**：

| 维度 | **策略 S-0（推荐：V1 零额外迁移预埋）** | 策略 S-1（备选：M3 提前物理建表） |
|---|---|---|
| **M2 迁移与工期影响** | **0 新增迁移 / `+0 人日`**（完全零扰动） | 0 新增迁移 / `+0 人日` |
| **M3 迁移影响** | **0 新增额外迁移**（仍仅保留既定 `M-01a/M-01b` 两份单语句迁移；M-02 选默认方案 A 则无新增列） | **+1 份建表迁移**（提前建 4 张独立空表）+ 须同步核验备份恢复兼容 |
| **V1 实际落盘内容** | Phase 0 冻结逻辑契约与参考蓝图（`+0.5 人日`）；M3 仅落 `server/src/lib/ai/agent/` 纯 TS 契约接口、`modules/customerServiceAi/linearCsPipeline.ts` 线性适配器、`Tool-L0` 零工具守卫与 `architecture-rules.mjs` 边界检查（`+1.5–2 人日`）；V1 继续复用 `CustomerServiceAiTask.id` & `AiGeneration` | 在 S-0 基础上额外建 4 张 0 行空表/仓储及旧备份恢复前处理逻辑，M3 增 **`+3.5–5 人日`** |
| **V2 触发时平滑性** | 首个写工具（买家代下单）专项 OpenSpec + PoC 通过后，**纯加法迁移**落地经 PoC 验证的物理表；零破坏 M1–M3，零提前猜错框架检查点 schema 风险 | 若 V2 PoC 选型（如 LangGraph `putWrites` 语义）与提前建的表结构不吻合，还需二次返工改表 |
| **备份恢复核验口径** | 核查 [`portable-backups/service.ts:384`](../../../server/src/modules/portable-backups/service.ts) 实际采用全库 dump，现存 CS 表清单用于旧备份恢复兼容；V2 物理建表时须核验**目标端新增表、外键、旧备份恢复前处理及恢复后禁止陈旧工作流自动执行（`AG-P08`）** | M3 即须提前承担空表的备份恢复兼容与外键测试 |

---

## 3. 分层回滚与应急止血方案

| 故障级别 | 触发场景 | 立即止血动作（秒级） | 业务影响 |
|---|---|---|---|
| **Level 1：单店异常** | 某店知识质量差或异常拦截 | 管理员置该店 `aiPaused=true` 或撤试点标记（递增 `authEpoch` 作废在途任务） | 该店 AI 秒停，人工售前与既有售后 100% 畅通 |
| **Level 2：平台/上游故障** | LLM 大面积超时/5xx 或成本异常 | **首选**：后台关 `customerServiceAiEnabled=false`（`Slot 2` 排他锁同事务降级 `csPaidPurchaseMode=0`）；**无法登后台应急**：启用已注入的 `AI_OUTBOUND_HARD_DISABLED=true`，**先全量滚动并排空旧 API 副本（确认 0 台旧 API 接流）→ 再滚动/停止 Worker 副本**；恢复时反向先启 Worker 再开 API | 全站退化纯人工，零扣商家额度，消除旧 API 仍售卖而 Worker 已停的分裂窗口；已购有效权益只读/退款不受影响 |
| **Level 3：M3 Worker 缺陷** | `pgRowLeaseWorker` 或核验器缺陷 | 先在 `Slot 2` 关 AI 与停售（或先全量滚动排空旧 API 设 `AI_OUTBOUND_HARD_DISABLED=true` → 再停/滚 Worker）+ 回滚后端镜像；将未消费 `pending` 置 `discarded_stale` | 已发布消息与人工会话数据完好，保留正向迁移不做破坏性回滚 |
| **Level 4：M2 计费缺陷** | 套餐定价或购买流程缺陷 | 关 `csPaidPurchaseMode=0`、`csTrialMode=0`；争议单由管理员经 MFA 走幂等退款或停服补偿 | 已购有效权益照常履约，无静默错账 |

---

## 4. 对 `openspec/changes/add-paid-customer-service-v1/` 的 8 项增量修订草案

待 Owner 批准后于 Phase 0 精准写入（最小 diff）：

1. **`design.md` §3.4 & §5 + `tasks.md` §6.1（方案 A″ + S-0 预埋四件套）**：登记 `server/src/lib/pgRowLeaseWorker.ts` 职责边界与 5 条硬约束（`TIMESTAMPTZ` 直比 `clock_timestamp()`、重认领/回收统一 `<=` 与写回 `>`、`leased` 非空 CHECK 拆 `M-01a`/`M-01b` 两份单语句迁移、接入 `main.ts` 20s 优雅停机、`PG LISTEN` 仅作可选优化非硬门禁）；**同步登记 Phase 0 预埋四件套逻辑契约与参考 Prisma 蓝图（S-0 零额外迁移）**——`server/src/lib/ai/agent/` 纯基础设施 TS 端口（`CheckpointSafe<T>`、判别联合 `AgentToolRegistry`、`AgentConfirmationGate`、`AgentToolCallAuditPort`、`AgentOrchestrator`，严禁反向导入业务模块）及 `server/src/modules/customerServiceAi/linearCsPipeline.ts`（V1 `Tool-L0` 零工具线性适配器与启动断言）。
2. **`design.md` §3.3 & `specs/customer-service-ai-runtime/spec.md`（外呼许可线性化，闭合 `P1-02`）**：**显式替换原 `design.md:206`「系统预算预留不与 0–8 嵌套」的旧规定**，改为新增 **Slot -1（外呼许可线性化短事务：`AI_CS_PLATFORM_BUDGET_LOCK(1) → AI_CS_MERCHANT_BUDGET_LOCK(merchantId)` → `[1]..8`）**，在锁内单次读取 `clock_timestamp()` 重验授权/版本/8 元组/`status='leased'`/`leaseUntil > dbNow`/`aiGenerationId IS NULL` 并原子写入 `AiGeneration.pending` + `task.aiGenerationId`，提交释放全部锁后再发 HTTPS；CAS 失败整事务回滚禁外呼。
3. **`specs/customer-service-ai-runtime/spec.md`（五分支互斥回收，严格以 [`05 §3.2`](05-data-consistency-and-security.md) 认领/CAS 谓词为唯一准则，闭合 `P1-03` / `P1-R3-01` / `P2-R4-02`）**：严格区分**两类不同 SQL 谓词**——① **首次 `pending` 认领（尚无租约，`leaseToken IS NULL`）**：仅按 `status = 'pending' AND "scheduledRunAt" <= clock_timestamp() AND "aiGenerationId" IS NULL AND "attemptCount" < "maxAttempts"`（`SKIP LOCKED`）选中并签发新 `leaseToken` 与 `leaseUntil`，**严禁对 `pending` 行附加 `leaseToken = $expected`**；② **超租重认领与已有租约写回/回收 CAS**：全部强制带 `status = 'leased'` 杜绝命中已终态（`superseded`/`discarded_stale`/`published`）行，其中超租重认领（分支 3）为 `status = 'leased' AND "leaseUntil" <= clock_timestamp() AND "aiGenerationId" IS NULL AND "attemptCount" < "maxAttempts"` 换发新 token，当前合法持有者写回（分支 2）须匹配 `status = 'leased' AND "leaseToken" = $token AND "leaseUntil" > clock_timestamp()`（失配/过期/终态的旧 Worker 按分支 1 无条件停止零写入），**回收器 `cs-ai-task-reaper`（分支 4 `aiGenerationId IS NOT NULL` 无论 `attemptCount`、分支 5 `aiGenerationId IS NULL AND attemptCount >= maxAttempts`）均须匹配 `status = 'leased' AND "leaseToken" = $expectedLeaseToken AND "leaseUntil" <= clock_timestamp()`** 后 CAS 置 `failed_terminal`。
4. **`specs/customer-service-ai-runtime/spec.md` + `specs/customer-service-billing/spec.md` + `tasks.md` §§4–6（硬熔断部署与停售协同 `S2`/`P1-R3-02`/`P1-R4-02`、下沉共享熔断至 `lib/ai` 消除 `AG-05` 环 `P1-R4-01`、M2 共享平台配额 `P2-R3-06` & `S3` 8 元组）**：① Phase 1 (M2) 即落地进程级硬开关 `AI_OUTBOUND_HARD_DISABLED`（同时拦截自动回复、免费起草、免费预览及新建购买/试用零扣款），将 `docker-compose.prod.yml`（或生产覆盖配置）对 `server` 与 `server-worker` 双角色的环境变量映射与启动生效核验登记为上线前置项（需 Owner 批准部署配置），正常止血先 `Slot 2` 原子停售停 AI，应急仅改 env 严格按「先全量滚动排空旧 API → 再停/滚 Worker；恢复先启 Worker → 再放 API」执行；② M2b 落地免费起草/预览的**平台级→单店级**共享配额预留（`server/src/lib/ai/csQuota.ts`，锁后单次 `clock_timestamp()` 上海日界，含 `pending`）与**下沉至基础设施层的共享熔断模块 `server/src/lib/ai/csCircuitBreaker.ts`**（零反向依赖业务模块，供 `merchantCustomerService` / `preSales` / `support` / `customerServiceAi` / `admin` 共同单向调用，消除 `AG-05` 环）；③ 强制检查点 ②/③ 校验 8 元组多态完整性。
5. **`tasks.md` §6.1（M1 遗留收口 `S4` & `P2-01`/`P2-R3-05`/`P2-R4-01`/`P1-R5-01`/`P2-R5-01`）**：① 闭合 `preSales/core.ts:100-162` 与 `support/core.ts:149-223` 检查点 ① 缺失的 Key/共享 `lib/ai/csCircuitBreaker.ts` 熔断校验（售后补锁严禁持 Slot 5 后逆序拿 Slot 2/3）；② 基于既有 `owner | staff` 两角色统一收口 **`/claim`（状态幂等）+ 公开 `/messages`（请求键幂等）+ `/release` 的服务与 HTTP/DTO/OpenAPI 契约**（纳入 `preSales` 与 `support` 的 `routes.ts`/`schema.ts`/`merchantController.ts`：已被他人认领时 `staff` 返 `409`、传 `takeover: true` 返 `403`，`owner` 缺省返 `409`、显式 `takeover: true` 接管并写系统事件；售后 `multipart/form-data` 对 `takeover` 仅接受精确 `true`/`false`/`"true"`/`"false"` 缺省 `false` 其余拒返 `400`，严禁 `Boolean("false")`；公开 `/messages` 幂等摘要严格采用向后兼容编码 `{ ...legacyPayload, ...(takeover === true ? { takeover: true } : {}) }` 保留 M1 原字段/顺序/算法、绝不把 `takeover: false` 写入 `legacyPayload`；仅当前认领人或 `owner` 可释放其余 `staff` 返 `403`）；③ `compatibleProvider.ts` 核实并补齐 `openai_chat` 可控 `store:false`。
6. **`design.md` §3.4 & `tasks.md` §6.1（首条与追问统一的防饥饿公式，闭合 `P1-06` / `P2-R3-02`）**：写入管理端配置校验 `csAiMaxDebounceWaitSec >= csAiDebounceSec` + 运行时保护 `effectiveMaxWait = max(csAiMaxDebounceWaitSec, debounceSec)` 与统一公式 `scheduledRunAt = max(humanGraceFloor, min(dbNow + debounceSec, max(humanGraceFloor, burstStartedAt + effectiveMaxWait)))`、`burstStartedAt` 锚点重置规则与 Phase 0 选定 M-02 实现方式（默认零迁移方案 A）。
7. **`specs/customer-service-ai-runtime/spec.md` & `specs/merchant-customer-service-config/spec.md`（安全与分层，闭合 `P2-02`）**：拆清 `projection.ts`（零 S 级、V1 默认不投影钱包余额）与 `outboundGate.ts`（独立敏感指纹比对器仅返判定）；`Tool-L0` 为 V1 客服唯一允许工具等级（免费起草/预览定性为无工具结构化文本生成，非 `Tool-L2` 工具）；写明 5 层 Prompt（`Prompt-L0 ~ Prompt-L4`）、Tier 0–3（Tier 0 仍须四指纹门禁，禁 Tier 2/3）、禁「已查卡密即永不退款」与买家侧禁未验流式输出。
8. **`design.md` §7 + `tasks.md` §§6.4, 8（验收命名空间、统一 `Test-L3` 脚本名与远期框架触发门禁）**：采用三套无冲突 V1 验收命名空间（Owner `P0-01~18` + 完整继承 `design.md §7` 的 `SPEC-01~10/A1~A3/E1~E5` + `S1~S4`），并将 V2 独立门禁 **`AG-P01 ~ AG-P09`** 登记为未来隔离 PoC 验收基准（不纳入 V1 发布门禁）；统一 `Test-L3` 脚本名为原 `tasks.md:39` 的 **`server/src/scripts/ai-eval-customer-service.ts`**（保留开关关闭可运行、零配额消耗、零 `AiGeneration` 写入要求）；严格维持「全部 V1 验收 + M4 前端告知 + `Test-L3` = 0 通过后才开放白名单试点」原规格门禁；写死 V2 图编排触发条件（首个写工具/代下单、跨进程/跨天挂起、分支循环工具链、二模块重复恢复机制 → 首选 `LangGraph.js`、备选 `Vercel WorkflowAgent`，禁自研图编排，所有未来写入与 `AI-R20` 留存例外须另立独立 OpenSpec 批准）及 `pg-boss`/`Vercel AI SDK Core`/`pgvector` 客观复评阈值。

---

## 5. 对 `docs/specs/ai-foundation.md` 4 组存量偏差的处置草案（请 Owner 裁决）

| 编号 | 文档现状 vs 代码事实 | 建议处置 |
|---|---|---|
| **D1** | [`ai-foundation.md:451`](../../../docs/specs/ai-foundation.md)（§15.1 要求 `AI_ENABLED=true` 缺 Key 启动 `process.exit(1)`） vs [`server/src/config/index.ts:958-960`](../../../server/src/config/index.ts) & [`runtimeConfig.ts:10`](../../../server/src/lib/ai/runtimeConfig.ts)（故意不退出，运行时置 `credentialError=true` 仅禁 AI） | **建议采纳代码现实更新文档**：后台接管后缺 Key 仅 fail-closed 禁用 AI，保持整站交易与人工服务可用 |
| **D2** | `ai-foundation.md` §15.2 未记录 `AiRuntimeConfig.merchantAgentAudience` 与 `Merchant.agentPilot`（代码 [`schema.prisma:3430`](../../../server/prisma/schema.prisma) 已存在） | **按现有模型补齐 §15.2**（并同步补记 `customerServiceAi*`、`customerServiceAiPilot` 及新硬开关 `AI_OUTBOUND_HARD_DISABLED`） |
| **D3** | `ai-foundation.md` §6.2 写 `undici 7.29.0` vs [`server/package.json`](../../../server/package.json) 锁定 `7.30.2` | **同步对齐 `7.30.2`** |
| **D4** | `ai-foundation.md` §6.1 示例、§14 指标表与 [`server/src/lib/ai/README.md`](../../../server/src/lib/ai/README.md)（仅列 5 个旧文件）滞后于 12 文件 / 1,034 LOC 实现 | **逐项核实后同步文档**，绝不扩大 AI 写权限或削弱 `AI-R20` |
