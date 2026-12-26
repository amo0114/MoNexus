# 04 — 完整目标架构、产品分期映射、8 维状态机与 20 项可观测指标

> **目标架构定位（2026-12-20 C1 修订版）**：在 M1 既成底座（`eae61824`）之上实施**方案 A″ + S-0（V1 零新外部依赖线性客服流水线 + `lib/pgRowLeaseWorker.ts` 薄执行循环 + SSE 零正文 `cs.sync` + Phase 0 预埋通用 Agent 四件套契约 + 写工具/挂起恢复触发图编排）**。
> **关联架构图**：详见 [`12-mermaid-diagrams.md`](12-mermaid-diagrams.md) 中的图 1–5、图 8–9、图 12 及附录图 B。

---

## 1. 推荐生产级技术栈与模块边界（DAG）

| 层级 | V1 冻结选型 | 核心职责 | 严禁越界 |
|---|---|---|---|
| **前端（`src/`）** | React 18 + Vite 6 + Zustand + `src/api/client.ts` + `PanelShell`/`MerchantShell` + `notificationStream.ts` | 买家售前抽屉/售后页、商家双通道接待台与配置/计费页、管理端控制台；M4 接入 `?afterMessageId=` 增量收敛与代际撤权清空 | 禁绕过 `client.ts`；禁把未验流式 token 直接推给买家 |
| **API 进程（`PROCESS_ROLE=api`）** | Express 4 + Zod 4 + `notifications/realtime/` SSE + `preSales/` + `support/` + `customerServiceBilling/` + `merchantCustomerService/` | 同步 REST 事务、零正文 `cs.sync`、404 防枚举、严格验邮、**M2 商家免费 AI 引导起草与 3 条预览（经下沉至 `lib/ai/` 的共享 `csQuota.ts`/`csCircuitBreaker.ts`/SSRF/硬开关治理，杜绝模块依赖环）** | 禁启动后台自动回复消费 Worker 或 Cron |
| **Worker 进程（`PROCESS_ROLE=worker`）** | **`lib/pgRowLeaseWorker.ts`（新增薄原语）** + `lib/ai/agent/` 四件套契约端口 + `customerServiceAi/linearCsPipeline.ts` 线性适配器 + 4 个 `defineLeasedCron` 周期任务 | 认领待执行 `CustomerServiceAiTask`、通过线性编排端口事务外调 LLM、确定性核验、单事务发布/扣额、超租与未知结果回收 | `pgRowLeaseWorker` **禁动态表名/动态 SQL**；`lib/ai/agent/` **禁反向导入任何业务模块**；任何步骤**禁持 DB 锁调模型** |
| **数据与基础设施** | `postgres:16-alpine`（ACID 真源 + 锁 + `LISTEN/NOTIFY` + 内置 `pg_trgm`）、共享 `redis:7-alpine`（仅限流缓存）、私有 MinIO/S3（仅售后附件） | 权威持久化、唯一约束防重、零内容 `AiGeneration` | 不换 PG 镜像、不新增 ClickHouse / 独立 Redis / Rails 集群 |

### 方案 A″ 五项 V1 硬实现约束（M3 必守）
1. **直比 `clock_timestamp()`**：`scheduledRunAt` / `leaseUntil` 为 `TIMESTAMPTZ(3)`，直接与 `clock_timestamp()` 比较，禁用旧无时区 `AT TIME ZONE 'UTC'` 转换。
2. **互补租约边界 + 非空 CHECK + 5 分支互斥收口**：写回与外呼许可严格要求 `leaseUntil > clock_timestamp()`；重认领与回收统一 **`leaseUntil <= clock_timestamp()`**；M3 前置迁移（`M-01a/M-01b`）补齐 `(status <> 'leased') OR ("leaseToken" IS NOT NULL AND "leaseUntil" IS NOT NULL)`；过期旧 Worker 无条件停止零写入（详见 [`05-data-consistency-and-security.md`](05-data-consistency-and-security.md) §3）。
3. **单调锁序与外呼许可线性化**：认领仅锁任务行；外呼前经短事务原子线性化许可提交并释放全部锁再发 HTTPS；发布严格按全局单调锁序；回收严格 `Slot 5 → Slot 8`。
4. **20 秒优雅停机链**：接入 [`server/src/main.ts:128`](../../../server/src/main.ts)（`forceExitTimer=20s`），`stop()` 立即停接新单、向在途请求发 `AbortSignal` 并限时 drain（≤12s）。
5. **`PG LISTEN` 唤醒是优化项非硬门禁**：因存在未来 `scheduledRunAt` 任务，必须始终保留带随机抖动的兜底轮询与启动/重连立即扫描。

### 1.2 预埋四件套契约、零环代码归属与编排层演进端口（2026-12-20 C1 修订核心）

为支撑 Owner 已确定的三角色 9 大高级 Agent 场景（见 [`06`](06-ai-agent-and-knowledge.md) §1.2 与 [`10`](10-implementation-roadmap.md) §3）并坚持**不造轮子、不推翻业务层、零新增 `AG-05` 模块环**，在 Phase 0 冻结以下逻辑契约与归属边界，在 M3 仅落地被真实消费的 TypeScript 端口、客服线性适配器与 `Tool-L0` 守卫（**策略 S-0：V1 零新外部包、零额外数据库迁移**）：

```text
server/src/
├── lib/
│   ├── pgRowLeaseWorker.ts                # M3a：无状态薄行租约执行循环（零业务导入）
│   └── ai/                                # V1 既有安全底座 → V2 退为统一模型/预算/熔断/安全层
│       ├── {provider,openaiProvider,compatibleProvider,task,runtimeConfig,csQuota,csCircuitBreaker,...}.ts
│       └── agent/                         # M3a（纯基础设施契约与通用校验，严禁导入 modules/*！）
│           ├── contracts.ts               # CheckpointSafe<T> 品牌、AgentRole、RunContext、StopCode
│           ├── checkpoint.ts              # AgentCheckpointStore 逻辑端口（对齐 BaseCheckpointSaver 语义）
│           ├── tools.ts                   # AgentToolRegistry 判别联合注册表（Tool-L0/Tool-L1/Tool-L2，禁注册 Tool-L3）
│           ├── confirmation.ts            # AgentConfirmationGate 意图绑定与防重放凭证契约
│           ├── audit.ts                   # AgentToolCallAuditPort 零明文生产审计契约
│           └── orchestrator.ts            # AgentOrchestrator 编排端口（V1 线性，V2 接 LangGraph 适配器）
└── modules/
    ├── customerServiceAi/
    │   └── linearCsPipeline.ts            # M3b（业务层实现 AgentOrchestrator：V1 客服 Tool-L0 零工具线性流水线）
    ├── merchant/agent/                    # 既有：有界只读经营助手（Tool-L1，V2 演进时平滑迁入注册表）
    ├── buyerAgent/                        # 未来 V2：代下单/续费、卡密排查、退款申请图工作流
    └── platformAgent/                     # 未来 V2：纠纷证据包、风控巡检、质量报表工作流
```

> **架构检查强守卫**：[`scripts/architecture-rules.mjs:244`](../../../scripts/architecture-rules.mjs) 禁止 `lib/` 导入业务模块，`AG-05`（`:286`）拦截新增模块环。因此 **`LinearCsPipelineOrchestrator` 必须归属 `modules/customerServiceAi/linearCsPipeline.ts`**（向下单向依赖 `lib/ai/agent/`），而 V2 的 `LangGraph` 运行时适配包放在基础设施侧并仅通过注入的注册表与回调驱动业务服务——引入图编排时，**`server/src/lib/ai/` 平滑退为模型/预算/熔断/硬开关底座，既有 `orders`/`wallet`/`catalog`/`preSales`/`support`/`customerServiceBilling` 零推翻！**

| 预埋件 | Phase 0 冻结的四项逻辑能力（物理 DDL 留待 V2 PoC 后定案） | V1 (M3) 实际落盘 | V2 触发后激活形态 |
|---|---|---|---|
| **1. 工作流与检查点（任务表演进）** | 独立逻辑模型 `AgentWorkflowRun`（`workflowType`/`workflowVersion`/发起者/执行主体/租户/状态/运行版本/截止/取消原因/恢复代次）+ `AgentWorkflowCheckpoint`（`runId`/namespace/checkpointId/parentId/schemaVersion/CAS/`CheckpointSafe<T>` 状态/`pendingWrites` 兼容）。**绝不复用或污染 `CustomerServiceAiTask`！** | `lib/ai/agent/checkpoint.ts` 端口 + `CheckpointSafe<T>` 序列化拒绝守卫单测（V1 无物理新表） | 经 V2 PoC 确认后落地零原文 `AiSafePgCheckpointSaver`（实现 `put()`/`getTuple()`/`list()`/`putWrites()` 完整协议） |
| **2. 工具注册表（Tool Registry）** | 判别联合类型强制消除非法权限组合：`Tool-L0`（空目录）、`Tool-L1`（`read_only`）、`Tool-L2`（`propose_action`，产生待确认意图）、**`Tool-L3` 禁止注册**；每工具强制声明 `allowedRoles`、审计策略、幂等域、双投影 `{ observation, evidenceCard }` 与**服务端注入身份上下文** | `lib/ai/agent/tools.ts` 契约 + `LinearCsPipelineOrchestrator` 启动硬断言 `registeredTools.length === 0`（`Tool-L0` 零工具守卫） | 买家/商家/平台各场景工具按专项 OpenSpec 分批注册，统一经注册表校验角色与脱敏投影 |
| **3. 确认点机制（Confirmation Gate）** | 逻辑模型 `AgentConfirmation`（定位为**业务意图绑定与防重放凭证，绝不成为第二套审批系统**，遵守 `AI-R04`）：由**确定性服务端独立签发节点**按 `(workflowRunId, stepId, intentVersion)` 唯一稳定签发（含 `actionType`/`toolVersion`/`policyVersion`/`initiatorUserId`/`approverUserId`/`effectiveRole`/`confirmationNonce`/`expiresAt`/`revokedAt`/`businessOperationKey`/`businessResultRef`/`status`/`consumedAt` + 认证强度），**与挂起节点分离以防 `interrupt()` 重执行多签**；重新报价则递增 `intentVersion` 并原子撤销旧凭证；消费与权威结果引用须与业务提交具备原子一致性且保留期覆盖恢复窗 | `lib/ai/agent/confirmation.ts` 契约 + 确认签发幂等/重放/漂移状态机纯函数单测（V1 不建确认 API 或表） | 跨请求确认写操作经 V2 计划扩展参数与既有业务接口在单事务内原子消费并落库结果引用，图恢复后仅只读收敛 |
| **4. 调用审计链（Tool Call Audit）** | 逻辑模型 `AgentToolCallAudit`（`toolName`/`toolVersion`/`stepSeq`/`logicalCallId`/`attemptCount`/`confirmationId`/`outcomeCode`/`latencyMs`/受控脱敏摘要/`businessResultRef`）；**严格拆分生产零明文审计与 `Test-L2/Test-L2.5` 合成/脱敏夹具回放** | `lib/ai/agent/audit.ts` 契约 + 复用既有 `CustomerServiceAiTask.id` & `AiGeneration`（V1 无工具调用故不建空审计表） | 工具循环每次调用写入零明文审计链，支持按 `workflowRunId` 追溯全链路且零卡密/PII 落盘 |

---

## 2. 三端产品目标（§4.1–§4.3）→ V1 / V1.5 / V2 完整阶段落点映射

| 角色端 | V1 首版必备落点（M1–M4） | V1.5 增强落点 | V2+ 远期落点 |
|---|---|---|---|
| **买家端（§4.1）** | 商品详情页/店铺主页/订单详情页/全站入口、历史会话、未读角标、同店商品卡切换、订单上下文摘要、文本消息（售后含图片附件，V1 售前纯文本）、发送失败显式重试与状态、单调已读游标、AI 身份标识与 `privacy` v1.2 防粘贴提示、一键转人工、满 24h 申请平台介入、会话关闭与售后重开、多设备同步与断线/iOS Safari 回前台 `?afterMessageId=` 补拉、移动抽屉/全屏适配 | 售前私有图片附件（永不进模型）、统一三栏消息中心、平台自营商品人工售前、正在输入提示（验证双工收益后评估） | **已确认高级场景（见 [`06 §1.2`](06-ai-agent-and-knowledge.md)）**：B1 代下单/代续费（触发图编排 PoC）、B2 卡密激活排查、B3 退款申请流程；平台公开规则 AI 咨询（须专项规格） |
| **商家端（§4.2）** | 统一双通道接待台（复用 `MerchantShell` 处理售前+售后）、多会话并行、搜索筛选、未读角标、营业时间纯文本展示（`serviceHoursText`）、人工认领/接管/释放与员工权限（`history.read`/`orders.existing.write`）、AI 自动接待与一键暂停、Tier 1 四项结构化配置 + 商品作用域 FAQ + 免费 AI 引导起草 + 3 条固定预览门禁 + 版本发布/回滚、付费套餐/一次性免费试用/剩余额度/续费/消耗流水 | 坐席实时在线态与 `OFFLINE_ONLY`、定向转接同事（2 分钟邀请）、常用语/FAQ 快捷回复、`COPILOT_ONLY` 回复建议、**M2 夜间无人值守接待摘要（单轮即用，见 `06 §1.2`）**、自定义 AI 名称/头像/受限语气模板 | **已确认高级场景（见 [`06 §1.2`](06-ai-agent-and-knowledge.md)）**：M1 AI 引导上架（确认后上架）、M3 经营助手升级（查数据→补货/调价/上下架逐项确认提案） |
| **管理端（§4.3）** | 商家客服服务管理、AI 全局与三态开放开关（共锁 `20261008`）、商家试点与使用权限、套餐管理、额度与试用查询、模型配置（统一 `AiRuntimeConfig`）、AI 安全规则与敏感指标监控、纠纷 24h 介入与平台仲裁、一次性幂等退款调整与停服补偿（MFA + `AdminLog`）、单店/全局熔断查看与复位、零正文 `AiGeneration` 调用审计与商家成本汇总 | **A3 客服质量报表（确定性聚合 + 异常脱敏抽样归因）**、可视化 Grafana 经营/质量看板 | **已确认高级场景（见 [`06 §1.2`](06-ai-agent-and-knowledge.md)）**：A1 纠纷调解证据包（只读中立聚合 + 人工 MFA 裁决）、A2 风控巡检标记（待审建议，禁自动处罚）、平台知识库双人复核发布 |

---

## 3. 八个正交状态维度、18 个核心事件与 M1 认领/释放衔接（§5.3）

严禁把所有业务状态塞进单一枚举；系统维护 **8 个相互正交的 PostgreSQL 持久化状态维度**：

| # | 状态维度 | 存储表与权威列 | 合法状态枚举 | 核心不变量 |
|---|---|---|---|---|
| 1 | 会话生命周期 | `PreSalesConversation.status` | `open \| grace \| closed` | 结合 `readEntitlement.ts` 实时逻辑判定，自然到期锚定原 `endsAt+7d` |
| 2 | 人机接待状态 | `PreSalesConversation.receptionStatus` & `SupportTicket.receptionStatus` | `unclaimed \| ai_replied \| waiting_human \| human_active` | 与售后工单状态及 24h SLA 完全解耦；`waiting_human` 永不自动恢复 AI |
| 3 | 客服认领状态 | `claimedByUserId`, `claimedAt`, `claimExpiresAt` | 非空/空 + 超时戳 | 仅 `human_active` 持有；真人回复清空 `claimExpiresAt`；`revokeStaff` 与无回复结案清空 |
| 4 | AI 任务执行状态 | `CustomerServiceAiTask.status` | `pending \| leased \| published \| handoff \| superseded \| discarded_stale \| failed_terminal` | 同会话至多 1 个 `pending/leased` 活跃任务；`leased` 强制非空 token/until |
| 5 | 售后工单状态 | `SupportTicket.status` | `open \| waiting_requester \| resolved \| closed` | AI 回复绝不改 `status` / `firstRespondedAt`；`resolved` 重开强制 `waiting_human` |
| 6 | 平台介入状态 | `SupportTicket.escalatedAt`, `platformRespondedAt`, `assigneeUserId` | 未介入 / 已介入待首响 / 平台已响应 | 满 24h 未真人首响解锁介入；`escalatedAt != null` 永久禁商家 AI |
| 7 | 订单/纠纷状态 | `Order.status`, `remedyRespondBy`, `OrderStatusEvent.id` | `orders/statusPolicy.ts` 状态机 | 售后 AI 以 `orderStateDigest` + `latestOrderStatusEventId` 防状态往返 |
| 8 | 商家服务权益状态 | `PeriodGroup.status` & `Entitlement.status` | 服务段 `active \| grace \| closed`；权益 `scheduled \| active \| expired \| revoked \| superseded_by_paid` | 每店至多 1 `active` + 1 `scheduled`；付费归 0 仅停 AI，试用归 0 同事务进 `grace` |

### 多客服认领、释放与公开回复接管守卫：M1 代码现状 vs M3 补强目标（闭合 `P2-01` / `P2-R3-05`）
经核查 [`support/merchantTickets.ts:274-288,312-438`](../../../server/src/modules/support/merchantTickets.ts)、[`preSales/merchantService.ts:141-210,326-338`](../../../server/src/modules/preSales/merchantService.ts) 与 [`support/merchantMembers.ts:23-31`](../../../server/src/modules/support/merchantMembers.ts)（现有成员角色仅 `owner | staff`，**无独立主管角色**）：
- **M1 现状**：① 售后 `claimAsMember` 与售前 `claimPreSalesConversation` 当前均允许任意在职店员覆盖写入 `claimedByUserId`（未对他人已认领返回 `409`）；② 售后与售前**公开回复**（`merchantTickets.ts:274-288`、`preSales/merchantService.ts:326-338`）同样会直接将 `claimedByUserId` 改写为当前回复者（形成静默抢占）；③ 售后 `releaseAsMember` 当前未限制仅认领人或店主可释放；④ 售后无回复直接结案（`resolveAsMember`）会**清空认领字段并置工单 `resolved`**，不设 `human_active`；⑤ 售前认领/释放还会获取 **Slot 7（`PeriodGroup` 逻辑服务期共享锁）**。
- **M3 目标收口（覆盖 `claim`、`reply`、`release` 全部路径，纳入 `08` 修订草案与 `10` M3 任务）**：
  1. **首次认领 / 首次公开回复胜出，禁止普通员工静默覆盖**：
     - 会话处于 `unclaimed` / `ai_replied` / `waiting_human` 时，任意具写权限的在职成员（`owner` 或 `staff`）执行 `claim` 或公开 `reply` 均胜出并绑定 `claimedByUserId = member.userId`、`receptionStatus = 'human_active'`（公开回复同时清空 `claimExpiresAt` 并写入售后 `firstRespondedAt`）；
     - 已被本人认领（`human_active AND claimedByUserId === member.userId`）时，`claim` 幂等返回 `200`，公开 `reply` 正常放行；
     - **已被他人认领（`human_active AND claimedByUserId !== member.userId`）时**：
       - 普通员工（`staff`）：**无论是 `claim` 还是公开 `reply` 均严格返回 `409 ALREADY_CLAIMED`**（禁止通过公开回复绕过认领守卫静默接管；若普通员工传 `takeover: true` 显式返 **`403 FORBIDDEN`**；售后内部备注按既有成员权限独立控制且不改变 `claimedByUserId`）；
       - 店主（`owner`）：默认不传 `takeover` 或传 `takeover: false` 同样返回 `409 ALREADY_CLAIMED` 防误重回复；仅当**店主显式传入 `takeover: true`** 执行 `claim` 或公开 `reply` 时才允许原子接管 `claimedByUserId = owner.userId` 并写入 `senderType='system'` 接管事件。V1 严格基于 `owner | staff` 两角色，不引入未定义角色。
     - **真实 HTTP/DTO、multipart 布尔解析与向后兼容幂等契约（M3a 同步施工）**：
       - **精确接口路径**：
         - `POST /api/merchant-support/pre-sales/:conversationNo/claim`（状态幂等：可选 JSON 体 `{ takeover?: boolean }`，缺省 `false`，兼容 M1 空体调用）
         - `POST /api/merchant-support/pre-sales/:conversationNo/messages`（请求键幂等：[`preSales/schema.ts:59-63`](../../../server/src/modules/preSales/schema.ts) 严格 JSON 对象增可选布尔 `takeover?: boolean`，缺省 `false`）
         - `POST /api/merchant-support/tickets/:ticketNo/claim`（状态幂等：可选 JSON 体 `{ takeover?: boolean }`，缺省 `false`，兼容 M1 空体调用）
         - `POST /api/merchant-support/tickets/:ticketNo/messages`（请求键幂等：`multipart/form-data`，对齐 [`support/schema.ts:106-113`](../../../server/src/modules/support/schema.ts) 对 `internal` 的严格解析——**仅接受精确布尔 `true`/`false` 或精确字符串 `"true"`/`"false"`，缺省为 `false`，其他值一律 `400` 拒绝；严禁对原始表单串调用 `Boolean(...)`，必须先完成 Zod 严格解析后再计算幂等摘要**）
       - **M1 → M3a 兼容摘要编码（保护已提交 M1 回复重放零破坏）**：`const hashPayload = { ...legacyPayload, ...(takeover === true ? { takeover: true } : {}) }`，其中 `legacyPayload` 严格保留 M1 原始字段集合、构造顺序与摘要算法（[`preSales/merchantService.ts:275-279`](../../../server/src/modules/preSales/merchantService.ts) + [`preSales/core.ts:21`](../../../server/src/modules/preSales/core.ts)；[`support/merchantTickets.ts:229-242`](../../../server/src/modules/support/merchantTickets.ts) + [`support/core.ts:23`](../../../server/src/modules/support/core.ts) 的 `JSON.stringify`），**绝不把含默认 `takeover: false` 的新版 DTO 展开进 `legacyPayload`**，确保「M1 历史无字段 = M3a 缺省 = M3a 显式 `false`」，仅显式 `takeover === true` 产生独立摘要；同步更新 OpenAPI。
  2. **释放权限守卫**：仅当前 `claimedByUserId` 或店铺 `owner` 允许释放回 `waiting_human`，其他 `staff` 返 `403 FORBIDDEN`。
  3. **无回复结案契约**：保持 `resolveAsMember` 真实语义——置 `status='resolved'`、清空 `claimedByUserId`/`claimExpiresAt`、同事务 `supersedeActiveTasksInTx`（验收断言不再错误要求其处于 `human_active`）。

### 18 个核心事件精准转移与锁序表

| 事件名 | 影响维度与原子动作 | 真实锁序（严格对齐 `design.md`） |
|---|---|---|
| `BUYER_MESSAGE` | 验正向态/披露 → `buyerMessageEpoch+1` → 旧任务 `superseded` → 满检查点 ① 入队新 `pending`（采用统一单调防抖+防饥饿公式） | 售前 `0→0.5→2→3→4→5→6→7→8`；售后 `1→(M3补外层2/3)→5→6→7→8` |
| `MERCHANT_MESSAGE` | M3 补齐认领归属守卫（已被他人认领时 `staff` 返 `409`、`owner` 须显式 `takeover:true`）→ 置 `human_active`、写 `claimedByUserId`、清 `claimExpiresAt`、售后首响写 `firstRespondedAt`、`supersedeActiveTasksInTx` | 售后 `3→3.5→4→5→8`；售前 `3→3.5→4→5→7→8` |
| `MERCHANT_CLAIM` | 首次认领胜出（同人幂等 `200`；M3 补齐他人已认领时 `staff` 返 `409`、`owner` 须显式 `takeover:true`）→ `human_active` + `claimExpiresAt` + `supersede` | 售后 `3→3.5→4→5→8`；售前 `3→3.5→4→5→7→8` |
| `MERCHANT_RELEASE` | M3 补齐仅当前认领人或 `owner` 可释放（其余 `staff` 返 `403`）→ `waiting_human` + 清认领字段 + 通知同事（永不恢复 AI） | 售后 `3→3.5→4→5→8`；售前 `3→3.5→4→5→7→8` |
| `AI_STARTED` | 认领短事务 `pending → leased`（写 token/until）；外呼前线性化短事务（`Slot -1 → [1]..8`）原子写 `AiGeneration.pending` + `task.aiGenerationId` | 认领仅 `8`；外呼许可 `Slot -1 → [1]..8` |
| `AI_COMPLETED` | 检查点 ③ 锁内校验 `leaseToken` & `leaseUntil > now` 与全量授权 → 写公开消息 + `reply` 扣 1 额 + `published` + `ai_replied` + `cs.sync` | 售后 `1→2→3→4→5→6→7→8`（售前无 1） |
| `AI_TIMEOUT` | 超时中止 HTTPS；已提交外呼许可（`aiGenerationId != null`）按 `S1` 终止自动重投由回收器置 `failed_terminal(outbound_outcome_unknown)` 转人工 | 回收 `5→8` |
| `AI_FAILED` | 发送前/核验失败：仅由有效租约持有者 CAS 终止任务，仅在匹配最新买家代次且正向态时推进 `waiting_human`（绝不覆盖 `human_active`/`resolved`） | `5→8` |
| `BUYER_REQUEST_HUMAN` | 非 `human_active` 置 `waiting_human` + `supersede`；已 `human_active` 幂等不踢人；不改售后 SLA | 售前 `3→4→5→7→8`；售后 `5→8` |
| `HUMAN_TIMEOUT` | `cs-reception-claim-timeout` 释放 `human_active AND claimExpiresAt <= dbNow` → `waiting_human`（不触发 AI） | `5→8` |
| `ADMIN_INTERVENE` | 售后写 `escalatedAt` + `supersedeActiveTasksInTx` + 三端 `cs.sync`；永久禁商家 AI | `1→5→8` |
| `ADMIN_RESOLVE` | 管理员结案/裁决 → 更新工单 + `AdminLog` + 清认领 + `supersede` | `1→5→8` |
| `CONVERSATION_CLOSE` | 售前关闭或 `grace-close` / 售后关闭 → `status='closed'` + `supersede` | 售前 `2→3→4→5→7→8`；售后 `1→5→8` |
| `CONVERSATION_REOPEN` | 售后 `resolved → open`：强制置 `receptionStatus='waiting_human'`，永不触发 AI | `1→5` |
| `PRODUCT_CONTEXT_CHANGED` | 售前验新商品在售非归档 → 插 `product_card` + 幂等回执 + 旧任务 `superseded` | `0.5→2→3→4→5→6→7→8` |
| `ORDER_STATUS_CHANGED` | 订单履约/争议/补救更新 `Order` 与 `OrderStatusEvent` → 在途售后 AI 于检查点 ③ 检出摘要/事件漂移放弃转人工 | `1→5` |
| `MERCHANT_SERVICE_EXPIRED` | `cs-entitlement-lifecycle` 衔接 `scheduled → active` 或锚定原 `endsAt` 置 `grace`；不反向锁会话行 | `7` |
| `MERCHANT_AI_DISABLED` | 管理员关总开关/三态降级（Slot 2）或店主暂停/关渠道（Slot 6 递增 `authEpoch`）→ 批量 `discarded_stale` | 平台 `2`；店铺 `4→6→8` |

> **为什么后端不选 XState（§5.3 九问简要收口）**：若引入仅可用纯 `transition` + 扁平 DB 列持久化、严禁常驻内存 Actor 作真源；多实例一致仍 100% 依赖 PG 锁序；现有 8 个正交维度每维仅 3–7 态，普通 TS 转移表 + DB CHECK 已可穷举单测且更易升级维护，故后端判定 **`REJECT`**。

---

## 4. 五种接待策略与统一单调防抖/防饥饿公式（闭合 `P1-06` / `P2-R3-02`）

- **V1 支持**：`MANUAL_ONLY`（渠道/AI 关）、`HUMAN_FIRST`（默认，`aiGraceDelaySec` `0..300s`，见 [`migration.sql:307`](../../../server/prisma/migrations/20261219110000_paid_customer_service_v1/migration.sql)）、`AI_FIRST`（`aiGraceDelaySec = 0`）。
- **推迟 V1.5**：`OFFLINE_ONLY`、`COPILOT_ONLY`。

### 首条与追问完全统一的防饥饿调度公式（严格兼容 `aiGraceDelaySec ∈ [0, 300]` & `csAiDebounceSec ∈ [0, 60]`）
为彻底消除「人工下界被截断」与「`debounce > maxWait` 时首条与追问口径分叉/追问把任务往前提前」两类边界缺陷，**首条消息与后续追问统一采用同一公式**，并设定平台配置约束：

1. **配置约束与运行时安全下界**：
   - 新增平台参数 `csAiMaxDebounceWaitSec`（默认 `20s`，允许范围 `5..120s`）；管理端写配置校验要求 `csAiMaxDebounceWaitSec >= csAiDebounceSec`；
   - 运行时仍做安全保护 **`effectiveMaxWait = max(csAiMaxDebounceWaitSec, debounceSec)`**（防止两个配置键按不同顺序更新或历史配置造成 `debounceSec > csAiMaxDebounceWaitSec` 时倒挂）。
2. **锚点与双界定义**：
   - 买家进入新一轮未回应连发时锚定 `burstStartedAt = dbNow`（首条消息）；同轮次后续追问维持同一 `burstStartedAt`；
   - **人工等待下界**：`humanGraceFloor = (receptionStatus === 'unclaimed') ? burstStartedAt + aiGraceDelaySec : burstStartedAt`；
   - **防饥饿上界**：`debounceUpperBound = max(humanGraceFloor, burstStartedAt + effectiveMaxWait)`（硬保证绝不早于 `humanGraceFloor`，且绝不早于 `burstStartedAt + debounceSec`）。
3. **统一调度公式（首条与所有追问完全一致，与图 4 一字不差）**：
   - **`scheduledRunAt = max(humanGraceFloor, min(dbNow + debounceSec, debounceUpperBound))`**
   - **数学性质（已通过 504 组配置 × 11 时点 = 5,544 组合零违例验证）**：
     - 首条消息（`dbNow = burstStartedAt`）：因 `effectiveMaxWait >= debounceSec`，公式恒化简为 `unclaimed → burstStartedAt + max(aiGraceDelaySec, debounceSec)`、`ai_replied → burstStartedAt + debounceSec`，100% 兼容既有 [`customerServiceTasks/service.ts:31-55`](../../../server/src/modules/customerServiceTasks/service.ts)；
     - 同配置下后续追问：`scheduledRunAt` **单调不减**，绝不会把任务往前提前，且永远满足 `humanGraceFloor <= scheduledRunAt <= debounceUpperBound`；
     - 达到 `debounceUpperBound` 后若买家仍持续追问：`dbNow >= debounceUpperBound` 时新任务 `scheduledRunAt = debounceUpperBound <= dbNow`（立即具备可认领资格），若触及买家分钟频控阈值则按 `SPEC-A2` 保护性转 `waiting_human`。
4. **锚点 `burstStartedAt` 重置规则**：AI 成功发布（`published`）、真人认领/回复（`human_active`）、买家转人工（`waiting_human`）、或会话关闭后清空 `burstStartedAt`；待下一轮在 `ai_replied` 收到新买家消息时重新锚定。
5. **必测边界矩阵**：`aiGraceDelaySec ∈ {0, 20, 30, 60, 300}s` × `debounceSec ∈ {0, 3, 60}s` × `csAiMaxDebounceWaitSec ∈ {20, 60}s`（显式覆盖 `grace=0, debounce=60, maxWait=20`、中途调改配置、以及越过 `debounceUpperBound` 后持续每 2 秒追问 20 条的完整用例）。

---

## 5. AI 可观测性与 20 项生产指标字典（闭合 `P2-06`，精确对齐现有指标名）

> **核心评测纪律**：**严禁将「买家没有继续回复」直接认定为「问题已解决」**。全部指标零正文、有限标签，不向第三方监控传未脱敏正文。

| # | 指标名称 | 精确定义与统计分母 | 精确数据来源（区分现有列/指标 vs M3 新增采样 vs V1.5 拟新增） |
|---|---|---|---|
| 1 | 模型调用追踪（零正文） | `AiGeneration` 元数据行（`id/feature/provider/model/promptVersion/validatorVersion/status/errorCode/inputHash`） | **现有表**：`AiGeneration`（[`schema.prisma:3378`](../../../server/prisma/schema.prisma)） |
| 2 | 模型耗时（P50/P95/P99） | 外部 HTTPS 至响应/超时耗时 | **现有指标**：`monexus_ai_generation_duration_seconds{feature}`（[`lib/ai/metrics.ts:15`](../../../server/src/lib/ai/metrics.ts)） |
| 3 | 首次响应时间（FRT） | 严格分列 `ai_frt`（首条 AI 消息减去首条买家消息）与 `human_frt`（`SupportTicket.firstRespondedAt`），AI 绝不计入商家 24h SLA | **现有列**：`PreSalesMessage.createdAt`、`SupportTicket.firstRespondedAt` |
| 4 | AI 回复成功率 | `已发布实质答复数（QuotaLedger type='ai_reply_consume' 或运行态 counter label outcome='published_reply'）` ÷ `实际完成外呼任务数` | **现有表+M3 运行时采样**：`CustomerServiceQuotaLedger` + `monexus_cs_ai_tasks_total{channel,outcome}`（注：任务表无 `action` 列，由流水与运行时指标区分 `published_reply` / `published_clarify`） |
| 5 | AI 有效解决率（保守代理） | V1 仅计算**保守离线代理**：实质答复后 24h 未转人工且未升级争议 ÷ 实质答复会话数（明确标为代理，**非真实解决率**）；买家显式点踩/「已解决」按钮与售前下单归因窗口留待 **V1.5 拟新增事件** | V1：离线 SQL 代理 + 人工抽检；V1.5：新增显式反馈事件 |
| 6 | 人工转接率 | 进入 `waiting_human` 会话数 ÷ 触发过 AI 评估的会话数 | **现有指标/表**：`monexus_cs_presales_events_total` / `monexus_cs_support_events_total` + 会话表 |
| 7 | 商家接管率 | AI 参与后转入 `human_active` 的会话数 ÷ AI 参与会话数 | **现有表**：会话表 + 消息表 |
| 8 | 知识命中率 | `published_reply` 且 `citedKnowledgeItemIds` 非空通过校验次数 ÷ 知识问答类任务数 | **现有列**（`citedKnowledgeItemIds`）+ `Test-L3` 离线标注集 |
| 9 | 无依据回答率（编造放行率） | `Test-L3` 对抗/抽样评测中无依据或事实冲突仍放行比例（**上线硬门槛 = 0**） | **M3 新增**：`Test-L3` 离线脱敏评测脚本 |
| 10 | AI 错误率 | 按 `feature` 跨全部副本与 `status/error_code` 先聚合再相除：`(sum by (feature) (rate(monexus_ai_generation_total{status="failed"}[5m])) or on(feature) 0 * sum by (feature) (rate(monexus_ai_generation_total[5m]))) / sum by (feature) (rate(monexus_ai_generation_total[5m]))`；**边界展示与告警规则**：① 无请求分母为 0 时看板显 `No data`、告警附加最小样本门槛 `and sum by (feature) (increase(monexus_ai_generation_total[5m])) >= 20` 防低流量误报；② 有请求零失败序列时 `or on(feature) 0 * ...` 显 `0%`；③ 多副本跨 `instance` 汇总后再除，99 成功 + 1 失败恒为 `1%`（M3 补规则单测） | **现有指标**：`monexus_ai_generation_total{feature,status,error_code}`（[`lib/ai/metrics.ts:7-11`](../../../server/src/lib/ai/metrics.ts)） |
| 11 | Token 使用量 | 按 `feature` 与 `direction(input\|output)` 累计 Token | **现有指标**：`monexus_ai_tokens_total{feature,direction}`（`:23`）+ `AiGeneration` |
| 12 | 单次有效回复成本 | `(已知 Token 估算费 + 未知 pending 待对账区间上界)` ÷ `ai_reply_consume` 次数 | `AiGeneration` + `CustomerServiceQuotaLedger`（**未知 `pending` 绝不按 0 计，单列待对账区间**） |
| 13 | 单个商家 AI 成本 | 按 `AiGeneration.merchantId` 聚合已知估算费 + `pending` 待对账次数 vs 实付积分 | **现有列**：`AiGeneration.merchantId` + `CustomerServicePurchaseOrder` |
| 14 | 队列积压量与排队延迟 | 待执行积压：`COUNT(*) WHERE status='pending' AND scheduledRunAt <= now()`；排队延迟：**任务表无 `claimedAt` 列，由 `pgRowLeaseWorker` 在认领瞬间采样 `(dbNow - scheduledRunAt)`** | **M3 新增运行时指标**：`monexus_cs_ai_queue_backlog`（Gauge）+ `monexus_cs_ai_queue_wait_seconds`（Histogram） |
| 15 | Worker 健康状态与实时连接 | Worker 存活/在途槽位；API SSE 连接数使用**精确既有指标名 `notification_realtime_connections`**（无 `monexus_` 前缀！） | **现有指标**：`notification_realtime_connections`（[`lib/metrics.ts:306`](../../../server/src/lib/metrics.ts)）+ **M3 新增** `monexus_cs_ai_worker_inflight` |
| 16 | 任务重试与未知结果次数 | `attemptCount > 1` 认领次数 & `outbound_outcome_unknown` 终止次数 | **现有指标**：`monexus_cs_ai_tasks_total{channel,outcome}`（[`lib/metrics.ts:479`](../../../server/src/lib/metrics.ts)） |
| 17 | 过期任务丢弃次数 | `superseded` / `discarded_stale` / `failed_terminal` 按结果标签统计 | **现有指标**：`monexus_cs_ai_tasks_total{channel,outcome}` |
| 18 | 安全策略命中次数 | 敏感闸门、跨品引用、越权承诺、极性错配按封闭枚举 `kind` 统计 | **现有指标**：`monexus_ai_validation_rejections_total{feature,kind}`（[`lib/ai/metrics.ts:30`](../../../server/src/lib/ai/metrics.ts)） |
| 19 | 重复扣费异常（恒 0） | `QuotaLedger` 守恒式巡检偏差或唯一键异常告警（>0 立即 P0 告警） | 每日巡检 Cron + Sentry |
| 20 | 服务权益异常（恒 0） | 负余量、双 `active`、违规退补叠加巡检数（>0 立即 P0 告警） | DB 约束 + 每日巡检 |
