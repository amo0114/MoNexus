# 11 — G0/G1 架构评审交接书与 20 问最终决策（Handoff）

> **最终门禁结论**：**`GO WITH CONDITIONS`**（**有条件放行**——支持保留 M1 架构基座并按 **2026-12-20 C1 修订版「方案 A″ + S-0」**演进：V1 保持零新外部依赖线性客服流水线，Phase 0 预埋通用 Agent 四件套逻辑契约与 9 大三角色高级场景演进依据，写死写工具/挂起恢复触发图编排 PoC 条件；**当前 G2 / M2 保持暂停**，满足下方前置条件并获 Owner 拍板确认后，即可启动 Phase 0 文档同步与 Phase 1 M2 编码；生产白名单试点严格待 M2–M4 全量 V1 验收与 `Test-L3` = 0 达标后再放行）。
> **评审基线与历史记录**：`origin/develop@eae61824f33bef19a1210b755c86c5be3c148bf3`（原方案 A′ 已在固定 Astra Review 线 Round 6 获 `APPROVE` 并推送 PR #495 提交 `e4192bb7`；本次按 Owner 2026-12-20 C1 修订决策更新 PR #495 文档分支并经固定 Astra 方案线 run 8 对齐与 Review 线复核）
> **隔离工作区**：`/root/projects/worktrees/cs-arch-review-g0-g1`（分支 `docs/cs-architecture-review-g0-g1`，零生产代码/依赖/迁移修改，未合并、未部署）

---

## 一、直接回答 Owner 20 个核心问题（对照 §17 逐条作答）

### 1. 当前智能客服架构是否存在明显的重复造轮子？
- **局部存在（集中在后台行认领 Worker 的循环壳与停机样板），整体并非盲目造轮子。**
  - **确实存在碎片化重复**：仓库内 6 个既有行级租约模块（`payment/workers`、`fulfillment/jobProvider`、`orders/provisionCron`、`fakaBridge/worker`、`adminExports`（由 `governance/worker` 驱动）、`productVideos`）各有不同驱动/续租/停机方式，且 3 处各自踩过无时区时间戳坑；若 M3 再手写第 7 份独立循环壳就是明确重复造轮子。
  - **不是重复造轮子**：`lib/cronLease.ts` + `leasedCron.ts`（263L）、`notifications/realtime/`（1,513L 零正文控制帧 + REST 收敛）、`lib/ai/`（12 个非测试文件 **1,034 LOC**）、`AiGeneration` 零正文元数据与 `CustomerServiceAiTask` 领域任务表（被消息与额度流水唯一外键强引用），均为紧扣安全与 ACID 交易红线的薄抽象。

### 2. 哪些自研组件应该立即停止继续开发？
1. **立即停止**在 `customerServiceAi` 及未来模块继续复制粘贴裸 `setInterval` 轮询与独立停机模板（冻结 `scripts/architecture-rules.mjs` 零散 `rowClaimIntervalOwners` 豁免名单）。
2. **立即停止** V1 范围外的重型自建或外扩：不做实时坐席在线心跳引擎、不做自由 System Prompt 沙箱（Tier 2）、不做商家 BYOK 代理网关（Tier 3）、不做自建向量检索引擎。

### 3. 哪些自研组件值得保留？
1. 保留 M1 已合入并具自动化测试的 **`CustomerServiceAiTask` 领域任务真源表**、`customerServiceTasks` 纯叶子、`csLocks.ts`、`preSales/` 与 `support/` 人工闭环、`portable-backups` CS 兼容逻辑。
2. 保留 **`lib/cronLease.ts` + `leasedCron.ts`** 承接 4 个 CS 周期 Cron（含 `cs-ai-task-reaper`）。
3. 保留 **`notifications/realtime/` SSE + PG `LISTEN/NOTIFY` + 零正文 `cs.sync`**（M4 在前端 `src/` 补全 `?afterMessageId=` 增量收敛）。
4. 保留 **`server/src/lib/ai/`**（1,034 LOC）安全适配层、`AiSafe<T>` 与 `AiGeneration` 零正文元数据 + Prometheus 指标。
5. 保留既有稳定的 6 套非 CS 行认领模块，**本轮不强行迁移**（防波及支付与履约）。

### 4. 是否应该引入 Socket.IO？
- **不引入（`REJECT`，V1 评分 62）**。虽然 Socket.IO 具备 `@socket.io/postgres-adapter` 与 `@socket.io/redis-streams-adapter`（支持跨节点 CSR），且客户端锁定纯 WS 可免 Sticky Session，但**自动重连不等于消息可靠投递**，离线/iOS Safari 后台挂起恢复仍须依赖 PG `afterMessageId` REST 补拉；V1 无 typing 双向刚需，引入后会长期并存「通知 SSE + 客服 WS」两套长连接基础设施，增加 Nginx/OpenResty/Cloudflare WS 改造与动态撤权踢线风险。

### 5. 是否应该引入 BullMQ？
- **不引入（`REJECT`，Redis 后端 56 / v6 PG 后端 58）**。BullMQ Redis 后端官方要求 `maxmemory-policy noeviction` 并强烈推荐持久化，违背无 Redis 硬依赖约束，且与 PG 强事务存在双写裂缝（须再维护 Transactional Outbox）；v6 新增 PG 后端架构较新成熟度低于 `pg-boss`/`Graphile Worker`；两者皆无法替代被消息/流水外键引用的 `CustomerServiceAiTask`。

### 6. 是否应该引入 XState？
- **后端不引入（`REJECT`，V1 评分 71）**。客服拆为 8 个正交数据库状态列，每维仅 3–7 态，并发正确性 100% 依赖 PG 行锁、顾问锁与 CHECK 约束；后端严禁常驻内存 Actor 作为真源，纯函数转移表用普通 TypeScript 即可穷举测试，引入 XState 性价比不足。

### 7. 是否应该引入 Vercel AI SDK？
- **V1 暂不引入，列为未来候补（`ADOPT LATER`：AI SDK Core V1 评分 64；持久化编排独立评估 `Vercel WorkflowAgent` 评分 67）**。`ai@7.1.15` 虽原生兼容 Node 22 + Zod 4，但默认 `maxRetries: 2`、`AI_APICallError` 含原始请求/响应体须清洗、且**AI SDK Core 不自带跨进程持久化挂起恢复**；官方持久化方案 [`WorkflowAgent`](https://ai-sdk.dev/docs/agents/workflow-agent) 需独立引入 `@ai-sdk/workflow` 且其 Postgres World 绑定 Graphile Worker。V1 保留 `lib/ai/`（1,034 LOC）；V2 若需多 Provider/流式则在 `LlmProvider` 后隔离 PoC 评估 AI SDK Core，持久化图编排层面则以 `Vercel WorkflowAgent` 作为 `LangGraph.js` 的第二候选（备选）。

### 8. 是否应该引入 LangGraph.js？（含 Mastra / OpenAI Agents SDK / Temporal / 自研图编排）
- **V1 客服不引入（原 V1 评分 50 保留），V2 高级 Agent 升级为 `ADOPT LATER（触发首选隔离 PoC，专项评分 78）`；`Mastra`（52）/ `OpenAI Agents SDK`（49）/ `Temporal`（63）与「自研通用图编排引擎」（46）一律 `REJECT`！**
  - V1 客服坚持 `Tool-L0` 零工具线性流水线（`LinearCsPipelineOrchestrator`），绝不提前引入重依赖；
  - **写死触发条件**：当首个写操作提案工具（**买家代下单/代续费**）、首个跨进程/跨天挂起恢复（如退款审批挂起）、首个分支循环补偿工具链，或第二个业务模块重复实现工作流恢复机制**任一首次出现时**，必须启动 `3–5 人日` 隔离 PoC 优先评估 **`LangGraph.js`**（备选 **`Vercel WorkflowAgent`**），通过 [`09`](09-test-and-acceptance.md) `AG-P01 ~ AG-P09` 硬门禁后接入，**严禁自研通用图编排引擎**！届时 `server/src/lib/ai/` 退为模型/预算/熔断底座，业务层零推翻。

### 9. 是否应该引入 pgvector？
- **V1 暂不引入（`ADOPT LATER`，V1 评分 58）**。G0-D 实测 `postgres:16-alpine` 原生内置 `pg_trgm` 但**不含 `pgvector`**，引入须替换生产镜像为 `pgvector/pgvector:0.8.7-pg16`、重演灾备恢复并增 Embedding 管道与跨租户过滤风险。V1 走商品作用域 JSONB + 可选内置 `pg_trgm`；**唯一触发条件**是离线脱敏 `Test-L3` 评测证实词法/作用域召回或事实命中率不足，再做隔离 PoC 验证净提升、租户过滤与恢复演练。

### 10. 是否应该引入 Langfuse？
- **不引入（`REJECT`，V1 评分 47）**。自托管 v3/v4 需 ClickHouse + 独立 Redis `noeviction` + S3 + Web + Worker 六组件（参考 ~9 vCPU / 21.5 GiB RAM，远超全站本体），且即使配 SDK `masking` 脱敏，去掉原文后能力完全与现有零正文 `AiGeneration` + Prometheus + Pino + Sentry 重叠。

### 11. 是否值得直接采用 Chatwoot 或其他完整客服产品 / IM SDK？
- **不值得（`REJECT`：Chatwoot 39 / Papercups 20 维护模式低活跃 / LiveChat&Crisp 43 / Stream&Sendbird 54 / 腾讯云IM·融云·环信 54）**。Chatwoot 为 Rails + Vue 3 异构栈且 Captain AI/SLA/审计属商业 EE；海外 SaaS 按工作区/坐席计费在 100–10,000 家多商家平台成本失控且失数据主权；国内商业 IM SDK 仍须全自建工作台、售前售后隔离、24h 仲裁、双桶计费、知识库与 AI，且外部云存储与本地 PG 强事务割裂。综合 **路线 B（成熟基础组件 + 方案 A″ 薄业务自建与演进预埋）** 明显优于路线 A 与路线 C。

### 12. 最终推荐的生产级技术栈是什么？
- **V1 冻结栈（路线 B · 方案 A″ + S-0）**：
  - 业务与存储：Express 4 + Zod 4 + Prisma 6 + `postgres:16-alpine`（原样镜像，内置 `pg_trgm`）+ 共享 `redis:7-alpine`（仅限流缓存，AI 不硬依赖）+ 私有 MinIO/S3
  - 异步任务与调度：`CustomerServiceAiTask`（`KEEP EXISTING`，V1 CS 唯一域真源，不塞入通用图检查点）+ 新抽 **`server/src/lib/pgRowLeaseWorker.ts`**（`ADOPT NOW`，仓库内薄循环）+ `defineLeasedCron`（4 个周期 Cron）
  - 编排演进预埋（零新外部包、零额外迁移）：`server/src/lib/ai/agent/` 四件套纯基础设施 TS 契约（`CheckpointSafe<T>` 检查点端口、判别联合工具注册表、确认凭证、生产调用审计、`AgentOrchestrator`）+ `server/src/modules/customerServiceAi/linearCsPipeline.ts`（V1 `Tool-L0` 零工具线性适配器）
  - 实时通信：既有 `notifications/realtime/`（PG `LISTEN/NOTIFY` + SSE + 零正文 `cs.sync`）+ REST `?afterMessageId=` 权威收敛 + 前台降级轮询
  - 模型与安全：既有 `server/src/lib/ai/`（1,034 LOC，增量补 `runSystemAiTask`、`csQuota.ts`、`csCircuitBreaker.ts`、`AI_OUTBOUND_HARD_DISABLED` 与 `openai_chat` 可控 `store:false`；**V2 引入图框架时平滑退为模型/预算/熔断底座**）+ `projection.ts` / `outboundGate.ts` 分离架构 + `Tool-L0` 零工具确定性核验
  - 观测与评测：零正文 `AiGeneration` + Prometheus（精确指标名 `notification_realtime_connections`、`monexus_ai_*`、`monexus_cs_*`）+ Pino + Sentry + 可选 Grafana + 离线脱敏 `Test-L3` 评测
- **远期触发候补（达写死触发条件后先做隔离 PoC，不提前承诺物理实现）**：V2 高级 Agent 图编排首选 **`LangGraph.js`**（78 分，备选 **`Vercel WorkflowAgent`** 67 分，严禁自研图编排）；平台通用异步队列首选 **`pg-boss`**（83 分，备选 `Graphile Worker` 81 分）；多 Provider/流式模型层评估 **`Vercel AI SDK Core`**；`Test-L3` 证实词法召回不足时评估 **`pgvector`**。

### 13. 现有代码预计需要修改哪些部分？
- **零推翻 M1 已合入能力**；精准增量修改集中在：
  1. Phase 0（`1–1.5 人日`，`+0.5`）：增量修订 `openspec/changes/add-paid-customer-service-v1/` 与 `ai-foundation.md`（D1–D4），冻结 S-0 四件套逻辑契约、参考 Prisma 蓝图与三角色 9 大场景演进依据；
  2. Phase 1 (M2，`11–15 人日`，**`+0` 增量、零迁移**)：在 `config/index.ts` & `runtimeConfig.ts` 落地 `AI_OUTBOUND_HARD_DISABLED`（同步接入购买/试用交付资格校验，上线前经 Owner 批准注入 `docker-compose.prod.yml` 的 `server` 与 `server-worker` 双角色），新建 `customerServiceBilling` / `merchantCustomerService` 写链路与管理端路由并在 `app.ts` 挂载、同步 OpenAPI/权限契约、`main.ts` 挂 `cs-entitlement-lifecycle`、在基础设施层 `server/src/lib/ai/` 下沉共享 `csQuota.ts`（平台级→单店级免费配额锁）与 `csCircuitBreaker.ts`（直读/写既有 `CustomerServiceAiCircuitState`，杜绝 `AG-05` 模块环）；
  3. Phase 2 (M3，`14.5–19 人日`，**`+1.5–2` 增量、零额外迁移**)：新建 `lib/pgRowLeaseWorker.ts` 与 **`server/src/lib/ai/agent/{contracts,checkpoint,tools,confirmation,audit,orchestrator}.ts` 纯基础设施契约**（接入 `architecture-rules.mjs` 守卫零反向导入业务模块）与 `main.ts` 20s 停机；新增 `csAiMaxDebounceWaitSec`（强约束 `>= csAiDebounceSec`）；以两份单语句迁移 `M-01a`/`M-01b` 补 `leased` 非空 CHECK；闭合 `S4`（检查点 ① Key/共享 `lib/ai/csCircuitBreaker.ts` 熔断与外层锁序）与 `/claim`/`/messages`/`/release` 及 `takeover: true` 兼容幂等守卫；补 `lib/ai/` `Slot -1 → [1]..8` 外呼许可线性化与新建顶层消费者 `customerServiceAi/`（含 `linearCsPipeline.ts` 线性适配器与 `Tool-L0` 零工具断言）+ `server/src/scripts/ai-eval-customer-service.ts`；
  4. Phase 3 (M4，`12–16 人日`，**`+0` 增量**)：前端全端新界面与 `?afterMessageId=` 增量收敛落地。

### 14. 哪些已完成工作能够直接复用？
- **100% 复用 M1 既有成果**：15 张 CS 表 + 12 份迁移、`portable-backups` CS 兼容、`csLocks.ts`、`customerServiceTasks`、`preSales/`、`support/` 扩展、`readEntitlement.ts`/`readConfig.ts`、`cs.sync` 后端与既有 4 页前端撤权清空、`privacy` v1.2 / `points-rules` v2.1。
- **直接复用平台底座**：`wallet` 单写者、`orders/service.ts` 幂等下单与 `checkout/verification.ts` 二次密码、`orders/afterSales.ts` 退单、`merchant/agent/tools.ts` 双投影、`lib/ai/`（1,034 LOC）、`lib/cronLease.ts` + `leasedCron.ts`、`lib/businessTime.ts`、`aiProjection.ts` 哨兵框架、PR #494 `PanelNav`/`PanelShell`/`MerchantShell`。

### 15. 执行方案 A″ + S-0 后新增了哪些维护与工期成本？
- **V1 零新增第三方运行时包、零新容器服务、零异构语言、零商业许可费、零额外数据库迁移（S-0）**。
- **V1 开发工作量增量（非串行日历工期）**：Phase 0 **`+0.5 人日`** + M2 **`+0 人日`** + M3 **`+1.5–2 人日`** + M4 **`+0 人日`** = **V1 总计仅增加 `+2–2.5 人日`**（总开发估算由 `36.5–49` 调至 `38.5–51.5 人日`）；未来命中 V2 触发条件时另计 **`3–5 人日`** 隔离图编排 PoC（不计入 V1）。
- **V1 运维增量**：150–250 行无状态 `lib/pgRowLeaseWorker.ts`、约 200–300 行零副作用 `lib/ai/agent/` 纯 TS 契约接口、1 个环境硬开关 `AI_OUTBOUND_HARD_DISABLED`、有界标签 Prometheus 告警规则与离线 `Test-L3` 夹具。V1 均衡模型档估算保持不变（小规模 `~$4.2/月`、中规模 `~$102/月`，待压测）；V2 高级 Agent 增量调用与检查点存储成本将在 V2 专项规格单独核算。

### 16. 当前 OpenSpec 应该如何修订？
采用**直接增量修订既有 `openspec/changes/add-paid-customer-service-v1/`**（保留已完成历史任务不篡改，维持 8 项增量修订编号体系），按 [`08-migration-plan.md`](08-migration-plan.md) §4 补齐 8 项修订（含方案 A″ + S-0 预埋四件套逻辑契约与 `linearCsPipeline.ts` 归属、`Slot -1` 外呼许可线性化、严格分离 `pending` 首次认领与 `leased` 五分支回收 CAS、双角色硬熔断/下沉 `lib/ai/csCircuitBreaker.ts` & `csQuota.ts`/`S3`、`S4` + `/claim` & `/messages` 兼容接管契约、统一防抖防饥饿公式、安全投影/比对器分离与 `Tool-L0`–`Tool-L3`/Tier 0–3、V1 三套验收命名空间 + V2 图编排触发条件与 `AG-P01~09`），并经 Owner 裁决同步 `docs/specs/ai-foundation.md` D1–D4。**未来 V2 三角色写入能力、`AI-R20` 正文留存例外与物理新表另立专项 OpenSpec Change 批准。**

### 17. 最大的五项架构风险是什么？
1. **虚拟商品卡密/隐私经买家自由文本粘贴或提示注入外泄** → 缓解：`projection.ts` 零 S 级与零钱包余额 + `outboundGate.ts` 独立未截断原文/内存卡密指纹比对 + `Tool-L0` 零工具 + 确定性核验 + `privacy` v1.2 防粘贴提示 + `Test-L3` 编造放行率 = 0。
2. **等待预算锁竞态、已终态误回收或外呼结果未知导致重复计费/覆写（`S1a/S1b`）** → 缓解：`Slot -1 → [1]..8` 外呼许可原子线性化（CAS 失败整回滚零外呼）+ 严格 `status='leased'` 与 `leaseToken` 守卫的五分支互斥收口（绝不命中已终态任务，`aiGenerationId != null` 无论 `attemptCount` 均禁重认领并由 `cs-ai-task-reaper` 回收释放槽位）。
3. **从启用态备份恢复复活历史待发任务或停售/停 AI 分裂窗口（`S2`）以及检查点 ① 缺口（`S4`）** → 缓解：正常止血首选 `Slot 2` 排他锁原子关 AI 并同步停售；上线前经 Owner 批准在生产 Compose 为 API 与 Worker 双角色注入 `AI_OUTBOUND_HARD_DISABLED`，应急仅改 env 严格按「先全量滚动排空旧 API → 再停/滚 Worker；恢复反向先启 Worker 再放 API」杜绝分裂窗口，灾备恢复前全停副本、恢复后清理旧任务 + M3 闭合 `S4` 与 `S3` 8 元组。
4. **计费/撤权/多客服认领与公开回复/跨零点并发死锁或账务错乱** → 缓解：严格执行原规格全局单调锁序（`Slot 6: cs-billing → PurchaseOrder` → `Slot 7: PeriodGroup/Entitlement` → `Slot 7.5: PointAccount`）、`wallet` 单写者仅扣 `general`、退补共同锁互斥、基于 `owner | staff` 的 `claim`/`reply`/`release` 统一守卫、获双锁后单次 `clock_timestamp()`。
5. **恶意刷免费起草/预览平台配额、防饥饿误截断人工等待或零扣额拦截打爆 Token 账单** → 缓解：M2b 平台级→单店级共享免费配额锁（含遗留 `pending`）+ `runSystemAiTask` 平台/单店双层日尝试预算 + 统一防抖防饥饿公式 `max(humanGraceFloor, min(now+debounce, max(humanGraceFloor, burstStart+max(maxWait,debounce))))` + 连续澄清封顶 + PG 熔断降级纯人工。

### 18. 首版（V1）必须完成哪些能力？
1. **售前 + 售后双通道闭环**：`MANUAL_ONLY`/`HUMAN_FIRST`（默认）/`AI_FIRST`、统一防抖防饥饿、一键转人工、同店切商品卡、多客服 `/claim` & `/messages` & `/release` 守卫、24h 平台介入与三段独立 SLA、前端 `?afterMessageId=` 增量收敛与撤权立清、iOS Safari 回前台补拉与账号切换防串号。
2. **商业化与 Tier 1 配置闭环**：固定通用积分套餐 + 一次性免费试用 + 续费/原 `endsAt` 锚定 + 一次性幂等退款与停服补偿互斥；四项结构化配置 + 商品作用域 FAQ + 无工具免费起草 + 3 条预览四指纹门禁 + 不可变版本与回滚。
3. **安全、运行与演进预埋闭环**：方案 A″ + S-0（`lib/pgRowLeaseWorker.ts` + `lib/ai/agent/` 四件套纯 TS 契约 + `customerServiceAi/linearCsPipeline.ts` `Tool-L0` 零工具断言 + `cs-ai-task-reaper` + `Slot -1` 外呼许可线性化 + `AI_OUTBOUND_HARD_DISABLED`）+ 全套 **`P0-01~18` + `SPEC-01~10/A1~A3/E1~E5` + `S1~S4`** 通过 + `Test-L3` 编造放行率 = 0。

### 19. 哪些能力应该推迟到下一阶段（V1.5 / V2+）？
- **V1.5（免重型图编排）**：统一三栏收件箱、坐席在线心跳与 `OFFLINE_ONLY`、`COPILOT_ONLY` 回复建议、**M2 夜间无人值守接待摘要**（按需/结构化，留存须 `AI-R20` 审批）、**A3 客服质量报表**、定向转接同事（2 分钟邀请）、快捷回复、自定义 AI 名称/头像/受限语气模板、售前私有图片附件（永不进模型）、平台自营人工售前、买家显式解决反馈事件；满足通用异步触发条件时启动 `pg-boss` PoC。
- **V2+（按写死触发条件先做 `3–5 人日` 隔离 PoC，首选 `LangGraph.js`、备选 `Vercel WorkflowAgent`，全过 `AG-P01~09` 且另立专项 OpenSpec）**：**B1 买家代下单/代续费**（首要写工具触发器）、**B2 卡密激活排查**、**B3 退款申请流程**（跨天挂起，最终退款仍属 `Tool-L3` 禁注册由管理员 MFA 调既有订单服务）、**M1 AI 引导上架**、**M3 经营助手写提案升级**、**A1 纠纷调解证据包**、**A2 风控巡检待审建议**、平台知识库；多 Provider/流式时评估 `Vercel AI SDK Core`；`Test-L3` 证实词法不足时评估 `pgvector`。**Tier 2 自由 System Prompt、Tier 3 BYOK、`Tool-L3` 高危自动写操作与自研通用图编排引擎长期排除。**

### 20. 是否具备进入 G2 实施阶段的条件？
- **最终门禁结论：`GO WITH CONDITIONS`（当前 G2/M2 维持暂停，以下 4 项阻断条件落地确认后立即放行 Phase 0 → Phase 1 M2）**：

| # | 阻断条件 | 解决办法与责任人（2026-12-20 C1 修订版） |
|---|---|---|
| **C1** | **Owner 确认采用「方案 A″ + S-0」渐进演进策略** | **供 Owner 拍板文本**：V1 保留已合入的 `CustomerServiceAiTask` 领域任务模型，建设薄行租约执行循环，采用 `Tool-L0` 零工具确定性客服流水线，继续复用既有 AI 安全底座、PG 与 SSE，不新增外部编排框架或通用 Agent 数据表（S-0 零额外迁移，V1 增量仅 `+2–2.5 人日`）。Phase 0 冻结检查点（`CheckpointSafe<T>`）、判别联合工具注册、防重放确认凭证、零明文调用审计四项逻辑契约及参考蓝图，M3 实现必要 TS 端口、客服线性适配器与零工具守卫。首个写操作提案工具（买家代下单）或首个跨进程/跨天挂起/多步分支场景触发 `3–5 人日` 隔离 PoC，首选 `LangGraph.js`、备选 `Vercel WorkflowAgent`，严禁自研通用图编排引擎；届时 `lib/ai/` 退为模型/预算/熔断底座，既有业务系统持续拥有事务、资金、审批、幂等与授权的最终决定权，所有高级 Agent 写入、`AI-R20` 留存例外与物理新表须经后续专项 OpenSpec 批准。 |
| **C2** | **Owner 批准 OpenSpec 8 项增量修订草案、M-02 零迁移方案与部署变量注入** | Owner 确认 [`08-migration-plan.md`](08-migration-plan.md) §4 全部 8 项修订（含 S-0 预埋四件套、`Slot -1` 外呼许可线性化、五分支回收、双角色 `AI_OUTBOUND_HARD_DISABLED` 映射前置项、`S3`/`S4`、`/claim` & `/messages` 兼容接管契约、统一防抖公式、M-02 默认零迁移方案 A）并在 Phase 0 落盘 |
| **C3** | **Owner 裁决 `docs/specs/ai-foundation.md` 4 组存量偏差（D1–D4）** | Owner 确认按代码现实更新 §15.1 缺 Key 运行时降级并同步 §15.2 / §6.2 / §14 / `lib/ai/README.md` |
| **C4** | **本套 13 份修订版文档包获固定 Astra Review 线 `APPROVE`** | 原方案 A′ 已在 Round 6 获 `APPROVE`（`e4192bb7`）；本次 C1 修订版（方案 A″ + S-0）提交固定 Astra Review 线复核至 `APPROVE` 后推送 PR #495 交 Owner 最终拍板 |

---

## 二、交接与本轮诚实核查记录

1. **13 份交付物索引**（均位于 `/root/projects/worktrees/cs-arch-review-g0-g1/docs/architecture/cs-review-g0-g1/`，全仓库相对链接无本机绝对路径）：
   `00-baseline.md`、`01-current-architecture-audit.md`、`02-framework-research.md`、`03-architecture-decision.md`、`04-target-architecture.md`、`05-data-consistency-and-security.md`、`06-ai-agent-and-knowledge.md`、`07-commercialization.md`、`08-migration-plan.md`、`09-test-and-acceptance.md`、`10-implementation-roadmap.md`、`11-handoff.md`、`12-mermaid-diagrams.md`。
2. **本轮已执行验证（2026-12-20 C1 修订版）**：`git worktree list` 与纯文档 diff 范围校验、23 个 npm 包实时 `npm view`、官方文档与 2026-12-19 模型定价双重核验（含 2026-12-20 `LangGraph Interrupts` / `BaseCheckpointSaver` / `Vercel WorkflowAgent` Postgres World 核验）、`postgres:16-alpine` 扩展只读容器检查、全套源码精确行号/LOC/指标名/锁序/下单幂等与争议窗口核查、自动化脚本校验 13 份文档、33 行评分算术（V1 27 行 + V2 6 行）、18×7 字段、`AG-P01~09`、20 问、9 大三角色场景、5,544 组防抖边界验证与 Mermaid `12.2.0` 实机全量解析（14/14 通过）。
3. **本轮刻意未执行项（严守 G0/G1 限制）**：未改动任何生产代码/依赖/迁移/CI/Docker，未运行前后端测试/E2E/压测/真实模型 `Test-L3` 评测或 V2 图编排 PoC，未访问线上生产环境观测实时开关，未合并 PR #495，未部署、未触碰 `master`。
