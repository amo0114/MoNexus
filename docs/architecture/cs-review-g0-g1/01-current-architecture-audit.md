# 01 — 现有架构审计与「重复造轮子」逐项核查（G0-B）

> **审计基线**：`origin/develop@eae61824f33bef19a1210b755c86c5be3c148bf3`
> **审计立场**：逐文件核实 Owner 提出的 11 项「重复造轮子」担忧，给出精确 LOC、按真实职责拆分的 Worker 能力矩阵与代码级技术债务清单，不夸大重复度、也不掩盖碎片化风险。

---

## 1. 11 项自研通用能力逐项实证审计总表

| # | Owner 担忧的通用能力 | 仓库真实文件与精确代码规模 | 是否真的在重复造轮子？ | 实证定性与架构处方 |
|---|---|---|---|---|
| 1 | **异步任务队列** | 6 个既有 PG 行认领业务（见 §2 能力矩阵）+ 1 套 Redis Streams（[`browsingHistory/`](../../../server/src/modules/browsingHistory/) 348L）+ 1 个无消费端的 CS 域表（[`customerServiceTasks/service.ts`](../../../server/src/modules/customerServiceTasks/service.ts) 190L） | **部分碎片化（是）** | 按机制实分为 4 类而非单一拷贝；但 CS 消费器若再独立手写循环壳与停机逻辑，就会扩大碎片化债务 |
| 2 | **延迟任务调度** | [`lib/cronLease.ts`](../../../server/src/lib/cronLease.ts)（212L）+ [`lib/leasedCron.ts`](../../../server/src/lib/leasedCron.ts)（51L）统一服务 20+ 周期任务；短延迟靠各表 `nextAttemptAt`/`scheduledRunAt` | **周期 Cron 否；短延迟分散** | `defineLeasedCron` 仅 263L 且已高度复用；CS 短延迟由当前推荐方案 A″（原 A′ 修订版）薄原语统一承载 |
| 3 | **Worker 生命周期** | 各模块驱动方式各异（见 §2 精确矩阵），`main.ts:128-159` 中仅 4 处返回 `stopPromise`，`scripts/architecture-rules.mjs:83-92` 维护 8 个 `rowClaimIntervalOwners` 豁免 | **明确存在重复循环壳（是）** | 抽 1 个类型化薄执行循环 `server/src/lib/pgRowLeaseWorker.ts` 统一承载并发上限、退避、唤醒与 `main.ts` 20s 优雅退出 |
| 4 | **任务租约与过期回收** | `payment`、`fulfillment`、`orders/provisionCron`、`fakaBridge`、`adminExports`、`productVideos` 各自维护租约列与回收条件 | **存在重复样板与时区坑（是）** | 典型证据：`provisionCron.ts:89-95`、`adminExports/service.ts:269`、`fakaBridge/scheduleUtc.ts` 各自处理无时区时间戳；CS 已用 `TIMESTAMPTZ(3)` 须直比 `clock_timestamp()` |
| 5 | **任务重试系统** | 各模块硬编码退避数组（`[30s,120s,600s]` / `[60,300,900,3600,21600]` / `[60,300,900]`） | **轻-中度重复** | LLM 外呼因「结果未知不可自动二次外呼」（`S1`/`P0-03a`）必须由业务域判定失败分类，通用退避库不能替代 |
| 6 | **复杂业务状态机** | [`orders/statusPolicy.ts`](../../../server/src/modules/orders/statusPolicy.ts)（79L）、[`customerServiceBilling/readEntitlement.ts`](../../../server/src/modules/customerServiceBilling/readEntitlement.ts)（286L）+ DB CHECK | **否（合理克制）** | 以 PG 行与锁序为唯一权威真源，各维度仅 3–7 个状态 |
| 7 | **即时通信协议** | [`notifications/realtime/`](../../../server/src/modules/notifications/realtime/)（6 文件 1,513L）+ [`lib/realtimeCsSync.ts`](../../../server/src/lib/realtimeCsSync.ts)（90L）+ [`src/realtime/notificationStream.ts`](../../../src/realtime/notificationStream.ts) | **否（薄失效信号抽象）** | 本质是 PG `LISTEN/NOTIFY` 零正文控制帧 + REST 收敛，非重造私有二进制 IM 协议 |
| 8 | **大模型供应商适配层** | [`server/src/lib/ai/`](../../../server/src/lib/ai/) **12 个非测试 TS 文件合计 1,034 LOC**（`compatibleProvider` 112L、`credentialsCrypto` 29L、`endpoint` 54L、`featurePolicy` 57L、`generation` 118L、`metrics` 41L、`openaiProvider` 110L、`protocol` 18L、`provider` 130L、`runtimeConfig` 57L、`safe` 11L、`task` 297L） | **否（安全边界聚焦）** | 已内建 DNS-Pinning SSRF、`AiSafe<T>`、封闭 `LlmError` 零正文泄露、`maxRetries:0`、`repeated_json` 兼容；**需诚实补正**：仅 `openaiProvider.ts` 显式传 `store:false`，`compatibleProvider.ts:57-72` 尚未对 Chat/Anthropic 统一传 `store:false` |
| 9 | **Agent 执行框架** | [`modules/merchant/agent/`](../../../server/src/modules/merchant/agent/)（`runner.ts` 222L + `tools.ts` 346L）；CS V1 零工具无循环；**全仓尚无通用图编排、持久化检查点、确认凭证或工具调用审计运行时代码** | **否（刻意克制；未来严禁自研图编排）** | 既有商家 Agent 为有界只读循环；V1 客服按 `AI-R03-EX1` 禁工具单轮（`Tool-L0`）；Phase 0 预埋通用 Agent 四件套契约，首个写工具/持久化挂起场景触发成熟框架 PoC（首选 `LangGraph.js`），禁止自研图编排引擎 |
| 10 | **知识检索引擎** | 全仓零 `pg_trgm`/`tsvector`/`pgvector` 调用；V1 设计为作用域过滤已发布 JSONB FAQ | **否（尚未构建）** | 禁止无评测依据提前建设重型向量管道 |
| 11 | **AI 调用追踪系统** | `AiGeneration` 零内容表（[`schema.prisma:3378-3415`](../../../server/prisma/schema.prisma)）+ 5 项 Prometheus 指标（[`lib/ai/metrics.ts`](../../../server/src/lib/ai/metrics.ts) 41L）+ Pino + Sentry | **否（合规最小集）** | 受 `AI-R20` 零正文持久化约束，不存在重复造 APM |

---

## 2. 既有 6 个 PG 行认领业务真实职责对比矩阵（修正粗糙归类）

经逐文件核对，6 个既有行级租约模块并非完全复制同一套轮询循环，而是共享部分生命周期诉求、同时各有强耦合业务锁序与续租方式：

| 业务模块与代码证据 | 认领方式与锁序 | 租约续期方式 | 调度驱动来源 | 并发控制 | 取消与 `main.ts` 停机接入 |
|---|---|---|---|---|---|
| **1. 支付事件入账** ([`payment/workers/{lease,index}.ts`](../../../server/src/modules/payment/workers/lease.ts), 616L) | `UPDATE ... RETURNING` 带 `leaseUntil` 条件 | 短操作，依赖租约到期重领 | 自身 `setInterval`（在 `rowClaimIntervalOwners` 豁免） | 批量串行/定额 | `stopPaymentWorkers()`（同步停定时器，无异步 drain） |
| **2. 外部履约** ([`fulfillment/jobProvider.ts`](../../../server/src/modules/fulfillment/jobProvider.ts), 410L) | **先锁 `Order` 后锁 `FulfillmentJob`** 防死锁 | 覆盖单次外部查询/执行超时 | 自身 `setInterval`（豁免名单） | 批次有界循环 | `stopFulfillmentJobEngine()` 返回 Promise 接入 `main.ts:152` |
| **3. 商家自动开通** ([`orders/provisionCron.ts`](../../../server/src/modules/orders/provisionCron.ts), 528L) | `FOR UPDATE SKIP LOCKED` + 无时区 `AT TIME ZONE 'UTC'` + dispatch 前 `FOR SHARE OF config` | 覆盖单次 Webhook 超时 + 20s | 自身 `setInterval`（豁免名单） | `CLAIM_BATCH_LIMIT=20`、`OUTBOUND_CONCURRENCY=4` | `stopProvisionCron()`（无异步 drain Promise） |
| **4. 发卡桥接** ([`fakaBridge/worker.ts`](../../../server/src/modules/fakaBridge/worker.ts), 913L) | **先锁 `Order` 后锁 `FakaBridgeTask`** + `scheduleUtc.ts` | 显式续租 `renewedUntil`（`:301`） | 自身 `setInterval`（豁免名单） | `BATCH_LIMIT=10` | 定时停止（无异步 drain） |
| **5. 管理后台导出** ([`adminExports/service.ts:260-390`](../../../server/src/modules/adminExports/service.ts)) | 全球顾问锁限并发 ≤2 + `FOR UPDATE SKIP LOCKED` + `CURRENT_TIMESTAMP AT TIME ZONE 'UTC'` | 自身 `setInterval` 仅承担**在途导出租约续期**（`:376-390`） | **由 [`governance/worker.ts:12-18`](../../../server/src/modules/governance/worker.ts) 驱动**，而非独立轮询队列 | 全局上限 2 并发 | 随 `stopGovernanceWorker()` 返回 Promise 接入 `main.ts:148` |
| **6. 商品视频转码** ([`productVideos/worker.ts`](../../../server/src/modules/productVideos/worker.ts), 109L) | 外层先持 `CronLease`，内层 `FOR UPDATE SKIP LOCKED` | 10 分钟大租约 + `AbortSignal` | 自身 `setInterval(5s)` + `acquireCronLeaseWithHeartbeat` | 单副本单在途（`active` 锁） | `stopVideoWorker()` 发 `AbortController` 并返回 Promise 接入 `main.ts:151` |

> **精准审计结论**：既有 6 个模块中，**业务认领 SQL、锁序与续租语义各不相同，本轮不强行重构迁移**；但它们反映出**缺少一个统一的薄执行循环原语**（并发槽控制、空闲退避、可选唤醒、`AbortSignal` 取消、异步 `stop()` 接入 `main.ts` 20s drain、通用指标）。因此 M3 必须抽取 `server/src/lib/pgRowLeaseWorker.ts` 承接 CS AI 消费器，**绝不再复制第 7 份独立循环壳**。

---

## 3. 代码级架构风险与隐性技术债务清单（G0-B 发现）

| 债务编号 | 仓库相对路径 | 实证问题 | 风险定性 | 计划处置 |
|---|---|---|---|---|
| **TD-01** | [`scripts/architecture-rules.mjs:83-92`](../../../scripts/architecture-rules.mjs) & [`server/src/main.ts:128-159`](../../../server/src/main.ts) | `rowClaimIntervalOwners` 豁免名单增长且各 worker 优雅停机不统一 | 隐性维护与停机中断风险 | M3 抽 `lib/pgRowLeaseWorker.ts` 统一承接新 worker 并冻结既有豁免名单 |
| **TD-02** | [`20261219110000_paid_customer_service_v1/migration.sql:480-485`](../../../server/prisma/migrations/20261219110000_paid_customer_service_v1/migration.sql) | `CustomerServiceAiTask` CHECK 未约束 `status='leased'` 时 `leaseToken`/`leaseUntil` 非空；原设计重认领 `<` 与回收 `<=` 存在等号缝隙 | 边界一致性漏洞 | M3 前置迁移补齐 CHECK，统一重认领/回收 `<= clock_timestamp()` 与写回 `> clock_timestamp()` |
| **TD-03** | [`preSales/core.ts:100-162`](../../../server/src/modules/preSales/core.ts) & [`support/core.ts:149-223`](../../../server/src/modules/support/core.ts) | M1 入队检查点 ① 未校验 API Key 可用性与熔断态；`support/core.ts:149` 在持 Slot 5 后读配置/商家 | **M3 启用消费 Worker 前阻断项（`S4`/`P0-08a`）**（非现存生产事故） | M3 前闭合，且严禁持 Slot 5 后逆序拿 Slot 2/3 |
| **TD-04** | [`server/prisma/schema.prisma:4319-4321`](../../../server/prisma/schema.prisma) | `CustomerServiceAiTask.conversationId`/`triggerMessageId` 为多态整数无双表物理外键 | 异常任务跨渠道风险（`S3`/`P0-06a`） | 检查点 ②/③ 强制校验 8 元组完整性 |
| **TD-05** | [`server/src/lib/ai/compatibleProvider.ts:57-72`](../../../server/src/lib/ai/compatibleProvider.ts) | 仅 `openaiProvider.ts` 显式传 `store:false`，`compatibleProvider.ts` 的 OpenAI Chat/Anthropic 请求未统一传 `store:false` | 供应商侧留存边界不齐 | M3 在 `openai_chat` 补传兼容开关并在 `ai-foundation` 明确各协议留存边界 |
| **TD-06** | [`support/merchantTickets.ts:312-376`](../../../server/src/modules/support/merchantTickets.ts) | M1 售后 `claimAsMember` 允许覆盖他人 `human_active`，`releaseAsMember` 未限制仅认领人或店主可释放 | 多客服抢单/误释放体验缺口 | 登记至 `P2-01` 目标规则与 M3 补强任务（详见 `04` 与 `10`） |
| **TD-07** | [`docs/specs/ai-foundation.md`](../../../docs/specs/ai-foundation.md) vs [`server/src/config/index.ts:958`](../../../server/src/config/index.ts) & [`lib/ai/README.md`](../../../server/src/lib/ai/README.md) | 4 组存量基线文档/代码漂移 | 后续 AI Agent 误读契约 | 上报 Owner 拍板后在 Phase 0 统一同步 |
| **TD-08** | [`openspec/changes/add-paid-customer-service-v1/handoff.md:93`](../../../openspec/changes/add-paid-customer-service-v1/handoff.md) | 15 张新表后 `server` `tsc` 峰值堆 ~2.6 GB，8 GB 宿主机需 `NODE_OPTIONS="--max-old-space-size=4096"` | 本地开发体验摩擦 | 记录于交接书，不擅改 CI/Docker |
