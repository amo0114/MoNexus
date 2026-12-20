# 02 — 外部框架、完整客服产品与 IM SDK 调研及 G0-D PoC（G0-C / G0-D）

> **调研基准日**：**2026-12-19**
> **资料来源声明**：全部 npm 版本与许可证于 2026-12-19 经 `npm view` 实时核查，核心架构特性与定价经官方文档 URL 核验（已标注具体官方链接与抓取日期）。所有未进行本地压测或真机实测的性能判断均明确标注为**「架构估算 / 定性预期（待实测）」**，绝不冒充压测结果。

---

## 1. 实时通信候选调研（§5.1，核查日 2026-12-19）

| 候选 | 核实稳定版本 | 许可证 | 兼容性与状态 | 核心能力、官方限制与来源链接 |
|---|---|---|---|---|
| **Socket.IO** (`socket.io`) | `4.8.4` | MIT | 成熟稳定，`node >=10.2` | 双向事件、Room、ACK、自动重连；**注意：自动重连 ≠ 消息可靠投递**。默认长轮询升级 WS 在多节点下需负载均衡 Sticky Sessions（仅客户端强锁 `transports: ['websocket']` 可豁免）。来源：[Socket.IO Multiple Nodes](https://socket.io/docs/v4/using-multiple-nodes/) |
| **`@socket.io/redis-adapter`** | `8.3.0` | MIT | 成熟稳定 | 基于 Redis Pub/Sub 跨实例广播；**官方明确不支持跨节点 Connection State Recovery (CSR)**。来源：[Socket.IO Redis Adapter](https://socket.io/docs/v4/redis-adapter/) |
| **`@socket.io/redis-streams-adapter`** | `0.3.1` | MIT | 较新 0.x，`node >=14` | 基于 Redis Streams + KV 存会话，**支持跨节点 CSR**；依赖持久化 Redis 承载流与会话状态，但仍不替代业务数据库持久化与游标补拉。来源：[Socket.IO Redis Streams Adapter](https://socket.io/docs/v4/redis-streams-adapter/) |
| **`@socket.io/postgres-adapter`** | `0.5.0` | MIT | 0.x，`node >=12` | 通过 PostgreSQL 跨实例广播（免 Redis 强依赖），但无 Redis Streams 级跨节点 CSR，仍需多跳反代配置 WS 升级。来源：[Socket.IO Postgres Adapter](https://socket.io/docs/v4/postgres-adapter/) |
| **原生 WebSocket (`ws`)** | `8.23.4` | MIT | 极成熟，`node >=10` | 零协议封装开销，但心跳、重连、鉴权刷新、Room、跨节点广播全部自研。来源：[websockets/ws](https://github.com/websockets/ws) |
| **既有 SSE + PG `LISTEN/NOTIFY` + REST** | 仓库既有 | 内部代码 | 已合入且含自动测试（[`docker-compose.prod.yml:261`](../../../docker-compose.prod.yml) 默认关，生产实测未在本轮观测） | 零正文 `cs.sync` 控制帧 + REST 增量拉取；[`nginx.conf:66-85`](../../../nginx.conf) 已设无缓冲 SSE 配置，免 Sticky Session 与 WS 升级；**局限**：无低延迟上行双向事件帧（如实时「正在输入」）。 |

### 实时通信 20 项维度对照与关键问答

| 维度 | 既有 SSE + `cs.sync` + REST | Socket.IO（+ Redis/Streams/PG Adapter） |
|---|---|---|
| 1. 双向通信能力 | 下行 SSE + 上行 HTTPS REST（幂等键） | 原生全双工事件帧 |
| 2. 连接生命周期 | [`streamController.ts`](../../../server/src/modules/notifications/realtime/streamController.ts) 鉴权/心跳/JWT 到期断连 | Engine.IO 握手、ping/pong、协议升级 |
| 3. 在线状态管理 | V1 明确仅展示选填 `serviceHoursText`（不做实时心跳）；V1.5 可补轻量心跳 | 可感知断连，但多标签/移动后台易误判离线 |
| 4. 消息确认机制 | REST `201 Created` = PG ACID 提交即确认 | Socket ACK 仍需等服务端 PG 提交，不能省步骤 |
| 5. 断线自动重连 | [`notificationStream.ts`](../../../src/realtime/notificationStream.ts) 退避重连 + 切回前台触发 | 内置自动重连（不可等同消息不丢） |
| 6. 离线消息同步 | `stream.ready` + `?afterMessageId=` 权威补拉（后端已实现，前端 `src/` M4 接入） | 仍必须依赖 DB 游标补拉 |
| 7. 多设备同步 | 同 `userId` 全连接收 `cs.sync` + `ConversationReadState` `GREATEST` 单调前进 | 需 Room 广播 + DB 单调游标 |
| 8. 顺序与去重 | PG 自增 `message.id` 权威序 + 幂等键 + 前端按 `id` 去重 | 同样依赖 PG 权威 ID 与幂等键 |
| 9. 多实例部署 | PG `LISTEN/NOTIFY` 扇出全 API 节点，免 Sticky Session | 需 Adapter；保留长轮询回退需 Nginx IP hash 粘性会话 |
| 10. Redis 故障影响 | **零影响**（SSE 与 PG `LISTEN` 均不依赖 Redis） | Redis / Streams Adapter 断连导致跨节点广播与 CSR 失效 |
| 11. Nginx 反向代理 | [`nginx.conf:66-85`](../../../nginx.conf) 已有 SSE 配置（生产多跳行为待上线观测验证） | 须新增 WS `Upgrade`/`Connection`、改 CSP 并全链路联调 |
| 12. Sticky Session | **不需要** | 长轮询回退需要；纯 WS 模式可豁免但弱网回退受损 |
| 13. 连接状态恢复 | 零正文信号无需恢复流态，重连直接 REST 追平 | `@socket.io/redis-streams-adapter` 仅支持短断线窗口 |
| 14. 鉴权与动态撤权 | **已测 E5**：撤权同事务推 `cs.sync` → REST `403/404` 立清视图 | 需额外维护撤权踢线与 Room 成员复核防旧连接泄密 |
| 15. iOS Safari 后台恢复 | 定性预期（待真机实测）：后台挂起断连后靠 `visibilitychange` 立刻 REST 补拉 | 同样在 iOS Safari 后台挂起断连，回前台仍须 REST 补拉 |
| 16. PWA 弱网体验 | 降级前台可见页轮询兜底（切后台暂停），确定性高 | 纯 WS 在严格代理/弱网下握手失败率偏高 |
| 17. 现有 SSE 复用价值 | **100% 复用**（已投 1,513 LOC） | 引入后将并存「通知 SSE + 客服 WS」双长连接链路（**违背禁止两套并行基础设施原则**） |
| 18. 重复通知链路风险 | **无**（通知与 `cs.sync` 共享单连接与单 PG 频道） | 高（双连接占双倍连接与反代资源） |
| 19. 服务端连接开销 | 估算 ~40–60 KB/连接（**待压测**；当前默认上限 `1,000`/实例） | 估算 ~60–100 KB/连接（**待压测**） |
| 20. 长期维护成本 | 低（零新增外部协议与依赖） | 中-高（双通道、反代升级、撤权踢线、Adapter 运维） |

- **明确回答**：① **V1 不引入 Socket.IO**；② 通知与客服共用单条 SSE 的清晰边界：平台铃铛走 `notification.created(category='support')`（脱敏摘要），客服同步与主动撤权走零正文 `cs.sync({ v: 1, scope })`，全部消息正文以 REST 为唯一权威源；③ 若 V1.5/V2 确需低延迟实时 typing/坐席在线态再引入 Socket.IO，跨节点 CSR 选 `@socket.io/redis-streams-adapter`（须配套持久化 Redis），同时收口双长连接并仍保留 PG `afterMessageId` 可靠补拉。

---

## 2. 异步任务、延迟调度与管理面板候选调研（§5.2，核查日 2026-12-19）

| 候选 | 核实稳定版本 | 许可证 | 兼容性与核心能力 / 官方限制（含来源链接） |
|---|---|---|---|
| **BullMQ（Redis 后端）** | `6.9.0` | MIT（BullMQ Pro 商业） | `node >=14.18`，`ioredis >=5` 可选 peerDep。功能极全（延迟/退避/限速/流/优先级）；**官方生产指南强制 `maxmemory-policy noeviction` 并强烈推荐开启持久化（如 AOF）**，而 MoNexus 现有共享 `redis:7-alpine` 仅 256 MiB 且 `SPEC-AI-001 §1-6` 禁止 AI 硬依赖 Redis；与 PG 强事务存在双写裂缝，需自建 Outbox。来源：[BullMQ Going to Production](https://docs.bullmq.io/guide/going-to-production) |
| **BullMQ（v6 PG 后端）** | `6.9.0` | MIT | v6 新引入可插拔 `createPostgresBackend`（`pg >=8` 可选 peerDep），免 Redis 但架构新、实战案例远少于 `pg-boss`/`Graphile Worker`，仍不替代 `CustomerServiceAiTask` 域表。来源：[BullMQ PostgreSQL Backend](https://docs.bullmq.io/guide/postgresql) |
| **Bull Board** | `9.14.0` (`@bull-board/{api,express}`) | MIT | 仅适配 Bull/BullMQ 队列的管理看板；不选 BullMQ 则无接入必要。来源：[felixmosh/bull-board](https://github.com/felixmosh/bull-board) |
| **pg-boss** | `12.43.0` | MIT | **ESM-only**，`node >=22.12`，`pg ^8.23.1`（需微升现有 `^8.23.0`）。在 PG `pgboss` schema 运行，支持 Prisma 同事务入队、`singletonKey`、`boss.update()`、DLQ、cron 与 `pg-boss doctor` 漂移检测；但在 CS V1 中会造成 `pgboss.job + CustomerServiceAiTask` 双任务态。来源：[pgboss.io](https://pgboss.io)、[timgit/pg-boss](https://github.com/timgit/pg-boss) |
| **Graphile Worker** | `0.18.1` | MIT | `node >=22.18`，`pg ^8.11.3`。PG `graphile_worker` schema、`LISTEN/NOTIFY` 唤醒 + `SKIP LOCKED` + `job_key_mode='replace'`；**官方限制**：对运行中已锁任务 `replace` 会追加新任务而非失效旧任务（不能替代 CS `superseded` + CAS），未来延迟任务仍走时间轮询。来源：[Graphile Worker Docs](https://worker.graphile.org/docs/job-key)、[FAQ](https://worker.graphile.org/docs/faq) |
| **Redis Streams** | 仓库既有 (`ioredis 5.11.1`) | MIT | 现有 `browsingHistory` 明确要求独立持久化 `noeviction` Redis，无原生延迟调度，不契合 CS 事务。 |

---

## 3. 状态机、模型适配、Agent 编排、RAG 与可观测调研（§5.3–§5.7，核查日 2026-12-19）

| 类别 | 候选 | 核实版本 | 许可证 | 关键事实、已知局限与官方来源 |
|---|---|---|---|---|
| **§5.3 状态机** | **XState** (`xstate`) | `5.33.5` | MIT | 成熟 Statechart/Actor 库；支持纯 `transition(state, event)` 不造内存双真源，但 PG 并发仍靠行锁与 CHECK。来源：[statelyai/xstate](https://github.com/statelyai/xstate) |
| **§5.4 模型适配** | **Vercel AI SDK Core** (`ai` / `@ai-sdk/{openai,anthropic,openai-compatible}`) | `7.1.15` / `4.0.141` / `4.0.125` / `3.0.109` | Apache-2.0 | `node >=22`，兼容 Zod v4；支持 custom `fetch`、`providerOptions.openai.store:false`、`maxRetries:0`（**默认 `maxRetries: 2`**）；**`AI_APICallError` 含 `requestBodyValues` 与 `responseBody`** 须包裹清洗防泄密。**定位校准（2026-12-20）**：AI SDK Core 负责模型调用与单轮/多步工具循环，**不自带跨进程持久化挂起恢复**。来源：[ai-sdk.dev](https://ai-sdk.dev/docs)、[AI_APICallError](https://ai-sdk.dev/docs/reference/ai-sdk-errors/ai-api-call-error) |
| **§5.5 持久编排** | **Vercel `WorkflowAgent` + Workflow**（`@ai-sdk/workflow` + Postgres World） | 独立 Workflow 运行时（2026-12 核验） | Apache-2.0 | Vercel 官方提供的独立持久化 Agent 编排方案，支持审批挂起与恢复；**关键限制**：需引入 `@ai-sdk/workflow` 及 Workflow 运行时，其官方 [Postgres World](https://workflow-sdk.dev/worlds/postgres) 底层依赖 PostgreSQL + **Graphile Worker**，引入成本与队列影响独立于 AI SDK Core，定位为 V2 图编排**第二候选（备选）**。来源：[Vercel WorkflowAgent](https://ai-sdk.dev/docs/agents/workflow-agent)、[Workflow Postgres World](https://workflow-sdk.dev/worlds/postgres) |
| **§5.4 模型适配** | **OpenAI Node SDK** (`openai`) | 仓库已锁 `7.28.0` | Apache-2.0 | 已在 `lib/ai/openaiProvider.ts` 单点隔离使用。来源：[openai/openai-node](https://github.com/openai/openai-node) |
| **§5.4 / §5.6** | **LangChain.js** (`langchain` / `@langchain/core`) | `1.6.13` / `1.5.6` | MIT | 依赖链重、抽象厚、升级频繁。来源：[langchain-ai/langchainjs](https://github.com/langchain-ai/langchainjs) |
| **§5.4 / §5.5** | **OpenAI Agents SDK** (`@openai/agents`) | `0.24.0` | MIT | 0.x 快速迭代，面向多 Agent Handoff/工具循环/语音；缺乏跨天持久化 PG 检查点与多协议原生兼容。来源：[openai/openai-agents-js](https://github.com/openai/openai-agents-js) |
| **§5.5 图编排** | **LangGraph.js** (`@langchain/langgraph`) | `1.8.1` | MIT | 成熟 v1.x 有状态图编排，原生支持条件分支、循环、跨请求/跨天 `interrupt()`/`Command({ resume })` 人工确认挂起恢复与可插拔 `BaseCheckpointSaver`（含 **`put()`/`getTuple()`/`list()`/`putWrites()`** 完整协议）。**关键工程坑**：① 恢复时会从被中断节点的**开头重新执行**，严禁在 `interrupt()` 前放置扣款/写库副作用，且确认凭证签发须与挂起节点分离并具备同意图幂等性；② 默认 `PostgresSaver` 会持久化完整 state，MoNexus 必须实现零原文 `CheckpointSafe<T>` 自定义 saver；③ 依赖 `@langchain/core`。定位：V1 零工具不引入，**命中 [`03 §2.2`](03-architecture-decision.md) 任一触发条件时首选隔离 PoC**。来源：[LangGraph Persistence](https://docs.langchain.com/oss/javascript/langgraph/persistence)、[LangGraph Interrupts](https://docs.langchain.com/oss/javascript/langgraph/interrupts)、[BaseCheckpointSaver](https://reference.langchain.com/javascript/langchain-langgraph-checkpoint/index/BaseCheckpointSaver) |
| **§5.5 编排** | **Mastra** (`@mastra/core`) | `1.91.0` | Apache-2.0 核 + **`ee/` 商业许可** | 迭代极快、重框架锁定、依赖 `@json-render/chat`，企业目录受商业许可约束。来源：[Mastra License](https://mastra.ai/docs/get-started/license) |
| **§5.5 持久流** | **Temporal** (`@temporalio/client`) | `1.28.0` | MIT | 工业级持久工作流，但自托管需 Frontend + History（`numHistoryShards` 不可变）+ Matching + Worker 四服务 + 数据库/Elasticsearch，严重过度设计。来源：[Temporal Self-Hosted](https://docs.temporal.io/self-hosted-guide) |
| **§5.6 向量** | **pgvector**（PG 扩展 / npm） | `0.8.7`（修 CVE-2026-103484）/ `0.3.1` | PostgreSQL / MIT | 须替换生产镜像 `postgres:16-alpine` → `pgvector/pgvector:0.8.7-pg16`，Prisma 需 `Unsupported("vector")` raw SQL + Embedding 管道 + 备份重演。来源：[pgvector/pgvector](https://github.com/pgvector/pgvector) |
| **§5.6 中文分词** | **`zhparser` / `PGroonga` / `pg_trgm`** | PG 16 生态 | GPL / MIT / PG | `zhparser`（SCWS）与 `PGroonga` 在 Alpine `musl` 均须自编译自定义 PG 镜像；**`pg_trgm` 原生内置于 `postgres:16-alpine`**，零镜像改动。来源：[zhparser](https://github.com/amutu/zhparser)、[PGroonga](https://pgroonga.github.io/) |
| **§5.6 检索框架** | **LlamaIndex.TS** (`llamaindex`) | `0.12.1` | MIT | 0.x 大文档检索编排框架；V1 结构化 FAQ 无需重型切片管道。来源：[run-llama/LlamaIndexTS](https://github.com/run-llama/LlamaIndexTS) |
| **§5.7 可观测** | **Langfuse**（自托管 + `@langfuse/client`） | 平台 `v3/v4` / SDK `6.2.0` | MIT 核 + **EE 商业** | 需 6 组件（Web + Worker + ClickHouse >=24.3/25.12 + PG + 独立 Redis `noeviction` + S3，参考 ~9 vCPU / 21.5 GiB RAM）；支持 SDK `masking` 脱敏，但去掉原文后能力与现有 `AiGeneration` + Prometheus + Pino + Sentry 重叠。来源：[Langfuse Self-Hosting](https://langfuse.com/self-hosting)、[Masking](https://langfuse.com/docs/observability/features/masking) |
| **§5.7 可观测** | **OpenTelemetry** (`@opentelemetry/sdk-node`) + **Grafana** | `0.303.0`（实验包） | Apache-2.0 | 仓库已有 Prometheus `v3.5.0` + Alertmanager + Pino + Sentry；Grafana 可选配直连既有 Prometheus，暂不引实验期 OTel SDK。来源：[opentelemetry-js](https://github.com/open-telemetry/opentelemetry-js) |

---

## 4. 完整客服产品与商业 IM SDK 调研（§6，核查日 2026-12-19）

| 产品 / 服务 | 维护状态、许可证与官方来源 | 收费/运维模式 | 核心局限与 MoNexus 适配评估 |
|---|---|---|---|
| **Chatwoot** | 活跃（`v4.20–4.21`）；MIT (CE) + **EE 商业（Captain AI/SSO/SLA/审计）**。[chatwoot/chatwoot](https://github.com/chatwoot/chatwoot) | Rails + Vue 3 + Sidekiq + Redis + PG(`pgvector`)；AI 须购 EE | 双栈运维极重；无法原生复用 MoNexus 鉴权、404 防枚举、双桶积分付费、订单履约/24h 介入与卡密零泄露边界 |
| **Papercups** | **Maintenance Mode（维护模式，低活跃）**，官方托管站已停运，仅社区零散 fork；MIT。[papercups-io/papercups](https://github.com/papercups-io/papercups) | Elixir/Phoenix + React | 维护活跃度极低、依赖陈旧且异构栈，存在显著长期安全与升级风险，予以淘汰 |
| **LiveChat / Crisp** | 活跃商业 SaaS。[livechat.com/pricing](https://www.livechat.com/pricing/)、[crisp.chat/en/pricing](https://crisp.chat/en/pricing/) | LiveChat 按坐席 `$19–$79+/坐席/月`（Starter 限 1 坐席）；Crisp 按工作区 `$45/$95/$295/月`（白标限 `$295 Plus`） | 100–10,000 家多商家平台按工作区/坐席计费呈指数级失控；失数据主权、海外节点大陆体验受限 |
| **Stream Chat / Sendbird** | 活跃海外商业 IM PaaS。[getstream.io](https://getstream.io/chat/pricing/)、[sendbird.com](https://sendbird.com/pricing) | 美元按 MAU + 峰值连接阶梯计费 | 面向欧美边缘节点，**定性预期**大陆直连易受跨境抖动/合规（PIPL）影响（未实测）；数据托管第三方云且与本地 PG 事务割裂 |
| **腾讯云 IM / 融云 / 环信** | 活跃国内商业 IM PaaS。[cloud.tencent.com/product/im](https://cloud.tencent.com/product/im)、[rongcloud.cn](https://www.rongcloud.cn/)、[easemob.com](https://www.easemob.com/) | 人民币按 DAU/MAU/CCU 阶梯计费（商业报价以商务合同为准，未核实具体私有化报价） | **定性预期**大陆接入节点完善；但商家工作台、商品/订单卡、售前售后权限、24h 介入、双桶付费、知识库与 AI 全须自建，外部 IM 存储与本地 PG 强事务产生双写与供应商锁定 |

### 三条技术路线完整 20 维对比（严格对齐 §6 全部 20 项）

| # | 比较维度 | 路线 A：完全自建（无治理复制轮子） | **路线 B：成熟基础组件 + 方案 A″ 薄业务自建与演进预埋（推荐）** | 路线 C：集成 Chatwoot / SaaS / IM SDK |
|---|---|---|---|---|
| 1 | 多商家租户隔离 | 原生 `merchantId` | **原生 `merchantId` + 404 防枚举** | 需映射外部多租户 Account / AppKey |
| 2 | 商家独立客服工作台 | 原生 | **原生（复用 PR #494 `MerchantShell`）** | SaaS 难嵌站内；IM SDK 仍全自建 UI |
| 3 | 自定义买家聊天界面 | 完全自主 | **完全自主（抽屉/全屏/移动端适配）** | SaaS 样式受限；IM SDK 仍自写业务 UI |
| 4 | 商品与订单卡片 | 原生 | **原生（已含 `product_card` 四分支 CHECK）** | 须序列化自定义消息 + 反向查库防伪造 |
| 5 | 商家员工管理 | 原生 | **原生（Slot 3.5 串行撤权 + E5 立清）** | 须跨系统同步增删员工与踢线 |
| 6 | 售前售后统一 | 原生 | **原生（同 PG 事务，直连 `SupportTicket`）** | 外部系统无感知 MoNexus 订单与售后 |
| 7 | AI Agent 接入 | 可控但易碎片化 | **原生贴合 `AI-R03-EX1` 零工具与三检查点** | Chatwoot Captain 属 EE 且破 `AI-R20`；IM 仍全自建 |
| 8 | 商家独立知识库 | 原生 | **原生（Tier 1 不可变版本 + 四指纹门禁）** | 商业客服知识库难按本店商品动态下架同步 |
| 9 | 平台仲裁（24h 介入） | 原生 | **原生（三段独立 SLA + `AdminLog`）** | 外部系统几乎无法无缝承接履约争议裁决 |
| 10 | 商家付费订阅 | 原生 | **原生（复用 `wallet` `general` 桶）** | 须外挂二次计费映射，易对账失真 |
| 11 | 数据所有权 | 100% 自主 | **100% 自主（全留自有 PG/MinIO）** | SaaS / 公有云 IM 丧失底层数据主权 |
| 12 | 自托管能力 | 单机 Compose | **沿用现行单机 Compose（零新重容器）** | Chatwoot 需额外 Rails 集群；SaaS 不可自托管 |
| 13 | 数据隐私（卡密零出境） | 强可控 | **强可控（零第三方 IM 云存储，零正文 SSE）** | 买家误贴卡密将落盘第三方 IM 云 |
| 14 | 商业许可证 | 全开源 | **全开源（MIT/Apache-2.0/PG，零 EE 锁）** | Chatwoot AI/SLA 商业 EE；SaaS/IM 闭源商用 |
| 15 | 长期费用 | 人力债务偏高 | **最优（小规模均衡档估算 `~$4.2/月`）** | 随商家/MAU/坐席线性暴涨 |
| 16 | 二次开发成本 | 中-高（重复样板） | **低（单一 TS/Prisma/PG 栈 + 薄原语）** | 高（跨语言/Webhook/双库同步调试） |
| 17 | 版本升级成本 | 低 | **低（受控依赖升级）** | 高（Chatwoot 月更跨大版 / SDK 破坏变更） |
| 18 | 供应商锁定 | 无 | **无（模型层经 `LlmProvider` 可替换）** | 极高（历史聊天数据与协议深度绑定） |
| 19 | TypeScript 集成能力 | 原生 | **100% 原生（AI Coding Agent 最易接手）** | Chatwoot 为 Ruby/Vue；IM SDK 增适配胶水 |
| 20 | 中国大陆用户访问体验 | 依赖自身节点 | **优良（同域 HTTPS REST + SSE，待生产观测）** | 海外 SaaS/IM 跨境不稳定；国内 IM 优但代价过高 |

---

## 5. G0-D 只读 PoC 与未验证项诚实清单

| PoC 主题（对照 §14 G0-D） | 状态 | 实测结果 / 未执行说明 |
|---|---|---|
| **1. `postgres:16-alpine` 扩展核查** | **已执行（只读临时容器）** | 实测含 `pg_trgm`/`unaccent`/`btree_gin`/`pgcrypto`，**不含 `vector`** |
| **2. `portable-backups` 与 `runtimeConfig` 恢复隔离核查** | **已执行（只读代码审计）** | 发现 `runtimeConfig.ts:22` DB 行覆盖 env 优先级，确定须引入 DB 独立硬开关 `AI_OUTBOUND_HARD_DISABLED` |
| **3. M1 任务约束与入队检查点核查** | **已执行（只读代码审计）** | 核实 `TIMESTAMPTZ(3)`、缺 `leased` 非空 CHECK、入队缺 Key/熔断与锁序差距（`S4`） |
| **4. 23 个候选包 npm 元数据与 `main.ts` 停机窗口核查** | **已执行（只读 `npm view` + 源码）** | 核实 Node 22 / Zod 4 / `pg` 兼容与 `main.ts` 20s 停机约束 |
| **5. Socket.IO 接入 Express & 身份撤销 PoC** | **未执行（标注未验证）** | 架构评估已否决 V1 引入 Socket.IO；若 V1.5/V2 重评 WS 时再做隔离 PoC |
| **6. BullMQ 延迟任务与人工接管竞争 PoC** | **未执行（标注未验证）** | BullMQ Redis 违背无 Redis 硬依赖且需双写 Outbox，架构层已否决 |
| **7. XState 纯状态转换与 Prisma 事务 PoC** | **未执行（标注未验证）** | 状态分支数少且由 PG 锁守卫，架构层决定后端不引入 |
| **8. Vercel AI SDK + Structured Output 安全校验 PoC** | **未执行（标注未验证）** | V1 保留 `lib/ai/`；列为 V2 重评 `Vercel AI SDK` 的必备前置 PoC |
| **9. Worker 崩溃恢复与并发竞争集成验证** | **未执行（留待 M3 实施阶段）** | 本轮严禁 G2 编码，纳入 [`09-test-and-acceptance.md`](09-test-and-acceptance.md) 作为 M3 强制 CI 阻断用例 |
| **10. V2 图编排（LangGraph.js 首选 vs Vercel WorkflowAgent 备选）隔离 PoC** | **未执行（写死触发条件，留待 V2 触发时独立执行）** | 命中 [`03-architecture-decision.md §2.2`](03-architecture-decision.md) 全部 4 项触发条件中任意一项时启动独立 `3–5 人日` 隔离 PoC；全部通过 [`09 §4`](09-test-and-acceptance.md) `AG-P01 ~ AG-P09` 硬门禁方可放行 V2 框架接入（不计入 V1 工期、不阻塞 V1.5 免图场景） |
