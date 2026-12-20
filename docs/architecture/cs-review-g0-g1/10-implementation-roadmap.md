# 10 — G2 分阶段实施路线图（可供后续 Coding Agent 直接执行，G1-C）

> **执行前提**：本路线图在 **Owner 批准本评审 `GO WITH CONDITIONS` 4 项前置条件后**方可启动。严格解耦 **开发合入批次（M2 / M3 / M4，所有生产开关全程保持 `0/false`）** 与 **生产开放阶段（Phase 4 试点→GA）**——严格维持原规格 [`tasks.md:3`](../../../openspec/changes/add-paid-customer-service-v1/tasks.md) 与 [`design.md:256-261`](../../../openspec/changes/add-paid-customer-service-v1/design.md) 红线：**全部 `P0-01~18` + `SPEC-01~10/A1~A3/E1~E5` + `S1~S4` + M4 前端披露与人工入口 + `Test-L3` 编造放行率 0 + 独立审查与 CI 全绿通过之前，禁止开启白名单试点！**

---

## 1. 阶段全景、依赖关系与 PR 拆分策略

| 阶段 | 名称与目标 | 前置依赖 | 并行 / 串行 | 建议 PR 拆分 | 生产开关 |
|---|---|---|---|---|---|
| **Phase 0** | **OpenSpec & `ai-foundation.md` 契约同步 + 预埋四件套逻辑契约/参考蓝图 + 定案 M-02** | Owner 批准 G1 条件（含 C1 修订版 A″ + S-0） | **串行（最先）** | 1 个小型文档 PR（无需 `run-e2e`） | 全关（`0/false`） |
| **Phase 1 (M2)** | **商业化计费写链路 + 商家配置与 3 条预览门禁**（`tasks.md §§4–5`） | Phase 0 合入 | M2a（计费）与 M2b（配置）可拆 2 个 worktree 并行开发、顺序合入 | 1–2 个中等 PR（均 ≤ 2,500 LOC，易审） | 全关（`0/false`） |
| **Phase 2 (M3)** | **方案 A″ 薄原语 + `lib/ai/agent/` 四件套契约端口 + 外呼许可线性化 + `customerServiceAi` 线性适配器 + `Test-L3` 评测**（`tasks.md §6`） | Phase 1 合入 | **串行**（依赖 M2 计费扣减、知识版本表写入与共享熔断/硬开关原语） | 2 个 PR：PR-M3a（薄原语 + `lib/ai/agent/` 纯契约 + `M-01a`/`M-01b` + `S4` + 接管契约 + 防饥饿）；PR-M3b（`linearCsPipeline.ts` + AI 运行时 + 回归 + `Test-L3` 脚本） | 全关（`0/false`） |
| **Phase 3 (M4)** | **全端前端界面（含前端 `?afterMessageId=` 增量收敛与披露提示）+ 跨端 E2E**（`tasks.md §7`） | API 契约冻结（M2 后可先启计费/配置 UI；全量合入依赖 M3） | 部分与 Phase 2 并行 | 1–2 个前端 PR（创建即带 **`run-e2e`** 标签） | 全关（`0/false`） |
| **Phase 4 (试点→GA)** | **灾备演练 + Staging 压测 + 满足全量 V1 门禁后开 M3 试点 → 正式收费 GA**（`tasks.md §8`） | **Phase 1–3 全合入 + 全量 V1 验收全绿 + `Test-L3` = 0** | **严格串行（Owner 逐级审批）** | 运维/配置切换（非代码 PR） | `pilot`（免收积分）→ `all`（正式收费） |
| **Phase 5a (V1.5 免图增强)** | **M2 夜间无人值守摘要、A3 客服质量报表及 V1.5 非图增强**（详见 §3） | V1 GA 稳定 + 对应专项规格（**不依赖 V2 图编排 PoC！**） | 独立专项 PR（不阻塞 V1） | 按场景拆 PR | 独立特性开关 |
| **Phase 5b (V2 图编排隔离 PoC)** | **`3–5 人日` 隔离技术验证**（`LangGraph.js` 首选 vs `Vercel WorkflowAgent` 备选） | 命中 [`03 §2.2`](03-architecture-decision.md) 全部 4 项触发条件任一即启动 | 独立隔离 PoC（**`AG-P01~09` 为框架接入门禁**） | PoC 验证报告与物理表定案 | 无生产暴露 |
| **Phase 5c (V2 高级 Agent 接入)** | **B1/B2/B3、M1/M3、A1/A2 三角色有状态图场景**（详见 §3） | **Phase 5b PoC 全过 `AG-P01~09`** + 对应专项 OpenSpec 批准 | 独立专项 PR（按角色分批） | 按专项 OpenSpec 拆 PR | 独立特性开关 |

### 1.1 S-0 预埋四件套对 V1 开发工作量估算的影响（开发人日，非串行日历工期）

| 阶段 | 原方案 A′ 估算 | 方案 A″ + S-0 增量 | 修订后估算 | 新增数据库迁移 |
|---|---:|---:|---:|---|
| **Phase 0**（规格同步 + 四件套逻辑契约/参考蓝图） | `0.5–1 人日` | **`+0.5 人日`** | **`1–1.5 人日`** | `0` |
| **Phase 1 (M2)**（计费、配置、共享硬开关/配额/熔断） | `11–15 人日` | **`+0 人日`** | **`11–15 人日`** | `0` |
| **Phase 2 (M3)**（薄原语 + `lib/ai/agent/` 契约 + `linearCsPipeline.ts` + 运行时） | `13–17 人日` | **`+1.5–2 人日`** | **`14.5–19 人日`** | **`0` 额外迁移**（保持既定 `M-01a/M-01b`） |
| **Phase 3 (M4)**（全端前端与 E2E） | `12–16 人日` | **`+0 人日`** | **`12–16 人日`** | `0` |
| **V1 合计** | **`36.5–49 人日`** | **`+2–2.5 人日`** | **`38.5–51.5 人日`** | **零额外迁移（S-0）** |
| **V2 触发时图编排隔离 PoC（独立）** | — | **`+3–5 人日`** | 不计入 V1 | 物理表在 PoC 后由 V2 专项 OpenSpec 确定 |

---

## 2. 各阶段精确施工契约（全面闭合 `P1-05` / `P2-07`）

### Phase 0：规格同步、四件套逻辑契约冻结与微决策定案（预计 `1–1.5 人日`）
- **允许修改模块**：[`openspec/changes/add-paid-customer-service-v1/`](../../../openspec/changes/add-paid-customer-service-v1/)、[`docs/specs/ai-foundation.md`](../../../docs/specs/ai-foundation.md)、[`server/src/lib/ai/README.md`](../../../server/src/lib/ai/README.md)。
- **必须定案事项**：确认 M-02 防饥饿锚点采用**方案 A（零新迁移，查本轮未回应首消息）**还是方案 B（新增 `aiBurstStartedAt` 列）；同步替换 `design.md:206` 旧非嵌套约定为 `Slot -1 → [1]..8` 外呼许可短事务；统一 `Test-L3` 脚本名为原 `tasks.md:39` 的 `server/src/scripts/ai-eval-customer-service.ts`；锁死三套 V1 验收命名空间、基于 `owner | staff` 的 `/claim`/`/messages`/`/release` 守卫，以及 **S-0 预埋四件套逻辑契约（`CheckpointSafe<T>`、判别联合工具注册表、确认凭证、生产审计与参考 Prisma 蓝图）**与 V2 图编排触发条件。
- **验证与回滚**：`openspec validate add-paid-customer-service-v1 --strict` 退出 0；直接 revert PR 回滚。

### Phase 1 (M2)：商业化计费、商家配置与共享治理原语闭环（预计 11–15 人日，闭合 `P1-R3-02` / `P1-R4-01` / `P1-R4-02` / `P2-R3-06`）
- **允许修改模块（补全共享硬开关、下沉至 `lib/ai` 的共享熔断与平台级免费配额）**：
  - M2a 计费与硬熔断基线：`server/src/config/index.ts` & `.env.example`（落地 **`AI_OUTBOUND_HARD_DISABLED`** 进程级硬开关，从 M2 起同步生效并在启动日志/只读健康检查显式上报布尔态）、`server/src/lib/ai/runtimeConfig.ts`（接入硬熔断覆盖）、`server/src/modules/customerServiceBilling/`（套餐购买/续费/免费试用入口强制经 `assertPaidPurchaseDeliveryEligible`/`assertTrialDeliveryEligible` 校验数据库状态与 `AI_OUTBOUND_HARD_DISABLED`，硬熔断时在 `wallet.spendInTx` 前直接拒购零扣款）、`server/src/modules/admin/`（套餐 CRUD、三态模式专用写接口共锁 `20261008`、退款调整与停服补偿 MFA 路由）、**`server/src/app.ts`（按承重顺序挂载新路由）**、**权限策略与 OpenAPI/契约同步**、`server/src/main.ts`（挂 `cs-entitlement-lifecycle` `defineLeasedCron`）。
  - M2b 商家配置与基础设施层共享免费配额/熔断：`server/src/modules/merchantCustomerService/`（四项草稿、敏感预检、无工具免费起草、3 条预览四指纹门禁、发布/回滚递增 `authEpoch`）、**`server/src/lib/ai/csQuota.ts`（或扩展 `task.ts`）与 `featurePolicy.ts`**（登记 `customer_service_draft` & `customer_service_preview`，落地独立于 actor 的**平台级→单店级**双层咨询锁配额预留：按 `Platform Feature Quota Lock → Merchant Feature Quota Lock` 获锁后单次 `clock_timestamp()` 计算上海日界，计入遗留 `pending` 行，严防跨店并发超发 `csAiDraftDailyQuotaPlatform`/`csAiPreviewDailyQuotaPlatform`）、**下沉至基础设施层的共享熔断原语 `server/src/lib/ai/csCircuitBreaker.ts`**（直读/写 M1 既有表 `CustomerServiceAiCircuitState`，**零反向依赖任何业务模块**，同时供 `merchantCustomerService`、`preSales`/`support`、`customerServiceAi` 与 `admin` 单向调用，彻底杜绝 `AG-05` 模块依赖环与基础设施层反向导入违规）、`server/src/app.ts`（路由挂载）与 OpenAPI 同步。
- **阶段间接口契约（供 M3 调用）**：① `consumePaidReplyQuotaInTx(tx, { entitlementId, aiTaskId, dbNow })`（严格按 `Slot 7` 与试用归 0 同步置 `grace`）；② `readPublishedKnowledgeSnapshot(tx, knowledgeVersionId)`；③ 基础设施层共享 `AI_OUTBOUND_HARD_DISABLED` 检查与 `server/src/lib/ai/csCircuitBreaker.ts` 读写接口。
- **部署配置前置项（须经 Owner 单独批准，本评审不改 Docker）**：生产上线前在 `docker-compose.prod.yml`（或生产覆盖文件）中为 `server`（API）与 `server-worker`（Worker）双进程显式映射 `AI_OUTBOUND_HARD_DISABLED: ${AI_OUTBOUND_HARD_DISABLED:-false}` 并验证两端生效。
- **迁移与依赖**：零新外部 npm 依赖、零新数据库迁移（`CustomerServiceAiCircuitState` 已存在于 M1 迁移）。
- **精确必测验收项（严格对齐 `09` 三命名空间）**：**`P0-02`（含 `GET /api/merchant/orders/:O1`）、`P0-13`、`SPEC-03`（计费幂等重放与停店 `GET`）、`SPEC-05`（双桶/`general`-only/零退款/硬上限/退补互斥/保留 B 补偿/三态路由拒写）、`SPEC-08`（购买/试用撤权串行 + `AI_OUTBOUND_HARD_DISABLED` 并发零扣款）、`SPEC-09`（多副本跨店争抢最后 1 次平台级免费起草/预览配额 + 遗留 `pending` 计入 + 跨上海零点 + 熔断打开拒发零外呼）、`SPEC-10`（四指纹门禁与 `authEpoch` 防 ABA）** + `npm run check:architecture`（`wallet` 单写者与 `AG-05` 无环全绿）。
- **回滚**：生产开关为 `0/false`，直接回滚对应 PR。

### Phase 2 (M3)：方案 A″ 薄原语、四件套契约端口、外呼许可线性化与 AI 运行时（预计 `14.5–19 人日`）
- **允许修改模块（补全 `lib/ai/agent/` 纯契约归属、防饥饿配置与店主接管 HTTP/DTO 契约）**：
  - PR-M3a（基座、四件套纯契约与 M1 收口）：`server/src/lib/pgRowLeaseWorker.ts`（新建）、**`server/src/lib/ai/agent/{contracts,checkpoint,tools,confirmation,audit,orchestrator}.ts`（新建纯基础设施 TS 契约与 `CheckpointSafe`/判别联合工具注册表/确认重放纯函数单测，严禁导入业务模块，不建无调用方的通用持久化仓储或确认 API）**、`scripts/architecture-rules.mjs`（登记统一原语、冻结零散豁免，并确认 `lib/ai/agent/` 零反向导入业务模块与 `AG-05` 无环）、`server/src/lib/systemConfig.ts`（新增 **`csAiMaxDebounceWaitSec`** 配置键，写校验强约束 `>= csAiDebounceSec` 与默认快照测试）、`server/src/modules/customerServiceTasks/service.ts`（接入首条与追问完全统一的防抖/防饥饿公式）、**`server/src/modules/preSales/{routes,schema,merchantController,core,service,merchantService}.ts` & `server/src/modules/support/{routes,schema,merchantController,core,merchantTickets,tickets,conversations}.ts` + OpenAPI 契约同步**（闭合 **`S4`/`P0-08a`** 检查点 ① Key/共享 `lib/ai/csCircuitBreaker.ts` 熔断与外层锁序 + **`P2-01`/`P2-R3-05`/`P2-R4-01`/`P1-R5-01`/`P2-R5-01`** 基于 `owner | staff` 的 `/claim` & `/messages` & `/release` 服务与 HTTP/DTO 守卫、售后 multipart 严格 `"true"`/`"false"` 布尔解析、向后兼容幂等摘要 `{ ...legacyPayload, ...(takeover === true ? { takeover: true } : {}) }` + 防饥饿参数传入）、`server/prisma/migrations/`（拆两份单语句迁移 **`M-01a`** `ADD CONSTRAINT ... NOT VALID` + **`M-01b`** `VALIDATE CONSTRAINT`；仅在 Phase 0 选方案 B 时附 M-02）、`server/src/main.ts`（接入 20s 优雅停机 drain）。
  - PR-M3b（线性编排适配器与 AI 运行时）：`server/src/lib/ai/{task,provider,compatibleProvider}.ts`（接入 `AI_OUTBOUND_HARD_DISABLED` 覆盖 `getLlmProvider`/`runSystemAiTask`、新增 `runSystemAiTask` `Slot -1 → [1]..8` 外呼许可线性化、`openai_chat` 可控 `store:false`）、`server/src/modules/customerServiceAi/`（顶层消费者：**`linearCsPipeline.ts`（实现 `AgentOrchestrator` 端口并启动硬断言 `Tool-L0` 空注册表）**、`projection.ts`、`outboundGate.ts` 独立敏感比对器、`validator.ts`、`taskAdapter.ts`、`worker.ts`、`reaperCron.ts`，单向调用 `server/src/lib/ai/csCircuitBreaker.ts` 与 `server/src/lib/ai/agent/` 且不被其他业务模块导入）、`server/src/lib/metrics.ts`（补队列积压/排队耗时/在途槽位指标 + PromQL 聚合错误率规则测试）、**`server/src/scripts/ai-eval-customer-service.ts`**（对齐原 `tasks.md:39` 命名，`Test-L3` 离线脱敏评测脚本，保留**开关关闭可运行、零配额消耗、零 `AiGeneration` 写入**要求）。
- **阶段间接口契约**：仅经既有 `publishPreSalesAiMessageInTx` / `publishAfterSalesAiMessageInTx` 写入公开消息；对 M4 暴露管理端只读熔断查询与 MFA 复位接口。
- **迁移与依赖**：**零新增外部 npm 依赖**；默认仅 **`M-01a` + `M-01b`** 两份单语句安全迁移（对应 1 个非空 CHECK 约束，隔离事务边界避免 `ACCESS EXCLUSIVE` 延长，经 `npm run check:migrations` 校验，按 `08 §2.1` 执行上线前巡检与 `db:migrate:deploy`）。
- **精确必测验收项**：**`P0-01 ~ P0-10`、`P0-12 ~ P0-14`、`P0-16 ~ P0-18` + `SPEC-01 ~ SPEC-10`、`SPEC-A1 ~ SPEC-A3` + `S1`（`S1a/S1b` 五分支与已终态留租约反例 + 等待预算锁竞态）、`S2`（启用态备份恢复零外呼且并发购买零扣款）、`S3`（8 元组完整性）、`S4`（检查点 ① 闭合）** + `Test-L3` 离线真实模型评测（**对抗集编造/越权放行率 = 0**）。
- **旧实现退出与切换**：不动既有 6 套稳定 worker；消费器仅在 `PROCESS_ROLE=worker` 运行且受开关 + `AI_OUTBOUND_HARD_DISABLED` 双保护。

### Phase 3 (M4)：全端前端界面与跨端 E2E（预计 12–16 人日）
- **允许修改模块**：`src/api/{preSales,merchantCs,adminCs}.ts`、买家全站快捷入口与售前抽屉/页面、前端全三端 `?afterMessageId=` 增量收敛接入、`/support/new` & `/support/:ticketNo` 显著 AI 身份标示 + `privacy` v1.2 披露与防粘贴警示、商家 `MerchantShell` 双通道 `/merchant-support` + 配置/3 条预览/套餐账单页、管理端 CS 面板、`e2e/` 新增客服关键旅程用例。
- **精确必测验收项**：全量 `npm test` + **`P0-11`、`P0-15`、`P0-18` + `SPEC-E1 ~ SPEC-E5`** 全页回归 + PR 创建即带 **`run-e2e`** 标签跑通 GitHub Actions `CI OK` + iOS Safari / 移动多断点真机/仿真自查。

### Phase 4：严格准入验收 → M3 白名单试点 → M4 正式收费 GA
1. **试点前强制硬门禁（完全对齐 `tasks.md:3` & `design.md:256-261`，绝不提前）**：
   - Phase 1–3 代码全部合入 `develop` 且 `CI OK` 全绿；
   - **`P0-01 ~ P0-18` + `SPEC-01 ~ SPEC-10 / A1~A3 / E1~E5` + `S1 ~ S4` 100% 通过**；
   - 离线 `Test-L3` 真实模型评测对抗集编造/越权放行率 = **0**；
   - 经 Owner 批准完成生产部署配置对 `server` 与 `server-worker` 双角色的 `AI_OUTBOUND_HARD_DISABLED` 注入并核验生效，完成从「AI 已启用 + `csPaidPurchaseMode=all` 备份」出发的灾备恢复演练及「双 API 副本（一新一旧）先排空旧 API 再停 Worker、恢复反向」混合副本停售演练（全过程零外呼零扣款）；
   - Staging 压测验证中规模及 10× 压力目标（PG CPU < 65%、排队 P95 < 5s）；Prometheus 告警与紧急关闭降级演练通过。
2. **M3 白名单试点（Owner 审批放行）**：开 `csPreSalesMode=1(pilot)`、`csTrialMode=1(pilot)`、`csPaidPurchaseMode=0(off)`、`customerServiceAiEnabled=true` / `Audience=pilot`，观察 3–5 天核心指标（零收积分）。
3. **M4 正式收费 GA（Owner 最终审批）**：试点无 P0/P1 安全与账务事故，开启 `csPreSalesMode=2`、`csTrialMode=2`、`csPaidPurchaseMode=2`、`Audience=all`。

---

## 3. 远期演进路线图：三角色 9 大高级 Agent 场景与 V2 图编排触发门禁（2026-12-20 C1 修订）

> **预埋依据与治理原则**：下表 9 个场景为 Owner 已确认的后续演进方向，作为 Phase 0 / M3 预埋四件套的直接设计依据（逐场景图节点、工具清单、确认点与回退点详见 [`06-ai-agent-and-knowledge.md`](06-ai-agent-and-knowledge.md) §1.2）。**所有高级 Agent 写入能力、内容留存例外（`AI-R20`）、风控写入例外（`AI-R03`）与经 PoC 定案的独立物理数据表，均须另立专项 OpenSpec Change 获 Owner 批准后实施。**

| 演进批次 | 场景编号与名称 | 角色 | 所需图能力 | 是否触发图编排 PoC | 前置门禁与架构边界 |
|---|---|---|---|---|---|
| **V1.5（Phase 5a，免图编排，单轮/定时）** | **M2 夜间无人值守接待摘要** | 商家 | **定时触发** + **分支** + **回退** | 否（单轮 `Tool-L0`/`Tool-L1` + 确定性降级，**不依赖 Phase 5b PoC**） | 默认按需/结构化统计；持久化正文须独立 `AI-R20` 审批 |
| **V1.5（Phase 5a，免图编排，定时聚合）** | **A3 客服质量报表** | 平台 | **定时触发** + **分支** + **回退** | 否（确定性聚合 + 异常单轮归因，**不依赖 Phase 5b PoC**） | 复用 `04 §5` 20 项指标；禁将未回复算已解决 |
| **V2-A（Phase 5b→5c，先做 `3–5 人日` 隔离 PoC）** | **B1 代下单 / 代续费** | 买家 | **分支** + **挂起等待** + **回退** | **是（命中 [`03 §2.2`](03-architecture-decision.md) 触发器 #1）** | 启动 Phase 5b PoC 并全过 **`AG-P01 ~ AG-P09`**；`lib/ai` 退为模型层，确认凭证绑定订单域权威 `IdempotencyFingerprint` + `computeRequestDigest`（含 `formAnswers`/履约目标）与 `checkout/verification.ts` 二次密码，卡密零入模型 |
| **V2-A（Phase 5c）** | **B2 卡密激活排查** | 买家 | **分支** + **挂起等待** + **回退** | 复用 Phase 5b 图运行时（触发器 #3） | 物理零卡密/密码字段；买家贴密内存指纹直转人工；禁「已看卡密即永不退款」 |
| **V2-A（Phase 5b→5c）** | **B3 退款申请流程** | 买家 | **分支** + **跨天挂起等待** + **回退** | **是（命中 [`03 §2.2`](03-architecture-decision.md) 触发器 #2）** | 若增商家审批须单立订单业务规格；图仅等待领域事件（对齐现行 48h 争议/补救窗）；跨天恢复不依赖 24h 订单幂等表；最终两桶原路退属 `Tool-L3` 禁注册，必由管理员 MFA 调既有订单服务 |
| **V2-B（Phase 5c，商家提效）** | **M1 AI 引导上架** | 商家 | **分支** + **挂起等待** + **回退** | 复用 Phase 5b 图运行时 | 复用 `draftAssistant`/`contentCopilot`/`publicationReadiness`；保存草稿与发布上架拆分为独立 `Tool-L2` 提案确认 |
| **V2-B（Phase 5c，商家提效）** | **M3 经营助手写提案升级** | 商家 | **分支** + **挂起等待** + **回退** | 复用 Phase 5b 图运行时 | 复用 `merchant/agent/tools.ts` 双投影；严格区分 `productService`（商品级）、`offerService.ts:391`（指定 `offerId` 调价 + `expectedCheckoutVersion` CAS，覆盖默认与非默认 SKU）与 `productPublication`（上下架）三入口，零触碰 `wallet`/卡密 |
| **V2-C（Phase 5c，平台治理）** | **A1 纠纷调解证据包** | 平台 | **分支** + **挂起等待** + **回退** | 复用 Phase 5b 图运行时（或只读流） | **按多模块原权限交集独立鉴权**（`support.read`/`support.handle` ∩ `routesPolicy.ts:81-87` 订单读权限，缺订单权则按 `adminTickets.ts:134` 裁剪摘要或拒绝，恢复期重验，MFA 不替代业务授权）；零自动裁决，留存正文受 `AI-R20` 约束 |
| **V2-C（Phase 5c，平台治理）** | **A2 风控巡检标记** | 平台 | **定时触发** + **分支** + **回退** | 复用定时 Cron + 待审挂起 | 默认仅产 `Tool-L1` 待审建议；自动写内部标记须独立 `AI-R03` 授权且证零间接处罚；永不自动封禁/停店/冻钱包 |
