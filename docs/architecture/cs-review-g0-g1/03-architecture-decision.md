# 03 — 技术选型八维加权评分、决策卡与 ADR（G1-A）

> **评分公式**：按 §13 权重（成熟度 15%、适配度 20%、安全与一致性 20%、长期维护成本 15%、现有架构兼容性 10%、部署与运维成本 10%、可测试性 5%、扩展能力 5%），单项 1–5 分制，换算百分制：
> `总分 = (成熟×15 + 适配×20 + 安全×20 + 维护×15 + 兼容×10 + 部署×10 + 可测×5 + 扩展×5) / 5`（满分 100）。
> **安全一票否决**：跨类别总分不直接相互替代；触碰 `AI-R03-EX1` / `AI-R20` / 卡密零泄露 / ACID 一致性红线的方案一票否决。

---

## 1. 八维 1–5 分评分锚点标准（杜绝无依据主观打分）

| 维度（权重） | 5 分（极佳） | 3 分（中等） | 1 分（极差 / 不可接受） |
|---|---|---|---|
| **成熟度 (15%)** | 多年大规模生产验证、主版本稳定、文档与社区完备 | 可用但版本较新（0.x/新后端）或仅仓库内部初建 | 停维/维护模式/高危缺陷无修复 |
| **适配度 (20%)** | 精确贴合 MoNexus 多商家/双桶/虚拟商品客服需求，零多余负担 | 需明显二次适配或存在能力冗余/双状态 | 与核心业务模型根本冲突或完全过度设计 |
| **安全与一致性 (20%)** | 原生支持单事务 ACID、零正文留存、租户强隔离与确定性边界 | 需外包清洗/补偿逻辑方可满足红线 | 默认持久化原文/破坏单事务一致/失数据主权 |
| **长期维护成本 (15%)** | 极小代码面、个人开发者与 AI Agent 易理解低升级负担 | 中等依赖追踪或需维护独立胶水层 | 异构语言/重框架锁定/频繁破坏性大版本 |
| **架构兼容性 (10%)** | 100% 兼容 Node 22 + Express 4 + Prisma 6 + PG 16 + Zod 4 | 需微调依赖版本、封装适配或调整部分配置 | 需换数据库镜像、另起异构语言栈或推翻既有模块 |
| **部署与运维成本 (10%)** | 零新增容器、零反代/镜像改造，沿用现有单机 Compose | 需维护外部 PG schema、反代升级或单轻组件 | 需新增 ClickHouse/Elasticsearch/Rails/独立集群 |
| **可测试性 (5%)** | 纯函数或现有 PG 集成测试可直接确定性验证并发与故障 | 需额外容器/模拟桩方可集成测试 | 依赖外部商业云，CI 难以隔离复现故障 |
| **扩展能力 (5%)** | 平滑支撑 V1→V1.5→V2 及多副本水平扩展 | 满足 V1–V1.5，高规模需适度增强或替换 | 结构性天花板或随商家规模费用失控 |

---

## 2. 主评分矩阵：MoNexus 智能客服 V1 实际采用价值（27 行全算术核验）

> 按 Astra `P3-01` 建议，将方案 A′ 清晰拆分为**「既有 CS 领域任务表（`KEEP EXISTING`）」**与**「新增薄执行循环原语 `lib/pgRowLeaseWorker.ts`（`ADOPT NOW`）」**两项，绝不把尚未实现的原语计入现有成熟资产。

| 候选技术 / 方案 | 成熟 (15) | 适配 (20) | 安全 (20) | 维护 (15) | 兼容 (10) | 部署 (10) | 可测 (5) | 扩展 (5) | **总分** | **推荐等级** |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| **既有：CS 领域任务表 (`CustomerServiceAiTask`)** | 3 | 5 | 5 | 4 | 5 | 5 | 4 | 3 | **88** | **`KEEP EXISTING`** |
| **新增：薄执行循环原语 (`lib/pgRowLeaseWorker.ts`)** | 2 | 5 | 5 | 4 | 5 | 5 | 4 | 3 | **85** | **`ADOPT NOW`**（仓库内薄抽象，非新外部包） |
| **既有：实时通知与 `cs.sync` SSE** | 4 | 5 | 5 | 4 | 5 | 5 | 4 | 3 | **91** | **`KEEP EXISTING`** |
| **既有：模型适配层 `server/src/lib/ai/`** | 4 | 5 | 5 | 4 | 5 | 5 | 4 | 3 | **91** | **`KEEP EXISTING`** |
| **Socket.IO**（`4.8.4` + Redis/Streams/PG Adapter） | 5 | 2 | 3 | 3 | 3 | 2 | 4 | 4 | **62** | **`REJECT`**（V1；仅 V1.5/V2 双向 presence 再评） |
| **原生 `ws`**（`8.23.4`） | 5 | 2 | 2 | 2 | 3 | 2 | 3 | 4 | **54** | **`REJECT`** |
| **BullMQ（Redis 后端）**（`6.9.0` + Bull Board） | 5 | 2 | 2 | 3 | 2 | 2 | 4 | 4 | **56** | **`REJECT`** |
| **BullMQ（v6 PostgreSQL 后端）**（`6.9.0`） | 2 | 3 | 3 | 3 | 3 | 3 | 3 | 4 | **58** | **`REJECT`**（V1；新架构待观察） |
| **pg-boss**（`12.43.0`） | 4 | 3 | 3 | 4 | 4 | 3 | 4 | 5 | **71** | **`ADOPT LATER`**（达触发条件后先做隔离 PoC 复评） |
| **Graphile Worker**（`0.18.1`） | 4 | 3 | 3 | 4 | 3 | 3 | 4 | 5 | **69** | **`ADOPT LATER`**（达触发条件后先做隔离 PoC 复评） |
| **XState**（`5.33.5`） | 5 | 2 | 3 | 3 | 4 | 5 | 5 | 4 | **71** | **`REJECT`**（后端 V1；前端 V1.5 复杂工作台按需评） |
| **Vercel AI SDK**（`ai@7.1.15`） | 4 | 3 | 2 | 3 | 3 | 4 | 4 | 5 | **64** | **`ADOPT LATER`**（V2 增新 Provider/流式时隔离 PoC 复评） |
| **LangChain.js**（`1.6.13`） | 4 | 1 | 2 | 2 | 3 | 4 | 3 | 4 | **51** | **`REJECT`** |
| **OpenAI Agents SDK**（`0.24.0`） | 2 | 1 | 2 | 2 | 3 | 4 | 3 | 4 | **45** | **`REJECT`** |
| **LangGraph.js**（`1.8.1`） | 4 | 1 | 2 | 2 | 3 | 3 | 3 | 5 | **50** | **`REJECT`**（V1；V2 多步可恢复 Agent 若需再单评） |
| **Mastra**（`1.91.0`） | 3 | 1 | 2 | 2 | 3 | 3 | 3 | 4 | **46** | **`REJECT`** |
| **Temporal**（`1.28.0`） | 5 | 1 | 4 | 2 | 2 | 1 | 3 | 5 | **55** | **`REJECT`**（严重过度设计） |
| **pgvector**（`0.8.7-pg16`） | 4 | 2 | 3 | 3 | 2 | 2 | 4 | 5 | **58** | **`ADOPT LATER`**（仅当脱敏 L3 证实词法召回不足时复评） |
| **LlamaIndex.TS**（`0.12.1`） | 3 | 1 | 2 | 2 | 3 | 4 | 3 | 4 | **48** | **`REJECT`** |
| **Langfuse**（v3/v4 自托管） | 4 | 2 | 2 | 2 | 2 | 1 | 3 | 4 | **47** | **`REJECT`** |
| **Chatwoot**（v4.20–4.21 完整产品） | 5 | 1 | 2 | 1 | 1 | 1 | 2 | 3 | **39** | **`REJECT`** |
| **Papercups**（开源客服，Maintenance Mode） | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | **20** | **`REJECT`** |
| **LiveChat / Crisp**（海外 SaaS） | 5 | 1 | 1 | 2 | 1 | 4 | 2 | 2 | **43** | **`REJECT`** |
| **Stream Chat / Sendbird**（海外 IM SDK） | 5 | 2 | 2 | 2 | 2 | 3 | 3 | 4 | **54** | **`REJECT`** |
| **腾讯云 IM / 融云 / 环信**（国内 IM SDK） | 5 | 2 | 2 | 2 | 2 | 3 | 3 | 4 | **54** | **`REJECT`** |

### 专项对比：未来「平台级通用异步队列」选型（剥离 CS 域表耦合）

> **触发条件明确化（关闭 `P3-01`）**：当平台出现 **≥2 个新增低风险通用异步业务**（例如知识库异步向量索引、离线批量评测），或明确计划整合**既有 `productVideos` + `adminExports` 与至少 1 个新通用业务**时，启动隔离 PoC 对比故障恢复、重复率、数据库成本与运维开销，**当前不提前承诺选型**。

| 平台通用队列候选 | 成熟 (15) | 适配 (20) | 安全 (20) | 维护 (15) | 兼容 (10) | 部署 (10) | 可测 (5) | 扩展 (5) | **总分** | 推荐顺位 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| **`pg-boss` (`12.43.0`)** | 4 | 5 | 4 | 4 | 4 | 3 | 4 | 5 | **83** | **首选（先 PoC）**：Prisma 事务适配、DLQ、内建 cron 与 schema drift 检测 |
| **`Graphile Worker` (`0.18.1`)** | 4 | 5 | 4 | 4 | 3 | 3 | 4 | 5 | **81** | **备选**：SQL `add_job` 与 `LISTEN/NOTIFY` 强，但 `replace` 不覆盖运行中锁任务 |

---

## 3. 逐项候选独立决策卡（引入成本 / 可替换代码 / 新增维护 / 回滚）

| 候选 | 判定 | 引入成本 | 若引入可替换的现有代码 | 新增维护职责 | 回滚方案 |
|---|---|---|---|---|---|
| **`lib/pgRowLeaseWorker.ts`** | **`ADOPT NOW`** | 1–1.5 人日 | 避免 M3 新增第 7 份独立循环壳（保留域表与既有 6 套稳定 worker） | 150–250 行无状态循环原语 | 退回单模块循环，零 schema 回滚 |
| **Socket.IO** | **`REJECT`** | 3–5 人日 + 反代联调 | `notifications/realtime/{hub,streamController}.ts`（须同步规划通知通道） | 双长连接或通知迁移、撤权踢线、Adapter 运维 | 切回 `/api/notifications/stream` SSE + 轮询 |
| **原生 `ws`** | **`REJECT`** | 5–8 人日（全自建协议层） | 同上 | 自维心跳/Room/跨节点广播/重连协议 | 切回既有 SSE + REST |
| **BullMQ（Redis/PG）** | **`REJECT`** | 2–4 人日 + 独立 Redis & Outbox | 仅能替外层派发，不可替 `CustomerServiceAiTask` 域表 | 独立 `noeviction` Redis 或新 PG 后端 + Outbox 对账 | 停 BullMQ 切回 PG 租约消费 |
| **pg-boss** | **`ADOPT LATER`** | 3–4 人日 + `pg ^8.23.1` + 恢复演练 | 未来整合通用异步任务（不可替 V1 CS 域表） | `pgboss` 外部 schema 迁移与恢复清旧任务 | 排空 `pgboss` 后切回模块原循环 |
| **Graphile Worker** | **`ADOPT LATER`** | 3–4 人日 + 恢复演练 | 同上 | `graphile_worker` schema 管理与指标桥接 | 排空后停 runner 切回原循环 |
| **XState** | **`REJECT`** | 1–2 人日 | `orders/statusPolicy.ts` 等少量枚举守卫 | 状态机 DSL 升级与事件版本对齐 | 还原为纯 TS 转移表函数 |
| **Vercel AI SDK** | **`ADOPT LATER`** | 2–3 人日 + 错误脱敏 & L1–L3 回归 | `lib/ai/{openaiProvider,compatibleProvider}.ts`（222L） | 追踪 SDK 主版本、`AI_APICallError` 脱敏回归 | 保持 `LlmProvider` 门面切回原实现 |
| **LangChain.js** | **`REJECT`** | 3–5 人日 | 无正面替换对象（徒增依赖链） | 追踪高频更新的 `@langchain/*` 依赖树 | 移除封装恢复显式 TS 调用 |
| **OpenAI Agents SDK** | **`REJECT`** | 3–5 人日 | V1 零工具无可替代码 | 追踪 0.x 破坏性变更与多协议适配 | 移除 SDK 回归 `LlmProvider` |
| **LangGraph.js** | **`REJECT`** | 3–5 人日 | V1 无可替代码（`merchant/agent` 仅 222L） | 定制零原文 checkpointer + LangChain 依赖链 | 移除图编排恢复显式控制流 |
| **Mastra** | **`REJECT`** | 5–10 人日 | 侵入性过高，无可平滑替换项 | 追踪剧烈迭代与 `ee/` 商业许可边界 | 强绑定极难回滚，故直接否决 |
| **Temporal** | **`REJECT`** | 10–15 人日 + 四服务集群 | 远超客服需求，无合理替换对象 | Temporal 4 服务 + 独立库/ES 集群运维 | 极重基础设施，不可轻回滚 |
| **pgvector** | **`ADOPT LATER`** | 4–6 人日 + 换 PG 镜像 & 灾备演练 | 增强或替代 V1 作用域/词法 FAQ 选择器 | `pgvector:0.8.7-pg16` 镜像、Embedding 管道与重索引 | 切回作用域 + `pg_trgm`，删除向量列 |
| **LlamaIndex.TS** | **`REJECT`** | 2–4 人日 | V1 仅结构化 FAQ，无可替代码 | 追踪 0.x 检索抽象与切片管道 | 移除索引器回退直接查询 |
| **Langfuse** | **`REJECT`** | 5–8 人日 + ClickHouse 六组件 | 仅弱叠加 `AiGeneration` 视图，不替代审计表 | ClickHouse + 独立 Redis + Web/Worker 集群（~21.5G） | 卸载回调并下线独立观测集群 |
| **Chatwoot** | **`REJECT`** | 20+ 人日 + Rails/Vue 双栈 | 须推翻 `preSales`/`support` 并做全站账号/订单双写 | Ruby/Sidekiq/PG 集群 + 商业 EE 授权 | 耦合深几乎不可平滑回滚 |
| **Papercups** | **`REJECT`** | 20+ 人日 + Elixir 栈 | 同上，且上游处 Maintenance Mode | 自担安全补丁与过时依赖升级 | 不可采纳 |
| **LiveChat / Crisp** | **`REJECT`** | 5–10 人日集成胶水 | 替代站内聊天界面但失多商家经济性 | 按工作区/坐席飙升账单 + 第三方数据合规 | 数据迁出困难，供应商锁定极高 |
| **Stream / Sendbird / 国内 IM SDK** | **`REJECT`** | 10–15 人日 + 双写同步 | 仅替代传输与消息存储层，业务台/AI 仍全自建 | 持续 DAU/MAU 费用 + 外部云与 PG 事务对账 | 迁回本地 PG 需全量历史消息导出迁移 |

---

## 4. 架构决策记录（ADR-001 ~ ADR-006）

- **ADR-001（任务执行，方案 A′）**：保留 `CustomerServiceAiTask` 为唯一业务任务真源（`KEEP EXISTING`），新建类型化薄原语 `server/src/lib/pgRowLeaseWorker.ts`（`ADOPT NOW`）承载并发/退避/唤醒/20s 优雅停机/指标，独立 `cs-ai-task-reaper` 走 `defineLeasedCron`；V1 不引入外部队列框架，未来满足通用异步触发条件时首选 `pg-boss` 做隔离 PoC。
- **ADR-002（实时通信）**：V1 坚持既有 SSE + PG `LISTEN/NOTIFY` + 零正文 `cs.sync` + REST `?afterMessageId=`（M4 补齐前端增量收敛），拒引 Socket.IO、原生 `ws` 与商业 IM SDK，严防两套长连接并行。
- **ADR-003（模型接入层）**：V1 保留既有 `server/src/lib/ai/`（1,034 LOC），增量扩展 `runSystemAiTask` 与 `compatibleProvider` `store:false` 治理；V2 增新模型生态/流式/工具时在 `LlmProvider` 边界后做 `Vercel AI SDK` 隔离 PoC。
- **ADR-004（状态管理）**：坚持 8 个正交 DB 状态列 + 纯 TS 转移守卫 + DB CHECK + 全局单调锁序，后端拒引 XState，严禁内存 Actor 充当业务真源。
- **ADR-005（Agent 与知识检索）**：V1 客服严格 L0 零工具单轮结构化调用 + 商品作用域 JSONB（可选内置 `pg_trgm`），拒引 LangGraph/Mastra/Temporal/LlamaIndex；仅在脱敏 L3 评测证实词法召回不足后启动 `pgvector` 隔离 PoC。
- **ADR-006（可观测性）**：坚持零正文 `AiGeneration` + Prometheus（精确既有指标名）+ Pino + Sentry + 可选 Grafana + 离线脱敏 L3 评测，拒引自托管 Langfuse。
